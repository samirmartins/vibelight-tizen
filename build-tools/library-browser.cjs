'use strict';
// Run with Playwright and Chrome. Count operations on the real menu, independent of machine speed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '../wasm');

async function test() {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome'});
  try {
    const page = await browser.newPage({viewport: {width: 1920, height: 1080}});
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'library.test') return route.abort();
      if (url.pathname === '/') {
        const html = fs.readFileSync(path.join(root,'index.html'),'utf8')
          .replace(/<script[^>]+src="(?:platform\.js|platform\/common\.js|\$WEBAPIS[^"]+)"[^>]*><\/script>/g,'')
          .replace('</body>','<script>window.onload=null;</script></body>');
        return route.fulfill({contentType:'text/html', body:html});
      }
      const file = path.join(root, url.pathname);
      return file.startsWith(root + '/') && fs.existsSync(file) ? route.fulfill({path:file}) : route.abort();
    });
    await page.addInitScript(() => {
      window.tizen = {application:{getAppInfo:()=>({version:'5.0.2'})},systeminfo:{getCapability:()=>'9.0'},tvinputdevice:{registerKey(){}}};
      window.webapis = {productinfo:{getModel:()=>'Test',getRealModel:()=>'Test',getModelCode:()=>'Test',isUdPanelSupported:()=>true,is8KPanelSupported:()=>false},avinfo:{isHdrTvSupport:()=>false}};
      window.Module = {stopStream(){},setDiagnostics(){}};
    });
    await page.goto('http://library.test/');
    // Exercise the bundled jQuery parser and selectors before the menu uses a synthetic host.
    const parseApps = xml => page.evaluate(value => new NvHTTP('pc.invalid', 'test')._parseAppList(value), xml);
    assert.deepEqual(await parseApps(
      '<root status_code="200"><App><ID>7</ID><AppTitle>A &amp; B &lt;PC&gt;</AppTitle></App></root>'
    ), [{id:7, title:'A & B <PC>'}]);
    await assert.rejects(parseApps('<root status_code="200"><App></root>'), /Invalid XML/);
    await assert.rejects(parseApps('<root status_code="401"/>'), /unauthorized app list/);
    await page.evaluate(async () => {
      window.startDisplayRefreshEstimator = window.stopDisplayRefreshEstimator = () => {};
      Controller.startWatching = Controller.stopWatching = () => {};
      window.sendMessage = () => Promise.resolve('test');
      hosts = {}; myUniqueid = 'test';
      window.saveHosts = window.storeData = () => {};
      attachListeners(); restoreUiAfterWasmLoad();
      const games = Array.from({length:500}, (_,i)=>({id:i+1, title:'Game '+(i+1)}));
      api = {serverUid:'test', hostname:'Test', address:'pc.invalid', paired:true, online:true,
        currentGame:0, _pollCompletionCallbacks:[], _memCachedApplist:games, pollServer(cb){cb(this);},
        connect:async ()=>'pc.invalid', refreshServerInfo:async()=>{}, getAppListWithCacheFlush:async()=>games,
        getBoxArt:async()=>'static/res/placeholder_error.svg'};
      hosts = {test:api};
      Navigation.start();
      await ConsoleLibrary.open(api);
      Navigation.change(Views.Apps);
      Navigation.switch();
      await document.fonts.ready;
    });
    for (const width of [1280,1920]) {
      await page.setViewportSize({width,height:width*9/16});
      for (const layout of ['dashboard-tiles','grid-classic','showcase-rail','carousel']) {
        const counts = await page.evaluate(async mode => {
          VibeLightThemes.chooseLayout(mode);
          ConsoleLibrary.select(1); ConsoleLibrary.focusCards();
          await new Promise(resolve=>requestAnimationFrame(resolve));
          const focus = HTMLElement.prototype.focus, scroll = Element.prototype.scrollIntoView;
          let calls=0, scrolls=0;
          HTMLElement.prototype.focus = function(...args){calls++;return focus.apply(this,args);};
          Element.prototype.scrollIntoView = function(...args){scrolls++;return scroll.apply(this,args);};
          try {
            for(let i=0;i<60;i++){Navigation.right(); Navigation.left();}
            const moves = [calls,scrolls];
            calls=scrolls=0;
            Navigation.up();
            const toBar=calls;
            calls=scrolls=0;
            Navigation.down();
            return {moves,toBar,back:calls,selected:document.activeElement.id};
          } finally {
            HTMLElement.prototype.focus=focus; Element.prototype.scrollIntoView=scroll;
          }
        },layout);
        if (layout === 'showcase-rail' || layout === 'carousel') {
          const title = await page.evaluate(() => {
            const node = document.getElementById('libraryTitle');
            const style = getComputedStyle(node);
            return [style.contain, Math.abs(node.getBoundingClientRect().height-parseFloat(style.lineHeight))];
          });
          assert(title[1] < 1, layout+' preserves a single title line');
          assert(title[0].includes('size') && title[0].includes('layout'), layout+' isolates title layout');
        }
        const clipped = await page.evaluate(mode => {
          const hidden = [];
          const vertical = mode === 'grid-classic' || mode === 'dashboard-tiles';
          const path = vertical ? ['down','up'] : ['right','left'];
          for (const step of path) {
            for (let i=0;i<12;i++) {
              Navigation[step]();
              const card = document.activeElement;
              const box = card.getBoundingClientRect();
              const top = document.getElementById('main-header').getBoundingClientRect().bottom;
              const bottom = document.getElementById('libraryHints').getBoundingClientRect().top;
              if (box.top < top-1 || box.bottom > bottom+1 || box.left < -1 || box.right > innerWidth+1)
                hidden.push([card.id,Math.round(box.top),Math.round(box.bottom),Math.round(top),Math.round(bottom)]);
            }
          }
          return hidden;
        },layout);
        assert.deepEqual(clipped,[],layout+' must keep the selection clear of the header and footer');
        console.log(layout,counts);
        assert.deepEqual(counts,{moves:[120,0],toBar:1,back:1,selected:'game-container-1'});
      }
    }
    const refresh = await page.evaluate(async () => {
      const grid = document.getElementById('game-grid');
      ConsoleLibrary.select(2);
      ConsoleLibrary.focusCards();
      await new Promise(resolve=>setTimeout(resolve,350));
      const card = document.activeElement;
      const changes = [];
      const mutations = new MutationObserver(batch=>changes.push(...batch));
      mutations.observe(grid,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-label','src']});
      document.getElementById('libraryRefresh').click();
      await new Promise(resolve=>setTimeout(resolve,160));
      const rewrites = changes.length;
      changes.length = 0;
      api.getAppListWithCacheFlush = async()=>api._memCachedApplist.concat({id:501,title:'Game 501'});
      document.getElementById('libraryRefresh').click();
      await new Promise(resolve=>setTimeout(resolve,160));
      mutations.disconnect();
      return [rewrites,grid.children.length,document.activeElement === card,
        changes.reduce((count,record)=>count+record.removedNodes.length,0)];
    });
    assert.deepEqual(refresh,[0,501,true,0],'metadata refresh and one insertion keep existing cards intact');
    const focus = await page.evaluate(async () => {
      ConsoleLibrary.select(1);
      ConsoleLibrary.favorite();
      ConsoleLibrary.select(2);
      ConsoleLibrary.focusCards();
      const selected = [];
      for (const index of [5,5,5,4]) {
        for (const pressed of [true,false]) window.dispatchEvent(new CustomEvent('gamepadinputchanged',
          {detail:{padIndex:0,changes:[{type:'button',index,pressed}]}}));
        selected.push(document.activeElement.id);
        await new Promise(resolve=>setTimeout(resolve,90));
      }
      return selected;
    });
    assert.deepEqual(focus,['game-container-1','libraryRecent','game-container-1','libraryRecent']);
    const translation = await page.evaluate(async () => {
      document.getElementById('libraryAll').click();
      const card = document.getElementById('game-container-1');
      card.setAttribute('aria-label','Play');
      card.querySelector('.console-card-title').textContent = 'Play';
      const closest = Element.prototype.closest;
      let checks = 0;
      Element.prototype.closest = function(...args) {
        if (this === card) checks++;
        return closest.apply(this,args);
      };
      try {
        MenuI18n.choose('pt-BR');
        const duringRefresh = checks;
        await Promise.resolve();
        return [card.getAttribute('aria-label'),card.querySelector('.console-card-title').textContent,
          MenuI18n.text('Play'),duringRefresh];
      } finally { Element.prototype.closest = closest; }
    });
    assert.deepEqual(translation,['Play','Play','Jogar',1]);
    for (const [theme,layout] of [['classic','grid-classic'],['prism','showcase-rail'],
      ['midnight','carousel'],['emerald','dashboard-tiles']]) {
      const settings = await page.evaluate(async ({theme,layout}) => {
        const byId = id => document.getElementById(id);
        VibeLightThemes.choose(theme);
        VibeLightThemes.chooseLayout(layout);
        api.paired = theme !== 'prism';
        await ConsoleLibrary.open(api);
        showSettings();
        handleSettingsView('aboutSettings');
        const restore = byId('restoreDefaultsBtn');
        restore.focus();
        const row = getComputedStyle(restore.closest('.setting-option'));
        const button = getComputedStyle(restore);
        const singleFocus = document.activeElement === restore && parseFloat(row.outlineWidth) >= 2 &&
          button.outlineStyle === 'none' && button.boxShadow === 'none';
        const leaks = ['libraryPlay','libraryRefresh','libraryHints','libraryTitle','game-grid']
          .filter(id=>byId(id).getClientRects().length);
        const hidden = getComputedStyle(byId('console-panel')).display === 'none';
        byId('goBackBtn').click();
        const restored = ConsoleLibrary.visible() && byId('libraryHints').getClientRects().length > 0;
        return {hidden,leaks,restored,singleFocus};
      },{theme,layout});
      assert(settings.singleFocus,theme+' highlights only the focused restore row');
      assert.deepEqual(settings,{hidden:true,leaks:[],restored:true,singleFocus:true},theme+' isolates Settings from the library');
    }
    for (const width of [1280,1920]) {
      await page.setViewportSize({width,height:width*9/16});
      const alignment = await page.evaluate(async () => {
        showSettings();
        handleSettingsView('aboutSettings');
        const issues = [];
        for (const language of ['pt-BR','en','es']) {
          MenuI18n.choose(language);
          await document.fonts.ready;
          for (const id of ['navigationGuideBtn','restartAppBtn']) {
            const button = document.getElementById(id);
            const icon = button.querySelector('img').getBoundingClientRect();
            const label = document.createRange();
            label.selectNodeContents(button.firstChild);
            const text = label.getBoundingClientRect();
            const box = button.getBoundingClientRect();
            if (!text.width || text.right >= icon.left || icon.right > box.right ||
                Math.abs(icon.top + icon.height/2 - box.top - box.height/2) > 1 ||
                Math.abs(text.top + text.height/2 - box.top - box.height/2) > 3)
              issues.push([language,id]);
          }
        }
        document.getElementById('goBackBtn').click();
        return issues;
      });
      assert.deepEqual(alignment,[],'keep icons beside the centered label at '+width);
    }
    await page.evaluate(() => {
      window.startPollingHosts = () => {};
      showHosts();
      stopHostDiscoveryTimer();
    });
    for (const width of [1280,1920]) {
      await page.setViewportSize({width,height:width*9/16});
      for (const language of ['en','es','pt-BR']) {
        const scan = await page.evaluate(async locale => {
          MenuI18n.choose(locale);
          const card = document.getElementById('scanHostsContainer');
          const title = card.querySelector('.host-title');
          const issues = [];
          for (const [searching,empty,text] of [[true,false,'Searching for devices...'],
            [false,true,'Search again'],[false,false,'Find devices']]) {
            discoveryFeedback(searching,empty);
            await Promise.resolve();
            if (title.textContent.trim() !== MenuI18n.text(text) ||
                card.getAttribute('aria-label') !== MenuI18n.text(text) ||
                title.scrollWidth > title.clientWidth || title.firstElementChild.scrollWidth > title.firstElementChild.clientWidth)
              issues.push(title.textContent.trim());
          }
          return issues;
        },language);
        assert.deepEqual(scan,[],language+' scan card needs one readable label at '+width);
      }
    }
    const collisions = await page.evaluate(async () => {
      const pc = {serverUid:'sample',hostname:'Example PC',address:'pc.invalid',online:true,paired:false};
      addHostToGrid(pc,false);
      const card = document.getElementById('host-container-sample');
      const hint = card.querySelector('.host-wake-hint');
      const name = card.querySelector('.host-text');
      const icon = card.querySelector('.host-center-icon');
      const badge = card.querySelector('.host-transport-tag');
      const issues = [];
      for (const width of [190,285]) {
        card.style.flex = '0 0 '+width+'px';
        for (const language of ['pt-BR','es','en']) {
          MenuI18n.choose(language);
          for (const [online,paired] of [[true,false],[false,true],[true,true]]) {
            Object.assign(pc,{online,paired});
            updateHostStatusIndicator(pc);
            await Promise.resolve();
            const bounds = card.getBoundingClientRect(), status = hint.getBoundingClientRect();
            if (status.bottom > name.getBoundingClientRect().top ||
                (icon.offsetHeight && icon.getBoundingClientRect().bottom > status.top) ||
                badge.getBoundingClientRect().bottom > bounds.bottom+1 || hint.scrollWidth > hint.clientWidth)
              issues.push([width,language,hint.textContent]);
          }
        }
      }
      return issues;
    });
    assert.deepEqual(collisions,[],'the device icon, status, name and transport must occupy separate rows');
    await page.evaluate(() => {
      pairingCert = 'synthetic';
      pairingDialog({online:true, paired:false, currentGame:0, pollServer(cb){cb(this);},
        pair(){return new Promise(()=>{});}}, () => {});
    });
    const cancel = page.locator('#cancelPairing');
    await cancel.hover();
    await page.mouse.move(1, 1);
    assert(await cancel.evaluate(button => document.activeElement === button),
      'leaving the only PIN action with the pointer must not blur Cancel');
    await page.evaluate(() => Navigation.accept());
    assert.equal(await page.locator('#pairingDialog').isVisible(), false);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
test().catch(error=>{console.error(error);process.exitCode=1;});
