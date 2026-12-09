export function validWakeMac(mac){return typeof mac==='string'&&/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac)&&
  !/^00(:00){5}$/i.test(mac)&&!(parseInt(mac.slice(0,2),16)&1);}
export class WakeService {
  constructor(network,networkInfo,inGame) {this.network=network;this.networkInfo=networkInfo;this.inGame=inGame;this.active=null;}
  wake(mac) {
    if(this.inGame())return Promise.reject(new Error('Wake PC is only available in menus'));
    if(!validWakeMac(mac))
      return Promise.reject(new Error('Invalid physical network adapter MAC'));
    if(this.active)return this.active;
    // Wake never connects to the gateway, checks host status or launches a game.
    const operation=Promise.resolve().then(()=>this.networkInfo()).then(info=>{
      if(this.inGame())throw new Error('Wake PC is only available in menus');
      return this.network.request('wake',{mac,ip:info.ip,mask:info.mask},5000).finally(()=>this.network.close());
    });
    this.active=operation.finally(()=>{this.active=null;});
    return this.active;
  }
  close(){this.network.close();}
}
