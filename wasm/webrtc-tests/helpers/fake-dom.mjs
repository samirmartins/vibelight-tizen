// A small DOM for the TV's glue scripts: elements with children, classes, attributes, handlers and simple selectors.
// Only what the bridge uses; a missing method fails loudly instead of pretending.
class ClassList{
  constructor(el){this.el=el;}
  get set(){return new Set((this.el.className||'').split(/\s+/).filter(Boolean));}
  add(...names){const s=this.set;names.forEach(n=>s.add(n));this.el.className=[...s].join(' ');}
  remove(...names){const s=this.set;names.forEach(n=>s.delete(n));this.el.className=[...s].join(' ');}
  toggle(name,force){const has=this.set.has(name),on=force===undefined?!has:!!force;on?this.add(name):this.remove(name);return on;}
  contains(name){return this.set.has(name);}
}
export class FakeElement{
  constructor(doc,tagName,id=''){
    this.doc=doc;this.tagName=tagName.toUpperCase();this.id=id;this.className='';this.children=[];this.parent=null;
    this.attrs={};this.style={};this.hidden=false;this.open=false;this.tabIndex=-1;this._text='';this.handlers={};
    this.classList=new ClassList(this);this.disabled=false;this.type='';this.focused=false;
  }
  get textContent(){return this.children.length?this._text+this.children.map(c=>c.textContent).join(''):this._text;}
  set textContent(value){this.children.forEach(c=>{c.parent=null;});this.children=[];this._text=String(value);}
  appendChild(child){if(child.parent)child.parent.children=child.parent.children.filter(c=>c!==child);child.parent=this;this.children.push(child);return child;}
  append(...nodes){nodes.forEach(n=>this.appendChild(n));}
  remove(){if(this.parent){this.parent.children=this.parent.children.filter(c=>c!==this);this.parent=null;}}
  setAttribute(name,value){this.attrs[name]=String(value);if(name==='id')this.id=String(value);if(name==='class')this.className=String(value);}
  getAttribute(name){return name in this.attrs?this.attrs[name]:null;}
  addEventListener(type,fn){(this.handlers[type]=this.handlers[type]||[]).push(fn);}
  click(){const e={type:'click',target:this,stopPropagation(){this.stopped=true;},preventDefault(){}};if(this.onclick)this.onclick(e);for(const fn of this.handlers.click||[])fn(e);}
  focus(){this.focused=true;this.doc.activeElement=this;}
  showModal(){this.open=true;}
  close(){this.open=false;}
  *walk(){for(const c of this.children){yield c;yield* c.walk();}}
  matches(selector){
    return selector.split(',').some(part=>{
      part=part.trim();
      if(part.startsWith('#'))return this.id===part.slice(1);
      if(part.startsWith('.'))return part.slice(1).split('.').every(n=>this.classList.contains(n));
      const m=/^([a-z0-9]+)(?:\.([\w-]+))?$/i.exec(part);
      return !!m&&this.tagName===m[1].toUpperCase()&&(!m[2]||this.classList.contains(m[2]));
    });
  }
  querySelector(selector){for(const n of this.walk())if(n.matches(selector))return n;return null;}
  querySelectorAll(selector){return [...this.walk()].filter(n=>n.matches(selector));}
  texts(){return [...this.walk()].map(n=>n._text).filter(Boolean);}
}
export class FakeDocument{
  constructor(){this.body=new FakeElement(this,'body');this.activeElement=null;this.index=new Map();this.hidden=false;}
  createElement(tag){return new FakeElement(this,tag);}
  // A page element that exists from the start (the markup of index.html), registered by id.
  page(tag,id,parent=this.body){const el=new FakeElement(this,tag,id);parent.appendChild(el);this.index.set(id,el);return el;}
  getElementById(id){if(this.index.has(id))return this.index.get(id);for(const n of this.body.walk())if(n.id===id)return n;return null;}
  querySelector(selector){return this.body.querySelector(selector);}
  querySelectorAll(selector){return this.body.querySelectorAll(selector);}
}
// The dialog of index.html that pairing uses, ready to be filled.
export function pairingPage(doc){
  const overlay=doc.page('div','dualPairingDialogOverlay'),dialog=doc.page('dialog','dualPairingDialog',overlay);
  doc.page('h3','dualPairingTitle',dialog);const content=doc.page('div','dualPairingContent',dialog);
  doc.page('p','dualPairingBody',content);doc.page('div','dualPairingActions',dialog);
  doc.page('div','host-grid');
  return {overlay,dialog};
}
