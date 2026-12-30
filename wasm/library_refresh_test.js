'use strict';
const assert=require('assert');
const {fixture}=require('./fixtures/console-library.cjs');
(async()=>{
 const race=fixture(4);
 race.host.getAppListWithCacheFlush=async()=>race.apps.concat({id:5,title:'New game'});
 race.host.delay=[];
 const opening=race.open();
 await race.flush();
 assert.equal(race.node('game-grid').children.length,5,'display the new catalog before slow artwork');
 race.c.ConsoleLibrary.favorite();
 assert.equal(race.card(1).querySelector('.console-card-badge').textContent,'★');
 for(let step=0;step<8;step++){
   race.host.delay.splice(0).forEach(resolve=>resolve('fixture'));
   await race.flush();
 }
 await opening;
 race.suspend();
 const f=fixture();await f.open();let lists=0,reloads=0;
 f.c.location={reload(){reloads++;}};
 const original=f.host.getAppListWithCacheFlush;
 f.host.getAppListWithCacheFlush=function(){lists++;return original.apply(this,arguments);};
 const before=f.calls.length;
 f.node('libraryRefresh').onclick();await f.flush();
 assert.equal(reloads,0,'refresh must not restart the app');
 assert.equal(lists,1,'refresh queries the current host once');
 assert.equal(f.calls.length,before,'unchanged artwork is reused');
 f.suspend();console.log('library_refresh_test: app list refresh, no restart and no cover reload PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
