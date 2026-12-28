// Menu-only rendering of local summaries. No live instrumentation or network.
var DiagnosticView=(function() {
  'use strict';
  var records=[],chosen=DiagnosticHistory.selection(),mode='history',current=null,page=0,returnId='',historyFocus='',fromHistory=false,origin='diagnosticsReportBtn';
  function el(id){return document.getElementById(id);}
  function tr(s){return typeof MenuI18n!=='undefined' ? MenuI18n.text(s) : s;}
  function node(tag,text,className){var n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;}
  // One suggestion per line, translated here; computed only when a record or comparison is opened.
  function hintLines(hints){return hints.map(function(h){return tr(h.text);}).join('\n');}
  function fmt(n){return typeof n==='number' && isFinite(n) ? n.toFixed(Math.abs(n)>=100 ? 0 : 2) : tr('No data');}
  function duration(ms){return (Math.max(0,ms)/60000).toFixed(1)+' min';}
  function date(r){return r.legacy ? tr('Previous report') : new Date(r.createdAt).toLocaleString(typeof MenuI18n!=='undefined' ? MenuI18n.locale() : 'en',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});}
  function context(r){return [date(r),r.game || '',r.config.stream || r.legacyConfig || '',
    tr('Recorded')+': '+duration(r.recordedMs)+' / '+duration(r.durationMs),
    r.recordedMs<r.durationMs ? tr('Partial coverage') : tr('Full coverage')].filter(Boolean).join(' · ');}
  var settingLabels={version:'Version',build:'Build',variant:'Variant',bitrate:'Configured bitrate',
    pacing:'Frame pacing',hdr:'HDR',gameMode:'Ultra-low video latency',audio:'Audio',audioLimitMs:'Audio jitter buffer'};
  var settingKeys=Object.keys(settingLabels);
  function settings(r,keys,includeMissing){
    return (keys || settingKeys).filter(function(k){return includeMissing || r.config[k]!==undefined && r.config[k]!==null;}).map(function(k){
      var v=r.config[k];
      if(v===undefined || v===null)v=tr('No data');
      else if(typeof v==='boolean')v=tr(v ? 'On' : 'Off');
      else if(k==='bitrate')v+=' Mbps';
      else if(k==='audioLimitMs')v+=' ms';
      else if(k==='build')v=String(v).slice(0,12);
      else if(k==='audio')v=tr({Stereo:'Stereo', '51Surround':'5.1 Surround Sound', '71Surround':'7.1 Surround Sound'}[v] || v);
      return tr(settingLabels[k])+': '+v;
    }).join(' · ');
  }
  function button(id,label,fn,disabled){var b=node('button',tr(label),'diagnosis-button');b.type='button';b.id=id;b.disabled=!!disabled;b.onclick=fn;return b;}
  // The TV remote's OK key is handled by the app and then clicked again by the browser on whatever is
  // focused once the screen was redrawn: that undid selections and pressed the next button by itself.
  // A trusted click right after a click the app itself made (synthetic) is the browser's second click
  // and is dropped. Real clicks never count as an echo of each other, however fast they come.
  var lastClick=-Infinity;
  function guardActivation(){
    var dialog=el('diagnosisDialog');
    if(!dialog || dialog.activationGuard)return;
    dialog.activationGuard=true;
    dialog.addEventListener('click',function(event){
      var now=performance.now();
      if(event.isTrusted){
        if(now-lastClick<350){event.stopImmediatePropagation();event.preventDefault();}
        return;
      }
      lastClick=now;
    },true);
  }
  function open(){
    guardActivation();
    var ids=Array.prototype.map.call(el('diagnosisDialog').querySelectorAll('button:not(:disabled)'),function(b){return b.id;});
    if(el('diagnosisDialog').open){
      Views.UtilityDialog.controls=ids;Views.UtilityDialog.closeId='diagnosisClose';Views.UtilityDialog.view.index=Math.max(0,ids.indexOf(returnId));
      var focus=returnId && el(returnId) || el(ids[0]);if(focus)focus.focus();returnId='';
    }else openUtilityDialog('diagnosisDialog',ids,'diagnosisClose',origin);
  }
  function clear(title){
    el('diagnosisDialog').setAttribute('data-view',mode);
    ['diagnosisConfig','diagnosisDevice','diagnosisRows','diagnosisList'].forEach(function(id){el(id).setAttribute('data-i18n-skip','true');});
    el('diagnosisTitle').textContent=tr(title);
    ['diagnosisConfig','diagnosisDevice','diagnosisRows','diagnosisFinding','diagnosisHints','diagnosisPeak','diagnosisFoot','diagnosisActions','diagnosisList'].forEach(function(id){el(id).textContent='';});
    el('diagnosisPrivacy').textContent=tr('Statistics stay on this TV. Nothing is sent. Last 10 session records.');
  }
  function addRows(rows){rows.forEach(function(row){var r=node('tr');r.appendChild(node('th',tr(row[0])));r.appendChild(node('td',tr(row[1])));el('diagnosisRows').appendChild(r);});}
  function close(){chosen.clear();closeUtilityDialog('diagnosisDialog');}
  function backButton(fn){el('diagnosisActions').appendChild(button('diagnosisClose',fn ? 'Back' : 'Close',fn || close));}
  function load(){
    if(isInGame || isDialogOpen)return false;
    if(typeof VibeLightWebRtc!=='undefined' && VibeLightWebRtc.migrateWebRtcRecords)
      VibeLightWebRtc.migrateWebRtcRecords(localStorage,DiagnosticHistory);
    var result=DiagnosticHistory.create().list();
    if(!result.ok){snackbarLogLong('Could not read diagnosis history. Saved records were preserved.');return false;}
    records=result.records;chosen.clear();historyFocus='';return true;
  }
  function history(){
    mode='history';clear('Diagnosis history');returnId=historyFocus;
    el('diagnosisConfig').textContent=tr('Choose any two records to compare. OK selects or deselects.');
    if(!records.length)el('diagnosisFinding').textContent=tr('No saved diagnosis. Enable statistics in the game menu first.');
    var ids=chosen.ids();
    records.forEach(function(r,i){
      var index=ids.indexOf(r.id),label=(index<0 ? '□' : index===0 ? 'A' : 'B')+' · '+context(r);
      var b=button('diagnosis-record-'+i,label,function(){
        if(!chosen.toggle(r.id)){snackbarLogLong('Deselect a record before choosing another.');return;}
        historyFocus=chosen.ids().length===2 ? 'diagnosisCompare' : b.id;history();
      });
      b.textContent='';
      [index<0 ? '□' : index===0 ? 'A' : 'B',date(r),r.game || tr('Previous report'),r.config.stream || r.legacyConfig || tr('No data'),duration(r.recordedMs)].forEach(function(value){b.appendChild(node('span',value));});
      b.className+=' diagnosis-record'+(index<0 ? '' : index===0 ? ' selected-a' : ' selected-b');
      b.setAttribute('aria-pressed',index<0 ? 'false' : 'true');el('diagnosisList').appendChild(b);
    });
    el('diagnosisFinding').textContent=(records.length ? ids.length+' / 2 · '+tr('Selected') : el('diagnosisFinding').textContent);
    el('diagnosisActions').appendChild(button('diagnosisViewSelected','View selected record',function(){
      current=records.find(function(r){return r.id===chosen.ids()[0];});fromHistory=true;page=0;report(false);
    },ids.length!==1));
    el('diagnosisActions').appendChild(button('diagnosisCompare','Compare 2 records',function(){page=0;compare();},ids.length!==2));
    el('diagnosisActions').appendChild(button('diagnosisClear','Clear selection',function(){chosen.clear();history();},!ids.length));
    backButton();open();
  }
  function report(details){
    mode=details ? 'details' : 'report';clear(details ? 'Technical details' : 'Last diagnosis');
    el('diagnosisConfig').textContent=context(current);el('diagnosisDevice').textContent=[current.device,settings(current)].filter(Boolean).join(' · ');
    addRows(details ? current.details : current.rows);
    el('diagnosisFinding').textContent=tr(current.finding || '');
    if(!details && typeof DiagnosticHints!=='undefined')el('diagnosisHints').textContent=hintLines(DiagnosticHints.forRecord(current).hints);
    if(details){el('diagnosisPeak').textContent=tr(current.peak || '');el('diagnosisFoot').textContent=tr(current.foot || '');}
    else el('diagnosisActions').appendChild(button('diagnosisDetails','Technical details',function(){report(true);},!current.details.length));
    if(!details)el('diagnosisActions').appendChild(button('diagnosisDelete','Delete diagnosis',confirmDelete));
    backButton(details ? function(){report(false);} : fromHistory ? history : null);open();
  }
  function confirmDelete(){
    var deletingId=current.id;
    mode='delete';clear('Delete diagnosis?');
    el('diagnosisConfig').textContent=context(current);
    el('diagnosisFinding').textContent=tr('Only this record will be removed from this TV. Other diagnoses are kept.');
    el('diagnosisActions').appendChild(button('diagnosisClose','Cancel',function(){report(false);}));
    var remove=button('diagnosisDeleteConfirm','Delete',function(){
      if(mode!=='delete' || !current || current.id!==deletingId)return;
      remove.disabled=true;
      var index=records.findIndex(function(record){return record.id===current.id;});
      var result=DiagnosticHistory.create().remove(deletingId);
      if(!result.ok){remove.disabled=false;el('diagnosisFoot').textContent=tr('Could not delete diagnosis. Previous history was preserved.');return;}
      records=result.records;chosen.clear();current=null;fromHistory=false;
      historyFocus=records.length ? 'diagnosis-record-'+Math.min(index,records.length-1) : 'diagnosisClose';
      history();
    });
    remove.className+=' diagnosis-danger';el('diagnosisActions').appendChild(remove);
    returnId='diagnosisClose';open();
  }
  function compare(){
    var ids=chosen.ids();if(ids.length!==2)return;
    mode='compare';clear('Compare diagnoses');
    var a=records.find(function(r){return r.id===ids[0];}),b=records.find(function(r){return r.id===ids[1];});
    var configKeys=['stream','variant','version','build','pacing','gameMode','hdr','bitrate','audio','audioLimitMs','tv','tizen'];
    var differences=configKeys.filter(function(k){return a.config[k]!==b.config[k];});
    var shown=settingKeys.filter(function(k){return differences.includes(k) || ['version','variant','build'].includes(k) && (a.config[k]!=null || b.config[k]!=null);});
    [a,b].forEach(function(r,i){
      var identity=r.config.tv!==a.config.tv || r.config.tv!==b.config.tv || r.config.tizen!==a.config.tizen || r.config.tizen!==b.config.tizen ? r.device : '';
      el(i===0 ? 'diagnosisConfig' : 'diagnosisDevice').textContent=(i===0 ? 'A' : 'B')+' · '+[context(r),settings(r,shown,true),identity].filter(Boolean).join(' · ');
    });
    el('diagnosisFinding').textContent=tr('Differences B − A. Consider configuration, scene and recorded duration.')+
      (differences.length ? ' '+tr('Different settings')+': '+differences.map(function(k){return tr(k);}).join(', ') : '');
    if(typeof DiagnosticHints!=='undefined')el('diagnosisHints').textContent=hintLines(DiagnosticHints.forComparison(a,b));
    var header=node('tr');['Metric','Session A','Session B','Difference B − A'].forEach(function(v){header.appendChild(node('th',tr(v)));});el('diagnosisRows').appendChild(header);
    DiagnosticHistory.compare(a,b).slice(page*8,page*8+8).forEach(function(r){
      var row=node('tr');row.appendChild(node('th',tr(r.label)));
      [r.a,r.b,r.delta].forEach(function(v,i){var label=fmt(v)+(v===null ? '' : ' '+(i===2 && r.unit==='%' ? 'p.p.' : r.unit));
        if(i===2 && v>0)label='+'+label;
        var cell=node('td',label);
        if(i<2 && r.unit==='/min' && typeof (i===0 ? r.countA : r.countB)==='number')
          cell.appendChild(node('small',(i===0 ? r.countA : r.countB)+' / '+duration(i===0 ? r.durationA : r.durationB)));
        row.appendChild(cell);
      });el('diagnosisRows').appendChild(row);
    });
    el('diagnosisFoot').textContent=(page+1)+' / 3 · '+tr('No automatic winner. Missing values are not zero.');
    el('diagnosisActions').appendChild(button('diagnosisPrev','Previous',function(){page--;compare();},page===0));
    el('diagnosisActions').appendChild(button('diagnosisNext','Next',function(){page++;compare();},page===2));
    backButton(history);open();
  }
  return {
    latest:function(){if(!load())return;origin='diagnosticsReportBtn';if(!records.length){history();return;}current=records[0];fromHistory=false;report(false);},
    history:function(){if(load()){origin='diagnosticsHistoryBtn';history();}},
    // All state stays within this menu visit; nothing is written by comparison.
    isOpen:function(){return !!el('diagnosisDialog').open;}
  };
})();
