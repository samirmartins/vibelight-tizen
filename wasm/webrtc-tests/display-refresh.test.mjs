import test from 'node:test';
import assert from 'node:assert/strict';
import {DisplayRefresh,snapRefreshRate} from '../platform/webrtc/src/display-refresh.mjs';

class Frames {
  constructor(){this.queue=[];this.next=1;this.timestamp=0;this.clock=0;}
  raf(callback){const id=this.next++;this.queue.push({id,callback});return id;}
  cancel(id){this.queue=this.queue.filter(item=>item.id!==id);}
  now(){return this.clock;}
  run(frames,step){
    for(let index=0;index<frames;index++){
      this.timestamp+=step;this.clock+=step;
      const item=this.queue.shift();if(!item)return;
      item.callback(this.timestamp);
    }
  }
}
function estimator(){const frames=new Frames();return {frames,display:new DisplayRefresh({raf:frames.raf.bind(frames),cancel:frames.cancel.bind(frames),now:()=>frames.now()})};}

test('a 60 Hz panel cadence is measured and snapped to 6000',()=>{
  const {frames,display}=estimator();display.start();
  frames.run(100,1000/60);
  assert.equal(display.rateX100(60),6000);
  assert.equal(display.x100,6000);
  assert.ok(display.rawHz>59.9&&display.rawHz<60.1);
});
test('59.94, 120 and 30 Hz cadences keep their own rate instead of the stream FPS',()=>{
  const ntsc=estimator();ntsc.display.start();ntsc.frames.run(100,1000/59.94);
  assert.equal(ntsc.display.rateX100(60),5994);
  const fast=estimator();fast.display.start();fast.frames.run(100,1000/120);
  assert.equal(fast.display.rateX100(60),12000);
  const slow=estimator();slow.display.start();slow.frames.run(100,1000/30);
  assert.equal(slow.display.rateX100(60),3000);
});
test('an unstable mixed cadence is rejected and the FPS fallback is used',()=>{
  const {frames,display}=estimator();display.start();
  for(let index=0;index<120;index++)frames.run(1,index%2?1000/30:1000/60);
  assert.equal(display.x100,0);
  assert.equal(display.rateX100(60),6000);
  assert.equal(display.rateX100(30),3000);
});
test('fewer than thirty samples, invalid deltas or missing browser frames fall back to FPS',()=>{
  const few=estimator();few.display.start();few.frames.run(20,1000/60);
  assert.equal(few.display.rateX100(60),6000);
  const invalid=estimator();invalid.display.start();invalid.frames.run(2,5);invalid.frames.run(2,50);
  assert.equal(invalid.display.x100,0);
  const absent=new DisplayRefresh({raf:null,cancel:null});
  assert.equal(absent.start(),false);
  assert.equal(absent.rateX100(60),6000);
  assert.equal(new DisplayRefresh({raf:null}).rateX100(0),6000);
});
test('sampling stops at the deadline or sample ceiling and cancel clears the pending frame',()=>{
  const deadline=estimator();deadline.display.start();deadline.frames.run(5,1000/60);
  deadline.frames.clock=8001;deadline.frames.run(1,1000/60);
  assert.equal(deadline.frames.queue.length,0);
  assert.equal(deadline.display.x100,0,'deadline without enough samples keeps the fallback');
  const ceiling=estimator();ceiling.display.start();ceiling.frames.run(241,1000/60);
  assert.ok(ceiling.display.x100>=5900&&ceiling.display.x100<=6000);
  assert.equal(ceiling.frames.queue.length,0);
  const cancelled=estimator();cancelled.display.start();cancelled.display.stop();
  assert.equal(cancelled.frames.queue.length,0);
});
test('common panel rates snap within tolerance and stay bounded',()=>{
  assert.equal(snapRefreshRate(59.8),59.94);
  assert.equal(snapRefreshRate(60.2),60);
  assert.equal(snapRefreshRate(100.2),100);
  assert.equal(snapRefreshRate(77),77);
  for(const step of [7.6,8.34,16.68,20,33.4,42.9]){
    const {frames,display}=estimator();display.start();frames.run(80,step);
    assert.ok(display.x100===0||(display.x100>=2000&&display.x100<=24000));
  }
});

test('disposing the session controller cancels refresh sampling and cannot start a new callback',async()=>{
  const {SessionController}=await import('../platform/webrtc/src/session-controller.mjs');
  const pending=new Map();let id=0;
  const refresh=new DisplayRefresh({raf:fn=>{pending.set(++id,fn);return id;},cancel:key=>pending.delete(key),now:()=>0});
  refresh.start(); // The menu owns an injected sampler.
  const controller=new SessionController({ready:false,subscribe:()=>()=>{}},{close(){}},{stop(){}},()=>{},globalThis,refresh);
  assert.equal(pending.size,1);const late=[...pending.values()][0];controller.dispose();controller.dispose();
  assert.equal(pending.size,0,'dispose must not restart the menu refresh sampler');
  controller.localClose();late(16.67);assert.equal(pending.size,0,'late cleanup/frame cannot restart a disposed controller');
});
