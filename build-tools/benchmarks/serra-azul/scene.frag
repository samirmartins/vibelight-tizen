#version 130
uniform float time, mark;
uniform sampler2D hud;

float hash(vec2 p) {
    vec3 v = fract(p.xyx * vec3(.1031, .1030, .0973));
    v += dot(v, v.yzx + 33.33);
    return fract((v.x + v.y) * v.z);
}

float n(vec2 p) {
    vec2 u = fract(p);
    u = u * u * (3. - 2. * u);
    vec2 a = floor(p);
    return mix(mix(hash(a), hash(a + vec2(1, 0)), u.x),
               mix(hash(a + vec2(0, 1)), hash(a + 1.), u.x), u.y);
}

float fb(vec2 p) {
    return n(p) * .53 + n(p * 2.1) * .26 + n(p * 4.3) * .14 + n(p * 9.) * .07;
}

float sat(float x) {
    return clamp(x, 0., 1.);
}

// The road and traffic cycle once per minute. Scenery keeps moving.
float t = time * 6.2831853 / 60.;
float pos = 30. * time - 26. * cos(t * 3.);
float curve(float z) {
    return z * z / (z + 88.) * (.43 * sin(t * 4. + z * .008) + .15 * sin(t * 7. + z * .01));
}

float pan = 1.32 * sin(t * 3.) + 1.07 * cos(t * 2.);
float box(vec2 q, vec2 b) {
    vec2 d = abs(q) - b;
    return max(d.x, d.y);
}

vec3 distant = vec3(.88, .59, .49);
vec3 haze(vec3 c, float z) {
    return mix(c, distant, sat(1. - exp(-.0043 * z)));
}

float ring(float x, float period, float wd) {
    return step(fract(x / period), wd);
}

void main() {
    vec2 q = (gl_FragCoord.xy - vec2(960., 534.)) / 1080.;
    float lean = .037 * sin(t * 4.) + .01 * sin(t * 11.);
    q.y += lean * q.x + .018 * sin(2. * t) + .0025 * sin(16. * t);
    float h = q.y;
    vec2 sky = vec2(q.x + .28 * sin(t * 4.) + .06 * cos(t * 7.), h);
    float ss = length(sky - vec2(.29, .204));
    vec3 c = mix(vec3(1., .6, .30), vec3(.14, .32, .57), smoothstep(-.04, .35, h));
    c += vec3(.75, .48, .18) * (exp(-8. * ss) + .7 * (1. - smoothstep(.053, .056, ss)));
    if (h > 0.) {
        float clouds = fb(vec2(1.8 * sky.x + time * .02, sky.y * 7.) + 14.);
        c = mix(c, vec3(1., .83, .71), .47 * smoothstep(.55, .74, clouds));
        for (int j = 0; j < 4; j++) {
            float a = float(j);
            vec2 p = vec2(sky.x * (2.7 + a) + a * 6. + time * .006 * (1. + a), a);
            float slope = fb(p);
            float y = (.44 - .047 * a) * slope - .046 * a - abs(.02 * sin(16. * p.x));
            if (h < y) {
                vec3 m = mix(vec3(.51, .42, .5), vec3(.05, .16, .245), a * .31);
                m += (slope - fb(p - vec2(.03, .0))) * vec3(1., .56, .38);
                m += vec3(.24, .20, .16) * sat((y - .2 - .032 * fb(q * 88.)) * 22.);
                c = mix(m, vec3(.87, .63, .50), .39 * exp(-h * 8.));
            }
        }
    } else {
        float z = 1.36 / (-h);
        float x = q.x * z + pan - curve(z);
        float ax = abs(x);
        float s = z + pos;
        vec3 asphalt = vec3(.175, .19, .235) + .073 * fb(vec2(x * 8., s * 1.6));
        asphalt += .16 * vec3(.95, .55, .28) * exp(-2.5 * abs(q.x - .29));
        asphalt -= .032 * smoothstep(.4, 1., cos(x * 3.1));
        c = asphalt;
        if (ax > 6.2) {
            vec2 p = vec2(x * .85, s * .5);
            c = mix(vec3(.054, .18, .13), vec3(.69, .56, .21), fb(p));
            c += vec3(.1, .06, .04) * n(p * 8.);
        } else if (ax > 5.63)
            c = mix(vec3(.84, .25, .13), vec3(.93, .87, .72), ring(s, 5., .5));
        else if (ax > 5.34 && ax < 5.48)
            c = vec3(1., .85, .52);
        else if (abs(ax - 1.84) < .069 && ring(s, 10., .38) > .2)
            c = vec3(.94, .89, .73);
        if (ax > 6.35 && ax < 6.43) c = vec3(.08);
        float shadow = smoothstep(.66, .7, n(vec2(s * .083, x * .02)));
        c *= 1. - shadow * .27;
        c = haze(c, z);
    }
    // Receding pines, reflector posts, and cross-lane traffic
    for (int i = 23; i >= 0; --i) {
        float z0 = float(i) * 7.5 + 7.5 - mod(pos, 7.5);
        if (z0 < .35) continue;
        float seed = floor(pos / 7.5) + float(i);
        vec2 a = vec2(q.x * z0 + pan - curve(z0), h * z0 + 1.36);
        if (a.y < -.1 || a.y > 14.) continue;
        float side = sign(a.x);
        float x = abs(a.x);
        float j = hash(vec2(seed, side));
        float ht = 3. + 9. * j;
        float dx = abs(x - 9. - 4. * j);
        if (dx < .18 && a.y < ht * .5) c = haze(vec3(.13, .10, .095), z0);
        if (a.y > .9 && a.y < ht && dx < (ht - a.y) * (.22 + .075 * fract(a.y * 3. / ht))) {
            vec3 leaf = mix(vec3(.009, .065, .098), vec3(.12, .275, .216), j);
            leaf += vec3(.28, .13, .02) * sat((dx - .16 * (ht - a.y)) * 5.);
            c = haze(leaf, z0);
        }
        if (a.y < 1.07 && abs(x - 6.35) < .09)
            c = haze(a.y < .77   ? vec3(.91, .89, .86)
                     : a.y < .96 ? vec3(.96, .25, .05)
                                 : vec3(.18, .16, .18),
                     z0);
        if (mod(seed, 6.) == 0. && x > 6.7 && x < 7.6 && a.y < 3.6) {
            if (abs(x - 7.1) < .07) c = haze(vec3(.1, .17, .22), z0);
            if (a.y > 1.9 && a.y < 3.2)
                c = haze(abs(x - 7.38 + .7 * abs(a.y - 2.55)) < .15 ? vec3(.05)
                                                                    : vec3(1., .74, .05),
                         z0);
        }
    }
    for (int i = 4; i >= 0; --i) {
        float k = float(i);
        float z = mod(127. + k * 36. - time * 6., 180.) + .25;
        float side = mod(k, 2.) == 0. ? -1. : 1.;
        float x = q.x * z + pan - curve(z) - side * 3.95;
        float y = q.y * z + 1.36;
        float ax = abs(x);
        if (ax > 1.3 || y < -.32 || y > 1.5) continue;
        vec3 body =
            i == 2 ? vec3(.85, .08, .047) : (side < 0. ? vec3(.05, .39, .65) : vec3(.92, .71, .28));
        if (y < .15 && ax < 1.1) c *= .64;
        if (ax < .93 && ax > .65 && y > 0. && y < .39) c = haze(vec3(.04), z);
        if (ax < .985 && y > .21 && y < 1.34 - .08 * ax && ax < 1.39 - .54 * y) {
            vec3 col = body * (.64 + .29 * smoothstep(.27, .82, y));
            if (y > .89 && y < 1.267 - .09 * ax && ax < 1.28 - .52 * y)
                col = mix(vec3(.05, .095, .15), vec3(.35, .47, .63), y - .86);
            if (y < .41 || abs(y - .705) < .079) col = vec3(.075);
            if (y > .63 && y < .79 && ax > .5) col = vec3(1.4, .08, .035);
            if (y > .411 && y < .55 && ax < .23) col = vec3(.85, .89, .8);
            c = haze(col, z);
        }
    }
    c *= 1. - .18 * dot(q, q);

    // HUD texture and the A/V marker in the lower center.
    vec2 b = vec2(gl_FragCoord.x - 1442., 1034. - gl_FragCoord.y);
    if (min(b.x, b.y) > 0. && b.x < 430. && b.y < 110.) {
        vec4 fg = texture2D(hud, b / vec2(430., 110.));
        c = mix(c, fg.rgb, fg.a);
    }
    vec2 tag = gl_FragCoord.xy - vec2(960., 148.);
    if (box(tag, vec2(69., 63.)) < 0.) c = vec3(.035, .07, .135);
    if (box(tag, vec2(62., 56.)) < 0.) c = mix(vec3(.05, .18, .205), vec3(1.), mark);
    if (box(tag, vec2(36., 3.)) < 0. || box(tag, vec2(3., 36.)) < 0.)
        c = mix(vec3(.18, .66, .63), vec3(1.), mark);
    gl_FragColor = vec4(c, 1.);
}
