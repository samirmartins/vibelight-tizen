'use strict';
// Deterministic, dependency-free authoring. Pages serves the generated HTML.
const fs=require('fs'),path=require('path');
const root=path.resolve(__dirname,'../docs');
const metadata={published:'5.0.3',source:'948b5a7',reviewed:'2026-12-31'};
const locales={en:{name:'English',html:'en',path:'index.html'},'pt-br':{name:'Português (Brasil)',html:'pt-BR',path:'pt-br/index.html'},es:{name:'Español',html:'es',path:'es/index.html'}};
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Source strings allow inline links, **strong**, and `code`; all other text remains escaped.
function inline(value){
 const input=String(value??''),pattern=/\[([^\]\n]+)\]\((https:\/\/[^\s<>"')]+|#[A-Za-z0-9_-]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
 let output='',at=0;
 for(const match of input.matchAll(pattern)){
  output+=escape(input.slice(at,match.index));
  if(match[1]!==undefined)output+='<a href="'+escape(match[2])+'">'+escape(match[1])+'</a>';
  else if(match[3]!==undefined)output+='<strong>'+escape(match[3])+'</strong>';
  else output+='<code>'+escape(match[4])+'</code>';
  at=match.index+match[0].length;
 }
 return output+escape(input.slice(at));
}
function bullets(items){return '<ul class="guide-list">'+items.map(item=>'<li>'+inline(item)+'</li>').join('')+'</ul>';}
function stepBody(p){return typeof p==='string'?'<p>'+inline(p)+'</p>':'<div class="step-body"><p>'+inline(p.text)+'</p>'+(p.bullets?bullets(p.bullets):'')+'</div>';}
function table(t){return '<div class="table-wrap"><table class="guide-table"><thead><tr>'+t.headers.map(h=>'<th>'+escape(h)+'</th>').join('')+'</tr></thead><tbody>'+t.rows.map(r=>'<tr>'+r.map(c=>'<td>'+escape(c)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';}
const svg=(name,cls='')=>'<svg class="icon '+cls+'" aria-hidden="true"><use href="#icon-'+name+'"></use></svg>';
function jpegSize(file){
 const bytes=fs.readFileSync(file);let at=2;
 while(at<bytes.length){
  if(bytes[at]!==255)throw Error('Invalid JPEG: '+file);
  const marker=bytes[at+1],length=bytes.readUInt16BE(at+2);
  if([192,193,194].includes(marker))return {width:bytes.readUInt16BE(at+7),height:bytes.readUInt16BE(at+5)};
  at+=2+length;
 }
 throw Error('Missing JPEG size: '+file);
}
function icons(){return '<svg class="symbols" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><defs>'+Object.entries({
 arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>',external:'<path d="M14 4h6v6m0-6L10 14M9 4H4v16h16v-5"/>',search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',chevron:'<path d="m7 10 5 5 5-5"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>',check:'<path d="m5 12 4 4L19 6"/>',pc:'<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8m-4-5v5"/>',controller:'<path d="M7 7h10c3 0 5 11 3 12-2 1-4-4-5-4H9c-1 0-3 5-5 4-2-1 0-12 3-12Z"/><path d="M6 11h4m-2-2v4m7-2h.1m2 2h.1"/>',tv:'<rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 22h8m-4-4v4"/>',chart:'<path d="M4 3v17h17M8 15l4-5 4 3 4-8"/>',book:'<path d="M12 5v15M3 4c4-1 6 0 9 2 3-2 5-3 9-2v15c-4-1-6 0-9 2-3-2-5-3-9-2Z"/>',github:'<path d="M9 21v-4c-3 1-4-1-5-3M15 21v-4c0-1-.3-2-1-2 4-.5 6-2 6-5 0-1-.4-2-1-3 0-1 0-2-.5-3-2 0-3 1-3.5 1.5-2-.5-4-.5-6 0C8 4 7 4 5 4c-.5 1-.5 2-.5 3C4 8 4 9 4 10c0 3 2 4.5 6 5-1 0-1 1-1 2"/>'
 }).map(([id,body])=>'<symbol id="icon-'+id+'" viewBox="0 0 24 24">'+body+'</symbol>').join('')+'</defs></svg>';}
function link(item){return '<a href="'+escape(item.href)+'">'+escape(item.text)+svg(item.href.startsWith('#')?'arrow':'external')+'</a>';}
function openGraph(locale,urls,d){
 const size=jpegSize(path.join(root,'images/guide',locale+'-og.jpg'));
 const image=new URL('images/guide/'+locale+'-og.jpg',urls.en).href;
 const alt='VibeLight — '+d.home.title.join(' ')+' (Samsung TV · Tizen 5.5+)';
 return [
  ['og:type','website'],
  ['og:site_name','VibeLight'],
  ['og:url',urls[locale]],
  ['og:title',d.title],
  ['og:description',d.description],
  ['og:image',image],
  ['og:image:width',String(size.width)],
  ['og:image:height',String(size.height)],
  ['og:image:type','image/jpeg'],
  ['og:image:alt',alt]
 ].map(([prop,val])=>'<meta property="'+prop+'" content="'+escape(val)+'">').join('');
}
function languageLinks(locale,urls){
 const alternate=(lang,url)=>'<link rel="alternate" hreflang="'+lang+'" href="'+url+'">';
 return [
  '<link rel="canonical" href="'+urls[locale]+'">',
  ...Object.entries(locales).map(([code,page])=>alternate(page.html,urls[code])),
  alternate('x-default',urls.en)
 ].join('\n');
}
function websiteJsonLd(locale,urls){
 if(locale!=='en')return '';
 const website={
  '@context':'https://schema.org','@type':'WebSite',
  name:'VibeLight',alternateName:'VibeLight Tizen',url:urls.en
 };
 return '<script type="application/ld+json">'+JSON.stringify(website)+'</script>\n';
}
function renderSitemap(urls){
 return [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...Object.values(urls).map(url=>'  <url><loc>'+escape(url)+'</loc></url>'),
  '</urlset>'
 ].join('\n')+'\n';
}
function heroPicture(asset,alt){
 // Match the single-column hero and TV frame padding in guide.css.
 const sizes='(max-width: 360px) calc(100vw - 54px), (max-width: 720px) calc(100vw - 64px), min(100vw - 100px, 660px)';
 const srcset=[768,1152].map(w=>asset+'library-'+w+'.webp '+w+'w').join(', ');
 return '<picture><source type="image/webp" media="(max-width: 920px)" srcset="'+srcset+'" sizes="'+sizes+'">'+
  '<img src="'+asset+'library.jpg" width="1920" height="1080" fetchpriority="high" alt="'+escape(alt)+'"></picture>';
}
function render(locale,urls){
 const reviewed=new Date(metadata.reviewed+'T12:00:00Z').toLocaleDateString(locale==='en'?'en-GB':locales[locale].html,{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
 const d=JSON.parse(fs.readFileSync(path.join(root,'_source',locale+'.json'),'utf8'),(key,value)=>typeof value==='string'?value.replaceAll('{{published}}',metadata.published).replaceAll('{{reviewed}}',reviewed):value),u=d.ui,h=d.home;
 const base=locale==='en'?'./':'../',asset=base+'images/guide/'+locale+'-';
 const nav=d.articles.map((a,i)=>'<a href="#'+a.id+'" data-guide-link><span>'+String(i+1).padStart(2,'0')+'</span>'+escape(a.nav||a.title)+svg('arrow')+'</a>').join('');
 const compareSize=jpegSize(path.join(root,'images/guide',locale+'-comparison.jpg'));
 const image=(name,caption,alt)=>{const size=jpegSize(path.join(root,'images/guide',locale+'-'+name+'.jpg'));return '<figure class="guide-figure"><a class="image-shell" href="'+asset+name+'.jpg" target="_blank" rel="noopener" aria-label="'+escape(u.enlarge)+'"><img src="'+asset+name+'.jpg" width="'+size.width+'" height="'+size.height+'" loading="lazy" alt="'+escape(alt||caption)+'"></a><figcaption>'+escape(caption)+' <a href="'+asset+name+'.jpg" target="_blank" rel="noopener">'+escape(u.enlarge)+'</a></figcaption></figure>';};
 function illustration(type,texts){
  if(type==='install')return '<div class="setup-illustration" role="img" aria-label="'+escape(texts.join('. '))+'"><div class="mini-tv"><div class="mini-tv-top">TV · APPS</div><div class="numeric-code">1 2 3 4 5</div><div class="illustration-line"><span>'+escape(texts[0])+'</span><span class="on-pill">ON</span></div></div><div class="connector">'+svg('arrow')+'</div><div class="mini-installer"><div class="mini-tv-top">APPS2SAMSUNG</div><div class="package-file">.wgt</div><div class="install-action">'+escape(texts[1])+svg('arrow')+'</div></div><div class="illustration-key"><span><b>1</b>'+escape(texts[2])+'</span><span><b>2</b>'+escape(texts[3])+'</span></div></div>';
  return '';
 }
 const articles=d.articles.map((a,i)=>'<article id="'+a.id+'" data-page data-label="'+escape(a.nav||a.title)+'"><div class="article-heading"><p class="eyebrow">'+String(i+1).padStart(2,'0')+' / '+escape(a.eyebrow)+'</p><h1>'+escape(a.title)+'</h1><p class="article-lead">'+escape(a.intro)+'</p></div>'+a.sections.map(s=>'<section id="'+s.id+'" data-search data-keywords="'+escape(s.keywords||'')+'"><h2>'+escape(s.title)+'<a class="heading-anchor" href="#'+s.id+'" aria-label="'+escape(u.linkSection)+'">#</a></h2>'+
  (s.text||[]).map(p=>'<p>'+inline(p)+'</p>').join('')+
  (s.cards?'<div class="option-cards">'+s.cards.map((c,j)=>'<div><span class="option-index">0'+(j+1)+'</span><h3>'+escape(c.title)+'</h3><p>'+inline(c.text)+'</p></div>').join('')+'</div>':'')+
  (s.steps?'<ol class="steps">'+s.steps.map((p,j)=>'<li><span class="step-no">'+(j+1)+'</span>'+stepBody(p)+'</li>').join('')+'</ol>':'')+
  (s.bullets?bullets(s.bullets):'')+
  (s.table?table(s.table):'')+
  (s.after||[]).map(p=>'<p>'+inline(p)+'</p>').join('')+
  (s.illustration?illustration(s.illustration.type,s.illustration.labels)+'<p class="caption">'+inline(s.illustration.caption)+'</p>':'')+
  (s.callout?'<div class="callout">'+svg('check')+'<p>'+inline(s.callout)+'</p></div>':'')+
  (s.image?image(s.image.name,s.image.caption,s.image.alt):'')+
  (s.annotations?'<ol class="annotations">'+s.annotations.map((p,j)=>'<li><b>'+String(j+1).padStart(2,'0')+'</b><span>'+inline(p)+'</span></li>').join('')+'</ol>':'')+
  (s.links?'<div class="source-links">'+s.links.map(link).join('')+'</div>':'')+'</section>').join('')+
  '<nav class="chapter-nav" aria-label="'+escape(u.chapters)+'">'+(i?'<a href="#'+d.articles[i-1].id+'"><small>'+escape(u.previous)+'</small>'+escape(d.articles[i-1].nav||d.articles[i-1].title)+'</a>':'<a href="#home"><small>'+escape(u.previous)+'</small>'+escape(u.home)+'</a>')+(d.articles[i+1]?'<a href="#'+d.articles[i+1].id+'"><small>'+escape(u.next)+'</small>'+escape(d.articles[i+1].nav||d.articles[i+1].title)+svg('arrow')+'</a>':'<a href="#home"><small>'+escape(u.next)+'</small>'+escape(u.home)+svg('arrow')+'</a>')+'</nav></article>').join('');
 const choices=Object.entries(locales).map(([code,value])=>'<a href="'+base+value.path+'?lang='+code+'#home" data-language="'+code+'" lang="'+value.html+'" hreflang="'+value.html+'"'+(code===locale?' aria-current="true"':'')+'><span class="language-code">'+(code==='pt-br'?'PT-BR':code.toUpperCase())+'</span><span>'+value.name+'</span>'+(code===locale?svg('check'):'')+'</a>').join('');
 const date=new Date(metadata.reviewed+'T12:00:00Z').toLocaleDateString(locales[locale].html,{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
 return '<!doctype html>\n<html lang="'+locales[locale].html+'" data-locale="'+locale+'" data-root="'+base+'">\n<head>\n<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n<title>'+escape(d.title)+'</title><meta name="description" content="'+escape(d.description)+'">\n<meta name="theme-color" content="#111319">'+openGraph(locale,urls,d)+'\n'+languageLinks(locale,urls)+'\n'+websiteJsonLd(locale,urls)+'<link rel="icon" type="image/svg+xml" href="'+base+'images/vibelight-code-mark.svg"><link rel="stylesheet" href="'+base+'assets/guide.css">\n<script defer src="'+base+'assets/guide-core.js"></script><script defer src="'+base+'assets/guide.js"></script>\n</head>\n<body>\n'+icons()+'<a class="skip-link" href="#content">'+escape(u.skip)+'</a>\n<header class="site-header"><div class="header-inner"><a class="brand" href="#home" aria-label="VibeLight · '+escape(u.home)+'"><img src="'+base+'images/vibelight-code-mark.svg" width="38" height="38" alt=""><span>VIBELIGHT<small>'+escape(u.guide)+'</small></span></a><nav class="header-nav" aria-label="'+escape(u.navigation)+'"><a href="#install">'+escape(u.docs)+'</a><a href="https://github.com/samirmartins/vibelight-tizen">'+svg('github')+'GitHub</a></nav><div class="header-tools"><button class="search-trigger" type="button" aria-label="'+escape(u.searchLabel)+'" aria-haspopup="dialog" aria-controls="search-dialog">'+svg('search')+'<span>'+escape(u.searchShort)+'</span><kbd>/</kbd></button><details class="language-picker"><summary aria-label="'+escape(u.language)+': '+locales[locale].name+'">'+svg('globe')+'<span>'+escape(locale==='pt-br'?'Português':locales[locale].name)+'</span>'+svg('chevron')+'</summary><nav aria-label="'+escape(u.language)+'">'+choices+'</nav></details></div></div></header>\n<main id="content" tabindex="-1"><article id="home" class="landing" data-page data-label="'+escape(u.home)+'"><section class="hero"><div class="hero-copy"><p class="eyebrow"><span class="status-dot"></span>'+escape(h.eyebrow)+'</p><h1>'+escape(h.title[0])+'<br><em>'+escape(h.title[1])+'</em></h1><p class="hero-lead">'+escape(h.lead)+'</p><div class="hero-actions"><a class="button primary" href="#install">'+escape(h.start)+svg('arrow')+'</a><a class="button secondary" href="https://github.com/samirmartins/vibelight-tizen/releases/download/v'+metadata.published+'/VibeLight-v'+metadata.published+'-samirmartins.wgt" download>'+escape(h.download)+svg('external')+'</a></div></div><figure class="hero-visual"><div class="tv-frame"><div class="tv-camera"></div>'+heroPicture(asset,h.heroAlt)+'</div><div class="tv-stand"></div><div class="signal-path"><span>'+svg('pc')+'PC</span><span class="signal-line"></span><span class="signal-app">VibeLight</span><span class="signal-line"></span><span>'+svg('tv')+'TV</span></div><figcaption>'+escape(u.synthetic)+'</figcaption></figure></section><div class="compatibility-strip"><span>'+svg('tv')+'Samsung · Tizen 5.5+</span><span>'+svg('pc')+'VibeShine / Sunshine</span><span>'+svg('controller')+escape(h.controller)+'</span></div><section class="getting-started"><div class="section-heading"><div><p class="eyebrow">'+escape(h.setupEyebrow)+'</p><h2>'+escape(h.setupTitle)+'</h2></div><p>'+escape(h.setupLead)+'</p></div><div class="setup-steps">'+h.steps.map((s,i)=>'<a href="#'+s.id+'"><span class="big-no">0'+(i+1)+'</span><div><h3>'+escape(s.title)+'</h3><p>'+escape(s.text)+'</p></div>'+svg('arrow')+'</a>').join('')+'</div></section><section class="diagnostics-feature"><div class="feature-copy"><p class="eyebrow">'+escape(h.featureEyebrow)+'</p><h2>'+escape(h.featureTitle)+'</h2><p>'+escape(h.featureText)+'</p><a class="text-link" href="#diagnostics">'+escape(h.featureLink)+svg('arrow')+'</a><p class="privacy-note">'+svg('check')+escape(h.privacy)+'</p></div><figure><div class="feature-window"><img src="'+asset+'comparison.jpg" width="'+compareSize.width+'" height="'+compareSize.height+'" loading="lazy" alt="'+escape(h.comparisonAlt)+'"></div><figcaption>'+escape(u.sessionCaption)+'</figcaption></figure></section><section class="guide-directory"><div class="section-heading"><div><p class="eyebrow">'+escape(h.guidesEyebrow)+'</p><h2>'+escape(h.guidesTitle)+'</h2></div><button class="text-link search-trigger" type="button">'+svg('search')+escape(u.searchLabel)+'</button></div><div class="directory-grid">'+d.articles.map((a,i)=>'<a href="#'+a.id+'"><span>'+String(i+1).padStart(2,'0')+'</span><div><h3>'+escape(a.nav||a.title)+'</h3><p>'+escape(a.intro)+'</p></div>'+svg('arrow')+'</a>').join('')+'</div></section></article>\n<div class="guide-layout" id="guide-layout"><aside class="guide-sidebar"><a class="back-home" href="#home">← '+escape(u.home)+'</a><p class="nav-label">'+escape(u.docs)+'</p><nav aria-label="'+escape(u.chapters)+'">'+nav+'</nav><div class="sidebar-note">'+svg('book')+'<p>'+escape(u.sidebarNote)+'</p></div></aside><div class="guide-content"><div class="guide-meta"><span class="preview-tag">'+escape(u.preview)+'</span><span>'+escape(u.published)+' <a href="https://github.com/samirmartins/vibelight-tizen/releases/tag/v'+metadata.published+'">v'+metadata.published+'</a></span><span>'+escape(u.updated)+' <time datetime="'+metadata.reviewed+'">'+escape(date)+'</time></span></div><p class="guide-version-note">'+escape(u.previewDetail)+'</p><details class="mobile-contents"><summary>'+escape(u.browse)+svg('chevron')+'</summary><nav aria-label="'+escape(u.chapters)+'">'+nav+'</nav></details>'+articles+'</div><aside class="topic-sidebar"><p class="nav-label">'+escape(u.onThisPage)+'</p><nav id="topic-links" aria-label="'+escape(u.onThisPage)+'"></nav></aside></div></main>\n<footer class="site-footer"><div><a class="footer-brand" href="#home">VIBELIGHT<span> / '+escape(u.guide)+'</span></a><p>'+escape(u.footer)+'</p></div><div class="footer-links"><a href="#about">'+escape(u.about)+'</a><a href="https://github.com/samirmartins/vibelight-tizen/issues">'+escape(u.support)+svg('external')+'</a><a href="https://github.com/samirmartins/vibelight-tizen/blob/master/LICENSE">'+escape(u.license)+'</a></div><p class="footer-version">'+escape(u.sourceGuide)+' · '+metadata.source+'<br><time datetime="'+metadata.reviewed+'">'+escape(date)+'</time></p></footer>\n<dialog id="search-dialog" class="search-dialog" aria-labelledby="search-title"><form method="dialog" class="search-heading"><h2 id="search-title">'+escape(u.searchLabel)+'</h2><button class="icon-button" aria-label="'+escape(u.close)+'">'+svg('close')+'</button></form><div class="search-field">'+svg('search')+'<input type="search" id="search" aria-label="'+escape(u.searchLabel)+'" aria-controls="results" autocomplete="off" placeholder="'+escape(u.searchPlaceholder)+'"></div><p id="search-status" role="status" data-empty="'+escape(u.noResults)+'" data-prompt="'+escape(u.searchPrompt)+'" data-count="'+escape(u.resultCount)+'">'+escape(u.searchPrompt)+'</p><ul id="results"></ul><p class="search-privacy">'+escape(u.searchPrivacy)+'</p></dialog>\n</body></html>\n';
}
module.exports={metadata};
// Importing (docs-test.cjs) only reads the metadata; running generates or checks.
if(require.main===module){
const site='https://'+fs.readFileSync(path.join(root,'CNAME'),'utf8').trim();
const urls=Object.fromEntries(Object.entries(locales).map(([code,page])=>
 [code,new URL(page.path.replace(/index\.html$/,''),site).href]));
let different=false;
function writeOrCheck(file,output){
 const target=path.join(root,file);
 if(process.argv.includes('--check')){if(!fs.existsSync(target)||fs.readFileSync(target,'utf8')!==output){console.error('Outdated documentation: '+file);different=true;}}
 else{fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,output);}
}
for(const code of Object.keys(locales))writeOrCheck(locales[code].path,render(code,urls));
writeOrCheck('sitemap.xml',renderSitemap(urls));
writeOrCheck('robots.txt','User-agent: *\nAllow: /\n\nSitemap: '+new URL('/sitemap.xml',site).href+'\n');
if(different)process.exitCode=1;
else console.log(process.argv.includes('--check')?'Documentation is reproducible and current.':'Generated English, Brazilian Portuguese and Spanish documentation, sitemap.xml and robots.txt.');
}
