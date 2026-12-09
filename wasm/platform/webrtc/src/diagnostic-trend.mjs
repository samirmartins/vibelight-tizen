// Fixed-duration first/last windows. Only measured coverage, never a growing log.
export class DiagnosticTrend {
  constructor(){this.first=[];this.last=[];this.firstSeconds=0;this.lastSeconds=0;}
  add(seconds,values){
    if(!Number.isFinite(seconds)||seconds<=0||!Object.values(values).some(Number.isFinite))return;
    if(this.firstSeconds<10){const weight=Math.min(seconds,10-this.firstSeconds);
      this.first.push({seconds:weight,...values});this.firstSeconds+=weight;}
    const weight=Math.min(seconds,10);this.last.push({seconds:weight,...values});this.lastSeconds+=weight;
    while(this.last.length&&this.lastSeconds>10){
      const excess=this.lastSeconds-10,head=this.last[0];
      if(head.seconds<=excess){this.lastSeconds-=head.seconds;this.last.shift();}
      else{head.seconds-=excess;this.lastSeconds=10;}
    }
    // Malformed sub-millisecond timestamps cannot grow memory without bound.
    if(this.first.length>128)this.merge(this.first);
    if(this.last.length>128)this.merge(this.last);
  }
  merge(rows){
    const [a,b]=rows.splice(0,2),seconds=a.seconds+b.seconds,values={seconds};
    for(const key of ['decodedFps','presentedFps','bitrateMbps'])
      values[key]=Number.isFinite(a[key])&&Number.isFinite(b[key])?(a[key]*a.seconds+b[key]*b.seconds)/seconds:null;
    rows.unshift(values);
  }
  fields(){
    const fields={};
    for(const [prefix,rows] of [['first',this.first],['last',this.last]]){
      for(const [key,unit] of [['decodedFps','fps'],['presentedFps','fps'],['bitrateMbps','Mbps']]){
        let sum=0,seconds=0;
        for(const row of rows)if(Number.isFinite(row[key])){sum+=row[key]*row.seconds;seconds+=row.seconds;}
        fields[prefix+key[0].toUpperCase()+key.slice(1)]={value:seconds?sum/seconds:null,unit,coverage:prefix+' 10 measured s'};
        fields[prefix+key[0].toUpperCase()+key.slice(1)+'Seconds']={value:seconds,unit:'s',coverage:prefix+' 10 measured s'};
      }
      fields[prefix+'CoverageSeconds']={value:rows.reduce((sum,row)=>sum+row.seconds,0),unit:'s',coverage:prefix+' 10 measured s'};
    }
    return fields;
  }
}
