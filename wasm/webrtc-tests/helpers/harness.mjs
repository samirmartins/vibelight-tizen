// The fixture of build-tools/webrtc-fixture (HarnessMain.kt) as a process the TV's tests drive: real sockets, the real protocol.
// Only available where Java and the harness exist (the build-tools/webrtc-fixture test image); tests skip themselves elsewhere.
import {spawn} from 'node:child_process';

export const harnessAvailable=!!process.env.VL_HARNESS;

export async function startHarness(){
  const child=spawn('bash',[process.env.VL_HARNESS],{stdio:['pipe','pipe','inherit']});
  const events=[],waiters=[],commands=[];let port=null,buffer='',portWaiter=null;
  const notify=()=>{for(const waiter of [...waiters])if(waiter.test())waiter.done();};
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    buffer+=chunk;
    for(let index;(index=buffer.indexOf('\n'))>=0;){
      const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);
      if(line.startsWith('PORT ')){port=Number(line.slice(5));portWaiter?.();}
      else if(line==='OK'||line==='NO'||line.startsWith('TVS')||line.startsWith('COUNT')||line.startsWith('UNKNOWN'))commands.shift()?.(line);
      else{events.push(line);notify();}
    }
  });
  await new Promise((resolve,reject)=>{portWaiter=resolve;child.on('exit',code=>reject(new Error('harness exited '+code)));setTimeout(()=>reject(new Error('harness did not start')),60000);});
  const this_send=command=>new Promise(resolve=>{commands.push(resolve);child.stdin.write(command+'\n');});
  return {
    port,events,
    send:this_send,
    // How many sockets the host still holds open (a leak shows here).
    connections:async()=>Number((await this_send('count')).slice(6)),
    // Waits until the host holds no more than n sockets (closing is asynchronous).
    async settle(n=0,ms=4000){const end=Date.now()+ms;let c;while(Date.now()<end){c=await this.connections();if(c<=n)return c;await new Promise(r=>setTimeout(r,50));}return c;},
    // Resolves with the first event (past or future) that starts with the prefix.
    waitFor:(prefix,ms=10000)=>new Promise((resolve,reject)=>{
      const find=()=>events.find(line=>line.startsWith(prefix));
      if(find())return resolve(find());
      const timer=setTimeout(()=>{waiters.splice(waiters.indexOf(waiter),1);reject(new Error('no '+prefix+' in '+events.join(' | ')));},ms);
      const waiter={test:()=>!!find(),done:()=>{clearTimeout(timer);waiters.splice(waiters.indexOf(waiter),1);resolve(find());}};
      waiters.push(waiter);
    }),
    async stop(){try{await Promise.race([this.send('stop'),new Promise(r=>setTimeout(r,3000))]);}catch(_){/* gone already */}child.kill();}
  };
}
