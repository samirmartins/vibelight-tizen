'use strict';
// index.html loads jQuery and Material with `defer`, so they exist only after the page is parsed. Every other script
// runs while the page is still being parsed: code that runs when such a script loads (top level, immediately invoked
// functions) must not use $, jQuery or componentHandler; they may only be used inside functions that run later.
// This guard reads the source (no browser). It cannot see a function that is called at load time by name, so such a
// helper must not use these globals either; the real order is still proven on the TV.
const assert = require('assert'), fs = require('fs');

const GUARDED = new Set(['$', 'jQuery', 'componentHandler']);

// Minimal JavaScript lexer: identifiers, punctuation and `=>`; strings, template text, comments and regex literals are skipped.
function tokenize(source) {
  const tokens = [];
  let i = 0, line = 1, last = null;
  const push = (type, text) => { tokens.push(last = {type, text, line}); };
  const regexAllowed = () => !last || (last.type === 'punct' && !/^[)\]}]$/.test(last.text)) ||
    (last.type === 'word' && /^(?:return|typeof|case|in|of|delete|void|throw|new|else|do|instanceof)$/.test(last.text));
  while (i < source.length) {
    const ch = source[i], next = source[i + 1];
    if (ch === '\n') { line++; i++; continue; }
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '/' && next === '/') { while (i < source.length && source[i] !== '\n') i++; continue; }
    if (ch === '/' && next === '*') { const end = source.indexOf('*/', i + 2); const body = source.slice(i, end < 0 ? source.length : end + 2); line += body.split('\n').length - 1; i += body.length; continue; }
    if (ch === '"' || ch === "'") {
      i++; while (i < source.length && source[i] !== ch) { if (source[i] === '\\') i++; if (source[i] === '\n') line++; i++; } i++; push('string', ch); continue;
    }
    if (ch === '`') {
      i++;
      for (;;) {
        if (i >= source.length) break;
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === '\n') line++;
        if (source[i] === '`') { i++; break; }
        if (source[i] === '$' && source[i + 1] === '{') {
          // Scan the embedded expression with a nested lexer pass over the balanced braces.
          let depth = 1, j = i + 2;
          while (j < source.length && depth) { if (source[j] === '{') depth++; else if (source[j] === '}') depth--; j++; }
          const inner = tokenize(source.slice(i + 2, j - 1));
          for (const token of inner) tokens.push({type: token.type, text: token.text, line: line + token.line - 1});
          line += source.slice(i, j).split('\n').length - 1; i = j; continue;
        }
        i++;
      }
      push('string', '`'); continue;
    }
    if (ch === '/' && regexAllowed()) {
      i++; let inClass = false;
      while (i < source.length && (source[i] !== '/' || inClass)) { if (source[i] === '\\') i++; else if (source[i] === '[') inClass = true; else if (source[i] === ']') inClass = false; i++; }
      i++; while (/[a-z]/i.test(source[i] || '')) i++; push('regex', '/'); continue;
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 80));
    if (word) { push('word', word[0]); i += word[0].length; continue; }
    if (/[0-9]/.test(ch)) { const number = /^[\w.]+/.exec(source.slice(i))[0]; i += number.length; push('number', number); continue; }
    if (ch === '=' && next === '>') { push('punct', '=>'); i += 2; continue; }
    push('punct', ch); i++;
  }
  return tokens;
}

// Names used while the script loads: outside every function, or only inside immediately invoked ones.
function loadTimeUses(source) {
  const tokens = tokenize(source), found = [];
  const matching = new Array(tokens.length).fill(-1), stack = [];
  tokens.forEach((token, index) => {
    if (token.type !== 'punct') return;
    if ('([{'.includes(token.text)) stack.push(index);
    else if (')]}'.includes(token.text)) { const open = stack.pop(); if (open !== undefined) { matching[open] = index; matching[index] = open; } }
  });
  // Function body ranges: [firstToken, lastToken, invokedImmediately]
  const bodies = [];
  const invoked = end => { let k = end + 1; while (tokens[k] && tokens[k].text === ')') k++; return !!tokens[k] && (tokens[k].text === '(' || (tokens[k].text === '.' && tokens[k + 1] && /^(?:call|apply)$/.test(tokens[k + 1].text))); };
  tokens.forEach((token, index) => {
    if (token.type === 'punct' && token.text === '{') {
      const before = tokens[index - 1];
      let isFunction = false;
      if (before && before.text === '=>') isFunction = true;
      else if (before && before.text === ')') {
        const open = matching[index - 1], head = tokens[open - 1];
        isFunction = !(head && head.type === 'word' && /^(?:if|for|while|switch|catch|with)$/.test(head.text));
      }
      if (isFunction && matching[index] > index) bodies.push([index, matching[index], invoked(matching[index])]);
    }
    if (token.text === '=>' && tokens[index + 1] && tokens[index + 1].text !== '{') {
      // Arrow with an expression body: it ends at the first closer or separator outside nested brackets.
      let depth = 0, end = index + 1;
      for (; end < tokens.length; end++) {
        const text = tokens[end].type === 'punct' ? tokens[end].text : '';
        if ('([{'.includes(text) && text) depth++;
        else if (')]}'.includes(text) && text) { if (depth === 0) break; depth--; }
        else if ((text === ',' || text === ';') && depth === 0) break;
      }
      bodies.push([index + 1, end - 1, invoked(end - 1) || (tokens[end] && tokens[end].text === ')' && invoked(end))]);
    }
  });
  tokens.forEach((token, index) => {
    if (token.type !== 'word' || !GUARDED.has(token.text)) return;
    const before = tokens[index - 1];
    if (before && (before.text === '.' || before.text === 'typeof')) return;
    const enclosing = bodies.filter(([from, to]) => index >= from && index <= to);
    if (enclosing.every(body => body[2])) found.push(token.text + ' (line ' + token.line + ')');
  });
  return found;
}

// The detector itself: what it must catch and what it must leave alone.
for (const code of ['$("#x");', 'jQuery.fn;', 'componentHandler.upgradeAllRegistered();', '(function() { $(".a"); })();',
  '(function() { $(".a"); }());', '(() => { $(".a"); })();', '(() => $(".a"))();', '!function() { componentHandler.x(); }();',
  '(function() { $(1); return function() {}; })()', 'if (a) { $(1); }', 'var f = x => 1, y = $(2);', 'var t = `${$(1)}`;']) {
  assert(loadTimeUses(code).length > 0, 'must detect load-time use: ' + code);
}
for (const code of ['function a() { $("#x"); }', 'var f = function() { jQuery(1); };', 'var g = () => $(1);', 'var h = () => { componentHandler.x(); };',
  'document.addEventListener("x", function() { $(1); });', 'var o = { run() { $(1); } };', 'class A { run() { $(1); } }',
  'if (typeof $ === "function") {}', 'window.$ = 1; a.$(1); a.jQuery(2);', '// $("#x")\n/* jQuery */ var s = "$(1)" + \'jQuery\';',
  '(function() { return function() { $(1); }; })()', 'var re = /\\$(1)/; var q = a / b / $c;', 'var w = $WEBAPIS;', 'var t = `plain $ text ${1 + 1}`;']) {
  assert.deepStrictEqual(loadTimeUses(code), [], 'must not flag: ' + code);
}

// The real page: jQuery and Material stay deferred, and no other local script touches them while it loads.
const html = fs.readFileSync('wasm/index.html', 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map(match => ({
  src: (/\ssrc\s*=\s*["']([^"']+)["']/i.exec(match[1]) || [])[1],
  deferred: /\sdefer(?=[\s=]|$)/i.test(match[1]),
  async: /\sasync(?=[\s=]|$)/i.test(match[1])
})).filter(script => script.src);
const jquery = 'static/js/jquery-4.1.0.min.js';
const libraries = scripts.filter(script => /(?:^|\/)(?:jquery|material)[.-]/i.test(script.src));
assert.deepStrictEqual(libraries.map(script => script.src), [jquery, 'static/js/material.min.js'],
  'load one local copy of jQuery before Material');
for (const script of libraries)
  assert(script.deferred && !script.async, script.src + ' must use defer without async');
// SRI of the full minified distribution at https://releases.jquery.com/jquery/.
const digest = require('crypto').createHash('sha256').update(fs.readFileSync('wasm/' + jquery)).digest('base64');
assert.strictEqual(digest, 'hjRvPkFLO1JGZFMXGrzdpG6TlsHDyjp4PQeqLWRcMzk=', 'unexpected jQuery distribution');
// platform.js comes from the Tizen runtime (not in the repository) and $WEBAPIS from the TV; the rest is ours.
const loaded = scripts.filter(script => !script.deferred && !script.async && !/^(?:https?:|\$WEBAPIS|platform\.js$)/.test(script.src));
assert(loaded.length >= 40, 'the page loads its scripts while parsing: ' + loaded.length);
const violations = [];
for (const script of loaded) {
  for (const use of loadTimeUses(fs.readFileSync('wasm/' + script.src, 'utf8'))) violations.push(script.src + ': ' + use);
}
assert.deepStrictEqual(violations, [], 'scripts loaded before jQuery and Material use them while loading:\n  ' + violations.join('\n  '));
console.log('script_loading_guard_test: ' + loaded.length + ' scripts loaded before jQuery/Material do not use $, jQuery or componentHandler while loading PASS');
