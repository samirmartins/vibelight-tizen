'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path');
const core=require('../docs/assets/guide-core.js');
const entries=[
 {id:'audio-buffer',title:'Buffer de áudio',text:'O limite do buffer não é um atraso fixo. Cortes de áudio podem precisar de mais margem.',keywords:'som audio jitter'},
 {id:'pair-pin',title:'Parear o PC',text:'Digite o PIN mostrado na TV na interface do host.',keywords:'pair pairing pin'},
 {id:'video-latency',title:'Latência ultrabaixa',text:'Modo separado do processamento da TV. Pode ser instável em algumas TVs.',keywords:'lag latency'}
];
assert.equal(core.search(entries,'audio buffer')[0].id,'audio-buffer');
assert.equal(core.search(entries,'ÁUDIO')[0].id,'audio-buffer');
assert.equal(core.search(entries,'PIN')[0].id,'pair-pin');
assert.equal(core.search(entries,'lag')[0].id,'video-latency');
assert.equal(core.search(entries,'   ').length,0);
assert.equal(core.search(entries,'<script>alert(1)</script>').length,0);
assert.equal(core.search(entries,'pin buffer').length,0,'all query terms must match the same answer');
assert(core.search(entries,'áudio')[0].excerpt.includes('buffer'));
assert(core.excerpt('Before. '+('word '.repeat(100))+' target answer. End.','target',100).includes('target'));
assert.equal(core.canonical('diagnostico'),'diagnostics');
assert.equal(core.canonical('atualizar'),'update');
assert.equal(core.canonical('temas'),'themes');
assert.equal(core.languageHref('../','es','compare'),'../es/index.html?lang=es#compare');
assert.equal(core.languageHref('./','en','audio-buffer'),'./index.html?lang=en#audio-buffer');
assert.equal(core.languageHref('./','invalid','home'),'./index.html?lang=en#home');
const root=path.resolve(__dirname,'..');
const {metadata}=require('./build-docs.cjs');
const site='https://vibelight.samirmartins.com.br/';
const languageUrls={en:site,'pt-BR':site+'pt-br/',es:site+'es/','x-default':site};
const alternates=Object.entries(languageUrls).map(([lang,url])=>'<link rel="alternate" hreflang="'+lang+'" href="'+url+'">').sort();
const canonicalUrls=[];
const codes=['en','pt-br','es'];let previous;
for(const code of codes){
 const data=JSON.parse(fs.readFileSync(path.join(root,'docs/_source',code+'.json'),'utf8'));
 assert.equal(data.locale,code);assert(data.ui.language && data.home.title);
 const ids=data.articles.flatMap(a=>[a.id,...a.sections.map(s=>s.id)]);
 assert.equal(new Set(ids).size,ids.length,'unique topic IDs '+code);
 assert(ids.includes('themes'),'themes section exists in '+code);
 const themesSec=data.articles.flatMap(a=>a.sections).find(s=>s.id==='themes');
 assert(themesSec && themesSec.image && themesSec.image.name==='themes','themes section shows themes screenshot in '+code);
 assert(fs.existsSync(path.join(root,'docs/images/guide',code+'-themes.jpg')),code+'-themes.jpg exists');
 if(previous)assert.deepStrictEqual(ids,previous,'all languages cover the same topics');previous=ids;
 const rawJson=fs.readFileSync(path.join(root,'docs/_source',code+'.json'),'utf8');
 assert(!/forcegm/i.test(rawJson),'no ForceGM mentions in '+code);
 const file=path.join(root,'docs',code==='en'?'index.html':code+'/index.html');
 const html=fs.readFileSync(file,'utf8');
 const lang=code==='pt-br'?'pt-BR':code;
 assert(html.includes('<html lang="'+lang+'"'));
 const head=html.slice(0,html.indexOf('</head>'));
 assert.deepStrictEqual(head.match(/<link rel="canonical"[^>]*>/g)||[],
  ['<link rel="canonical" href="'+languageUrls[lang]+'">'],code+' has one self-referencing canonical URL');
 canonicalUrls.push(languageUrls[lang]);
 const ogImagePath=path.join(root,'docs/images/guide',code+'-og.jpg');
 assert(fs.existsSync(ogImagePath),code+'-og.jpg exists');
 const ogBytes=fs.readFileSync(ogImagePath);
 assert(ogBytes.length>0 && ogBytes.length<300*1024 && ogBytes[0]===0xff && ogBytes[1]===0xd8,code+'-og.jpg is a JPEG under 300 KiB');
 let ogSize=null;
 for(let at=2;at<ogBytes.length;){
  assert.strictEqual(ogBytes[at],0xff,code+'-og.jpg valid JPEG marker');
  const marker=ogBytes[at+1],len=ogBytes.readUInt16BE(at+2);
  if([192,193,194].includes(marker)){ogSize=[ogBytes.readUInt16BE(at+7),ogBytes.readUInt16BE(at+5)];break;}
  at+=2+len;
 }
 assert.deepStrictEqual(ogSize,[1200,630],code+'-og.jpg is 1200x630');
 const ogAlt='VibeLight — '+data.home.title.join(' ')+' (Samsung TV · Tizen 5.5+)';
 const ogExpected=[
  ['og:type','website'],
  ['og:site_name','VibeLight'],
  ['og:url',languageUrls[lang]],
  ['og:title',data.title],
  ['og:description',data.description],
  ['og:image',site+'images/guide/'+code+'-og.jpg'],
  ['og:image:width','1200'],
  ['og:image:height','630'],
  ['og:image:type','image/jpeg'],
  ['og:image:alt',ogAlt]
 ];
 for(const [prop,content] of ogExpected){
  const matches=head.match(new RegExp('<meta property="'+prop.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'" content="[^"]*">','g'))||[];
  assert.deepStrictEqual(matches,['<meta property="'+prop+'" content="'+content+'">'],code+' declares '+prop);
 }
 assert.deepStrictEqual((head.match(/<link rel="alternate"[^>]*>/g)||[]).sort(),alternates,
  code+' has reciprocal absolute hreflang links and an English fallback');
 const jsonLd=[...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
 assert.strictEqual(jsonLd.length,code==='en'?1:0,code+' only the site root declares WebSite JSON-LD');
 if(code==='en'){
  assert(head.includes(jsonLd[0][0]),'WebSite JSON-LD belongs in the home page head');
  assert.deepStrictEqual(JSON.parse(jsonLd[0][1]),{
   '@context':'https://schema.org','@type':'WebSite',name:'VibeLight',alternateName:'VibeLight Tizen',url:site
  },'WebSite names and canonical home page URL');
 }
 assert(!/undefined|TODO|Lorem ipsum|\{\{/.test(html));
 assert(html.includes(metadata.published) && /datetime="\d{4}-\d{2}-\d{2}"/.test(html),'published version and review date are explicit');
 for(const id of ids)assert(html.includes('id="'+id+'"'),code+' '+id);
 assert(/\b(AI|IA)\b/.test(data.ui.synthetic) && /fict/i.test(data.ui.synthetic),code+' discloses fictional games and AI artwork');
 assert(html.includes('<figcaption>'+data.ui.synthetic+'</figcaption>') && html.includes('docs/images/ATTRIBUTION.md'),code+' displays the disclosure and links to the credits');
 const hero=html.match(/<figure class="hero-visual">(.*?)<\/figure>/s);
 const picture=hero && hero[1].match(/<picture>(<source [^>]+>)(<img [^>]+>)<\/picture>/);
 assert(picture && !html.includes('tv-stage'),code+' hero uses a responsive library picture');
 const prefix=(code==='en'?'./':'../')+'images/guide/'+code+'-library';
 const widths=[768,1152];
 const [,source,fallback]=picture;
 assert(source.includes('type="image/webp"') && source.includes('media="(max-width: 920px)"')
  && source.includes('sizes="') && source.includes('srcset="'+widths.map(w=>prefix+'-'+w+'.webp '+w+'w').join(', ')+'"'),
  code+' offers both local WebP sizes only in the single-column layout');
 assert.strictEqual(fallback,'<img src="'+prefix+'.jpg" width="1920" height="1080" fetchpriority="high" alt="'+data.home.heroAlt+'">',
  code+' keeps the original full-resolution JPEG, priority and description');
 const original=fs.statSync(path.resolve(path.dirname(file),prefix+'.jpg')).size;
 for(const width of widths){
  const name=prefix+'-'+width+'.webp';
  const image=fs.readFileSync(path.resolve(path.dirname(file),name));
  assert(image.length>=30 && image.length<original && image.toString('ascii',0,4)==='RIFF' && image.toString('ascii',8,16)==='WEBPVP8 ',name+' is a smaller VP8 WebP');
  // Simple lossy WebP stores the 14-bit frame dimensions at offsets 26 and 28.
  assert.deepStrictEqual([image.readUInt16LE(26)&0x3fff,image.readUInt16LE(28)&0x3fff],[width,width*9/16],name+' dimensions');
 }
}
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const sitemap=read('docs/sitemap.xml');
assert(sitemap.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
 && sitemap.trimEnd().endsWith('</urlset>'),'sitemap has the XML declaration and sitemap namespace');
assert.deepStrictEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]).sort(),
 canonicalUrls.sort(),'sitemap lists each canonical page exactly once');
assert.strictEqual(read('docs/robots.txt'),'User-agent: *\nAllow: /\n\nSitemap: '+site+'sitemap.xml\n',
 'robots.txt allows crawling and points to the public sitemap');

// The website and build guide track the published release. The README, installation
// guide and latest changelog section follow the version in the release notes.
const semver=value=>{assert(/^[0-9]+\.[0-9]+\.[0-9]+$/.test(value),'version '+value);return value.split('.').map(Number);};
const notOlder=(a,b)=>{const x=semver(a),y=semver(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i];return true;};
const widgetName=version=>'VibeLight-v'+version+'-samirmartins.wgt';
function checkWidget(file,text,version){
 const names=text.match(/VibeLight-v[\d.]+-samirmartins\.wgt/g)||[];
 assert(names.length && names.every(name=>name===widgetName(version)),file+' should identify '+widgetName(version));
}
function checkRelease(published,docs){
 const tag=version=>'https://github.com/samirmartins/vibelight-tizen/releases/tag/v'+version;
 const anchor=version=>'v'+version.replace(/\./g,'');
 const app=(docs['res/config.xml'].match(/<widget [^>]*\bversion="([0-9.]+)"/)||[])[1];
 const cmake=(docs['CMakeLists.txt'].match(/^project\(MoonlightWasm VERSION ([0-9.]+)\)$/m)||[])[1];
 assert.equal(cmake,app,'CMakeLists.txt project version follows res/config.xml');
 assert(notOlder(app,published),'app version '+app+' is the published release or a newer candidate');
 const notes=docs['RELEASE_NOTES.md'];
 const version=[published,app].find(v=>notes.startsWith('# VibeLight Tizen v'+v+'\n'));
 assert(version,'RELEASE_NOTES.md describes the published release or the current preview');
 const latest=docs['CHANGELOG.md'].split(/^## /m)[1]||'';
 assert(latest.startsWith('v'+version+'\n'),'CHANGELOG.md opens with the version in RELEASE_NOTES.md');
 checkWidget('CHANGELOG.md',latest,version);
 checkWidget('RELEASE_NOTES.md',notes,version);
 const readme=docs['README.md'];
 assert(readme.includes("## What's new in v"+version+'\n'),'README.md announces v'+version);
 assert.equal((readme.match(/Latest release: \[v/g)||[]).length,1,'one latest-release line in README.md');
 assert(readme.includes('**Latest release: [v'+version+']('+tag(version)+')**'),'README.md links the release in RELEASE_NOTES.md');
 assert(readme.includes('(CHANGELOG.md#'+anchor(version)+')'),'README.md links the current changelog section');
 checkWidget('README.md',readme,version);
 assert(docs['INSTALLATION.md'].includes('It covers [v'+version+']('+tag(version)+').'),'INSTALLATION.md links the release in RELEASE_NOTES.md');
 checkWidget('INSTALLATION.md',docs['INSTALLATION.md'],version);
 const tools=docs['build-tools/README.md'];
 assert(tools.includes('(../CHANGELOG.md#'+anchor(published)+')')&&tools.includes('describe v'+published+'.'),'build-tools/README.md describes the published release');
 assert(!/\*\*ForceGM:\*\*/.test(docs['RELEASE_NOTES.md']),'RELEASE_NOTES.md does not advertise ForceGM download');
 assert(!/\*\*ForceGM:\*\*/.test(docs['INSTALLATION.md']),'INSTALLATION.md does not advertise ForceGM download');
 assert(!/\*\*ForceGM\*\*/.test(docs['README.md']),'README.md does not advertise ForceGM download');
 assert(new RegExp('^## v'+published.replace(/\./g,'\\.')+'$','m').test(docs['CHANGELOG.md']),'CHANGELOG.md section for the published release');
 return version;
}
const releaseFiles=['res/config.xml','CMakeLists.txt','README.md','INSTALLATION.md','build-tools/README.md','RELEASE_NOTES.md','CHANGELOG.md'];
const release=Object.fromEntries(releaseFiles.map(file=>[file,read(file)]));
const releaseVersion=checkRelease(metadata.published,release);
// Negative controls: a stale page or a CMake version that lags behind are rejected.
for(const file of ['README.md','INSTALLATION.md','RELEASE_NOTES.md','CHANGELOG.md']){
 const stale=release[file].replace(widgetName(releaseVersion),widgetName('0.0.1'));
 assert.throws(()=>checkRelease(metadata.published,{...release,[file]:stale}),/should identify/);
}
assert.throws(()=>checkRelease(metadata.published,{...release,'INSTALLATION.md':release['INSTALLATION.md'].replace('/tag/v'+releaseVersion,'/tag/v0.0.1')}),/INSTALLATION/);
assert.throws(()=>checkRelease(metadata.published,{...release,'CMakeLists.txt':release['CMakeLists.txt'].replace(/(project\(MoonlightWasm VERSION )[0-9.]+/,'$10.0.1')}),/CMakeLists/);
assert.throws(()=>checkRelease('999.0.0',release),/app version/);

// Offline check of every relative link and anchor in the repository Markdown.
const slug=heading=>heading.trim().toLowerCase().replace(/<[^>]+>/g,'').replace(/[^\p{L}\p{N}\s_-]/gu,'').replace(/\s/g,'-');
function anchors(text){
 const seen=new Map(),out=new Set();
 for(const line of text.replace(/```[\s\S]*?```/g,'').split('\n')){
  const match=line.match(/^#{1,6}\s+(.*)$/);if(!match)continue;
  const base=slug(match[1]),count=seen.get(base)||0;seen.set(base,count+1);out.add(count?base+'-'+count:base);
 }
 return out;
}
function brokenLinks(files,readFile,exists){
 const broken=[];let checked=0;
 for(const file of files){
  const text=readFile(file).replace(/```[\s\S]*?```/g,'').replace(/`[^`\n]*`/g,'');
  for(const match of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(?:src|srcset|href)="([^"]+)"/g)){
   const link=match[1]||match[2];if(/^(https?:|mailto:)/.test(link))continue;checked++;
   const [target,hash]=link.split('#'),resolved=target?path.posix.normalize(path.posix.join(path.posix.dirname(file),decodeURIComponent(target))):file;
   if(!exists(resolved))broken.push(file+' -> '+link);
   else if(hash&&resolved.endsWith('.md')&&!anchors(readFile(resolved)).has(hash.toLowerCase()))broken.push(file+' -> '+link+' (anchor)');
  }
 }
 return {broken,checked};
}
const markdown=require('child_process').execFileSync('git',['ls-files','*.md'],{cwd:root,encoding:'utf8'}).split('\n')
 .filter(file=>file&&!/^(opus|moonlight-common-c|h264bitstream|libgamestream)\//.test(file));
const links=brokenLinks(markdown,read,file=>fs.existsSync(path.join(root,file)));
assert.deepStrictEqual(links.broken,[],'broken Markdown links');
assert(markdown.includes('README.md')&&links.checked>20,'repository Markdown inspected');
const fake={'a.md':'[ok](b.md#title) [bad](missing.md) [anchor](b.md#nope) `[code](ignored.md)`','b.md':'# Title\n'};
assert.deepStrictEqual(brokenLinks(['a.md'],f=>fake[f],f=>f in fake).broken,['a.md -> missing.md','a.md -> b.md#nope (anchor)']);
// The pictures that show the shortcuts (guide and README animation) must match the app's list.
const captures=JSON.parse(read('build-tools/guide-captures.json'));
const shortcutLabels=[...read('wasm/platform/stream-shortcuts.js').matchAll(/\{id: '[^']+', label: '([^']+)'/g)].map(m=>m[1]);
assert(shortcutLabels.length>0,'shortcut list found');
assert.deepStrictEqual(captures.shortcuts,shortcutLabels,'outdated shortcut pictures: recapture them and update build-tools/guide-captures.json');
for(const [file,hash] of Object.entries(captures.sha256))
 assert.strictEqual(require('crypto').createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex'),hash,file+' changed without updating build-tools/guide-captures.json');

// Website uses the Prism palette (no legacy mint/slate tokens) with accessible contrast.
const guideCss=read('docs/assets/guide.css');
assert(guideCss.includes('--bg:#111319') && guideCss.includes('--surface:#1c212c'), 'guide.css uses Prism background and surface tokens');
assert(!guideCss.includes('#9af2d4') && !guideCss.includes('#0c1119'), 'legacy mint/slate palette removed from guide.css');
assert(read('build-tools/build-docs.cjs').includes('content="#111319"'), 'build-docs.cjs emits Prism theme-color');
for(const file of ['README.md','INSTALLATION.md','CHANGELOG.md','RELEASE_NOTES.md']){
  const text=release[file];
  assert(!/VibeLight-Android-|WebRTC on Android|Host APK/i.test(text),file+' advertises a retired package');
  assert(text.includes('WebRTC'),file+' should describe WebRTC for PC');
}
for(const code of codes){
 const file='docs/_source/'+code+'.json';
 checkWidget(file,read(file).replaceAll('{{published}}',metadata.published),metadata.published);
}
console.log('docs-test: site and build guide '+metadata.published+', release and installation documents '+releaseVersion+', three-language parity, search and '+links.checked+' Markdown links PASS');
