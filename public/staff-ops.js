/* Refine OS — staff-ops.js (Kaden Lewis review, Nov 30 2026, staff/owner items 16–30).
   STAGED PREVIEW ONLY. Loads after the main index script and coach-app.js and re-binds a few staff/owner
   render functions (same pattern coach-app.js uses for render/renderCoachPortal). It never touches the client
   portal (renderClive*, rb*, client.html). Remove the <script src="staff-ops.js"> tag to roll back.
   Safety: no card charging; no emails are sent from here (broadcast send is disabled while EMAILS_LIVE is off);
   writes are the same staff-RLS writes the app already does (bookings status, client_notes, web_leads) plus
   three staged RPCs/tables that only exist after Christian approves migrations kr01–kr03. */
(function(){
'use strict';
if(typeof render!=='function'||typeof state==='undefined')return;
var KR=window.KR={v:'kr1630-1',flags:{
  dashboardTabs:true,     // #16 #17 #19
  schedule:true,          // #20 #21
  checkin:true,           // #22 #30
  pos:true,               // #23 #24 #29
  growth:true,            // #25 #26 (metrics + broadcast shortcut)
  growthSegments:true,    // #26 addition: quick-action segment cards (preview, easy to drop: set false)
  leads:true,             // #27 #28
  messaging:true          // #26 broadcast (paused while EMAILS_LIVE is off)
},cache:{},orig:{}};
var OWNER_FALLBACK=['christian@refinesoccer.com','christian@refinetravelandevents.com','kyle@refinesoccer.com','kaden@refinesoccer.com'];
KR.live=function(){return !!(typeof sb!=='undefined'&&sb&&typeof TABLE_MODE!=='undefined'&&TABLE_MODE);};
KR.esc=function(s){return esc(s);};
KR.today=function(){return toISO(new Date());};
KR.daysAgo=function(n){return toISO(addDays(new Date(),-n));};
KR.money=function(n){return money(n);};
KR.num=function(n){return Number(n||0).toLocaleString();};
KR.locLabel=function(){var k=staffLocKey();return k==='all'?'all locations':staffLocLabel(k);};
KR.isCancel=function(s){return /^(cancelled|canceled|late[ _-]?cancel)$/i.test(String(s||'').trim());};
KR.isAtt=function(s){return /^(attended|checked[ _-]?in)$/i.test(String(s||'').trim());};
KR.isNoShow=function(s){return /no.?show/i.test(String(s||''));};
KR.parseExp=function(t){if(t==null||t==='')return null;var s=String(t);if(/never/i.test(s))return null;var d=new Date(s);return isNaN(d)?null:toISO(d);};
KR.toast=function(t,m,ok){try{showToast(ok===false?'⚠️':'✅',t,m||'');}catch(e){}};
KR.err=function(where,e){var msg=(e&&(e.message||e.error_description||e.details))||String(e||'Unknown error');
  var el=document.getElementById('krErr');if(el){el.innerHTML='<b>'+esc(where)+':</b> '+esc(msg)+' <button class="btn btn-sm" onclick="this.parentNode.style.display=\'none\'">Dismiss</button>';el.style.display='block';}
  KR.toast(where,msg,false);console.warn('[KR]',where,e);return false;};
KR.errBox=function(){return '<div id="krErr" class="kr-err" style="display:none" role="alert"></div>';};
KR.missingFn=function(e){var m=String((e&&e.message)||'');return /function .* does not exist|Could not find the function|schema cache|PGRST202|42883/i.test(m)||(e&&(e.code==='PGRST202'||e.code==='42883'));};
KR.missingRel=function(e){var m=String((e&&e.message)||'');return /relation .* does not exist|Could not find the table|PGRST205|42P01/i.test(m)||(e&&(e.code==='PGRST205'||e.code==='42P01'));};
// Page through a table (PostgREST caps at 1000 rows per request).
KR.pageAll=async function(table,cols,mod,max){var out=[];max=max||60000;
  for(var from=0;from<max;from+=1000){var b=sb.from(table).select(cols);if(mod)b=mod(b);var r=await b.range(from,from+999);
    if(r.error)throw r.error;var d=r.data||[];out=out.concat(d);if(d.length<1000)break;}return out;};
KR.cached=function(key,ttl,fn){var c=KR.cache[key];if(c&&(Date.now()-c.at<ttl))return c.p;var p=fn().catch(function(e){delete KR.cache[key];throw e;});KR.cache[key]={at:Date.now(),p:p};return p;};
KR.bust=function(){KR.cache={};};
// Owners = app_admins (Christian, Kyle, Kaden). Display gate only; the staged RPCs re-check on the server.
KR.isOwner=function(){var em=String((typeof AUTH_EMAIL==='string'&&AUTH_EMAIL)||'').toLowerCase();
  if(!KR.live())return Promise.resolve(false);
  return KR.cached('owner:'+em,600000,async function(){if(!em)return false;
    var r=await sb.from('app_admins').select('email').ilike('email',likeSafe(em)).maybeSingle();
    if(r.error)return OWNER_FALLBACK.indexOf(em)>=0;return !!(r&&r.data);});};
KR.csv=function(rows,cols){var q=function(v){v=v==null?'':String(v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
  return [cols.map(function(c){return q(c[1]);}).join(',')].concat(rows.map(function(r){return cols.map(function(c){return q(typeof c[0]==='function'?c[0](r):r[c[0]]);}).join(',');})).join('\n');};
KR.download=function(name,text){var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/csv'}));a.download=name;document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},500);};
KR.copy=async function(text,what){try{await navigator.clipboard.writeText(text);KR.toast('Copied',what||'');}catch(e){window.prompt('Copy:',text);}};
KR.tabs=function(id,cur,items,onclick){return '<div class="kr-tabs" id="'+id+'" role="tablist">'+items.map(function(it){return '<button role="tab" aria-selected="'+(cur===it[0])+'" class="'+(cur===it[0]?'active':'')+'" onclick="'+onclick+'(\''+it[0]+'\')">'+it[1]+'</button>';}).join('')+'</div>';};
KR.modal=function(title,body,foot,w){closeModal();document.body.insertAdjacentHTML('beforeend','<div class="modal-bg" id="modalBg" onclick="if(event.target===this)closeModal()"><div class="modal" style="max-width:'+(w||520)+'px"><div class="modal-h"><h3>'+title+'</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-b">'+body+'</div>'+(foot?'<div class="modal-f">'+foot+'</div>':'')+'</div></div>');};
KR.openClient=function(id){state.mod='clients';state.profileId=null;state.tClientId=id;if(typeof goStaff==='function')goStaff();else render();};
KR.nm=function(c){return ((c.first_name||'')+' '+(c.last_name||'')).trim()||c.email||'(no name)';};
KR.region=function(loc){return (typeof locIsSD==='function'&&locIsSD(loc))?'SD':'KC';};
KR.noLoc=function(loc){return loc==null||String(loc).trim()==='';};

/* ---------- shared live data: clients + passes + attendance (paged, cached 2 min) ---------- */
KR.clients=function(){return KR.cached('clients',120000,function(){return KR.pageAll('clients','id,first_name,last_name,email,phone,parent_id,location,client_type,created_at,wl_user_id,account_balance',function(b){return b.order('id');});});};
KR.passes=function(){return KR.cached('passes',120000,function(){return KR.pageAll('passes','id,client_id,email,credits_remaining,weekly,expiration,purchase_option,type,source,created_at',function(b){return b.order('id');});});};
KR.attendance=function(){return KR.cached('att',120000,async function(){
  var r=await Promise.all([KR.pageAll('bookings','id,client_id,class_id,class_date,class_name,status,pass_id',function(b){return b.order('id');}),
    KR.pageAll('appointments','id,client_id,date,status,coach,location,lesson_type',function(b){return b.order('id');})]);
  return {bookings:r[0],appts:r[1]};});};
// Families: root = parent_id || id. Email-only (family-shared) passes belong to the root that holds that email.
KR.families=async function(){
  var cl=await KR.clients(),ps=await KR.passes();var byId={},byEmail={};
  cl.forEach(function(c){byId[c.id]=c;});
  cl.forEach(function(c){var e=String(c.email||'').trim().toLowerCase();if(!e)return;var root=c.parent_id&&byId[c.parent_id]?byId[c.parent_id]:c;var cur=byEmail[e];if(!cur||(cur.parent_id&&!root.parent_id))byEmail[e]=root;});
  var rootOf=function(c){return c&&c.parent_id&&byId[c.parent_id]?byId[c.parent_id]:c;};
  var fam={};var today=KR.today();
  ps.forEach(function(p){var holder=p.client_id?rootOf(byId[p.client_id]):byEmail[String(p.email||'').trim().toLowerCase()];if(!holder)return;
    var f=fam[holder.id]||(fam[holder.id]={root:holder,passes:[],credits:0,usable:0,member:false,lastBuy:null});
    var exp=KR.parseExp(p.expiration);var ok=!exp||exp>=today;
    f.passes.push(Object.assign({},p,{_exp:exp,_ok:ok}));
    var d=p.created_at?String(p.created_at).slice(0,10):null;if(d&&p.source!=='staff'&&(!f.lastBuy||d>f.lastBuy))f.lastBuy=d;
    if(!ok)return;if(p.weekly){f.member=true;return;}
    f.usable++;f.credits+=Math.max(0,Number(p.credits_remaining||0));});
  return {fam:fam,byId:byId,byEmail:byEmail,rootOf:rootOf,clients:cl};};
/* ===================== #16 #17 #19 Dashboard: tabs, honest client count, Trained today, Low on credits, Outreach ===================== */
if(KR.flags.dashboardTabs){
KR.orig.renderDashboardLive=renderDashboardLive;
renderDashboardLive=async function(){
  var tab=state.krDash||'today';
  if(tab==='today'){
    await KR.orig.renderDashboardLive.apply(this,arguments);
    if(state.mod!=='dashboard')return;
    KR.dashChrome();KR.dashToday();return;}
  var now=new Date();
  app.innerHTML='<div class="page-head"><div><h1>Dashboard</h1><div class="hint">'+now.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric'})+staffLocHint()+'</div></div></div><div id="dashBody"><div class="hint">Loading…</div></div>';
  KR.dashChrome();
  if(tab==='low')return KR.renderLow(document.getElementById('dashBody'));
  if(tab==='outreach')return KR.renderOutreach(document.getElementById('dashBody'));
};
window.renderDashboardLive=renderDashboardLive;
KR.dashTab=function(t){state.krDash=t;render();};
KR.dashChrome=function(){var h=app.querySelector('.page-head');if(!h||document.getElementById('krDashTabs'))return;
  h.insertAdjacentHTML('afterend',KR.tabs('krDashTabs',state.krDash||'today',[['today','Today'],['low','Low on credits'],['outreach','Prospects &amp; inactive']],'KR.dashTab')+KR.errBox());};
// #16: rename Total Clients, show no-location count, add Trained today; #17: always-visible Low on credits card
KR.dashToday=async function(){
  var k=staffLocKey();var label='All clients ('+(k==='all'?'all locations':staffLocLabel(k))+')';
  var kpis=[].slice.call(document.querySelectorAll('#dashBody .dash-kpis .dk'));
  var tot=kpis.find(function(d){var l=d.querySelector('.l');return l&&/^Total Clients$/.test(l.textContent.trim());});
  var noLoc=null,trained=null;
  try{var r=await sb.from('clients').select('*',{count:'exact',head:true}).or('location.is.null,location.eq.');noLoc=r.count||0;}catch(e){}
  try{trained=await KR.trainedToday();}catch(e){}
  if(tot){tot.querySelector('.l').textContent=label;
    var sub=noLoc==null?'':(k==='sd'?KR.num(noLoc)+' clients have no location (not counted here)':(k==='kc'?'incl. '+KR.num(noLoc)+' with no location set':KR.num(noLoc)+' have no location set'));
    tot.insertAdjacentHTML('beforeend','<div class="hint" title="All-time client records, filtered by the header location switch (not just today).">'+esc(sub)+' • all-time</div>');
    tot.insertAdjacentHTML('afterend','<div class="dk kr-trained"><div class="l">Trained today</div><div class="n">'+(trained?trained.n:'—')+'</div><div class="hint">'+(trained?trained.cls+' class • '+trained.pv+' private check-ins':'attended / checked in today')+'</div></div>');}
  var grid=document.querySelector('#dashBody .dash-grid');
  if(grid&&!document.getElementById('krLowCard')){grid.insertAdjacentHTML('afterend','<div class="card" id="krLowCard" style="margin-top:16px"><div class="card-h">Low on credits <span class="hint">(3 or fewer left)</span><button class="btn btn-sm" style="float:right" onclick="KR.dashTab(\'low\')">View all</button></div><div class="card-b" id="krLowMini"><div class="hint">Loading…</div></div></div>');
    try{var rows=await KR.lowRows();var el=document.getElementById('krLowMini');if(!el)return;
      el.innerHTML=rows.length?'<div class="hint" style="margin-bottom:6px">'+rows.length+' families'+staffLocHint()+'</div>'+rows.slice(0,6).map(KR.lowRowHtml).join(''):'<div class="hint">No one is low on credits'+staffLocHint()+'.</div>';}
    catch(e){var el2=document.getElementById('krLowMini');if(el2)el2.innerHTML='<div class="kr-err" style="display:block">Couldn’t load: '+esc(e.message||e)+'</div>';}}
};
KR.trainedToday=async function(){var t=KR.today();
  var r=await Promise.all([sb.from('bookings').select('client_id,class_id,status').eq('class_date',t),sb.from('appointments').select('client_id,status,location').eq('date',t)]);
  if(r[0].error)throw r[0].error;var scope=await staffLocScope().catch(function(){return null;});
  var b=(r[0].data||[]).filter(function(x){return KR.isAtt(x.status)&&staffBookingOK(x,scope);});
  var a=((r[1]&&r[1].data)||[]).filter(function(x){return KR.isAtt(x.status)&&staffLocMatches(x.location||'');});
  var ids=new Set(b.map(function(x){return x.client_id;}).concat(a.map(function(x){return x.client_id;})));
  return {n:ids.size,cls:b.length,pv:a.length};};
/* ---- #17 Low on credits: sum of usable (unexpired, non-membership) credits per family, family-shared included ---- */
KR.lowRows=async function(max){max=max==null?3:max;var F=await KR.families();
  return Object.values(F.fam).filter(function(f){return f.usable>0&&!f.member&&f.credits<=max&&staffLocMatches(f.root.location);})
    .sort(function(a,b){return a.credits-b.credits||String(KR.nm(a.root)).localeCompare(KR.nm(b.root));});};
KR.lowRowHtml=function(f){var c=f.root;var names=f.passes.filter(function(p){return p._ok&&!p.weekly;}).map(function(p){return (p.purchase_option||p.type||'Pass')+' ('+(p.credits_remaining||0)+')';});
  return '<div class="att kr-low"><span class="when" style="color:'+(f.credits===0?'var(--red)':'var(--blue-d)')+'">'+f.credits+'</span><div style="flex:1;min-width:0"><div style="font-weight:600">'+esc(KR.nm(c))+' <span class="locbadge">'+KR.region(c.location)+'</span></div><div class="hint kr-ell">'+esc(names.join(' • '))+'</div><div class="hint">'+esc(c.email||'')+(c.phone?' • '+esc(c.phone):'')+'</div></div>'+
    '<div class="kr-acts"><button class="btn btn-sm" onclick="KR.openClient(\''+c.id+'\')">Profile</button><button class="btn btn-sm" onclick="KR.copy(\''+jsa([KR.nm(c),c.email,c.phone].filter(Boolean).join(' • '))+'\',\'Contact\')">Copy contact</button><button class="btn btn-sm" onclick="KR.noteModal(\''+c.id+'\',\''+jsa(KR.nm(c))+'\',\'Low credits follow-up: \')">Log note</button></div></div>';};
KR.renderLow=async function(el){el.innerHTML='<div class="hint">Adding up credits across every family’s passes…</div>';
  try{var rows=await KR.lowRows();state.krLowRows=rows;
    el.innerHTML='<div class="card"><div class="card-h">Low on credits — '+rows.length+' families'+staffLocHint()+'<span style="float:right;display:flex;gap:6px"><button class="btn btn-sm" onclick="KR.lowCsv()">Export CSV</button><button class="btn btn-sm" onclick="KR.lowEmails()">Copy emails</button><button class="btn btn-sm btn-primary" onclick="KR.gotoBroadcast(\'low\')">Message these clients</button></span></div><div class="card-b">'+
      '<div class="hint" style="margin-bottom:8px">Families with 3 or fewer credits left, summed across all their unexpired passes (shared family passes included). Members with an active weekly/unlimited pass are left out. Flag point: 3 credits.</div>'+
      (rows.length?rows.map(KR.lowRowHtml).join(''):'<div class="hint">No one is low on credits'+staffLocHint()+'.</div>')+'</div></div>';}
  catch(e){el.innerHTML='<div class="kr-err" style="display:block">Couldn’t load credits: '+esc(e.message||e)+'</div>';}};
KR.lowCsv=function(){KR.download('low-credits.csv',KR.csv(state.krLowRows||[],[[function(f){return KR.nm(f.root);},'Name'],[function(f){return f.root.email;},'Email'],[function(f){return f.root.phone;},'Phone'],[function(f){return KR.region(f.root.location);},'Location'],['credits','Credits left'],[function(f){return f.passes.filter(function(p){return p._ok&&!p.weekly;}).map(function(p){return p.purchase_option;}).join(' | ');},'Passes']]));};
KR.lowEmails=function(){var e=[...new Set((state.krLowRows||[]).map(function(f){return String(f.root.email||'').trim().toLowerCase();}).filter(Boolean))];KR.copy(e.join(', '),e.length+' emails');};
KR.noteModal=function(cid,name,prefix){KR.modal('Log a note — '+esc(name),'<div class="field"><label>Note</label><textarea id="krNote" style="min-height:90px">'+esc(prefix||'')+'</textarea></div><div class="hint" style="margin-top:6px">Saved to the client’s Notes (staff only). Nothing is sent to the client.</div>','<button class="btn" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="KR.saveNote(\''+cid+'\')">Save note</button>',460);};
KR.saveNote=async function(cid){var body=(document.getElementById('krNote')||{}).value||'';body=body.trim();if(!body)return alert('Write a note first.');
  var r=await sb.from('client_notes').insert({client_id:cid,body:body,category:'Follow-up',author:(typeof AUTH_NAME==='string'&&AUTH_NAME)||AUTH_EMAIL||'staff'});
  if(r.error)return alert('Note not saved: '+r.error.message);closeModal();KR.toast('Note saved','');};
/* ---- #19 Prospects & inactive outreach ---- */
KR.outreachData=async function(){var F=await KR.families();var A=await KR.attendance();var tx=[];
  try{tx=await KR.pageAll('transactions','client_id,date,amount,type',function(b){return b.order('date',{ascending:false});},20000);}catch(e){}
  var lastVisit={},lastBuy={};var up=function(m,k,d){if(k&&d&&(!m[k]||d>m[k]))m[k]=d;};
  var rid=function(cid){var c=F.byId[cid];var r=F.rootOf(c);return r&&r.id;};
  A.bookings.forEach(function(b){if(KR.isAtt(b.status))up(lastVisit,rid(b.client_id),String(b.class_date));});
  A.appts.forEach(function(a){if(KR.isAtt(a.status))up(lastVisit,rid(a.client_id),String(a.date));});
  tx.forEach(function(t){if(t.type!=='refund'&&Number(t.amount)>0)up(lastBuy,rid(t.client_id),String(t.date).slice(0,10));});
  Object.values(F.fam).forEach(function(f){up(lastBuy,f.root.id,f.lastBuy);});
  var roots=F.clients.filter(function(c){return !c.parent_id||!F.byId[c.parent_id];});
  return roots.map(function(c){var t=String(c.client_type||'');var lv=lastVisit[c.id]||null,lb=lastBuy[c.id]||null;
    var seg=/^prospect/i.test(t)?'prospect':(/inactive member/i.test(t)?'imem':(/inactive pass/i.test(t)?'ipass':(lb?'buyer':'other')));
    return {c:c,type:t||'—',seg:seg,lastVisit:lv,lastBuy:lb,fam:F.fam[c.id]};});};
KR.renderOutreach=async function(el){el.innerHTML='<div class="hint">Building the outreach list…</div>';
  try{state.krOut=state.krOut||{type:'all',visit:'any',buy:'any',email:false,phone:false,loc:'header'};var all=await KR.outreachData();KR._out=all;KR.drawOutreach(el);}
  catch(e){el.innerHTML='<div class="kr-err" style="display:block">Couldn’t load: '+esc(e.message||e)+'</div>';}};
KR.outFilter=function(){var f=state.krOut,t=KR.today(),d=function(n){return KR.daysAgo(n);};
  return (KR._out||[]).filter(function(r){var c=r.c;
    if(f.loc==='header'){if(!staffLocMatches(c.location))return false;}else if(f.loc==='KC'){if(KR.region(c.location)!=='KC')return false;}else if(f.loc==='SD'){if(KR.region(c.location)!=='SD')return false;}else if(f.loc==='none'){if(!KR.noLoc(c.location))return false;}
    if(f.type==='all'){if(!(r.seg==='prospect'||r.seg==='imem'||r.seg==='ipass'||(r.lastBuy&&(!r.lastVisit||r.lastVisit<d(30)))))return false;}
    else if(f.type==='buyer'){if(!(r.lastBuy&&(!r.lastVisit||r.lastVisit<d(30))))return false;}
    else if(r.seg!==f.type)return false;
    if(f.visit==='never'&&r.lastVisit)return false;
    if(/^\d+$/.test(f.visit)&&r.lastVisit&&r.lastVisit>=d(Number(f.visit)))return false;
    if(f.buy==='never'&&r.lastBuy)return false;if(f.buy==='lt90'&&!(r.lastBuy&&r.lastBuy>=d(90)))return false;
    if(f.buy==='90to365'&&!(r.lastBuy&&r.lastBuy<d(90)&&r.lastBuy>=d(365)))return false;if(f.buy==='gt365'&&!(r.lastBuy&&r.lastBuy<d(365)))return false;
    if(f.email&&!String(c.email||'').trim())return false;if(f.phone&&!String(c.phone||'').trim())return false;return true;});};
KR.outSet=function(k,v){state.krOut[k]=v;KR.drawOutreach(document.getElementById('dashBody'));};
KR.drawOutreach=function(el){var f=state.krOut;var rows=KR.outFilter();state.krOutRows=rows;
  var sel=function(k,opts){return '<select onchange="KR.outSet(\''+k+'\',this.value)">'+opts.map(function(o){return '<option value="'+o[0]+'" '+(String(f[k])===o[0]?'selected':'')+'>'+o[1]+'</option>';}).join('')+'</select>';};
  var chk=function(k,l){return '<label class="kr-chk"><input type="checkbox" '+(f[k]?'checked':'')+' onchange="KR.outSet(\''+k+'\',this.checked)"> '+l+'</label>';};
  var segName={prospect:'Prospect',imem:'Inactive member',ipass:'Inactive pass holder',buyer:'Past buyer',other:'—'};
  el.innerHTML='<div class="card"><div class="card-h">Prospects &amp; inactive — '+rows.length+' families<span style="float:right;display:flex;gap:6px"><button class="btn btn-sm" onclick="KR.outCsv()">Export CSV</button><button class="btn btn-sm" onclick="KR.outEmails()">Copy emails</button></span></div><div class="card-b">'+
   '<div class="kr-filters"><div class="field"><label>Location</label>'+sel('loc',[['header','Header switch ('+esc(KR.locLabel())+')'],['KC','Kansas City'],['SD','San Diego'],['none','No location set']])+'</div>'+
   '<div class="field"><label>Type</label>'+sel('type',[['all','All outreach'],['prospect','Prospects'],['imem','Inactive members'],['ipass','Inactive pass holders'],['buyer','Past buyers, no visit in 30 days']])+'</div>'+
   '<div class="field"><label>Last visit</label>'+sel('visit',[['any','Any'],['never','Never (in Refine OS)'],['30','30+ days ago'],['60','60+ days ago'],['90','90+ days ago']])+'</div>'+
   '<div class="field"><label>Last purchase</label>'+sel('buy',[['any','Any'],['never','Never'],['lt90','Last 90 days'],['90to365','90 days – 1 year'],['gt365','Over a year']])+'</div>'+
   '<div class="field kr-chks">'+chk('email','Has email')+chk('phone','Has phone')+'</div></div>'+
   '<div class="hint" style="margin:6px 0 10px">Outreach list only — nothing is sent from here. Visits count Refine OS check-ins (WellnessLiving visit history isn’t imported); purchases use Refine OS transactions and pass purchase dates (imported WL passes carry their import date).</div>'+
   '<div class="kr-table-wrap"><table class="kr-table"><thead><tr><th>Name</th><th>Type</th><th>Loc</th><th>Last visit</th><th>Last purchase</th><th>Contact</th><th></th></tr></thead><tbody>'+
   rows.slice(0,200).map(function(r){var c=r.c;return '<tr><td>'+esc(KR.nm(c))+'</td><td>'+esc(r.seg==='buyer'?'Past buyer':r.type)+'</td><td>'+(KR.noLoc(c.location)?'<span class="hint">none</span>':KR.region(c.location))+'</td><td>'+(r.lastVisit?fmtDate(r.lastVisit):'<span class="hint">never</span>')+'</td><td>'+(r.lastBuy?fmtDate(r.lastBuy):'<span class="hint">—</span>')+'</td><td class="kr-ell">'+esc(c.email||'')+(c.phone?'<br><span class="hint">'+esc(c.phone)+'</span>':'')+'</td><td><button class="btn btn-sm" onclick="KR.openClient(\''+c.id+'\')">Open</button></td></tr>';}).join('')+
   '</tbody></table></div>'+(rows.length>200?'<div class="hint" style="margin-top:6px">Showing the first 200 — Export CSV has all '+rows.length+'.</div>':'')+'</div></div>';};
KR.outCsv=function(){KR.download('outreach.csv',KR.csv(state.krOutRows||[],[[function(r){return r.c.first_name;},'First name'],[function(r){return r.c.last_name;},'Last name'],[function(r){return r.c.email;},'Email'],[function(r){return r.c.phone;},'Phone'],[function(r){return KR.noLoc(r.c.location)?'':KR.region(r.c.location);},'Location'],[function(r){return r.seg==='buyer'?'Past buyer':r.type;},'Type'],['lastVisit','Last visit'],['lastBuy','Last purchase']]));};
KR.outEmails=function(){var e=[...new Set((state.krOutRows||[]).map(function(r){return String(r.c.email||'').trim().toLowerCase();}).filter(Boolean))];KR.copy(e.join(', '),e.length+' emails');};
}
/* ===================== #20 #21 Schedule: one view, Classes / Privates / Availability toggles, coach filter, rich month ===================== */
if(KR.flags.schedule){
KR.orig.renderSchedule=renderSchedule;KR.orig.loadScheduleAppts=loadScheduleAppts;
state.krSched=state.krSched||{cls:true,pv:true,av:false,coach:''};
KR.coachNames=function(){var s=new Set();var rows=KR._coachRows||[];
  // coaches.location (migration coach_location_messages_2026_11_30) scopes the list to the header location; coaches with no location show everywhere.
  var known=new Set(rows.map(function(c){return String(c.name||'').trim().toLowerCase();}));
  rows.forEach(function(c){if(!c.location||staffLocMatchesMulti(c.location))s.add(c.name);});
  // names on the schedule that aren't in the coaches table yet: fall back to the class's own location
  (TCLASSES||[]).forEach(function(c){if(!staffLocMatches(c.location||''))return;String(c.coach||'').split(',').map(function(x){return x.trim();}).filter(Boolean).forEach(function(n){if(!known.has(n.toLowerCase()))s.add(n);});});
  if(state.krSched&&state.krSched.coach)s.add(state.krSched.coach);return [...s].filter(Boolean).sort();};
KR.loadAvail=function(){return KR.cached('avail',300000,async function(){if(!KR.live())return [];var r=await sb.from('coach_availability').select('*');var c=await sb.from('coaches').select('name,location');if(c&&c.error)c=await sb.from('coaches').select('name');KR._coachRows=((c&&c.data)||[]);KR._avail=(r.data||[]);return KR._avail;});};
KR.coachMatch=function(txt){var f=state.krSched.coach;if(!f)return true;return String(txt||'').split(',').map(function(s){return s.trim().toLowerCase();}).indexOf(f.toLowerCase())>=0;};
renderSchedule=function(){
  KR.orig.renderSchedule.apply(this,arguments);
  if(state.mod!=='schedule')return;
  // #21: separate, clearly named add buttons
  [].slice.call(app.querySelectorAll('.page-head .btn')).forEach(function(b){var t=b.textContent.trim();if(/Private Lesson$/.test(t))b.textContent='＋ Add private session';else if(/Add Class$/.test(t))b.textContent='＋ Add class';});
  var tb=app.querySelector('.toolbar');var f=state.krSched;
  if(tb&&!document.getElementById('krSchedBar')){
    var t=function(k,l,cls){return '<button class="kr-tog '+cls+(f[k]?' on':'')+'" aria-pressed="'+!!f[k]+'" onclick="KR.schedTog(\''+k+'\')">'+l+'</button>';};
    tb.insertAdjacentHTML('afterend','<div class="kr-schedbar" id="krSchedBar"><div class="kr-togs">'+t('cls','Classes','k-cls')+t('pv','Privates','k-pv')+t('av','Availability','k-av')+'</div>'+
      '<label class="kr-coach">Coach <select id="krCoach" onchange="KR.schedCoach(this.value)"><option value="">All coaches</option>'+KR.coachNames().map(function(n){return '<option '+(f.coach===n?'selected':'')+'>'+esc(n)+'</option>';}).join('')+'</select></label></div>');}
  var anchor=parseISO(state.schedAnchor);
  KR.loadAvail().then(function(){var s=document.getElementById('krCoach');if(s){s.innerHTML='<option value="">All coaches</option>'+KR.coachNames().map(function(n){return '<option '+(f.coach===n?'selected':'')+'>'+esc(n)+'</option>';}).join('');}
    if(state.schedView==='month')KR.fillMonth(anchor);else KR.applyDayFilters();}).catch(function(){if(state.schedView==='month')KR.fillMonth(anchor);});
};
window.renderSchedule=renderSchedule;
KR.schedTog=function(k){state.krSched[k]=!state.krSched[k];renderSchedule();};
KR.schedCoach=function(v){state.krSched.coach=v;renderSchedule();};
// month: details filled by KR.fillMonth (the old loadMonthAppts asked for a non-existent appointments.loc column, so 1:1 pills never showed)
loadMonthAppts=function(){};window.loadMonthAppts=loadMonthAppts;
loadScheduleAppts=async function(isos){await KR.orig.loadScheduleAppts.apply(this,arguments);KR.applyDayFilters();};window.loadScheduleAppts=loadScheduleAppts;
KR.applyDayFilters=function(){var f=state.krSched;
  [].slice.call(document.querySelectorAll('.daybody .evt')).forEach(function(e){var pv=e.classList.contains('appointment');var co=(e.querySelector('.co')||{}).textContent||'';
    var coach=pv?co.split('•').slice(-1)[0]:co;var show=(pv?f.pv:f.cls)&&KR.coachMatch(coach);if(e.classList.contains('kr-av'))show=f.av&&KR.coachMatch(e.dataset.coach);e.style.display=show?'':'none';});
  if(f.av){[].slice.call(document.querySelectorAll('.daybody[id^="day_"]')).forEach(function(d){if(d.querySelector('.kr-av'))return;var iso=d.id.slice(4);var dow=parseISO(iso).getDay();
    var seenAv={};(KR._avail||[]).filter(function(a){if(!(Number(a.day_of_week)===dow&&(!a.start_date||iso>=a.start_date)&&(!a.end_date||iso<=a.end_date)&&staffLocMatches(a.location||'')&&KR.coachMatch(a.coach)))return false;var k=a.coach+'|'+hmNorm(a.start_time)+'|'+hmNorm(a.end_time)+'|'+(a.location||'');if(seenAv[k])return false;seenAv[k]=1;return true;}).forEach(function(a){
      var st=hmNorm(a.start_time);var slot=Number(a.slot_min)||60;var en=mh(hm(st)+slot);
      d.insertAdjacentHTML('beforeend','<div class="evt kr-av" data-coach="'+esc(a.coach)+'" style="cursor:pointer" onclick="staffBookPrivate({date:\''+iso+'\',coach:\''+jsa(a.coach)+'\',start:\''+jsa(st)+'\',end:\''+jsa(en)+'\',loc:\''+jsa(a.location||'')+'\',type:\''+(a.lesson_type==='private_gk'?'private_gk':'private')+'\'})"><div class="t">'+t12(a.start_time)+'–'+t12(a.end_time)+'</div><div class="nm">Available</div><div class="co">'+esc(a.coach)+(a.location?' • '+esc(locShort(a.location)):'')+'</div><span class="cap">'+(a.lesson_type==='private_gk'?'GK':'1:1')+'</span></div>');});});}
};
KR.monthData=async function(anchor){var y=anchor.getFullYear(),m=anchor.getMonth();var from=toISO(new Date(y,m,1)),to=toISO(new Date(y,m+1,0));
  if(!KR.live())return {bk:{},ov:{},appts:[]};
  var r=await Promise.all([sb.from('bookings').select('class_id,class_date,status').gte('class_date',from).lte('class_date',to).limit(10000),
    sb.from('appointments').select('id,date,start_time,end_time,coach,client_name,status,location,lesson_type').gte('date',from).lte('date',to).limit(5000),
    sb.from('class_session_overrides').select('class_id,class_date,capacity,cancelled,ext_booked').gte('class_date',from).lte('class_date',to)]);
  var bk={};((r[0]&&r[0].data)||[]).forEach(function(b){if(KR.isCancel(b.status))return;var k=b.class_id+'|'+b.class_date;bk[k]=(bk[k]||0)+1;});
  var ov={};((r[2]&&r[2].data)||[]).forEach(function(o){ov[o.class_id+'|'+o.class_date]=o;});
  return {bk:bk,ov:ov,appts:((r[1]&&r[1].data)||[]).filter(function(a){return !/cancel/i.test(a.status||'')&&staffLocMatches(a.location||'');})};};
KR.fillMonth=async function(anchor){var f=state.krSched;var D;try{D=await KR.monthData(anchor);}catch(e){D={bk:{},ov:{},appts:[]};}
  if(state.mod!=='schedule'||state.schedView!=='month')return;
  var y=anchor.getFullYear(),m=anchor.getMonth(),n=new Date(y,m+1,0).getDate();var agenda=[];
  for(var d=1;d<=n;d++){var iso=toISO(new Date(y,m,d));var dow=new Date(y,m,d).getDay();var items=[];
    if(f.cls)staffEventsForDate(iso).filter(function(e){return e.type==='class'&&KR.coachMatch(e.coach);}).forEach(function(e){var k=e.id+'|'+iso;var o=D.ov[k]||{};
      var booked=(D.bk[k]||0)+(SCHED_TABLE?0:bookedList(e.id,iso).length)+Number(o.ext_booked||0);var cap=o.capacity||e.cap;
      items.push({t:e.start,kind:'cls',txt:e.name,coach:e.coach,meta:o.cancelled?'cancelled':booked+'/'+cap,full:booked>=cap,off:!!o.cancelled,id:e.id});});
    if(f.pv)D.appts.filter(function(a){return a.date===iso&&KR.coachMatch(a.coach);}).forEach(function(a){items.push({t:a.start_time,kind:'pv',txt:(a.lesson_type==='private_gk'?'GK':'Private')+' — '+(a.client_name||''),coach:a.coach,meta:KR.isAtt(a.status)?'✓':'1:1',appt:a.id});});
    if(f.av){var seenAv={};(KR._avail||[]).filter(function(a){if(!(Number(a.day_of_week)===dow&&(!a.start_date||iso>=a.start_date)&&(!a.end_date||iso<=a.end_date)&&staffLocMatches(a.location||'')&&KR.coachMatch(a.coach)))return false;var k=a.coach+'|'+hmNorm(a.start_time)+'|'+hmNorm(a.end_time)+'|'+(a.location||'');if(seenAv[k])return false;seenAv[k]=1;return true;}).forEach(function(a){items.push({t:a.start_time,kind:'av',txt:'Available '+t12(a.start_time)+'–'+t12(a.end_time),coach:a.coach,meta:''});});}
    items.sort(function(a,b){return String(hmNorm(a.t)).localeCompare(String(hmNorm(b.t)));});
    var el=document.getElementById('m_'+iso);
    if(el){el.innerHTML=items.slice(0,4).map(function(i){return '<div class="kr-mi k-'+i.kind+(i.full?' full':'')+(i.off?' off':'')+'" title="'+esc(t12(i.t)+' '+i.txt+(i.coach?' • '+i.coach:'')+(i.meta?' • '+i.meta:''))+'"><b>'+t12(i.t)+'</b> '+esc(i.txt)+(i.coach?' <span class="kr-mc">'+esc(String(i.coach).split(',')[0].split(' ')[0])+'</span>':'')+(i.meta?' <span class="kr-mm">'+esc(i.meta)+'</span>':'')+'</div>';}).join('')+(items.length>4?'<div class="kr-more">+'+(items.length-4)+' more</div>':'');
      var cell=el.closest('.mcell');if(cell)cell.removeAttribute('title');}
    if(items.length)agenda.push({iso:iso,items:items});}
  // phones: an agenda list under the grid (cells are too small for details)
  var grid=app.querySelector('.monthgrid');if(grid&&!document.getElementById('krAgenda')){grid.insertAdjacentHTML('afterend','<div id="krAgenda" class="kr-agenda">'+(agenda.length?agenda.map(function(a){return '<div class="kr-ag-day"><div class="kr-ag-h" onclick="state.schedView=\'day\';state.schedAnchor=\''+a.iso+'\';renderSchedule()">'+parseISO(a.iso).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})+'</div>'+a.items.map(function(i){return '<div class="kr-mi k-'+i.kind+(i.off?' off':'')+'"><b>'+t12(i.t)+'</b> '+esc(i.txt)+(i.coach?' • '+esc(i.coach):'')+(i.meta?' <span class="kr-mm">'+esc(i.meta)+'</span>':'')+'</div>';}).join('')+'</div>';}).join(''):'<div class="hint">Nothing scheduled this month for these filters.</div>')+'</div>');}
};
}
/* ===================== #22 Check-in (+ #30 waiver flag) ===================== */
/* Credit model (read-only from rb_book_core / cancel_booking, confirmed by Christian): the credit is taken AT BOOKING.
   Check-in / no-show / undo only change bookings.status — never credits. Late cancel keeps the credit (status
   'late_cancel', no refund). Walk-in = book_session (deducts 1 credit, staff path, like any booking) then Attended.
   'Attended' is what client badges/achievements read (cliveIsAtt: attended | checked in). */
if(KR.flags.checkin){
KR.orig.renderKiosk=renderKiosk;
KR.waiverCfg=function(){return KR.cached('ro_settings',60000,async function(){var d={require_waiver:false,waiver_version:'2026-11-v3',db:false};if(!KR.live())return d;
  try{var r=await sb.from('ro_settings').select('*').eq('id',1).maybeSingle();if(r.error)return d;return Object.assign(d,r.data||{},{db:true});}catch(e){return d;}});};
KR.waiverMap=async function(people,ver){var ids=[...new Set(people.flatMap(function(c){return [c.id,c.parent_id];}).filter(Boolean).map(String))];var out={};if(!ids.length||!KR.live())return out;
  var r=await sb.from('client_forms').select('client_id,form_type,status,form_version').in('client_id',ids);var ok=new Set();
  ((r&&r.data)||[]).forEach(function(f){if(/waiver|release/i.test(f.form_type||'')&&/signed|completed/i.test(f.status||'Signed')&&(!ver||f.form_version===ver))ok.add(String(f.client_id));});
  people.forEach(function(c){out[String(c.id)]=ok.has(String(c.id))||(c.parent_id&&ok.has(String(c.parent_id)));});return out;};
renderKiosk=async function(){
  if(state.kioskEv)return KR.orig.renderKiosk.apply(this,arguments);   // tablet "tap your name" mode (today) is unchanged
  var _g=RENDER_GEN;var date=state.krCiDate||KR.today();var q=state.krCiQ||'';
  app.innerHTML='<div class="page-head"><div><h1>Check-in</h1><div class="hint">'+parseISO(date).toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric'})+staffLocHint()+'</div></div>'+
    '<div class="kr-ci-head"><button class="btn btn-sm" onclick="KR.ciDay(-1)">‹</button><input type="date" id="krCiDate" value="'+date+'" onchange="KR.ciSetDate(this.value)"><button class="btn btn-sm" onclick="KR.ciDay(1)">›</button>'+(date!==KR.today()?'<button class="btn btn-sm" onclick="KR.ciSetDate(\''+KR.today()+'\')">Today</button>':'')+'</div></div>'+KR.errBox()+
    '<div class="card" style="margin-bottom:12px"><div class="card-b"><input type="search" id="krCiQ" class="kr-search" placeholder="Search a name on this day’s rosters…" value="'+esc(q)+'" oninput="KR.ciSearch(this.value)" autocomplete="off"><div class="hint" id="krWaiverNote" style="margin-top:6px"></div></div></div>'+
    '<div id="krCiBody"><div class="hint">Loading rosters…</div></div>';
  var cfg=await KR.waiverCfg();if(renderStale(_g))return;
  var wn=document.getElementById('krWaiverNote');if(wn)wn.innerHTML='Waiver enforcement: <b>'+(cfg.require_waiver?'ON':'OFF')+'</b> (version '+esc(cfg.waiver_version)+(cfg.require_waiver?'':', pending attorney review')+(cfg.db?'':'; flag table not installed yet — migration kr03')+'). Credits are taken at booking; check-in never deducts.';
  try{await KR.ciLoad(date);}catch(e){KR.err('Couldn’t load rosters',e);}
  if(renderStale(_g)||state.mod!=='kiosk')return;KR.ciDraw();
};
window.renderKiosk=renderKiosk;
KR.ciSetDate=function(v){if(!v)return;state.krCiDate=v;state.kioskEv=null;renderKiosk();};
KR.ciDay=function(n){KR.ciSetDate(toISO(addDays(parseISO(state.krCiDate||KR.today()),n)));};
KR.ciSearch=function(v){state.krCiQ=v;clearTimeout(KR._ciT);KR._ciT=setTimeout(KR.ciDraw,150);};
KR.ciLoad=async function(date){var evs=staffEventsForDate(date).filter(function(e){return e.type==='class';});var bks=[],aps=[],people=[];
  if(KR.live()){var r=await Promise.all([sb.from('bookings').select('*').eq('class_date',date),sb.from('appointments').select('*').eq('date',date)]);
    if(r[0].error)throw r[0].error;bks=r[0].data||[];aps=((r[1]&&r[1].data)||[]).filter(function(a){return !/^cancel/i.test(a.status||'')&&staffLocMatches(a.location||'');});
    var ids=[...new Set(bks.map(function(b){return b.client_id;}).concat(aps.map(function(a){return a.client_id;})).filter(Boolean))];
    if(ids.length){var c=await sb.from('clients').select('id,parent_id,location,first_name,last_name').in('id',ids);people=(c&&c.data)||[];}}
  else{evs.forEach(function(e){bookedList(e.id,date).forEach(function(cid){var c=byId(cid)||{};bks.push({id:'demo-'+e.id+'-'+cid,class_id:e.id,class_date:date,client_id:cid,client_name:nameOf(c),status:((SCHED.att&&SCHED.att[bkey(e.id,date)])||{})[cid]||'Booked'});});});}
  var cfg=await KR.waiverCfg();var wm={};try{wm=await KR.waiverMap(people,cfg.require_waiver?cfg.waiver_version:null);}catch(e){}
  KR._ci={date:date,evs:evs,bks:bks,aps:aps,wm:wm,cfg:cfg};};
KR.stPill=function(s){if(KR.isAtt(s))return '<span class="pill member">Checked in ✓</span>';if(KR.isNoShow(s))return '<span class="pill inactive">No-show</span>';if(/late/i.test(s||''))return '<span class="pill prospect">Late cancel</span>';if(KR.isCancel(s))return '<span class="pill inactive">Cancelled</span>';return '<span class="pill">Booked</span>';};
function Cdate(){return (KR._ci&&KR._ci.date)||KR.today();}
KR.ciRow=function(kind,r,loc){var s=r.status||'Booked';var booked=!KR.isAtt(s)&&!KR.isNoShow(s)&&!KR.isCancel(s);var w=KR._ci.wm[String(r.client_id)];var cfg=KR._ci.cfg;
  var wb=cfg.require_waiver?(w?'<span class="fd-badge fd-ok">✓ Waiver '+esc(cfg.waiver_version)+'</span>':'<span class="fd-badge fd-bad">Waiver needed</span>'):'';
  var A=function(act,l,p){return '<button class="btn btn-sm'+(p?' btn-primary':'')+'" onclick="KR.ciAct(\''+kind+'\',\''+r.id+'\',\''+act+'\')">'+l+'</button>';};
  return '<div class="kr-ci-row" data-name="'+esc(String(r.client_name||'').toLowerCase())+'"><div class="kr-ci-nm">'+esc(r.client_name||'')+' '+wb+'</div><div class="kr-ci-st">'+KR.stPill(s)+'</div><div class="kr-acts">'+
    (booked?A('in','Check in',1)+A('noshow','No-show')+A('late','Late cancel')+(String(Cdate())<=KR.today()?'<button class="btn btn-sm" style="min-height:36px;background:#fff7e6;border-color:#f0c36a;color:#8a5a00" onclick="staffEarlyCancel(\''+(kind==='a'?'private':'class')+'\',\''+r.id+'\')">Early Cancel</button>':''):A('undo','Undo'))+'</div></div>';};
KR.CdateSafe=function(){return (KR._ci&&KR._ci.date)||KR.today();};
KR.ciDraw=function(){var C=KR._ci;var el=document.getElementById('krCiBody');if(!C||!el)return;var q=String(state.krCiQ||'').trim().toLowerCase();
  var match=function(r){return !q||String(r.client_name||'').toLowerCase().indexOf(q)>=0;};var isToday=C.date===KR.today();var html='';
  C.evs.forEach(function(e){var ros=C.bks.filter(function(b){return String(b.class_id)===String(e.id)&&!/^cancel/i.test(b.status||'');});var shown=ros.filter(match);if(q&&!shown.length)return;
    var ci=ros.filter(function(b){return KR.isAtt(b.status);}).length;
    html+='<div class="card kr-ci-card"><div class="card-h">'+t12(e.start)+'–'+t12(e.end)+' · '+esc(e.name)+' <span class="hint">'+esc(e.coach||'')+' • '+esc(locShort(e.loc))+' • '+ci+'/'+ros.length+' checked in • cap '+e.cap+'</span><span style="float:right;display:flex;gap:6px">'+(isToday?'<button class="btn btn-sm" onclick="state.kioskEv=\''+e.id+'\';KR.orig.renderKiosk()">Kiosk mode</button>':'')+'<button class="btn btn-sm btn-primary" onclick="KR.walkIn(\''+e.id+'\')">＋ Walk-in</button></span></div><div class="card-b">'+
      (shown.length?shown.map(function(b){return KR.ciRow('b',b,e.loc);}).join(''):'<div class="hint">No one booked yet.</div>')+'</div></div>';});
  var ap=C.aps.filter(match);if(ap.length)html+='<div class="card kr-ci-card"><div class="card-h">Private lessons</div><div class="card-b">'+ap.map(function(a){return '<div class="hint" style="margin-top:4px">'+t12(a.start_time)+' • '+esc(a.coach||'')+' • '+(a.lesson_type==='private_gk'?'GK':'Private')+'</div>'+KR.ciRow('a',a,a.location);}).join('')+'</div></div>';
  el.innerHTML=html||'<div class="empty">'+(q?'No one matching “'+esc(q)+'” on this day.':'No classes or private lessons on this day'+staffLocHint()+'.')+'</div>';};
KR.ciAct=async function(kind,id,act){var C=KR._ci;var row=(kind==='b'?C.bks:C.aps).find(function(x){return String(x.id)===String(id);});if(!row)return;var nm=row.client_name||'Client';
  if(act==='in'&&C.cfg.require_waiver&&!C.wm[String(row.client_id)])return alert(nm+' has no signed waiver (version '+C.cfg.waiver_version+') on file. Waiver enforcement is ON, so check-in is blocked until they sign it in the client portal → Forms.');
  var patch;var now=new Date().toISOString();var who=AUTH_EMAIL||null;
  if(act==='in')patch={status:'Attended',checked_in_at:now,checked_in_by:who};
  else if(act==='noshow'){if(!confirm('Mark '+nm+' as a no-show? The credit stays used (it was taken at booking).'+(typeof fdFeeNote==='function'?fdFeeNote('no_show',row.location||''):'')))return;patch={status:'No-show',checked_in_at:null,checked_in_by:who};}
  else if(act==='late'){if(!confirm('Mark '+nm+' as a late cancel? Their spot opens up and the credit is NOT returned.'))return;patch=kind==='b'?{status:'late_cancel',checked_in_at:null,checked_in_by:who}:{status:'Cancelled',checked_in_at:null,checked_in_by:who};}
  else if(act==='undo'){if(KR.isCancel(row.status)&&kind==='a')return alert('A cancelled private lesson can’t be undone here — rebook it from the Schedule.');patch={status:'Booked',checked_in_at:null,checked_in_by:who};}
  if(String(id).startsWith('demo-')){var k=bkey(row.class_id,C.date);SCHED.att[k]=SCHED.att[k]||{};SCHED.att[k][row.client_id]=patch.status;saveSched();row.status=patch.status;KR.ciDraw();return;}
  var r=await sb.from(kind==='b'?'bookings':'appointments').update(patch).eq('id',id).select('id,status');
  if(r.error)return KR.err('Couldn’t update '+nm,r.error);
  if(!(r.data||[]).length)return KR.err('Couldn’t update '+nm,{message:'No row was changed (it may have been cancelled or you may not have permission). Refresh and try again.'});
  if(act==='late'&&kind==='a'&&row.client_id){try{await sb.from('client_notes').insert({client_id:row.client_id,body:'Late cancel — private lesson '+C.date+' '+(row.start_time||'')+' with '+(row.coach||'')+'. Credit kept.',category:'Attendance',author:who||'staff'});}catch(e){}}
  row.status=patch.status;KR.toast(act==='in'?'Checked in':act==='undo'?'Undone':'Updated',nm);KR.ciDraw();};
// Walk-in: book (deducts one credit through the normal booking rules, staff path) and check in.
KR.walkIn=function(evId){var e=KR._ci.evs.find(function(x){return x.id===evId;});if(!e)return;
  KR.modal('Walk-in — '+esc(e.name),'<div class="hint" style="margin-bottom:8px">'+t12(e.start)+' • '+parseISO(KR._ci.date).toLocaleDateString('en-US',{month:'short',day:'numeric'})+'. Booking a walk-in uses one of their credits now (same as any booking), then checks them in. No credit? Sell them a pack first (owners: POS → Sell).</div><input type="search" class="kr-search" id="krWiQ" placeholder="Search client name, email or phone…" oninput="KR.wiSearch(this.value,\''+evId+'\')" autocomplete="off"><div id="krWiRes" style="margin-top:8px"></div><div id="krWiErr" class="kr-err" role="alert" style="display:none"></div>','<button class="btn" onclick="closeModal()">Close</button>',480);
  setTimeout(function(){var i=document.getElementById('krWiQ');if(i)i.focus();},30);};
KR.wiSearch=function(v,evId){clearTimeout(KR._wiT);KR._wiT=setTimeout(async function(){var box=document.getElementById('krWiRes');if(!box)return;var s=String(v||'').replace(/[,%()*]/g,' ').trim();if(s.length<2){box.innerHTML='';return;}
  var rows=[];if(KR.live()){var parts=s.split(/\s+/);var b=sb.from('clients').select('id,first_name,last_name,email,phone,location');
    b=parts.length>1?b.ilike('first_name','%'+parts[0]+'%').ilike('last_name','%'+parts.slice(1).join(' ')+'%'):b.or('first_name.ilike.%'+s+'%,last_name.ilike.%'+s+'%,email.ilike.%'+s+'%,phone.ilike.%'+s+'%');
    var r=await b.limit(20);if(r.error){box.innerHTML='<div class="kr-err" style="display:block">'+esc(r.error.message)+'</div>';return;}rows=r.data||[];}
  box.innerHTML=rows.length?rows.map(function(c){return '<div class="att"><div style="flex:1"><b>'+esc(KR.nm(c))+'</b><div class="hint">'+esc(c.email||'')+' • '+esc(locShort(c.location)||'no location')+'</div></div><button class="btn btn-sm btn-primary" onclick="KR.wiBook(\''+evId+'\',\''+c.id+'\',\''+jsa(KR.nm(c))+'\')">Book + check in</button></div>';}).join(''):'<div class="hint">No matches.</div>';},250);};
KR.wiBook=async function(evId,cid,nm){var errEl=document.getElementById('krWiErr');var show=function(m){if(errEl){errEl.textContent=m;errEl.style.display='block';}};
  var C=KR._ci;if(C.cfg.require_waiver){var wm=await KR.waiverMap([{id:cid}],C.cfg.waiver_version);if(!wm[String(cid)])return show(nm+' has no signed waiver ('+C.cfg.waiver_version+'). Waiver enforcement is ON.');}
  var r=await sb.rpc('book_session',{p_class_id:evId,p_class_date:C.date,p_player:cid});
  if(r.error)return show('Booking failed: '+r.error.message);var d=r.data||{};
  if(!d.ok){var m=d.message||d.code||'Booking failed.';if(d.code==='already_booked')m+=' Use Check in on the roster instead.';if(d.code==='no_credit')m='No credits left for this class. Sell a pack first (POS → Sell, owners), then book.';return show(m);}
  var u=await sb.from('bookings').update({status:'Attended',checked_in_at:new Date().toISOString(),checked_in_by:AUTH_EMAIL||null}).eq('id',d.booking_id).select('id');
  if(u.error||!(u.data||[]).length)return show('Booked (1 credit used, '+(d.credits_left!=null?d.credits_left+' left':'')+') but check-in failed: '+((u.error&&u.error.message)||'no row changed')+'. Use Check in on the roster.');
  closeModal();KR.toast('Walk-in booked + checked in',nm+(d.credits_left!=null?' • '+d.credits_left+' credits left':''));await KR.ciLoad(C.date);KR.ciDraw();};
// Front-desk search (Clients page / kiosk) — surface silent kiosk failures
if(typeof kioskCheckin==='function'){KR.orig.kioskCheckin=kioskCheckin;kioskCheckin=async function(bid,evid){
  if(cloudOn&&sb&&!String(bid).startsWith('demo-')){var r=await sb.from('bookings').update({status:'Attended',checked_in_at:new Date().toISOString(),checked_in_by:AUTH_EMAIL||null}).eq('id',bid).select('id');
    if(r.error||!(r.data||[]).length){alert('Check-in didn’t save: '+((r.error&&r.error.message)||'no row changed')+'. Please tell the front desk.');return;}}
  else if(!cloudOn)return KR.orig.kioskCheckin(bid,evid);renderKiosk();};window.kioskCheckin=kioskCheckin;}
}
/* ===================== #23 #24 #29 POS: Register | Sell (owners) | Sales history ===================== */
/* #23 (Christian): "remove all products in sd store - leave packages and memberships". ONE guard for every staff surface. */
var KR_SD_HIDE_PHYSICAL_PRODUCTS=true;
KR.hidePhysical=function(loc){if(!KR_SD_HIDE_PHYSICAL_PRODUCTS)return false;if(loc!=null)return KR.region(loc)==='SD';return staffLocKey()==='sd';};
if(KR.flags.pos){
KR.orig.renderPOS=renderPOS;KR.orig.renderStore=renderStore;KR.orig.sellModal=sellModal;
renderPOS=function(){var tab=state.krPos||'register';
  if(tab==='register'){KR.orig.renderPOS.apply(this,arguments);if(state.mod!=='pos')return;KR.posChrome();
    if(KR.hidePhysical()){var hs=[].slice.call(app.querySelectorAll('.storehead'));hs.forEach(function(h){if(/^Products$/.test((h.querySelector('h2')||{}).textContent||'')){var g=h.nextElementSibling;if(g&&g.classList.contains('pos-items'))g.remove();h.insertAdjacentHTML('afterend','<div class="hint kr-sdnote">Physical products are hidden for San Diego (packages and memberships only).</div>');h.remove();}});}
    return;}
  app.innerHTML='<div class="page-head"><div><h1>Point of Sale</h1><div class="hint">'+(tab==='sell'?'Record a non-card sale (owners)':(tab==='offers'?'Packages sent to clients to pay online':'What sells, what doesn’t'))+staffLocHint()+'</div></div></div>';KR.posChrome();
  var body=document.createElement('div');body.id='krPosBody';app.appendChild(body);
  if(tab==='sell')return KR.renderSell(body);if(tab==='offers')return KR.renderOffers(body);if(tab==='history')return KR.renderSales(body);};
window.renderPOS=renderPOS;
KR.posTab=function(t){state.krPos=t;renderPOS();};
KR.posChrome=function(){var h=app.querySelector('.page-head');if(!h||document.getElementById('krPosTabs'))return;h.insertAdjacentHTML('afterend',KR.tabs('krPosTabs',state.krPos||'register',[['register','Register'],['sell','Sell'],['history','Sales history'],['offers','Offers']],'KR.posTab')+KR.errBox());};
// Store: owners get Sell (routes to POS → Sell with the item picked); everyone else sees a view-only Store.
renderStore=function(){KR.orig.renderStore.apply(this,arguments);if(state.mod!=='store')return;
  KR.isOwner().then(function(own){if(state.mod!=='store')return;[].slice.call(app.querySelectorAll('.pkg .btn-primary')).forEach(function(b){if(!/^Sell$/.test(b.textContent.trim()))return;if(!own){b.remove();}});
    var h=app.querySelector('.page-head .hint');if(h&&!own)h.insertAdjacentHTML('beforeend',' • <b>view only</b> (only owners can sell)');});};
window.renderStore=renderStore;
sellModal=function(pkgId,presetId){KR.isOwner().then(function(own){if(!own)return alert('Only owners (Christian, Kyle, Kaden) can sell. Ask an owner.');
  state.krSell={items:[],client:null,method:'cash',discount:0,override:'',note:'',receipt:'email',reason:''};var p=storeFind(pkgId)||storePkg(pkgId);if(p)state.krSell.items.push({kind:'product',id:p.id,name:p.name,price:p.price,qty:1,cat:p.cat,loc:p.loc,recurring:p.recurring});
  if(presetId){state.krSellPreset=presetId;}state.mod='pos';state.krPos='sell';goStaff();});};
window.sellModal=sellModal;
/* ---- #29 Sell (owners only; no card charging) ---- */
KR.SELL_METHODS=[['cash','Cash'],['check','Check'],['comp','Comp / no charge'],['other','Other (not card)']];
KR.NO_RECEIPT_REASONS=[['makeup','Makeup for a missed session'],['staff_error','Staff error'],['weather','Inclement weather']];
KR.renderSell=async function(el){var own=await KR.isOwner();
  if(!own){el.innerHTML='<div class="card"><div class="card-b"><div class="empty">Only owners (Christian, Kyle, Kaden) can sell. The Store is view-only for staff.</div></div></div>';return;}
  var S=state.krSell=state.krSell||{items:[],client:null,method:'cash',discount:0,override:'',note:'',receipt:'email',reason:''};
  if(state.krSellPreset&&!S.client){try{var r=await sb.from('clients').select('id,first_name,last_name,email,phone,location').eq('id',state.krSellPreset).maybeSingle();if(r.data)S.client=r.data;}catch(e){}state.krSellPreset=null;}
  if(!KR._chan)KR._chan=await KR.channels();KR.drawSell(el);};
KR.channels=async function(){var o={email:{},sms:{}};try{o.email=await (await fetch('/.netlify/functions/send-email',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({probe:true})})).json();}catch(e){}
  try{o.sms=await (await fetch('/.netlify/functions/send-sms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({probe:true})})).json();}catch(e){}return o;};
KR.sellTotals=function(){var S=state.krSell;var sub=S.items.reduce(function(s,i){return s+Number(i.price||0)*Number(i.qty||1);},0);var k=S.dkind||'none';
  var cd=(k==='code'&&S.codeRes&&S.codeRes.ok)?S.codeRes.discount:0;var pct=(typeof SUR!=='undefined'&&SUR.enabled)?SUR.pct:0;
  var b=KR.disc.calc(sub,k,S.discount,{codeDiscount:cd,override:S.override,method:S.method});
  var est=KR.disc.calc(sub,k,S.discount,{codeDiscount:cd,override:S.override,method:'card',feePct:pct});   /* hint only: what a credit card would add */
  return {sub:b.subtotal,disc:b.discount,tot:b.total,b:b,est:est,pct:pct};};
KR.drawSell=function(el){el=el||document.getElementById('krPosBody');if(!el)return;var S=state.krSell;if(typeof SUR!=='undefined'&&!SUR.loaded&&typeof surLoad==='function'&&!KR._surTried){KR._surTried=1;surLoad().then(function(){if(state.mod==='pos'&&state.krPos==='sell')KR.drawSell();}).catch(function(){});}var c=S.client;var T=KR.sellTotals();var ch=KR._chan||{email:{},sms:{}};
  var sdC=c?KR.hidePhysical(c.location):KR.hidePhysical();
  var pk=STOREITEMS().filter(function(p){return staffLocRegionOK(p.loc)&&(!c||KR.region(c.location)===p.loc||!c.location);});
  var rt=sdC?[]:RETAILLIST().filter(function(p){return staffLocMatchesMulti(p.loc);});
  var emailOK=!!(c&&c.email),smsOK=!!(c&&c.phone)&&!!(ch.sms&&ch.sms.configured);
  var testNote=(!ch.email||!ch.email.live)?'<div class="kr-test">🧪 <b>Test mode</b> — client email/text is paused (EMAILS_LIVE not set). Receipts go to the test inbox'+(ch.email&&ch.email.testTo?' ('+esc(ch.email.testTo)+')':'')+(ch.sms&&ch.sms.testTo?' / test phone':'')+', not the client. Christian decides when to turn client mail on.</div>':'';
  var rOpt=function(v,l,ok,why){return '<label class="kr-radio'+(ok?'':' dis')+'"><input type="radio" name="krRc" value="'+v+'" '+(S.receipt===v?'checked':'')+(ok?'':' disabled')+' onchange="KR.sellSet(\'receipt\',this.value)"> '+l+(why?' <span class="hint">('+why+')</span>':'')+'</label>';};
  el.innerHTML='<div class="kr-banner">💵 No card is charged here. This records a cash / check / comp sale, issues the credits, and logs it to Sales history.</div>'+testNote+
  '<div class="pos-grid"><div>'+
   '<div class="card" style="margin-bottom:12px"><div class="card-h">Client</div><div class="card-b">'+(c?'<div class="att"><div style="flex:1"><b>'+esc(KR.nm(c))+'</b> <span class="locbadge">'+KR.region(c.location)+'</span><div class="hint">'+esc(c.email||'no email')+(c.phone?' • '+esc(c.phone):'')+'</div></div><button class="btn btn-sm" onclick="KR.sellSet(\'client\',null)">Change</button></div>':
     '<input type="search" class="kr-search" placeholder="Search client name, email or phone…" oninput="KR.sellFind(this.value)" autocomplete="off"><div id="krSellRes"></div><div class="hint" style="margin-top:6px">Packages need a client (credits go on their family account).</div>')+'</div></div>'+
   '<div class="storehead" style="margin-top:0"><h2>Packages &amp; Memberships</h2></div><div class="pos-items">'+pk.map(function(p){return '<button class="pos-item'+(p.recurring?' kr-dis':'')+'" '+(p.recurring?'title="Memberships need a card on file — sell them in the client portal checkout"':'')+' onclick="KR.sellAdd(\'product\',\''+p.id+'\')"><div class="pc">'+esc(p.cat||'')+'</div><div class="pn">'+esc(p.name)+' <span class="hint">('+esc(p.loc)+')</span></div><div class="pp">'+(p.price?money(p.price):'Free')+(p.recurring?'/mo':'')+'</div></button>';}).join('')+'</div>'+
   (sdC?'<div class="hint kr-sdnote">Physical products are hidden for San Diego.</div>':'<div class="storehead"><h2>Products</h2></div><div class="pos-items">'+rt.map(function(p){return '<button class="pos-item" onclick="KR.sellAdd(\'retail\',\''+p.id+'\')"><div class="pc">Product</div><div class="pn">'+esc(p.name)+'</div><div class="pp">'+money(p.price)+'</div></button>';}).join('')+'</div>')+
   '<div style="margin-top:10px"><button class="btn btn-sm" onclick="KR.sellCustom()">＋ Custom item / amount</button></div>'+
  '</div><div class="cart kr-sellcart"><div class="card-h">Sale</div><div class="cart-b">'+
   (S.items.length?S.items.map(function(i,ix){return '<div class="cart-row"><span class="ci">'+esc(i.name)+(i.qty>1?' ×'+i.qty:'')+'</span><span>'+money(i.price*i.qty)+'</span><span class="cx" onclick="KR.sellRm('+ix+')">×</span></div>';}).join(''):'<div class="hint">Tap items to add.</div>')+
   '<div class="field" style="margin-top:10px"><label>Payment</label><select onchange="KR.sellSet(\'method\',this.value)">'+KR.SELL_METHODS.map(function(m){return '<option value="'+m[0]+'" '+(S.method===m[0]?'selected':'')+'>'+m[1]+'</option>';}).join('')+'</select></div>'+
   '<div style="margin-top:8px">'+KR.discHtml(S,T)+'</div><div class="field" style="margin-top:8px"><label>Custom total ($) <span class="hint">(replaces the discount)</span></label><input type="number" min="0" step="0.01" placeholder="optional" value="'+esc(S.override)+'" onchange="KR.sellSet(\'override\',this.value)"></div>'+
   '<div class="field" style="margin-top:8px"><label>Note</label><input type="text" maxlength="300" value="'+esc(S.note)+'" onchange="KR.sellSet(\'note\',this.value)" placeholder="e.g. paid cash at the field"></div>'+
   '<div class="field" style="margin-top:10px"><label>Receipt / confirmation to the client</label>'+rOpt('email','Email receipt',emailOK,c&&!c.email?'no email on file':'')+rOpt('text','Text receipt',smsOK,!(ch.sms&&ch.sms.configured)?'needs SMS setup':(c&&!c.phone?'no phone on file':''))+rOpt('none','No receipt',true)+'</div>'+
   (S.receipt==='none'?'<div class="field" style="margin-top:6px"><label>Reason for no receipt *</label><select onchange="KR.sellSet(\'reason\',this.value)"><option value="">Choose…</option>'+KR.NO_RECEIPT_REASONS.map(function(r){return '<option value="'+r[0]+'" '+(S.reason===r[0]?'selected':'')+'>'+r[1]+'</option>';}).join('')+'</select></div>':'')+
  '</div><div class="cart-f">'+KR.disc.breakdownHtml(T.b,{label:'Discount ('+(KR.disc.label(S.dkind,S.discount,T.disc,(S.codeRes&&S.codeRes.code)||S.code)||'')+')',feeNote:S.method==='comp'?'comp':'not paid by card'})+
   (T.pct>0&&T.b.discounted>0&&S.method!=='comp'?'<div class="hint kr-feehint">If a client paid by credit card the '+(+T.pct.toFixed(2))+'% fee would be '+money(T.est.fee)+' (on the discounted total only). Cards aren’t charged from here.</div>':'')+
   '<div class="cart-tot"><span>Total ('+esc((KR.SELL_METHODS.find(function(m){return m[0]===S.method;})||[])[1]||'')+')</span><span>'+money(T.tot)+'</span></div>'+
   '<button class="btn btn-primary" style="width:100%;justify-content:center" onclick="KR.sellSubmit()" '+(S.items.length?'':'disabled')+'>Record sale — no card charged</button></div></div></div>';};
KR.sellSet=function(k,v){var S=state.krSell;S[k]=v;if(k==='override'&&v!==''&&v!=null){S.dkind='none';S.discount=0;S.code='';S.codeRes=null;}if(k==='client'){S.codeRes=null;setTimeout(KR.sellRecode,0);}if(k==='client'&&!v)S.receipt='email';if(k==='receipt'&&v!=='none')S.reason='';if(k==='client'&&v){if(!v.email&&S.receipt==='email')S.receipt=v.phone?'text':'none';}KR.drawSell();};
KR.sellFind=function(v){clearTimeout(KR._sfT);KR._sfT=setTimeout(async function(){var box=document.getElementById('krSellRes');if(!box)return;var s=String(v||'').replace(/[,%()*]/g,' ').trim();if(s.length<2){box.innerHTML='';return;}
  var parts=s.split(/\s+/);var b=sb.from('clients').select('id,first_name,last_name,email,phone,location');b=parts.length>1?b.ilike('first_name','%'+parts[0]+'%').ilike('last_name','%'+parts.slice(1).join(' ')+'%'):b.or('first_name.ilike.%'+s+'%,last_name.ilike.%'+s+'%,email.ilike.%'+s+'%,phone.ilike.%'+s+'%');
  var r=await b.limit(15);if(r.error){box.innerHTML='<div class="kr-err" style="display:block">'+esc(r.error.message)+'</div>';return;}KR._sfRows=(r.data||[]).filter(function(c){return staffLocMatches(c.location);});
  box.innerHTML=KR._sfRows.map(function(c,i){return '<div class="att" style="cursor:pointer" onclick="KR.sellSet(\'client\',KR._sfRows['+i+'])"><div style="flex:1"><b>'+esc(KR.nm(c))+'</b><div class="hint">'+esc(c.email||'')+' • '+esc(locShort(c.location)||'no location')+'</div></div></div>';}).join('')||'<div class="hint">No matches'+staffLocHint()+'.</div>';},250);};
KR.sellAdd=function(kind,id){var S=state.krSell;if(kind==='product'){var p=storeFind(id)||storePkg(id);if(!p)return;if(p.recurring)return alert('Memberships bill monthly to a saved card, so they’re sold through the client portal checkout, not Sell.');
    var ex=S.items.find(function(i){return i.kind==='product'&&String(i.id)===String(id);});if(ex)ex.qty++;else S.items.push({kind:'product',id:p.id,name:p.name,price:Number(p.price||0),qty:1,cat:p.cat,loc:p.loc,recurring:false});S.codeRes=null;}
  else{var r=RETAILLIST(true).find(function(x){return String(x.id)===String(id);});if(!r)return;S.items.push({kind:'retail',id:r.id,name:r.name,price:r.price,qty:1});}KR.drawSell();KR.sellRecode();};
KR.sellRm=function(i){state.krSell.items.splice(i,1);state.krSell.codeRes=null;KR.drawSell();KR.sellRecode();};
KR.sellCustom=function(){var n=prompt('Item name (e.g. Makeup session, Camp deposit):');if(!n)return;var a=Number(prompt('Amount ($):','0'));if(isNaN(a)||a<0)return alert('Enter a valid amount.');state.krSell.items.push({kind:'custom',name:n.slice(0,120),price:Math.round(a*100)/100,qty:1});KR.drawSell();};
KR.sellSubmit=async function(){var S=state.krSell;var T=KR.sellTotals();
  if(!S.items.length)return;if(S.items.some(function(i){return i.kind==='product';})&&!S.client)return alert('Pick the client first — packages put credits on their account.');
  if(S.receipt==='none'&&!S.reason)return alert('Choose why there’s no receipt (makeup, staff error or inclement weather).');
  var hasOv=S.override!==''&&S.override!=null;var dk=hasOv?'none':(S.dkind||'none');var dv=(dk==='amount'||dk==='percent')?(Number(S.discount)||0):null;if(dk==='code'){S.code=KR.disc.normCode(S.code);if(!KR.disc.codeOk(S.code))return KR.err('Check the code',{message:KR.disc.FMT_MSG});}
  var items=S.items.map(function(i){return i.kind==='product'?{kind:'product',product_id:i.id,qty:i.qty}:{kind:i.kind,name:i.name,price:i.price,qty:i.qty};});
  var B=T.b,dlabel=KR.disc.label(dk,dv,T.disc,S.code);
  /* the server prices the sale; if it can, show ITS numbers in the confirm. Browser math is only the fallback preview. */
  var Q=await KR.disc.quote({client:S.client&&S.client.id,items:items,method:S.method,kind:dk,value:dv,code:S.code,override:hasOv?S.override:null});
  if(Q.src==='error')return KR.err('Couldn’t price the sale',Q.error);
  if(Q.src==='server'){var q=Q.q;if(dk==='code'&&!(q.code_status&&q.code_status.ok))return KR.err('Code not applied',{message:(q.code_status&&q.code_status.message)||'That code couldn’t be applied.'});
    B={subtotal:q.subtotal,discount:q.discount,discounted:q.discounted_total,fee:q.fee_amount,total:q.total};}
  if(!confirm('Record this '+(S.method==='comp'?'comp':S.method)+' sale'+(S.client?' to '+KR.nm(S.client):'')+'?\n\nSubtotal '+money(B.subtotal)+(B.discount>0?'\nDiscount ('+dlabel+') −'+money(B.discount)+'\nTotal after discount '+money(B.discounted):'')+'\nCard fee '+money(B.fee)+' (none: not paid by card)\nTOTAL '+money(B.total)+'\n\nNo card is charged.'+(S.receipt==='email'?'\nAn email receipt is queued (test mode: goes to the test inbox).':S.receipt==='text'?'\nA text receipt is sent (test mode: goes to the test phone).':'\nNo receipt ('+S.reason+').')))return;
  var r=await sb.rpc(KR.disc.N.record,{p_client:S.client?S.client.id:null,p_items:items,p_method:S.method,p_discount_kind:dk,p_discount_value:dv,p_code:dk==='code'?KR.disc.normCode(S.code):null,p_amount_override:hasOv?Number(S.override):null,p_note:S.note||null,p_receipt:S.receipt,p_no_receipt_reason:S.receipt==='none'?S.reason:null});
  if(r.error&&KR.missingFn(r.error)){   /* migration dc01 not applied: fall back to kr02's $-only Sell. % and codes need dc01. */
    if(dk==='percent'||dk==='code')return KR.err('Percent and code discounts aren’t switched on yet','The server function '+KR.disc.N.record+' is staged (migration dc01) and needs Christian’s yes. Nothing was recorded. A dollar discount or a custom total still works.');
    r=await sb.rpc('ro_staff_record_sale',{p_client:S.client?S.client.id:null,p_items:items,p_method:S.method,p_discount:T.disc,p_amount_override:hasOv?Number(S.override):null,p_note:S.note||null,p_receipt:S.receipt,p_no_receipt_reason:S.receipt==='none'?S.reason:null});}
  if(r.error){if(KR.missingFn(r.error))return KR.err('Sell isn’t switched on yet','The server function ro_staff_record_sale is staged (migration kr02) and needs Christian’s yes. Nothing was recorded.');return KR.err('Sale not recorded',r.error);}
  var d=r.data||{};var msg='Recorded '+money(d.total)+(d.discount>0?' (after '+(d.discount_label||('−'+money(d.discount)))+')':'')+(d.passes&&d.passes.length?' • '+d.passes.length+' pass(es) issued':'');
  if(S.receipt==='text'&&S.client&&S.client.phone){try{var body='Refine Soccer: thanks! '+S.items.map(function(i){return i.name;}).join(', ')+' — '+(d.discount>0?'subtotal '+money(d.subtotal)+', '+(d.discount_label||('−'+money(d.discount)))+', ':'')+'total '+money(d.total)+' ('+S.method+'; no card fee). Credits are on your account. Reply STOP to opt out.';
      var sr=await (await fetch('/.netlify/functions/send-sms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:[{to:S.client.phone,body:body}]})})).json();
      msg+=sr&&sr.sent?' • text sent'+(KR._chan&&KR._chan.sms&&!KR._chan.sms.live?' (test phone)':''):' • text not sent ('+esc((sr&&(sr.reason||sr.error))||'unknown')+')';
      try{await sb.rpc('ro_staff_sale_receipt_status',{p_sale:d.sale_id,p_status:sr&&sr.sent?'text_sent':'text_failed'});}catch(e){}}catch(e){msg+=' • text failed';}}
  else if(S.receipt==='email')msg+=d.receipt==='queued'?' • email receipt queued':(' • email: '+(d.receipt||'—'));
  state.krSell={items:[],client:null,method:'cash',discount:0,dkind:'none',code:'',codeRes:null,override:'',note:'',receipt:'email',reason:''};KR.bust();KR.toast('Sale recorded',msg);KR.drawSell();};
/* ---- #24 Sales history ---- */
KR.PERIODS=[['30','30 days',30],['60','60 days',60],['120','120 days',120],['182','6 months',182],['365','1 year',365],['all','All time',null]];
KR.salesKind=function(item,prod){var n=String(item||'').toLowerCase();var c=String((prod&&prod.cat)||'').toLowerCase();
  if(prod&&prod.recurring||/member|unlimited|monthly/.test(c+' '+n))return 'membership';if(/intro|free|trial/.test(c+' '+n))return 'intro';if(/private/.test(c+' '+n))return 'private';
  if(prod||/pack|class|drop|session|camp|clinic/.test(c+' '+n))return 'package';if(RETAILLIST(true).some(function(r){return r.name.toLowerCase()===n;}))return 'product';return 'other';};
KR.KIND_LABEL={package:'Class pack / drop-in',private:'Private pack',membership:'Membership',intro:'Intro / free session',product:'Product',other:'Other'};
KR.salesData=function(){return KR.cached('sales',120000,async function(){
  var r=await Promise.all([KR.pageAll('transactions','id,client_id,date,item,amount,type,method,base_amount,surcharge_amount,total',function(b){return b.order('date');}),
    KR.pageAll('pack_orders','id,client_id,product_id,amount,base_amount,surcharge_amount,total,status,paid_at,created_at',function(b){return b.eq('status','paid');}).catch(function(){return [];}),
    KR.pageAll('passes','id,client_id,email,purchase_option,source,created_at,order_id',function(b){return b.in('source',['intro','pos_comp']);}).catch(function(){return [];})]);
  return {tx:r[0],po:r[1],free:r[2]};});};
KR.renderSales=async function(el){var P=state.krSales=state.krSales||{per:'30',kind:'all',loc:'header',sort:'count'};
  el.innerHTML='<div class="hint">Loading sales…</div>';var D;try{D=await KR.salesData();}catch(e){el.innerHTML='<div class="kr-err" style="display:block">Couldn’t load sales: '+esc(e.message||e)+'</div>';return;}
  var scope=await staffLocScope().catch(function(){return null;});var F=null;try{F=await KR.families();}catch(e){}
  var prods=STOREITEMS();var pByName={};prods.forEach(function(p){pByName[String(p.name).toLowerCase()]=p;});var pById={};prods.forEach(function(p){pById[String(p.id)]=p;});
  var locOf=function(row,prod){if(prod&&prod.loc)return prod.loc;var c=F&&F.byId[row.client_id];return c?KR.region(c.location):null;};
  var locOK=function(l){if(P.loc==='header'){var k=staffLocKey();return k==='all'||(l||'KC')===k.toUpperCase();}return P.loc==='all'||(l||'KC')===P.loc;};
  var sales=[];var txKey=new Set();
  D.tx.forEach(function(t){if(!t.item)return;var prod=pByName[String(t.item).toLowerCase()];var refund=t.type==='refund';var base=Number(t.base_amount!=null?t.base_amount:t.amount)||0;
    txKey.add(t.client_id+'|'+String(t.date).slice(0,10)+'|'+String(t.item).toLowerCase());
    sales.push({d:String(t.date).slice(0,10),item:t.item,prod:prod,base:refund?-Math.abs(base):base,sur:Number(t.surcharge_amount||0)*(refund?-1:1),refund:refund,loc:locOf(t,prod),method:t.method});});
  D.po.forEach(function(o){var prod=pById[String(o.product_id)];var name=prod?prod.name:'Online order';var d=String(o.paid_at||o.created_at).slice(0,10);
    if(txKey.has(o.client_id+'|'+d+'|'+String(name).toLowerCase()))return;   // fulfil_pack_order already wrote the transaction
    sales.push({d:d,item:name,prod:prod,base:Number(o.base_amount!=null?o.base_amount:o.amount)||0,sur:Number(o.surcharge_amount||0),loc:locOf(o,prod),method:'Online'});});
  D.free.forEach(function(p){var prod=pByName[String(p.purchase_option||'').toLowerCase()];var c=F&&(F.byId[p.client_id]||F.byEmail[String(p.email||'').toLowerCase()]);
    sales.push({d:String(p.created_at).slice(0,10),item:p.purchase_option||'Free session',prod:prod,base:0,sur:0,loc:prod?prod.loc:(c?KR.region(c.location):null),method:p.source==='intro'?'Free intro claim':'Comp'});});
  var per=KR.PERIODS.find(function(x){return x[0]===P.per;});var days=per[2];var from=days?KR.daysAgo(days):'0000';var prevFrom=days?KR.daysAgo(days*2):null;
  var agg={};var add=function(s,bucket){var key=String(s.item).toLowerCase();var a=agg[key]||(agg[key]={item:s.prod?s.prod.name:s.item,prod:s.prod,kind:KR.salesKind(s.item,s.prod),loc:s.loc,n:0,prev:0,rev:0,sur:0,refunds:0,last:null});
    if(bucket==='cur'){if(s.refund){a.refunds++;a.rev+=s.base;a.sur+=s.sur;}else{a.n++;a.rev+=s.base;a.sur+=s.sur;}if(!a.last||s.d>a.last)a.last=s.d;}else if(!s.refund)a.prev++;};
  sales.filter(function(s){return locOK(s.loc)&&!(KR.hidePhysical()&&KR.salesKind(s.item,s.prod)==='product');}).forEach(function(s){if(s.d>=from)add(s,'cur');else if(prevFrom&&s.d>=prevFrom)add(s,'prev');});
  prods.filter(function(p){return locOK(p.loc)&&p.active;}).forEach(function(p){var key=p.name.toLowerCase();if(!agg[key])agg[key]={item:p.name,prod:p,kind:KR.salesKind(p.name,p),loc:p.loc,n:0,prev:0,rev:0,sur:0,refunds:0,last:null};});
  var rows=Object.values(agg).filter(function(a){return P.kind==='all'||a.kind===P.kind||(P.kind==='package'&&a.kind==='private');});
  rows.sort(P.sort==='rev'?function(a,b){return b.rev-a.rev||b.n-a.n;}:function(a,b){return b.n-a.n||b.rev-a.rev;});
  var tot=rows.reduce(function(s,a){s.n+=a.n;s.rev+=a.rev;s.sur+=a.sur;return s;},{n:0,rev:0,sur:0});var maxN=Math.max(1,...rows.map(function(a){return a.n;}));
  state.krSalesRows=rows;
  var chip=function(k,v,l){return '<button class="kr-chip'+(String(P[k])===v?' on':'')+'" onclick="KR.salesSet(\''+k+'\',\''+v+'\')">'+l+'</button>';};
  var trend=function(a){if(!days)return '<span class="hint">—</span>';if(!a.prev&&!a.n)return '<span class="hint">—</span>';if(!a.prev)return '<span class="kr-up">▲ new</span>';var p=Math.round((a.n-a.prev)/a.prev*100);return p>0?'<span class="kr-up">▲ '+p+'%</span>':(p<0?'<span class="kr-down">▼ '+Math.abs(p)+'%</span>':'<span class="hint">＝ 0%</span>');};
  var flag=function(a){if(a.n>=Math.max(3,maxN*0.6)&&a.prev&&a.n>a.prev*1.25)return '<span class="kr-flag" title="Selling fast and rising — worth a price review">price review?</span>';if(a.n===0&&a.prod)return '<span class="kr-flag cold" title="No sales this period">no sales</span>';return '';};
  el.innerHTML='<div class="card"><div class="card-h">Sales history'+staffLocHint()+'<span style="float:right"><button class="btn btn-sm" onclick="KR.salesCsv()">Export CSV</button></span></div><div class="card-b">'+
   '<div class="kr-chiprow">'+KR.PERIODS.map(function(p){return chip('per',p[0],p[1]);}).join('')+'</div>'+
   '<div class="kr-chiprow">'+[['all','All'],['package','Packages'],['membership','Memberships'],['intro','Intro / free'],['product','Products'],['other','Other']].filter(function(k){return !(k[0]==='product'&&KR.hidePhysical());}).map(function(k){return chip('kind',k[0],k[1]);}).join('')+
     '<span class="kr-sep"></span>'+chip('loc','header','Header ('+esc(KR.locLabel())+')')+chip('loc','KC','KC')+chip('loc','SD','SD')+'<span class="kr-sep"></span>'+chip('sort','count','Sort: count')+chip('sort','rev','Sort: revenue')+'</div>'+
   '<div class="dash-kpis" style="margin:10px 0"><div class="dk"><div class="l">Items sold</div><div class="n">'+KR.num(tot.n)+'</div></div><div class="dk"><div class="l">Revenue (base)</div><div class="n">'+money(tot.rev)+'</div><div class="hint">excl. card surcharge</div></div><div class="dk"><div class="l">Card surcharges</div><div class="n">'+money(tot.sur)+'</div><div class="hint">shown separately</div></div></div>'+
   '<div class="kr-table-wrap"><table class="kr-table"><thead><tr><th>Item</th><th>Type</th><th>Loc</th><th>Price now</th><th>Sold</th><th></th><th>Revenue</th><th>Avg paid</th><th>Trend</th><th>Last sale</th></tr></thead><tbody>'+
   rows.map(function(a){return '<tr><td>'+esc(a.item)+' '+flag(a)+'</td><td>'+esc(KR.KIND_LABEL[a.kind])+'</td><td>'+esc(a.loc||'—')+'</td><td>'+(a.prod?(a.prod.price?money(a.prod.price)+(a.prod.recurring?'/mo':''):'Free'):'<span class="hint">—</span>')+'</td><td><b>'+a.n+'</b>'+(a.refunds?' <span class="hint">('+a.refunds+' refunded)</span>':'')+'</td><td class="kr-barcell"><span class="kr-bar" style="width:'+Math.round(a.n/maxN*100)+'%"></span></td><td>'+money(a.rev)+(a.sur?'<div class="hint">+'+money(a.sur)+' surcharge</div>':'')+'</td><td>'+(a.n?money(a.rev/a.n):'—')+'</td><td>'+trend(a)+'</td><td>'+(a.last?fmtDate(a.last):'—')+'</td></tr>';}).join('')+
   '</tbody></table></div><div class="hint" style="margin-top:8px">Counts are paid transactions (staff Sell, online pack orders via their transaction, plus any paid online order missing one) and free-intro / comp passes. Revenue is the base amount; card surcharges are listed separately. Trend compares with the previous period of the same length. “Price now” is the current Store price. WellnessLiving-era sales aren’t imported, so history starts with Refine OS.</div></div></div>';};
KR.salesSet=function(k,v){state.krSales[k]=v;KR.renderSales(document.getElementById('krPosBody'));};
KR.salesCsv=function(){KR.download('sales-history.csv',KR.csv(state.krSalesRows||[],[['item','Item'],[function(a){return KR.KIND_LABEL[a.kind];},'Type'],['loc','Location'],[function(a){return a.prod?a.prod.price:'';},'Price now'],['n','Sold'],[function(a){return a.rev.toFixed(2);},'Revenue (base)'],[function(a){return a.sur.toFixed(2);},'Surcharge'],['prev','Sold previous period'],['last','Last sale']]));};
}
/* ===================== #25 Growth metrics from live data (location-aware) + #26 broadcast shortcut ===================== */
if(KR.flags.growth){
KR.orig.renderGrowth=renderGrowth;
renderGrowth=async function(){await KR.orig.renderGrowth.apply(this,arguments);if(state.mod!=='growth'||!KR.live())return;
  var k=document.querySelector('#growthBody .dash-kpis');if(k){k.innerHTML='<div class="hint">Recomputing from live data…</div>';KR.growthKpis(k);}
  // #26: broadcast now lives in Messaging; Growth keeps a shortcut card
  [].slice.call(document.querySelectorAll('#growthBody .card')).forEach(function(c){var h=c.querySelector('.card-h');if(h&&/^Email Broadcast/.test(h.textContent.trim())){
    c.innerHTML='<div class="card-h">Email broadcast</div><div class="card-b"><div class="att"><div style="flex:1"><div style="font-weight:600">Announcements &amp; promos now live in Messaging → Broadcast</div><div class="hint">Pick a segment, write it, preview recipients. Sending is paused while client email is off (EMAILS_LIVE).</div></div><button class="btn btn-primary btn-sm" onclick="KR.gotoBroadcast()">Open Broadcast</button></div><div id="broadcastLog" style="margin-top:10px"></div></div>';
    if(typeof loadBroadcastLog==='function')loadBroadcastLog();}});
  if(KR.flags.growthSegments&&KR.growthSegments)KR.growthSegments();};
window.renderGrowth=renderGrowth;
KR.growthKpis=async function(el){var now=new Date(),d30=KR.daysAgo(30),d60=KR.daysAgo(60),d90=KR.daysAgo(90),d7=KR.daysAgo(7);var notes=[];
  try{var scope=await staffLocScope().catch(function(){return null;});
    var R=await Promise.all([KR.families(),KR.attendance(),KR.pageAll('transactions','client_id,date,amount,type,base_amount,surcharge_amount',function(b){return b.gte('date',d60);}).catch(function(){return [];}),
      KR.pageAll('memberships','client_id,client_email,price,interval,status,family_root',function(b){return b.eq('status','Active');}).catch(function(){return [];}),
      KR.pageAll('clients','id,location,account_balance',function(b){return b.gt('account_balance',0);}).catch(function(){return [];})]);
    var F=R[0],A=R[1],tx=R[2].filter(function(t){return staffLocRow(t,scope);}),mem=R[3].filter(function(m){return staffLocRow(m,scope);}),owed=R[4].filter(function(c){return staffLocMatches(c.location);});
    var famOf=function(cid){var c=F.byId[cid];var r=F.rootOf(c);return r?r.id:null;};var inLoc=function(cid){var c=F.byId[cid];return c?staffLocMatches(c.location):!scope;};
    var att=[].concat(A.bookings.filter(function(b){return KR.isAtt(b.status)&&staffBookingOK(b,scope);}).map(function(b){return {cid:b.client_id,d:String(b.class_date)};}),
      A.appts.filter(function(a){return KR.isAtt(a.status)&&staffLocMatches(a.location||'');}).map(function(a){return {cid:a.client_id,d:String(a.date)};}));
    var booked30=A.bookings.filter(function(b){return !KR.isCancel(b.status)&&String(b.class_date)>=d30&&String(b.class_date)<=KR.today()&&staffBookingOK(b,scope);}).length;
    var att30=att.filter(function(a){return a.d>=d30;}),att7=att.filter(function(a){return a.d>=d7;});
    var prevF=new Set(att.filter(function(a){return a.d>=d60&&a.d<d30;}).map(function(a){return famOf(a.cid);}));var curF=new Set(att30.map(function(a){return famOf(a.cid);}));
    var kept=[...prevF].filter(function(f){return curF.has(f);}).length;var retention=prevF.size?Math.round(kept/prevF.size*100)+'%':'—';
    var rev=function(rows){return rows.reduce(function(s,t){var b=Number(t.base_amount!=null?t.base_amount:t.amount)||0;var su=Number(t.surcharge_amount||0);if(t.type==='refund'){s.b-=Math.abs(b);s.s-=Math.abs(su);}else{s.b+=b;s.s+=su;}return s;},{b:0,s:0});};
    var r30=rev(tx.filter(function(t){return String(t.date).slice(0,10)>=d30;}));
    var memF=new Set(mem.map(function(m){return m.family_root||m.client_id;}));var weeklyF=Object.values(F.fam).filter(function(f){return f.member&&staffLocMatches(f.root.location);});
    weeklyF.forEach(function(f){memF.add(f.root.id);});var mrr=mem.reduce(function(s,m){return s+(/year/i.test(m.interval||'')?Number(m.price||0)/12:Number(m.price||0));},0);
    var famL=Object.values(F.fam).filter(function(f){return staffLocMatches(f.root.location);});var liab=famL.reduce(function(s,f){return s+f.credits;},0);
    var newC=F.clients.filter(function(c){return String(c.created_at||'')>=d30&&!c.wl_user_id&&staffLocMatches(c.location);}).length;
    var imported=F.clients.filter(function(c){return String(c.created_at||'')>=d30&&c.wl_user_id&&staffLocMatches(c.location);}).length;
    var active=new Set();att.filter(function(a){return a.d>=d90&&inLoc(a.cid);}).forEach(function(a){active.add(famOf(a.cid));});famL.forEach(function(f){if(f.credits>0||f.member)active.add(f.root.id);});memF.forEach(function(x){active.add(x);});
    var owedSum=owed.reduce(function(s,c){return s+Number(c.account_balance||0);},0);
    var kpi=function(l,n,s,src){return '<div class="dk" title="'+esc(src||'')+'"><div class="l">'+l+'</div><div class="n">'+n+'</div>'+(s?'<div class="hint">'+s+'</div>':'')+'</div>';};
    if(!prevF.size)notes.push('Retention needs check-ins in the 30–60 days before today; Refine OS check-ins only started this month, so it shows “—” until then.');
    if(!tx.length)notes.push('Revenue: no Refine OS transactions yet in this window (WellnessLiving revenue isn’t imported).');
    if(!mem.length)notes.push('Active members: no Active rows in memberships yet; counting families with an unexpired weekly/unlimited pass.');
    notes.push('New clients exclude records imported from WellnessLiving ('+imported+' imported in the last 30 days).');
    el.innerHTML=kpi('Active families',KR.num(active.size),'visited in 90d, credits left or member','attendance 90d ∪ usable credits ∪ active membership')+
      kpi('Active members',KR.num(memF.size),mrr?'~'+money(mrr)+'/mo recurring':'weekly/unlimited passes','memberships(status=Active) + unexpired weekly passes')+
      kpi('Revenue (30d)',money(r30.b),r30.s?'+ '+money(r30.s)+' card surcharges':'base amount, net of refunds','transactions base_amount, refunds subtracted')+
      kpi('New clients (30d)',KR.num(newC),'excl. WL imports','clients.created_at ≥ 30d and no wl_user_id')+
      kpi('Attendance (30d)',KR.num(att30.length),att7.length+' in last 7 days • '+booked30+' booked','bookings + appointments with status Attended / Checked in')+
      kpi('Retention',retention,prevF.size?kept+' of '+prevF.size+' families came back':'needs 60 days of check-ins','families who attended 30–60d ago and again in the last 30d')+
      kpi('Prepaid liability',KR.num(liab)+' sess','credits still owed (unexpired)','sum of usable credits on unexpired, non-membership passes, all pages')+
      kpi('Owed to you',money(owedSum),owed.length+' clients','clients.account_balance > 0');
    var n=document.getElementById('krGrowthNotes');if(!n){el.insertAdjacentHTML('afterend','<div class="hint" id="krGrowthNotes" style="margin:-8px 0 16px"></div>');n=document.getElementById('krGrowthNotes');}
    n.innerHTML='ℹ️ '+notes.map(esc).join(' • ');}
  catch(e){el.innerHTML='<div class="kr-err" style="display:block">Couldn’t compute metrics: '+esc(e.message||e)+'</div>';}};
}
/* ===================== #26 addition (PREVIEW, toggle KR.flags.growthSegments): quick-action segment cards on Growth ===================== */
if(KR.flags.growth&&KR.flags.growthSegments){
KR.growthSegments=async function(){var body=document.getElementById('growthBody');if(!body||document.getElementById('krSegCards'))return;
  var anchor=document.querySelector('#growthBody .dash-grid')||body.firstChild;
  var card=function(id,title,sub,seg){return '<div class="card kr-seg"><div class="card-b"><div class="kr-seg-n" id="'+id+'">…</div><div style="font-weight:700">'+title+'</div><div class="hint">'+sub+'</div><button class="btn btn-sm btn-primary" style="margin-top:8px" onclick="KR.gotoBroadcast(\''+seg+'\')">Message these clients</button></div></div>';};
  anchor.insertAdjacentHTML('beforebegin','<div id="krSegCards" class="kr-segs">'+card('krSegLow','Low on credits','3 or fewer left','low')+card('krSegLapsed','Lapsed 30+ days','had credits/visits, no visit in 30 days','lapsed')+card('krSegLeads','New leads this week','web inquiries & auto-added trial buyers','leads')+card('krSegTop','Top-selling package buyers','bought the #1 package (90 days)','top')+'</div>');
  var put=function(id,v){var e=document.getElementById(id);if(e)e.innerHTML=v;};
  KR.segment('low').then(function(r){put('krSegLow',r.length);}).catch(function(){put('krSegLow','—');});
  KR.segment('lapsed').then(function(r){put('krSegLapsed',r.length);}).catch(function(){put('krSegLapsed','—');});
  KR.segment('leads').then(function(r){put('krSegLeads',r.length);}).catch(function(){put('krSegLeads','—');});
  KR.segment('top').then(function(r){put('krSegTop',r.length+(KR._topName?'<div class="hint" style="font-size:11px;font-weight:400">'+esc(KR._topName)+'</div>':''));}).catch(function(){put('krSegTop','—');});};
}
/* ===================== #26 Email broadcast in Messaging (build-only; sending disabled while EMAILS_LIVE is off) ===================== */
KR.SEGS=[
  ['all','All clients'],
  ['active30','Active — booked in last 30 days'],
  ['lapsed30','Lapsed — 30+ days since last booking'],
  ['never','Never booked / free intro unused'],
  ['low01','Low credit balance (0–1 remaining)'],
  ['pack','Active pack holders'],
  ['apass','Active pass holders'],
  ['amem','Active members'],
  ['prospect','Prospects'],
  ['inactive','Inactive members & pass holders'],
  ['low','Low on credits (≤3)'],
  ['lapsed','Lapsed 30+ days (visits)'],
  ['leads','New leads this week'],
  ['top','Top-selling package buyers (90d)'],
  ['owed','Clients who owe a balance']
];
KR.isSD=function(loc){return KR.region(loc)==='SD';};
KR.bcLocOK=function(loc){return KR.isSD(loc);};
KR.bcOnlySD=function(rows){return (rows||[]).filter(function(r){return KR.isSD(r&&r.location);});};
KR.segmentLocOK=function(loc){return state.krBcSD?KR.isSD(loc):staffLocMatches(loc);};
KR.segment=async function(seg){var d30=KR.daysAgo(30);var rows=[];
  var root=function(c,extra){extra=extra||{};return {id:c.id,name:KR.nm(c),first_name:c.first_name||'',last_name:c.last_name||'',email:c.email,location:c.location,credits:extra.credits,member:!!extra.member};};
  var lastBook={}, bookedEver={};
  var markBook=function(cid,d,F){if(!cid||!d)return;var c=F.byId[cid];var r=F.rootOf(c);var id=r&&r.id;if(!id)return;bookedEver[id]=1;if(!lastBook[id]||d>lastBook[id])lastBook[id]=d;};
  if(seg==='low'){
    if(state.krBcSD){var Flow=await KR.families();rows=Object.values(Flow.fam).filter(function(f){return KR.isSD(f.root.location)&&f.usable>0&&!f.member&&f.credits<=3;}).map(function(f){return root(f.root,{credits:f.credits,member:f.member});});}
    else rows=(await KR.lowRows()).map(function(f){return root(f.root,{credits:f.credits,member:f.member});});
  }
  else if(seg==='low01'){var F0=await KR.families();rows=Object.values(F0.fam).filter(function(f){return KR.segmentLocOK(f.root.location)&&!f.member&&f.usable>0&&f.credits<=1;}).map(function(f){return root(f.root,{credits:f.credits});});}
  else if(seg==='pack'){var Fp=await KR.families();rows=Object.values(Fp.fam).filter(function(f){return KR.segmentLocOK(f.root.location)&&!f.member&&f.usable>0&&f.credits>0;}).map(function(f){return root(f.root,{credits:f.credits});});}
  else if(seg==='active30'||seg==='lapsed30'||seg==='never'){
    var Fa=await KR.families();var A=await KR.attendance();
    A.bookings.forEach(function(b){if(!KR.isCancel(b.status))markBook(b.client_id,String(b.class_date||''),Fa);});
    A.appts.forEach(function(a){if(!KR.isCancel(a.status))markBook(a.client_id,String(a.date||''),Fa);});
    var introLeft={};
    Fa.passes.forEach(function(p){if(!/intro|trial|free/i.test(p.purchase_option||p.type||''))return;if(!(Number(p.credits_remaining)>0))return;var holder=p.client_id?Fa.rootOf(Fa.byId[p.client_id]):Fa.byEmail[String(p.email||'').trim().toLowerCase()];if(holder)introLeft[holder.id]=1;});
    rows=Fa.clients.filter(function(c){if(!KR.segmentLocOK(c.location))return false;if(c.parent_id&&Fa.byId[c.parent_id])return false;return true;}).filter(function(c){
      var last=lastBook[c.id]||null;
      if(seg==='active30')return !!(last&&last>=d30);
      if(seg==='lapsed30')return !!(bookedEver[c.id]&&(!last||last<d30));
      return !bookedEver[c.id]||!!introLeft[c.id];
    }).map(function(c){var f=Fa.fam[c.id];return root(c,{credits:f?f.credits:0,member:f&&f.member});});
  }
  else if(seg==='lapsed'){var o=await KR.outreachData();rows=o.filter(function(r){return KR.segmentLocOK(r.c.location)&&((r.fam&&(r.fam.credits>0||r.fam.member))||r.lastVisit)&&(!r.lastVisit||r.lastVisit<d30);}).map(function(r){return root(r.c,{credits:r.fam&&r.fam.credits});});}
  else if(seg==='leads'){var r=await sb.from('web_leads').select('id,name,email,location,created_at').gte('created_at',KR.daysAgo(7)).limit(1000);rows=((r&&r.data)||[]).filter(function(l){return KR.segmentLocOK(l.location);}).map(function(l){return {id:l.id,name:l.name,first_name:String(l.name||'').split(' ')[0],last_name:String(l.name||'').split(' ').slice(1).join(' '),email:l.email,location:l.location,lead:true};});}
  else if(seg==='top'){var D=await KR.salesData();var since=KR.daysAgo(90);var cnt={};var pk=STOREITEMS();var isPk=function(n){var p=pk.find(function(x){return x.name.toLowerCase()===String(n||'').toLowerCase();});return p&&!p.recurring&&p.price>0;};
    D.tx.forEach(function(t){if(t.type!=='refund'&&String(t.date).slice(0,10)>=since&&isPk(t.item))cnt[t.item]=(cnt[t.item]||0)+1;});
    var top=Object.keys(cnt).sort(function(a,b){return cnt[b]-cnt[a];})[0];KR._topName=top||'';if(!top)return [];var F=await KR.families();var ids=new Set();
    D.tx.forEach(function(t){if(t.item===top&&String(t.date).slice(0,10)>=since&&t.client_id)ids.add(t.client_id);});rows=[...ids].map(function(id){return F.byId[id];}).filter(function(c){return c&&KR.segmentLocOK(c.location);}).map(function(c){return root(c);});}
  else{var F2=await KR.families();var t={apass:/^active pass/i,amem:/^active member/i,prospect:/^prospect/i,inactive:/^inactive/i}[seg];
    rows=F2.clients.filter(function(c){if(!KR.segmentLocOK(c.location))return false;if(c.parent_id&&F2.byId[c.parent_id])return false;if(seg==='owed')return Number(c.account_balance||0)>0;return !t||t.test(c.client_type||'');}).map(function(c){var f=F2.fam[c.id];return root(c,{credits:f?f.credits:0,member:f&&f.member});});}
  var seen=new Set();return rows.filter(function(r){var e=String(r.email||'').trim().toLowerCase();if(!e||seen.has(e))return !e&&false;seen.add(e);return true;});};
KR.gotoBroadcast=function(seg){state.krBc={seg:seg||'all'};state.mod='messaging';goStaff();};
if(KR.flags.messaging){
KR.orig.renderMessagingTable=renderMessagingTable;
renderMessagingTable=async function(){await KR.orig.renderMessagingTable.apply(this,arguments);if(state.mod!=='messaging')return;
  var head=app.querySelector('.page-head');if(!head||document.getElementById('krBcCard'))return;var B=state.krBc=state.krBc||{seg:'all'};var dr={};try{dr=JSON.parse(localStorage.getItem('kr_bc_draft')||'{}');}catch(e){}
  B.loc='SD';
  var tags=(window.RefineBroadcastMerge&&RefineBroadcastMerge.TAGS)||[];
  head.insertAdjacentHTML('afterend','<div class="card" id="krBcCard" style="margin-bottom:16px"><div class="card-h">Email broadcast<span class="hint" id="krBcLive" style="float:right">checking email status…</span></div><div class="card-b">'+
    '<div class="grid2"><div class="field"><label>Audience</label><select id="krBcSeg" onchange="state.krBc.seg=this.value;KR.bcCount()">'+KR.SEGS.map(function(s){return '<option value="'+s[0]+'" '+(B.seg===s[0]?'selected':'')+'>'+s[1]+'</option>';}).join('')+'</select></div>'+
    '<div class="field"><label>Location</label><div class="kr-bcn" id="krBcLocLab">San Diego only</div><div class="hint">This broadcast is hard-scoped to San Diego clients.</div></div></div>'+
    '<div class="field" style="margin-top:8px"><label>Recipients</label><div id="krBcN" class="kr-bcn">…</div><div class="hint" id="krBcSampleHint">Live preview uses a real San Diego sample recipient from this list.</div></div>'+
    '<div class="kr-bc-layout"><div>'+
    '<div class="field" style="margin-top:8px"><label>Subject</label><input type="text" id="krBcSubj" maxlength="150" value="'+esc(dr.subject||'')+'" oninput="KR.bcDraft()"></div>'+
    '<div class="field" style="margin-top:8px"><label>Message</label><textarea id="krBcBody" style="min-height:140px" oninput="KR.bcDraft()" placeholder="Write the announcement. Use {{first_name}}, {{parent_greeting}}, and other merge tags. Blank lines make paragraphs. Start a line with - for a bullet.">'+esc(dr.body||'')+'</textarea></div>'+
    '<div class="kr-merge-tags">'+tags.map(function(t){return '<button type="button" class="kr-chip" onclick="KR.bcInsertTag(\''+t.tag+'\')" title="'+esc(t.hint)+'">'+esc(t.tag)+'</button>';}).join('')+'</div>'+
    '<div class="hint" style="margin-top:6px">Merge tags fill in per family. {{parent_greeting}} becomes “Hi Mr./Mrs. Lastname”, or “Hi Refine Family” when a last name is missing. Optional: **bold**, bullets, ALL-CAPS headings.</div>'+
    '<div class="grid2" style="margin-top:8px"><div class="field"><label>Button text <span class="hint">(optional)</span></label><input type="text" id="krBcCtaText" maxlength="40" value="'+esc(dr.ctaText||'')+'" placeholder="Book Your Session" oninput="KR.bcDraft()"></div>'+
    '<div class="field"><label>Button URL <span class="hint">(optional)</span></label><input type="text" id="krBcCtaUrl" maxlength="300" value="'+esc(dr.ctaUrl||'')+'" placeholder="https://booking.refinesoccer.com/#client" oninput="KR.bcDraft()"></div></div>'+
    '<div class="field" style="margin-top:10px"><label>Send test email</label><div class="kr-bc-test"><input type="email" id="krBcTestTo" value="'+esc((typeof AUTH_EMAIL==='string'&&AUTH_EMAIL)||'')+'" placeholder="you@refinesoccer.com" autocomplete="email"><button class="btn" id="krBcTestBtn" onclick="KR.bcTest()">Send test email</button></div><div class="hint" id="krBcTestStatus" style="margin-top:6px">Sends one private copy of this subject and message to that address only. Families are not emailed, and this is not saved as a broadcast.</div></div>'+
    '<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn" onclick="KR.bcPreview()">Preview recipient list</button><button class="btn" onclick="KR.bcCopy()">Copy emails</button><button class="btn btn-primary" id="krBcSend" disabled onclick="KR.bcSend()">Send — paused</button></div>'+
    '<div class="hint" id="krBcNote" style="margin-top:8px">Sending is disabled while client email is paused (EMAILS_LIVE off). Your draft is kept on this device.</div>'+
    '</div><div class="kr-bc-preview-wrap"><div class="kr-bc-preview-h"><span>Live preview</span><span class="hint" id="krBcPreviewWho">This is the email families will see</span></div><iframe id="krBcPreview" class="kr-bc-preview" title="Broadcast email preview" sandbox="" referrerpolicy="no-referrer"></iframe></div></div></div></div>');
  KR.bcCount();KR.bcStatus();KR.bcPaintPreview();};
window.renderMessagingTable=renderMessagingTable;
KR.bcDraft=function(){try{localStorage.setItem('kr_bc_draft',JSON.stringify({subject:(document.getElementById('krBcSubj')||{}).value||'',body:(document.getElementById('krBcBody')||{}).value||'',ctaText:(document.getElementById('krBcCtaText')||{}).value||'',ctaUrl:(document.getElementById('krBcCtaUrl')||{}).value||''}));}catch(e){}KR.bcPaintPreview();};
KR.bcOpts=function(){return {ctaText:((document.getElementById('krBcCtaText')||{}).value||'').trim(),ctaUrl:((document.getElementById('krBcCtaUrl')||{}).value||'').trim(),subject:((document.getElementById('krBcSubj')||{}).value||'').trim()};};
KR.bcMerge=function(text,rec){if(window.RefineBroadcastMerge&&RefineBroadcastMerge.apply)return RefineBroadcastMerge.apply(text,rec);return String(text||'');};
KR.bcSample=function(){if(window.RefineBroadcastMerge&&RefineBroadcastMerge.sampleRecipient)return RefineBroadcastMerge.sampleRecipient(KR._bcRows||[]);return (KR._bcRows||[])[0]||{first_name:'Alex',last_name:'Rivera',name:'Alex Rivera',email:'alex@example.com',location:'San Diego - Refine SD',credits:2};};
KR.bcInsertTag=function(tag){var el=document.getElementById('krBcBody');if(!el)return;var s=el.selectionStart||el.value.length;el.value=el.value.slice(0,s)+tag+el.value.slice(el.selectionEnd||s);el.focus();KR.bcDraft();};
KR.bcPaintPreview=function(){var f=document.getElementById('krBcPreview');if(!f)return;var rec=KR.bcSample();var c=KR.bcCompose(rec);f.srcdoc=c.html;var who=document.getElementById('krBcPreviewWho');if(who)who.textContent='Showing how '+(rec.name||rec.email||'a sample family')+' will see it';};
KR.bcCount=async function(){var n=document.getElementById('krBcN');if(!n)return;n.textContent='counting…';state.krBcSD=true;try{var r=KR.bcOnlySD(await KR.segment(state.krBc.seg));KR._bcRows=r;n.textContent=r.length+' San Diego with an email';KR.bcPaintPreview();}catch(e){n.textContent='—';KR.err('Couldn’t count recipients',e);}state.krBcSD=false;};
KR.bcStatus=async function(){var el=document.getElementById('krBcLive'),btn=document.getElementById('krBcSend'),note=document.getElementById('krBcNote');var d={};
  try{d=await (await fetch('/.netlify/functions/send-email',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({probe:true})})).json();}catch(e){}
  KR._bcLive=!!d.live;if(el)el.innerHTML=d.live?'🔴 Client email is LIVE':'⏸️ Paused — EMAILS_LIVE is off';
  if(btn){btn.disabled=!d.live;btn.textContent=d.live?'Send broadcast':'Send — paused';}
  if(note&&d.live)note.textContent='Client email is live. Owners only; you’ll confirm the recipient count before anything is sent.';};
KR.bcPreview=function(){var r=KR.bcOnlySD(KR._bcRows||[]);
  KR.modal('Recipient list — '+esc((KR.SEGS.find(function(s){return s[0]===state.krBc.seg;})||[])[1]||'')+' · San Diego ('+r.length+')',
    '<div class="hint" style="margin-bottom:8px">Exact San Diego list that would be emailed. Nothing is sent from this preview.</div>'+
    '<input type="search" id="krBcPrevQ" class="kr-search" placeholder="Filter this list…" oninput="KR.bcPreviewFilter(this.value)" style="margin-bottom:8px">'+
    '<div class="kr-table-wrap" style="max-height:50vh"><table class="kr-table"><thead><tr><th>Name</th><th>Email</th><th>Loc</th><th>Credits</th></tr></thead><tbody id="krBcPrevBody">'+
    r.map(function(x){return '<tr data-q="'+esc(String((x.name||'')+' '+(x.email||'')).toLowerCase())+'"><td>'+esc(x.name)+'</td><td>'+esc(x.email)+'</td><td>'+(x.location?KR.region(x.location):'')+'</td><td>'+(x.credits==null?'—':x.credits)+'</td></tr>';}).join('')+
    '</tbody></table></div>','<button class="btn" onclick="KR.bcCopy()">Copy emails</button><button class="btn btn-primary" onclick="closeModal()">Close</button>',640);};
KR.bcPreviewFilter=function(q){q=String(q||'').trim().toLowerCase();[].slice.call(document.querySelectorAll('#krBcPrevBody tr')).forEach(function(tr){tr.style.display=!q||String(tr.getAttribute('data-q')||'').indexOf(q)>=0?'':'none';});};
KR.bcCopy=function(){var e=(KR._bcRows||[]).map(function(x){return String(x.email).trim().toLowerCase();});KR.copy(e.join(', '),e.length+' emails');};
KR.bcHtml=function(b,opts){if(window.RefineBroadcast&&RefineBroadcast.html)return RefineBroadcast.html(b,opts||KR.bcOpts());return '<div style="font-family:system-ui,sans-serif;line-height:1.6">'+esc(b).replace(/\n/g,'<br>')+'<p style="color:#888;font-size:12px;margin-top:20px">Refine Soccer Training</p></div>';};
KR.bcText=function(b,opts){if(window.RefineBroadcast&&RefineBroadcast.text)return RefineBroadcast.text(b,opts||KR.bcOpts());return String(b||'')+'\n\nRefine Soccer Training';};
KR.bcCompose=function(rec){var s=((document.getElementById('krBcSubj')||{}).value||'').trim(),b=((document.getElementById('krBcBody')||{}).value||'').trim(),opts=KR.bcOpts();
  if(rec){s=KR.bcMerge(s,rec);b=KR.bcMerge(b,rec);}
  opts.subject=s;return {subject:s,body:b,html:KR.bcHtml(b,opts),text:KR.bcText(b,opts),ctaText:opts.ctaText,ctaUrl:opts.ctaUrl};};
KR.bcApplyCounts=function(resp,chunkLen,acc){acc=acc||{sent:0,failed:0,skipped:0};chunkLen=chunkLen||0;
  if(!resp){acc.failed+=chunkLen;return acc;}
  if(resp.sent_count!=null){acc.sent+=Number(resp.sent_count)||0;acc.failed+=Number(resp.failed_count)||0;acc.skipped+=((resp.skipped)||[]).length;return acc;}
  if(resp.sent)acc.sent+=chunkLen;else acc.failed+=chunkLen;return acc;};
KR.bcSend=async function(){if(!KR._bcLive)return alert('Client email is paused (EMAILS_LIVE off). Nothing was sent.');if(!(await KR.isOwner()))return alert('Only owners can send a broadcast.');
  var raw=KR.bcCompose();if(!raw.subject||!raw.body)return alert('Add a subject and message.');var r=KR.bcOnlySD(KR._bcRows||[]);if(!r.length)return alert('No San Diego recipients.');
  if(!confirm('Send “'+raw.subject+'” to '+r.length+' San Diego clients? This emails real clients. Each family gets a private, personalized copy and cannot see other recipients.'))return;
  var acc={sent:0,failed:0,skipped:0},btn=document.getElementById('krBcSend');if(btn){btn.disabled=true;btn.textContent='Sending…';}
  for(var i=0;i<r.length;i+=50){var slice=r.slice(i,i+50);
    var messages=slice.map(function(x){var c=KR.bcCompose(x);return {to:x.email,subject:c.subject,html:c.html,text:c.text};});
    try{var resp=await (await fetch('/.netlify/functions/send-email',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({to:slice.map(function(x){return x.email;}),subject:raw.subject,html:raw.html,text:raw.text,messages:messages})})).json();KR.bcApplyCounts(resp,slice.length,acc);}
    catch(e){acc.failed+=slice.length;}}
  if(btn){btn.disabled=!KR._bcLive;btn.textContent=KR._bcLive?'Send broadcast':'Send — paused';}
  try{await sb.from('broadcasts').insert({subject:raw.subject,body:raw.body,segment:state.krBc.seg,recipients:acc.sent,sent_by:AUTH_EMAIL||'staff'});}catch(e){}
  var msg=acc.sent+' sent';if(acc.failed)msg+=' • '+acc.failed+' failed';if(acc.skipped)msg+=' • '+acc.skipped+' skipped';
  KR.toast('Broadcast',msg,!acc.failed);if(acc.failed)alert('Broadcast finished with errors: '+msg+'. Check the recipient list and try the failed families again.');};
KR.bcTest=async function(){var c=KR.bcCompose(KR.bcSample());if(!c.subject||!c.body)return alert('Add a subject and message.');
  var to=((document.getElementById('krBcTestTo')||{}).value||'').trim();if(!to||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to))return alert('Enter a valid test email address.');
  var st=document.getElementById('krBcTestStatus'),btn=document.getElementById('krBcTestBtn');if(st)st.textContent='Sending test email…';if(btn)btn.disabled=true;
  try{var resp=await (await fetch('/.netlify/functions/send-email',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({to:[to],subject:c.subject,html:c.html,text:c.text,test:true})})).json();
    var line='';
    if(resp&&resp.sent)line='✅ Test email sent to '+to+'. Families were not emailed.';
    else if(resp&&resp.reason==='email_not_configured')line='⚠️ Resend is not configured yet.';
    else if(resp&&resp.reason==='paused_prelaunch')line='⏸️ Client email is paused (EMAILS_LIVE off). Nothing was sent. Set EMAIL_TEST_TO or go live to receive a test.';
    else if(resp&&resp.reason==='blocked_region')line='⚠️ That address is blocked by the region / allowlist rules.';
    else line='⚠️ '+(resp&&(resp.error||resp.reason)||'Test email failed.');
    if(st)st.textContent=line;KR.toast('Test email',line,!!(resp&&resp.sent));
  }catch(e){if(st)st.textContent='⚠️ Could not send the test email.';KR.toast('Test email','Could not send',false);}
  if(btn)btn.disabled=false;};
// Old Growth modal path: route to the new card; never send while paused.
broadcastModal=function(){KR.gotoBroadcast();};window.broadcastModal=broadcastModal;
KR.orig.sendBroadcast=sendBroadcast;sendBroadcast=async function(){alert('Broadcast moved to Messaging → Email broadcast. Sending is paused while EMAILS_LIVE is off.');};window.sendBroadcast=sendBroadcast;
}
/* ===================== #27 #28 Leads pipeline on live web_leads (+ Retention column) ===================== */
if(KR.flags.leads){
KR.orig.renderLeads=renderLeads;
KR.LEAD_SOURCES=['Google','TikTok','Instagram','Facebook','Word of mouth','Referral','Website','Trial purchase','Other'];
renderLeads=async function(){if(!KR.live())return KR.orig.renderLeads.apply(this,arguments);var _g=RENDER_GEN;
  app.innerHTML='<div class="page-head"><div><h1>Leads</h1><div class="hint" id="krLeadHint">Loading pipeline…'+staffLocHint()+'</div></div><button class="btn btn-primary" onclick="KR.leadModal()">＋ Add lead</button></div>'+KR.errBox()+'<div id="krLeadBody"><div class="hint">Loading…</div></div>';
  try{var r=await KR.pageAll('web_leads','*',function(b){return b.order('created_at',{ascending:false});},5000);if(renderStale(_g))return;KR._leads=r.filter(function(l){return staffLocMatches(l.location);});KR.leadDraw();
    KR.leadRetention().then(function(){if(!renderStale(_g)&&state.mod==='leads')KR.leadDraw();}).catch(function(e){console.warn(e);});}
  catch(e){KR.err('Couldn’t load leads',e);}};
window.renderLeads=renderLeads;
KR.leadDraw=function(){var el=document.getElementById('krLeadBody');if(!el)return;var L=KR._leads||[];var open=L.filter(function(l){return l.stage!=='Won'&&l.stage!=='Lost';}).length;
  var h=document.getElementById('krLeadHint');if(h)h.innerHTML=open+' open'+staffLocHint()+' • drag a card or tap → to move it • stage changes are logged';
  el.innerHTML='<div class="kanban kr-kanban">'+STAGES.map(function(st,si){var items=L.filter(function(l){return (l.stage||'New')===st;});
    return '<div class="kcol" data-stage="'+st+'" ondragover="event.preventDefault();this.classList.add(\'kr-over\')" ondragleave="this.classList.remove(\'kr-over\')" ondrop="KR.leadDrop(event,\''+st+'\')"><h4>'+st+'<span class="c">'+items.length+'</span></h4>'+
      items.map(function(l){var ret=KR._ret&&KR._ret[l.id];var nxt=STAGES[si+1];return '<div class="lead" draggable="true" ondragstart="event.dataTransfer.setData(\'text/plain\',\''+l.id+'\')" onclick="KR.leadModal(\''+l.id+'\')"><div class="ln">'+esc(l.name||'(no name)')+'</div><div class="lm">'+esc(l.interest||'')+(l.location?' • '+esc(locShort(l.location)):'')+'</div><span class="lt">'+esc(l.source||'—')+'</span>'+
        (ret?'<div class="kr-ret '+(ret.active?'yes':'no')+'" title="'+esc(ret.why)+'">Retention: '+(ret.paid?(ret.active?'Yes':'No')+' · '+ret.days+'d since 1st paid':'not paid yet')+'</div>':'')+
        '<div class="kr-lead-acts" onclick="event.stopPropagation()">'+(nxt&&st!=='Lost'&&st!=='Won'?'<button class="btn btn-sm" onclick="KR.leadMove(\''+l.id+'\',\''+nxt+'\')" title="Move to '+nxt+'">→ '+nxt+'</button>':'')+(st!=='Lost'&&st!=='Won'?'<button class="btn btn-sm" onclick="KR.leadMove(\''+l.id+'\',\'Lost\')">Lost</button>':'')+'</div></div>';}).join('')+(items.length?'':'<div class="hint" style="padding:4px 6px">—</div>')+'</div>';}).join('')+'</div>'+
    '<div class="hint" style="margin-top:8px">Retention = the lead’s client (matched by client link, email or phone) has paid at least once (transactions, paid online orders or bought passes — not free intros) and is still active (a visit in the last 60 days, usable credits, or a membership). Days count from the first paid purchase.</div>';};
KR.leadDrop=function(ev,st){ev.preventDefault();var id=ev.dataTransfer.getData('text/plain');[].slice.call(document.querySelectorAll('.kr-over')).forEach(function(x){x.classList.remove('kr-over');});if(id)KR.leadMove(id,st);};
KR.leadMove=async function(id,st,note){var l=(KR._leads||[]).find(function(x){return String(x.id)===String(id);});if(!l||l.stage===st)return;var prev=l.stage;l.stage=st;KR.leadDraw();
  var patch={stage:st};if(st==='Won'&&!l.converted_at)patch.converted_at=new Date().toISOString();
  var r=await sb.from('web_leads').update(patch).eq('id',id).select('id');   // web_leads_log_stage writes the audit note
  if(r.error||!(r.data||[]).length){l.stage=prev;KR.leadDraw();return KR.err('Couldn’t move '+(l.name||'lead'),r.error||{message:'No row changed.'});}
  if(note){try{await sb.from('web_lead_notes').insert({lead_id:id,body:note,kind:'note',author:AUTH_EMAIL||'staff'});}catch(e){}}
  KR.toast('Moved to '+st,l.name||'');};
KR.leadModal=async function(id){var l=id?(KR._leads||[]).find(function(x){return String(x.id)===String(id);}):{stage:'New',source:'Other',location:staffLocKey()==='sd'?'San Diego - Refine SD':'Lenexa - Refine KC'};if(!l)return;
  var f=function(k){return l[k]==null?'':l[k];};var sel=function(k,opts){return '<select id="krL_'+k+'">'+opts.map(function(o){return '<option '+(String(f(k))===o?'selected':'')+'>'+esc(o)+'</option>';}).join('')+'</select>';};
  var srcs=KR.LEAD_SOURCES.slice();if(f('source')&&srcs.indexOf(f('source'))<0)srcs.push(f('source'));
  KR.modal(id?esc(l.name||'Lead'):'Add lead','<div class="grid2"><div class="field"><label>Name *</label><input id="krL_name" value="'+esc(f('name'))+'"></div><div class="field"><label>Stage</label>'+sel('stage',STAGES)+'</div>'+
    '<div class="field"><label>Email</label><input id="krL_email" type="email" value="'+esc(f('email'))+'"></div><div class="field"><label>Phone</label><input id="krL_phone" value="'+esc(f('phone'))+'"></div>'+
    '<div class="field"><label>Source</label>'+sel('source',srcs)+'</div><div class="field"><label>Location</label>'+sel('location',LOCATIONS)+'</div>'+
    '<div class="field"><label>Interest</label><input id="krL_interest" value="'+esc(f('interest'))+'"></div><div class="field"><label>Player age</label><input id="krL_player_age" value="'+esc(f('player_age'))+'"></div></div>'+
    (id?'<div class="field" style="margin-top:10px"><label>Add a note</label><textarea id="krL_note" placeholder="Called, left voicemail…"></textarea></div><div id="krLeadNotes" style="margin-top:10px"><div class="hint">Loading history…</div></div>':''),
    '<button class="btn btn-primary" onclick="KR.leadSave('+(id?'\''+id+'\'':'null')+')">'+(id?'Save':'Add lead')+'</button>',560);
  if(id){var r=await sb.from('web_lead_notes').select('*').eq('lead_id',id).order('created_at',{ascending:false}).limit(50);var el=document.getElementById('krLeadNotes');
    if(el)el.innerHTML='<div class="hint" style="font-weight:700;margin-bottom:4px">History</div>'+(((r&&r.data)||[]).map(function(n){return '<div class="info-row"><span class="k" style="width:auto;flex:1">'+esc(n.body)+'<div class="muted" style="font-size:11px">'+new Date(n.created_at).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' • '+esc(n.author||n.kind||'')+'</div></span></div>';}).join('')||'<div class="hint">No notes yet.</div>');}};
KR.leadSave=async function(id){var g=function(k){var e=document.getElementById('krL_'+k);return e?e.value.trim():'';};if(!g('name'))return alert('Name required.');
  var row={name:g('name'),stage:g('stage'),email:g('email')||null,phone:g('phone')||null,source:g('source'),location:g('location'),interest:g('interest')||null,player_age:g('player_age')||null};
  var r=id?await sb.from('web_leads').update(row).eq('id',id).select('id'):await sb.from('web_leads').insert(row).select('id');
  if(r.error)return alert('Not saved: '+r.error.message);var note=g('note');if(id&&note){var n=await sb.from('web_lead_notes').insert({lead_id:id,body:note,kind:'note',author:AUTH_EMAIL||'staff'});if(n.error)alert('Lead saved, note not saved: '+n.error.message);}
  closeModal();renderLeads();};
// Retention (read-only): lead → family → first paid purchase + still active
KR.leadRetention=async function(){var L=KR._leads||[];if(!L.length)return;var F=await KR.families();var A=await KR.attendance();var D=await KR.salesData();var d60=KR.daysAgo(60);
  var phoneKey=function(p){var d=String(p||'').replace(/\D/g,'');return d.length>=10?d.slice(-10):null;};var byPhone={};F.clients.forEach(function(c){var k=phoneKey(c.phone);if(k&&!byPhone[k])byPhone[k]=c;});
  var firstPaid={};var up=function(rid,d){if(rid&&d&&(!firstPaid[rid]||d<firstPaid[rid]))firstPaid[rid]=d;};var rid=function(cid){var r=F.rootOf(F.byId[cid]);return r&&r.id;};
  D.tx.forEach(function(t){if(t.type!=='refund'&&Number(t.amount)>0)up(rid(t.client_id),String(t.date).slice(0,10));});
  D.po.forEach(function(o){if(Number(o.total||o.amount)>0)up(rid(o.client_id),String(o.paid_at||o.created_at).slice(0,10));});
  Object.values(F.fam).forEach(function(f){f.passes.forEach(function(p){if(p.source&&p.source!=='intro'&&p.source!=='staff'&&p.source!=='reward'&&!/^pos_comp/.test(p.source))up(f.root.id,String(p.created_at||'').slice(0,10));});});
  var visit={};A.bookings.concat(A.appts.map(function(a){return {client_id:a.client_id,class_date:a.date,status:a.status};})).forEach(function(b){if(KR.isAtt(b.status)){var r=rid(b.client_id);var d=String(b.class_date);if(r&&(!visit[r]||d>visit[r]))visit[r]=d;}});
  var out={};L.forEach(function(l){var c=l.client_id&&F.byId[l.client_id];if(!c&&l.email)c=F.byEmail[String(l.email).trim().toLowerCase()];if(!c&&l.phone)c=byPhone[phoneKey(l.phone)];
    if(!c){out[l.id]={paid:false,active:false,why:'No matching client record yet'};return;}var root=F.rootOf(c);var fp=firstPaid[root.id];var fam=F.fam[root.id];
    var active=!!((visit[root.id]&&visit[root.id]>=d60)||(fam&&(fam.credits>0||fam.member)));
    out[l.id]={paid:!!fp,active:!!fp&&active,days:fp?Math.max(0,Math.round((Date.now()-parseISO(fp).getTime())/864e5)):0,why:fp?('First paid '+fp+(visit[root.id]?' • last visit '+visit[root.id]:'')+(fam?' • '+fam.credits+' credits':'')):'Matched '+KR.nm(root)+', no paid purchase yet'};});
  KR._ret=out;};
}
/* ===================== DC: Discount codes + staff sale discounts (DRAFT preview; needs Client Portal schema + migration dc01) =====================
   Everything here degrades gracefully: if the server pieces aren't applied, the page says "Discount codes aren't switched on yet" and Sell keeps
   its old $-discount behaviour (kr02). The browser never decides the card fee that gets recorded: ro_staff_record_sale_v2 prices server-side.
   Names below are Client Portal's canonical discount-codes schema: discount_preview, discount_redemptions, plus_discount_codes columns. Change them in ONE place: KR.disc.N. */
KR.disc={N:{preview:'discount_preview',quote:'ro_staff_sale_quote',record:'ro_staff_record_sale_v2',save:'ro_discount_code_save',setActive:'ro_discount_code_set_active',list:'plus_list_discounts',redemptions:'discount_redemptions'},_probe:null};
KR.disc.r2=function(n){return Math.round((Number(n)||0)*100+1e-9)/100;};
/* SHARED MATH (also for the future "Send to client" offers). subtotal - discount = discounted total; card fee = pct% of the DISCOUNTED total, card only.
   kind: 'none'|'amount'|'percent'|'code'. o: {codeDiscount:$ (from the server preview), override:custom total or null, method:'cash'|'check'|'comp'|'other'|'card', feePct:number, creditCard:true}. */
KR.disc.calc=function(sub,kind,value,o){o=o||{};var r2=KR.disc.r2;sub=r2(sub);var d=0;var hasOv=o.override!=null&&o.override!==''&&!isNaN(Number(o.override));
  if(!hasOv){if(kind==='amount')d=Math.min(sub,Math.max(0,r2(value)));
    else if(kind==='percent')d=r2(sub*Math.min(100,Math.max(0,Number(value)||0))/100);
    else if(kind==='code')d=Math.min(sub,Math.max(0,r2(o.codeDiscount)));}
  var disc=hasOv?r2(Math.max(0,Number(o.override))):r2(sub-d);if(o.method==='comp')disc=0;
  var fee=0;var pct=Number(o.feePct)||0;
  if(o.method==='card'&&o.creditCard!==false&&pct>0&&disc>0)fee=Math.round(disc*100*pct/100+1e-9)/100;
  return {subtotal:sub,discount:o.method==='comp'?0:d,discounted:disc,fee:r2(fee),feePct:fee>0?pct:0,total:r2(disc+fee),custom:hasOv};};
KR.disc.label=function(kind,value,amt,code){var m=KR.money;
  if(kind==='percent')return (+Number(value).toFixed(2))+'% off';if(kind==='amount')return m(amt)+' off';if(kind==='code')return 'Code '+String(code||'').toUpperCase();return '';};
KR.disc.breakdownHtml=function(b,o){o=o||{};var m=KR.money;var lab=o.label||'Discount';
  var feeTxt=b.fee>0?m(b.fee):'<span class="hint">$0.00 — '+(o.feeNote||'not paid by card')+'</span>';
  return '<div class="cart-row"><span class="ci">Subtotal</span><span>'+m(b.subtotal)+'</span><span></span></div>'+
    (b.discount>0?'<div class="cart-row"><span class="ci">'+esc(lab)+'</span><span>−'+m(b.discount)+'</span><span></span></div><div class="cart-row"><span class="ci">Total after discount</span><span>'+m(b.discounted)+'</span><span></span></div>':'')+
    '<div class="cart-row sur-row"><span class="ci">Card fee'+(b.feePct?' ('+(+b.feePct.toFixed(2))+'% of the discounted total)':'')+'</span><span>'+feeTxt+'</span><span></span></div>';};
KR.disc.today=function(){try{return new Date().toLocaleDateString('en-CA',{timeZone:'America/Los_Angeles'});}catch(e){return KR.today();}};
/* Which server pieces exist? portal = Client Portal's tables/functions (discount_redemptions); dc01 = our staged migration (quote/v2/save). Read-only probes only. */
KR.disc.probe=function(force){if(!force&&KR.disc._probe&&Date.now()-KR.disc._probe.at<60000)return KR.disc._probe.p;
  var p=(async function(){var out={portal:false,dc01:false,error:null};
    try{var r=await sb.from(KR.disc.N.redemptions).select('id',{count:'exact',head:true});out.portal=!r.error;if(r.error&&!KR.missingRel(r.error)&&!KR.missingFn(r.error))out.error=r.error.message;}catch(e){}
    try{var r2=await sb.rpc(KR.disc.N.setActive,{p_id:null,p_active:false});   /* null id: raises "Code not found" (owner) or "Only owners" — it can never change anything */
      out.dc01=!(r2.error&&KR.missingFn(r2.error));}catch(e){}
    return out;})();KR.disc._probe={at:Date.now(),p:p};return p;};
KR.disc.normCode=function(code){return String(code||'').toUpperCase().replace(/\s+/g,'');};
KR.disc.codeOk=function(code){return /^[A-Z0-9_-]{3,30}$/.test(code);};
KR.disc.FMT_MSG='Codes are 3–30 letters, numbers, hyphens or underscores. That wasn’t sent to the server — wrong guesses count toward a 10-minute limit.';
KR.disc.RATE_MSG='Too many tries. Wrong or unknown codes count toward a 10-minute limit per person. Wait about 10 minutes and try again.';
KR.disc.quote=async function(a){   /* server-side price; {src:'server',q} | {src:'missing'} | {src:'error',error} */
  try{var r=await sb.rpc(KR.disc.N.quote,{p_client:a.client||null,p_items:a.items,p_method:a.method||'cash',p_discount_kind:a.kind||'none',p_discount_value:a.value==null||a.value===''?null:Number(a.value),p_code:a.code?KR.disc.normCode(a.code)||null:null,p_override:a.override==null||a.override===''?null:Number(a.override),p_funding:a.funding||'credit'});
    if(r.error){if(KR.missingFn(r.error))return {src:'missing'};return {src:'error',error:r.error};}return {src:'server',q:r.data};}catch(e){return {src:'error',error:e};}};
KR.disc.checkCode=async function(code,clientId,productId){   /* Client Portal's preview RPC; works for staff because rb_can_act_for() is true for staff */
  code=KR.disc.normCode(code);if(!code)return {ok:false,message:'Enter a code.'};
  if(!KR.disc.codeOk(code))return {ok:false,malformed:true,message:KR.disc.FMT_MSG};
  if(!clientId)return {ok:false,message:'Pick the client first — codes are checked against the client’s family.'};if(!productId)return {ok:false,message:'Add a package to the sale first: codes apply to one package.'};
  try{var r=await sb.rpc(KR.disc.N.preview,{p_code:code,p_player:clientId,p_product:productId,p_kind:'pack'});
    if(r.error){if(KR.missingFn(r.error))return {ok:false,unavailable:true,message:'Discount codes aren’t switched on yet.'};return {ok:false,message:r.error.message||'Couldn’t check that code.'};}
    var d=r.data||{};
    if(d.reason==='too_many')return {ok:false,limited:true,reason:'too_many',message:KR.disc.RATE_MSG,code:code};
    if(d.reason==='wrong_facility')return {ok:false,reason:'wrong_facility',facility:d.facility,message:d.message||('This code is only valid at '+(d.facility||'a specific facility')+'. Catalog packages aren’t tied to a facility, so it can’t be used on a pack sale.'),code:code};
    return {ok:!!d.ok,discount:Number(d.discount||0),subtotal:d.subtotal,list:d.list_amount,message:d.message||'',code:d.code||code,kind:d.kind,percent:d.percent,amount_off:d.amount_off,reason:d.reason||null};}
  catch(e){return {ok:false,message:String((e&&e.message)||e)};}};
KR.disc.NOT_ON='Discount codes aren’t switched on yet';

/* ---------- Sell: discount controls ---------- */
KR.sellCodeProduct=function(){var S=state.krSell;var it=(S.items||[]).find(function(i){return i.kind==='product'&&Number(i.price)>0&&!i.recurring;});return it?it.id:null;};
KR.sellDKind=function(k){var S=state.krSell;S.dkind=k;S.codeRes=null;if(k!=='amount'&&k!=='percent')S.discount=0;if(k!=='code')S.code='';if(k!=='none'){S.override='';}KR.drawSell();};
KR.sellApplyCode=async function(quiet){var S=state.krSell;S.codeRes=null;S.code=KR.disc.normCode(S.code);var code=S.code;if(!code){if(!quiet)KR.drawSell();return;}
  if(!KR.disc.codeOk(code)){S.codeRes={ok:false,malformed:true,message:KR.disc.FMT_MSG};if(!quiet)KR.drawSell();return;}
  S.codeBusy=true;if(!quiet)KR.drawSell();var r=await KR.disc.checkCode(code,S.client&&S.client.id,KR.sellCodeProduct());S.codeBusy=false;S.codeRes=r;KR.drawSell();};
KR.sellRecode=function(){var S=state.krSell;if(S&&S.dkind==='code'&&S.code)KR.sellApplyCode(true);};
KR.discHtml=function(S,T){var k=S.dkind||'none';var hasOv=T.b&&T.b.custom;var sel=function(v,l){return '<option value="'+v+'" '+(k===v?'selected':'')+'>'+l+'</option>';};
  var inp='';if(k==='amount')inp='<input type="number" min="0" step="0.01" placeholder="$ off" value="'+esc(S.discount||'')+'" onchange="KR.sellSet(\'discount\',this.value)" aria-label="Dollars off">';
  else if(k==='percent')inp='<input type="number" min="0" max="100" step="0.5" placeholder="% off" value="'+esc(S.discount||'')+'" onchange="KR.sellSet(\'discount\',this.value)" aria-label="Percent off">';
  else if(k==='code')inp='<input type="text" maxlength="30" placeholder="CODE" style="text-transform:uppercase" autocomplete="off" spellcheck="false" value="'+esc(S.code||'')+'" oninput="state.krSell.code=KR.disc.normCode(this.value);this.value=state.krSell.code" onkeydown="if(event.key===\'Enter\'){event.preventDefault();KR.sellApplyCode();}" aria-label="Discount code"><button class="btn btn-sm" type="button" onclick="KR.sellApplyCode()" '+(S.codeBusy?'disabled':'')+'>'+(S.codeBusy?'Checking…':'Apply')+'</button>';
  var msg='';if(k==='code'&&S.codeRes){var c=S.codeRes;msg=c.ok?'<div class="kr-dmsg ok">✓ '+esc(c.code)+' applies: −'+KR.money(c.discount)+' on one package</div>':'<div class="kr-dmsg bad">'+esc(c.message||'That code couldn’t be applied.')+(c.unavailable?' (waiting on the Client Portal schema)':'')+'</div>';}
  if(hasOv&&k==='none')msg='<div class="kr-dmsg">A custom total is set, so no discount is applied.</div>';
  return '<div class="field kr-disc"><label>Discount</label><div class="kr-disc-row"><select onchange="KR.sellDKind(this.value)" aria-label="Discount type">'+sel('none','None')+sel('amount','$ off')+sel('percent','% off')+sel('code','Code')+'</select>'+inp+'</div>'+msg+
    (k==='code'?'<div class="hint">A code takes its amount off one package in the sale. It is checked on the server again when you record the sale.</div>':'')+'</div>';};

/* ---------- Back Office: Discount Codes page (owners only) ---------- */
KR.dcLoc=function(l){return l==='SD'?'San Diego':(l==='KC'?'Kansas City (Lenexa + Overland Park)':'All locations');};
KR.disc.FACILITIES=[{id:'Lenexa - Refine KC',loc:'KC',label:'Lenexa'},{id:'Overland Park - Refine KC',loc:'KC',label:'Overland Park'},{id:'San Diego - Refine SD',loc:'SD',label:'San Diego'}];
KR.dcFacilities=function(loc){return KR.disc.FACILITIES.filter(function(f){return !loc||f.loc===loc;});};
KR.dcDrawFacility=function(){var D=KR._dcForm,el=document.getElementById('dc_fac');if(!el||!D)return;var loc=D.loc||'';var opts=KR.dcFacilities(loc);
  if(D.facility&&!opts.some(function(f){return f.id===D.facility;}))D.facility='';
  el.innerHTML='<option value="">Any facility'+(loc?' in '+esc(KR.dcLoc(loc)):'')+'</option>'+opts.map(function(f){return '<option value="'+esc(f.id)+'" '+(D.facility===f.id?'selected':'')+'>'+esc(f.label)+'</option>';}).join('');
  KR.dcFacWarn();};
KR.dcFacPicked=function(){var el=document.getElementById('dc_fac'),D=KR._dcForm;if(!D)return;D.facility=el?el.value:'';
  if(D.facility){var f=KR.disc.FACILITIES.find(function(x){return x.id===D.facility;});if(f&&!D.loc){D.loc=f.loc;var locEl=document.getElementById('dc_loc');if(locEl)locEl.value=f.loc;KR.dcDrawFacility();KR.dcDrawProducts();}}
  KR.dcFacWarn();};
KR.dcFacWarn=function(){var w=document.getElementById('dc_fac_warn');if(w)w.style.display=(KR._dcForm&&KR._dcForm.facility)?'block':'none';};
KR.dcStatus=function(c){var t=KR.disc.today();if(c.active===false)return ['off','Off'];if(c.starts_on&&String(c.starts_on)>t)return ['sched','Starts '+c.starts_on];if(c.expires_on&&String(c.expires_on)<t)return ['exp','Expired'];
  if(c.max_uses!=null&&Number(c.uses||0)>=Number(c.max_uses))return ['exp','Used up'];return ['on','On'];};
KR.dcValue=function(c){return c.kind==='percent'?(+Number(c.amount).toFixed(2))+'% off':KR.money(c.amount)+' off';};
KR.renderDiscounts=async function(){
  app.innerHTML='<div class="page-head"><div><h1>Discount Codes</h1><div class="hint">Create, edit, turn on or off, and see how often each code was used'+'</div></div><div><button class="btn btn-primary" id="dcNew" onclick="KR.dcEdit(null)">＋ New code</button></div></div><div id="krErr" class="kr-err" role="alert"></div><div id="dcBody"><div class="hint">Loading…</div></div>';
  var body=document.getElementById('dcBody');
  var own=await KR.isOwner();if(state.mod!=='discounts')return;
  if(!own){body.innerHTML='<div class="card"><div class="card-b"><div class="empty">Only owners (Christian, Kyle, Kaden) can manage discount codes.</div></div></div>';var nb=document.getElementById('dcNew');if(nb)nb.style.display='none';return;}
  var pr=await KR.disc.probe(true);var rows=[],lerr=null;
  try{var r=await sb.rpc(KR.disc.N.list);if(r.error)throw r.error;rows=r.data||[];}catch(e){lerr=e;}
  if(state.mod!=='discounts')return;
  var red=[];if(pr.portal){try{red=await KR.pageAll(KR.disc.N.redemptions,'id,code_id,code,order_table,order_id,client_id,family_root,product_id,list_amount,discount_amount,charged_amount,status,over_limit,created_at',function(b){return b.order('created_at',{ascending:false});},20000);}catch(e){red=[];}}
  KR._dc={rows:rows,red:red,pr:pr};
  var stat={};red.forEach(function(x){var s=stat[x.code_id]||(stat[x.code_id]={n:0,usd:0,last:null,over:0});if(x.status==='void')return;s.n++;s.usd+=Number(x.discount_amount||0);if(!s.last)s.last=x.created_at;if(x.over_limit)s.over++;});
  KR._dc.stat=stat;
  // names for family-scoped codes
  var famIds=rows.map(function(c){return c.family_root||c.client_id;}).filter(Boolean);KR._dc.names={};
  if(famIds.length){try{var cr=await sb.from('clients').select('id,first_name,last_name').in('id',famIds);(cr.data||[]).forEach(function(c){KR._dc.names[c.id]=KR.nm(c);});}catch(e){}}
  var banner='';
  if(!pr.portal)banner+='<div class="kr-test">🧪 <b>'+KR.disc.NOT_ON+'.</b> The shared discount tables from the Client Portal (extra code settings and the redemptions list) haven’t been applied, so usage counts show 0 and new settings can’t be saved. Existing codes below are read-only.</div>';
  else if(!pr.dc01)banner+='<div class="kr-test">🧪 <b>Creating and editing codes isn’t switched on yet.</b> The staff migration (dc01) is staged and needs Christian’s yes. You can still see usage.</div>';
  if(lerr)banner+='<div class="kr-err" style="display:block">Couldn’t load codes: '+esc(lerr.message||lerr)+'</div>';
  var nb2=document.getElementById('dcNew');if(nb2&&!(pr.portal&&pr.dc01)){nb2.disabled=true;nb2.title=KR.disc.NOT_ON;}
  var th='<tr><th>Code</th><th>Discount</th><th>Applies to</th><th>Dates</th><th>Uses</th><th>Taken off</th><th>Status</th><th></th></tr>';
  var trs=rows.map(function(c){var st=KR.dcStatus(c);var s=stat[c.id]||{n:0,usd:0};var used=Math.max(Number(c.uses||0),s.n);
    var scope=[];if(c.family_root||c.client_id)scope.push('<span class="kr-flag">'+(c.client_id&&!c.family_root?'One player':'One family')+': '+esc(KR._dc.names[c.family_root||c.client_id]||'selected')+'</span>');
    if(c.facility)scope.push('<span class="kr-flag cold">'+esc(c.facility)+'</span>');else scope.push('<span class="kr-flag cold">'+esc(KR.dcLoc(c.location))+'</span>');
    var np=(c.product_ids&&c.product_ids.length)||(c.product_id?1:0);scope.push('<span class="kr-flag cold">'+(np?np+' package'+(np>1?'s':''):'All packages')+'</span>');
    if(c.allow_recurring)scope.push('<span class="kr-flag">memberships too</span>');
    return '<tr><td><b>'+esc(c.code)+'</b>'+(c.note?'<div class="hint">'+esc(c.note)+'</div>':'')+'</td><td>'+esc(KR.dcValue(c))+(c.max_discount?'<div class="hint">max '+KR.money(c.max_discount)+'</div>':'')+'</td>'+
      '<td class="kr-scope">'+scope.join(' ')+'</td><td>'+(c.starts_on?esc(c.starts_on):'now')+' → '+(c.expires_on?esc(c.expires_on):'no end')+'</td>'+
      '<td>'+used+(c.max_uses!=null?' / '+c.max_uses:'')+(c.per_family_limit?'<div class="hint">'+c.per_family_limit+' per family</div>':'')+(s.over?'<div class="hint" style="color:#b91c1c">'+s.over+' over limit</div>':'')+'</td>'+
      '<td>'+KR.money(s.usd)+'</td><td><span class="kr-dstat '+st[0]+'">'+esc(st[1])+'</span></td>'+
      '<td class="kr-acts"><button class="btn btn-sm" onclick="KR.dcToggle(\''+c.id+'\','+(c.active===false?'true':'false')+')" '+(pr.dc01?'':'disabled')+'>'+(c.active===false?'Turn on':'Turn off')+'</button> <button class="btn btn-sm" onclick="KR.dcEdit(\''+c.id+'\')" '+(pr.dc01?'':'disabled')+'>Edit</button> <button class="btn btn-sm" onclick="KR.dcUsage(\''+c.id+'\')">Usage</button></td></tr>';}).join('');
  body.innerHTML=banner+'<div class="card"><div class="card-b" style="padding:0"><div class="kr-table-wrap"><table class="kr-table">'+th+(trs||'<tr><td colspan="8"><div class="empty" style="padding:18px">No discount codes yet.'+(pr.portal&&pr.dc01?' Tap “＋ New code” to make one.':'')+'</div></td></tr>')+'</table></div></div></div>'+
    '<div class="hint" style="margin-top:10px">The discount comes off the total first; the 3% card fee (credit cards only) is then charged on the discounted total. “Taken off” and “Uses” come from the redemptions list (voided redemptions are excluded from the dollars).</div>';};
KR.dcToggle=async function(id,on){var r=await sb.rpc(KR.disc.N.setActive,{p_id:id,p_active:on});if(r.error)return KR.err('Couldn’t change the code',r.error);KR.toast(on?'Code turned on':'Code turned off');KR.disc._probe=null;KR.renderDiscounts();};
KR.dcUsage=async function(id){var c=(KR._dc.rows||[]).find(function(x){return x.id===id;});if(!c)return;var list=(KR._dc.red||[]).filter(function(x){return x.code_id===id;});
  var ids=list.map(function(x){return x.client_id;}).filter(Boolean);var nm={};if(ids.length){try{var r=await sb.from('clients').select('id,first_name,last_name').in('id',ids.slice(0,200));(r.data||[]).forEach(function(x){nm[x.id]=KR.nm(x);});}catch(e){}}
  var tot=list.filter(function(x){return x.status!=='void';}).reduce(function(s,x){return s+Number(x.discount_amount||0);},0);
  KR.modal('Usage — '+esc(c.code),(KR._dc.pr.portal?'<div class="hint" style="margin-bottom:8px">'+list.filter(function(x){return x.status!=='void';}).length+' redemption(s) • '+KR.money(tot)+' taken off'+(c.max_uses!=null?' • '+Math.max(0,c.max_uses-Number(c.uses||0))+' use(s) left':'')+'</div>'+
    (list.length?'<div class="kr-table-wrap"><table class="kr-table"><tr><th>When</th><th>Client</th><th>Where</th><th>List</th><th>Off</th><th>Charged</th></tr>'+list.slice(0,100).map(function(x){return '<tr><td>'+esc(String(x.created_at||'').slice(0,10))+(x.status==='void'?' <span class="kr-flag">void</span>':'')+(x.over_limit?' <span class="kr-flag">over limit</span>':'')+'</td><td>'+esc(nm[x.client_id]||'—')+'</td><td>'+(x.order_table==='ro_staff_sales'?'Staff Sell':'Online order')+'</td><td>'+KR.money(x.list_amount)+'</td><td>−'+KR.money(x.discount_amount)+'</td><td>'+KR.money(x.charged_amount)+'</td></tr>';}).join('')+'</table></div>':'<div class="empty">Not used yet.</div>'):'<div class="empty">'+KR.disc.NOT_ON+' — the redemptions list isn’t applied yet.</div>'),'<button class="btn" onclick="closeModal()">Close</button>',640);};
/* ---- create / edit ---- */
KR.dcEdit=function(id){var pr=(KR._dc&&KR._dc.pr)||{};if(!(pr.portal&&pr.dc01))return KR.err(KR.disc.NOT_ON,'The Client Portal schema and the staff migration dc01 need to be applied first.');
  var c=id?(KR._dc.rows||[]).find(function(x){return x.id===id;}):null;var D=KR._dcForm={id:id||null,family:null,products:(c&&c.product_ids)||(c&&c.product_id?[c.product_id]:[]),loc:c?(c.location||''):'',facility:c&&c.facility||''};
  if(c&&(c.family_root||c.client_id)){D.family={id:c.client_id||c.family_root,root:c.family_root,name:KR._dc.names[c.family_root||c.client_id]||'selected family',playerOnly:!!(c.client_id&&!c.family_root)};}
  var v=function(x){return x==null?'':esc(x);};
  KR.modal(id?'Edit code':'New discount code',
   '<div class="kr-dcform">'+
   '<div class="grid2"><div class="field"><label>Code *</label><input id="dc_code" maxlength="30" style="text-transform:uppercase" value="'+v(c&&c.code)+'" placeholder="e.g. SPRING15"></div>'+
   '<div class="field"><label>Active</label><select id="dc_active"><option value="1" '+(!c||c.active!==false?'selected':'')+'>On</option><option value="0" '+(c&&c.active===false?'selected':'')+'>Off</option></select></div></div>'+
   '<div class="grid2"><div class="field"><label>Discount type *</label><select id="dc_kind"><option value="percent" '+(!c||c.kind==='percent'?'selected':'')+'>Percent off</option><option value="amount" '+(c&&c.kind==='amount'?'selected':'')+'>Dollars off</option></select></div>'+
   '<div class="field"><label>Amount * <span class="hint">(% or $)</span></label><input id="dc_amount" type="number" min="0" step="0.01" value="'+v(c&&c.amount)+'"></div></div>'+
   '<div class="grid2"><div class="field"><label>Starts <span class="hint">(optional — leave blank to start now)</span></label><input id="dc_start" type="date" value="'+v(c&&c.starts_on)+'"></div><div class="field"><label>Ends <span class="hint">(optional — leave blank for no expiry)</span></label><input id="dc_end" type="date" value="'+v(c&&c.expires_on)+'"></div></div>'+
   '<div class="grid2"><div class="field"><label>Max total uses <span class="hint">(optional — leave blank for unlimited)</span></label><input id="dc_max" type="number" min="1" step="1" placeholder="unlimited" value="'+v(c&&c.max_uses)+'"></div><div class="field"><label>Limit per family <span class="hint">(optional — leave blank for unlimited)</span></label><input id="dc_fam" type="number" min="1" step="1" placeholder="unlimited" value="'+v(c&&c.per_family_limit)+'"></div></div>'+
   '<div class="grid2"><div class="field"><label>Cap on dollars off <span class="hint">(optional)</span></label><input id="dc_cap" type="number" min="0" step="0.01" placeholder="no cap" value="'+v(c&&c.max_discount)+'"></div>'+
   '<div class="field"><label>Location</label><select id="dc_loc" onchange="KR._dcForm.loc=this.value;KR.dcDrawFacility();KR.dcDrawProducts()"><option value="">All locations</option><option value="KC" '+(c&&c.location==='KC'?'selected':'')+'>Kansas City (Lenexa + Overland Park)</option><option value="SD" '+(c&&c.location==='SD'?'selected':'')+'>San Diego</option></select></div></div>'+
   '<div class="field"><label>Facility <span class="hint">(optional — leave blank for any facility in the location)</span></label><select id="dc_fac" onchange="KR.dcFacPicked()"></select></div>'+
   '<div class="kr-dmsg" id="dc_fac_warn" style="display:none;margin:0 0 10px">Catalog packages are only tagged Kansas City or San Diego, not a specific facility. A facility-scoped code will not apply to a pack in Sell, POS or the Store. It will apply to a class or private at this facility once the session location is passed in.</div>'+
   '<div class="field"><label>Only one family <span class="hint">(optional)</span></label><div id="dc_famsel"></div></div>'+
   '<div class="field"><label>Only these packages <span class="hint">(none ticked = every non-membership package)</span></label><div id="dc_prods" class="kr-prodlist"></div></div>'+
   '<div class="field"><label><input type="checkbox" id="dc_rec" '+(c&&c.allow_recurring?'checked':'')+'> Also allow on memberships <span class="hint">(client checkout only; Sell never sells memberships)</span></label></div>'+
   '<div class="field"><label>Note <span class="hint">(staff only)</span></label><input id="dc_note" maxlength="300" value="'+v(c&&c.note)+'"></div>'+
   '<div id="dc_err" class="kr-err" role="alert"></div></div>',
   '<button class="btn" onclick="closeModal()">Cancel</button><button class="btn btn-primary" id="dc_save" onclick="KR.dcSave()">Save code</button>',620);
  KR.dcDrawFamily();KR.dcDrawFacility();KR.dcDrawProducts();};
KR.dcDrawFamily=function(){var D=KR._dcForm;var el=document.getElementById('dc_famsel');if(!el)return;
  el.innerHTML=D.family?'<div class="att"><div style="flex:1"><b>'+esc(D.family.name)+'</b> <span class="hint">'+(D.family.playerOnly?'this player only':'whole family')+'</span></div><button class="btn btn-sm" type="button" onclick="KR._dcForm.family=null;KR.dcDrawFamily()">Remove</button></div>':
   '<input type="search" class="kr-search" id="dc_famq" placeholder="Search a client name or email…" oninput="KR.dcFamFind(this.value)" autocomplete="off"><div id="dc_famres"></div>';};
KR.dcFamFind=function(v){clearTimeout(KR._dcT);KR._dcT=setTimeout(async function(){var box=document.getElementById('dc_famres');if(!box)return;var s=String(v||'').replace(/[,%()*]/g,' ').trim();if(s.length<2){box.innerHTML='';return;}
  var parts=s.split(/\s+/);var b=sb.from('clients').select('id,first_name,last_name,email,location,parent_id');b=parts.length>1?b.ilike('first_name','%'+parts[0]+'%').ilike('last_name','%'+parts.slice(1).join(' ')+'%'):b.or('first_name.ilike.%'+s+'%,last_name.ilike.%'+s+'%,email.ilike.%'+s+'%');
  var r=await b.limit(12);if(r.error){box.innerHTML='<div class="kr-err" style="display:block">'+esc(r.error.message)+'</div>';return;}KR._dcRows=r.data||[];
  box.innerHTML=KR._dcRows.map(function(c,i){return '<div class="att" style="cursor:pointer" onclick="KR.dcPickFamily('+i+')"><div style="flex:1"><b>'+esc(KR.nm(c))+'</b><div class="hint">'+esc(c.email||'')+' • '+esc(locShort(c.location)||'no location')+'</div></div></div>';}).join('')||'<div class="hint">No matches.</div>';},250);};
KR.dcPickFamily=async function(i){var c=KR._dcRows[i];if(!c)return;var root=c.parent_id||c.id;
  try{var r=await sb.rpc('rb_family_root',{p_client:c.id});if(!r.error&&r.data)root=r.data;}catch(e){}
  KR._dcForm.family={id:c.id,root:root,name:KR.nm(c)};KR.dcDrawFamily();};
KR.dcDrawProducts=function(){var D=KR._dcForm;var el=document.getElementById('dc_prods');if(!el)return;
  var items=STOREITEMS().filter(function(p){return !p.recurring&&(!D.loc||p.loc===D.loc);});var cats={};items.forEach(function(p){(cats[p.cat||'Other']=cats[p.cat||'Other']||[]).push(p);});
  el.innerHTML=Object.keys(cats).map(function(k){return '<div class="kr-pcat">'+esc(k)+'</div>'+cats[k].map(function(p){return '<label class="kr-pchk"><input type="checkbox" value="'+esc(p.id)+'" '+(D.products.indexOf(p.id)>=0?'checked':'')+' onchange="KR.dcProdTick(this)"> '+esc(p.name)+' <span class="hint">('+esc(p.loc)+' • '+(p.price?KR.money(p.price):'Free')+')</span></label>';}).join('');}).join('')||'<div class="hint">No packages for this location.</div>';};
KR.dcProdTick=function(el){var D=KR._dcForm;var i=D.products.indexOf(el.value);if(el.checked&&i<0)D.products.push(el.value);if(!el.checked&&i>=0)D.products.splice(i,1);};
KR.dcSave=async function(){var D=KR._dcForm;var g=function(id){var e=document.getElementById(id);return e?e.value.trim():'';};var num=function(x){return x===''?null:Number(x);};
  var code=g('dc_code').toUpperCase().replace(/\s+/g,'');var amt=Number(g('dc_amount'));var kind=g('dc_kind');var e=document.getElementById('dc_err');var bad=function(m){e.textContent=m;e.style.display='block';return false;};
  if(!/^[A-Z0-9_-]{3,30}$/.test(code))return bad('Code must be 3–30 letters, numbers, - or _.');if(!(amt>0)||(kind==='percent'&&amt>100))return bad('Enter a percent from 1 to 100, or a dollar amount above 0.');
  if(g('dc_start')&&g('dc_end')&&g('dc_start')>g('dc_end'))return bad('The end date is before the start date.');
  var mx=num(g('dc_max')),pf=num(g('dc_fam')),cap=num(g('dc_cap'));if((mx!=null&&!(mx>=1))||(pf!=null&&!(pf>=1))||(cap!=null&&!(cap>0)))return bad('Max uses and per-family limit must be 1 or more, and the cap above 0.');
  var btn=document.getElementById('dc_save');btn.disabled=true;
  var args={p_id:D.id,p_code:code,p_kind:kind,p_amount:amt,p_starts_on:g('dc_start')||null,p_expires_on:g('dc_end')||null,p_max_uses:mx,p_per_family_limit:pf,
    p_family_root:D.family&&!D.family.playerOnly?D.family.root:null,p_client_id:D.family&&D.family.playerOnly?D.family.id:null,p_location:g('dc_loc')||null,p_facility:g('dc_fac')||null,p_product_ids:D.products.length?D.products.slice():null,
    p_max_discount:cap,p_allow_recurring:!!(document.getElementById('dc_rec')||{}).checked,p_note:g('dc_note')||null,p_active:g('dc_active')!=='0'};
  var r=await sb.rpc(KR.disc.N.save,args);btn.disabled=false;
  if(r.error){if(KR.missingFn(r.error))return bad(KR.disc.NOT_ON+'.');return bad(/duplicate|unique/i.test(r.error.message||'')?'That code already exists.':(r.error.message||'Couldn’t save.'));}
  closeModal();KR.toast('Code saved',code);KR.disc._probe=null;KR.renderDiscounts();};
/* ---- nav: owners only ---- */
KR.navDisc=function(){var a=document.querySelector('#modnav a[data-mod="discounts"]');if(!a)return;
  KR.isOwner().then(function(own){if(own)a.removeAttribute('hidden');else a.setAttribute('hidden','');}).catch(function(){});};
KR.orig.render=render;render=function(){var o=KR.orig.render.apply(this,arguments);try{KR.navDisc();}catch(e){}return o;};window.render=render;

/* ---------- POS register: discount on package lines (quote only: card charging stays OFF) ---------- */
KR.posDisc=function(){return state.posDisc||(state.posDisc={kind:'none',value:'',code:'',res:null,busy:false});};
KR.posIsOwner=function(){if(KR._ownP===undefined){KR._ownP=KR.isOwner().then(function(o){KR._own=!!o;if(o&&state.mod==='pos'&&(state.krPos||'register')==='register')renderPOS();return o;}).catch(function(){KR._own=false;return false;});}return !!KR._own;};
KR.posPkgSub=function(){return CART.filter(function(i){return i.kind==='pkg'&&!(i.pkg&&i.pkg.recurring);}).reduce(function(s,i){return s+Number(i.price||0);},0);};
KR.posDiscCalc=function(){var D=KR.posDisc();if(!KR.posIsOwner()||D.kind==='none')return {discount:0,label:''};
  var b=KR.disc.calc(KR.posPkgSub(),D.kind,D.value,{codeDiscount:D.res&&D.res.ok?D.res.discount:0,method:'other'});return {discount:b.discount,label:'Discount ('+KR.disc.label(D.kind,D.value,b.discount,D.code)+')'};};
KR.posDiscKind=function(k){var D=KR.posDisc();D.kind=k;D.value='';D.code='';D.res=null;state.posQuote=null;renderPOS();};
KR.posDiscSet=function(v){var D=KR.posDisc();D.value=v;state.posQuote=null;renderPOS();};
KR.posDiscApply=async function(){var D=KR.posDisc();D.res=null;D.code=KR.disc.normCode(D.code);var first=CART.find(function(i){return i.kind==='pkg'&&!(i.pkg&&i.pkg.recurring)&&Number(i.price)>0;});
  if(!D.code||!KR.disc.codeOk(D.code)){D.res=!D.code?null:{ok:false,malformed:true,message:KR.disc.FMT_MSG};state.posQuote=null;renderPOS();return;}
  D.busy=true;renderPOS();
  D.res=await KR.disc.checkCode(D.code,state.posClient,first&&first.id);D.busy=false;state.posQuote=null;renderPOS();};
KR.posDiscHtml=function(){if(!KR.posIsOwner())return '';var D=KR.posDisc();var sel=function(v,l){return '<option value="'+v+'" '+(D.kind===v?'selected':'')+'>'+l+'</option>';};var inp='';
  if(D.kind==='amount')inp='<input type="number" min="0" step="0.01" placeholder="$ off" value="'+esc(D.value)+'" onchange="KR.posDiscSet(this.value)" aria-label="Dollars off">';
  else if(D.kind==='percent')inp='<input type="number" min="0" max="100" step="0.5" placeholder="% off" value="'+esc(D.value)+'" onchange="KR.posDiscSet(this.value)" aria-label="Percent off">';
  else if(D.kind==='code')inp='<input type="text" maxlength="30" placeholder="CODE" style="text-transform:uppercase" autocomplete="off" spellcheck="false" value="'+esc(D.code)+'" oninput="KR.posDisc().code=KR.disc.normCode(this.value);this.value=KR.posDisc().code" onkeydown="if(event.key===\'Enter\'){event.preventDefault();KR.posDiscApply();}" aria-label="Discount code"><button class="btn btn-sm" type="button" onclick="KR.posDiscApply()" '+(D.busy?'disabled':'')+'>'+(D.busy?'Checking…':'Apply')+'</button>';
  var msg=D.kind==='code'&&D.res?(D.res.ok?'<div class="kr-dmsg ok">✓ '+esc(D.res.code)+' applies: −'+KR.money(D.res.discount)+' on one package</div>':'<div class="kr-dmsg bad">'+esc(D.res.message||'')+(D.res.unavailable?' (waiting on the Client Portal schema)':'')+'</div>'):'';
  return '<div class="field kr-disc" style="margin:0 0 8px"><label>Discount on packages <span class="hint">(owners)</span></label><div class="kr-disc-row"><select onchange="KR.posDiscKind(this.value)" aria-label="Discount type">'+sel('none','None')+sel('amount','$ off')+sel('percent','% off')+sel('code','Code')+'</select>'+inp+'</div>'+msg+'</div>';};

/* ===================== DC: "Send to client" purchase offers (staff UI on Client Portal's rb_purchase_offers; DRAFT) =====================
   RPC names are Client Portal's (purchase-offers/sql/1-purchase-offers.sql): rb_offer_create / rb_offer_resend / rb_offer_cancel / rb_offer_staff_list.
   NOTHING is called until staff confirm; creating an offer EMAILS the family when EMAILS_LIVE is on. Reads (probe/list) never send anything.
   Price preview uses the SAME shared helper as Sell (KR.disc.calc): list - discount = their price; the card fee is added by the portal at checkout. */
KR.offer={N:{create:'rb_offer_create',resend:'rb_offer_resend',cancel:'rb_offer_cancel',list:'rb_offer_staff_list'},NOT_ON:'Send to client isn’t switched on yet'};
/* RPC names/args checked against purchase_offers_v1 (md5 02d7a8b9…): p_expires_at default null, p_send_email default true, staff = clive_is_staff(), no discount cap (v_staff_max_pct = 100). */
KR.offer.host=function(){return String(KR.offer._host||(typeof location!=='undefined'&&location.hostname)||'').toLowerCase();};
KR.offer.safeToSend=function(){var h=KR.offer.host();if(!h||h==='localhost'||h==='127.0.0.1')return true;return h==='booking.refinesoccer.com'||h==='www.booking.refinesoccer.com'||h==='refinesoccer.netlify.app';};
KR.offer.LIVE_BLOCK='This is a test copy of the site. Sending, resending and canceling are turned off here so a real family email can’t go out and the live offers table isn’t changed (client emails are live in production). Open booking.refinesoccer.com to send.';
/* One-line switch. false (this draft): Send / Resend stay off, tooltip "Offers coming soon"; the Offers list is readable and Cancel still works.
   true: staff can Send / Resend. Booking's offer checkout is already live, and client emails are LIVE, so a send will email a working Pay link. Flip this one line, rebuild, and draft-deploy. */
var OFFERS_LIVE=true;
KR.offer.LIVE=OFFERS_LIVE;
KR.offer.COMING='Offers coming soon';
KR.offer.canCreate=function(){return !!KR.offer.LIVE && KR.offer.safeToSend();};
KR.offer.sendDisabled=function(){return KR.offer.LIVE?'':'disabled title="Offers coming soon" aria-disabled="true"';};

KR.offer.emailText=function(em){em=em||{};var r=em.reason||(em.queued?'queued':'');
  return ({queued:'Email queued — the family gets a pay link within a few minutes.',already_queued:'An email for this link is already queued.',no_email:'No valid email on the family — copy the link and send it yourself.',
    region:'Kansas City client emails are off — copy the link and send it yourself.',not_requested:'No email sent (you chose link only).'})[r]||(em.queued?'Email queued.':'Email not sent ('+esc(r||'unknown')+').');};
KR.offer.statusClass=function(s){return s==='paid'?'on':(s==='pending'?'sched':(s==='canceled'||s==='expired'?'exp':''));};
KR.offer.probe=async function(){try{var r=await sb.rpc(KR.offer.N.list,{p_client:null,p_status:null,p_limit:1});   /* read-only */
  if(r.error)return KR.missingFn(r.error)?{on:false}:{on:false,error:r.error.message};return {on:true};}catch(e){return {on:false,error:String(e&&e.message||e)};}};
KR.offer.pkgs=function(client){return STOREITEMS().filter(function(p){return !p.recurring&&Number(p.price)>0&&(client&&client.location?KR.region(client.location)===p.loc:staffLocRegionOK(p.loc));});};
KR.offerOpen=async function(clientId,productId){
  if(!KR.offer.LIVE){if(KR.toast)KR.toast(KR.offer.COMING);return;}
  var F=KR._of={key:(window.crypto&&crypto.randomUUID)?crypto.randomUUID():('k'+Date.now()+Math.random().toString(16).slice(2)),client:null,productId:productId||'',kind:'none',value:'',note:'',exp:'none',expDate:'',email:true,busy:false,sent:null,on:null};
  if(clientId!=null&&clientId!==''){try{var r=await sb.from('clients').select('id,first_name,last_name,email,phone,location,parent_id').eq('id',clientId).maybeSingle();if(r.data)F.client=r.data;}catch(e){}}
  if(typeof surLoad==='function'&&typeof SUR!=='undefined'&&!SUR.loaded){try{await surLoad();}catch(e){}}
  KR.offerDraw();var p=await KR.offer.probe();F.on=p;KR.offerDraw();};
KR.offerPrice=function(){var F=KR._of;var p=STOREITEMS().find(function(x){return String(x.id)===String(F.productId);});if(!p)return null;
  var pct=(typeof SUR!=='undefined'&&SUR.enabled)?SUR.pct:0;var v=Number(F.value)||0;
  var b=KR.disc.calc(p.price,F.kind==='none'?'none':F.kind,v,{method:'card',feePct:pct});
  var bad=null;if(F.kind==='percent'&&!(v>0&&v<100))bad='Percent off must be above 0 and below 100.';if(F.kind==='amount'&&!(v>0&&v<p.price))bad='Dollars off must be above $0 and below the price.';
  return {p:p,b:b,bad:bad,pct:pct};};
KR.offerDraw=function(){var F=KR._of;if(!F)return;var c=F.client;var pk=KR.offer.pkgs(c);var pr=KR.offerPrice();var m=KR.money;
  if(F.sent){KR.modal('Offer sent to '+esc(c?KR.nm(c):'client'),KR.offerSentHtml(F.sent),'<button class="btn btn-primary" onclick="closeModal();if(state.mod===\'pos\'&&state.krPos===\'offers\')renderPOS();">Done</button>',560);return;}
  var liveOk=KR.offer.safeToSend();
  var banner=(!liveOk?'<div class="kr-test">⚠️ <b>'+KR.offer.LIVE_BLOCK+'</b></div>':'')+(F.on&&!F.on.on?'<div class="kr-test">🧪 <b>'+KR.offer.NOT_ON+'.</b> The shared offers table and functions from the Client Portal haven’t been applied, so nothing can be sent yet.'+(F.on.error?' ('+esc(F.on.error)+')':'')+'</div>':'');
  var cl=c?'<div class="att"><div style="flex:1"><b>'+esc(KR.nm(c))+'</b> <span class="locbadge">'+KR.region(c.location)+'</span><div class="hint">'+esc(c.email||'no email on file')+'</div></div><button class="btn btn-sm" type="button" onclick="KR._of.client=null;KR.offerDraw()">Change</button></div>':
    '<input type="search" class="kr-search" id="of_q" placeholder="Search client name, email or phone…" oninput="KR.offerFind(this.value)" autocomplete="off"><div id="of_res"></div><div class="hint" style="margin-top:6px">Pick the player who gets the credits. The pay link goes to the family’s email.</div>';
  var opts='<option value="">Choose a package…</option>'+pk.map(function(p){return '<option value="'+esc(p.id)+'" '+(String(F.productId)===String(p.id)?'selected':'')+'>'+esc(p.name)+' ('+p.loc+') — '+m(p.price)+'</option>';}).join('');
  var prev='';if(pr){var lab='Discount ('+KR.disc.label(F.kind,F.value,pr.b.discount)+')';
    prev='<div class="cart-f" style="margin-top:8px;border:1px solid var(--line,#e3e7ef);border-radius:8px;padding:8px 12px">'+
      '<div class="cart-row"><span class="ci">'+esc(pr.p.name)+'</span><span>'+m(pr.p.price)+'</span><span></span></div>'+
      (pr.b.discount>0?'<div class="cart-row"><span class="ci">'+esc(lab)+'</span><span>−'+m(pr.b.discount)+'</span><span></span></div>':'')+
      '<div class="cart-tot"><span>Their price</span><span>'+m(pr.b.discounted)+'</span></div>'+
      '<div class="hint kr-feehint">'+(pr.pct>0?'At checkout the portal adds the '+(+pr.pct.toFixed(2))+'% credit-card fee on this discounted price (about '+m(pr.b.fee)+' for a credit card; none for debit or account credit). The server sets the final fee.':'The portal adds any card fee at checkout.')+'</div>'+
      (pr.bad?'<div class="kr-dmsg bad">'+esc(pr.bad)+'</div>':'')+'</div>';}
  var dsel=function(v,l){return '<option value="'+v+'" '+(F.kind===v?'selected':'')+'>'+l+'</option>';};
  var dinp=F.kind==='amount'?'<input type="number" min="0" step="0.01" placeholder="$ off" value="'+esc(F.value)+'" oninput="KR._of.value=this.value" onchange="KR.offerDraw()" aria-label="Dollars off">':(F.kind==='percent'?'<input type="number" min="0" max="99.99" step="0.5" placeholder="% off" value="'+esc(F.value)+'" oninput="KR._of.value=this.value" onchange="KR.offerDraw()" aria-label="Percent off">':'');
  var can=!F.busy&&c&&pr&&!pr.bad&&F.on&&F.on.on&&liveOk&&KR.offer.LIVE;
  KR.modal('Send to client',banner+'<div class="kr-dcform">'+
    '<div class="field"><label>Client *</label>'+cl+'</div>'+
    '<div class="field"><label>Package *</label><select id="of_prod" onchange="KR._of.productId=this.value;KR.offerDraw()">'+opts+'</select></div>'+
    '<div class="field kr-disc"><label>Discount <span class="hint">(optional, off the price before any card fee)</span></label><div class="kr-disc-row"><select onchange="KR._of.kind=this.value;KR._of.value=\'\';KR.offerDraw()" aria-label="Discount type">'+dsel('none','None')+dsel('amount','$ off')+dsel('percent','% off')+'</select>'+dinp+'</div></div>'+prev+
    '<div class="field" style="margin-top:10px"><label>Message to the family <span class="hint">(optional, shown on the card and in the email)</span></label><textarea id="of_note" maxlength="500" rows="2" oninput="KR._of.note=this.value">'+esc(F.note)+'</textarea></div>'+
    '<div class="field"><label>Expires <span class="hint">(optional — leave blank for no expiry)</span></label><input type="date" id="of_exp" value="'+esc(F.expDate)+'" onchange="KR._of.expDate=this.value;KR.offerDraw()"></div>'+
    '<div class="field"><label><input type="checkbox" id="of_email" '+(F.email?'checked':'')+' onchange="KR._of.email=this.checked;KR.offerDraw()"> Email the family a pay link</label><div class="hint">'+(F.email?'The offer also appears as a card in their portal. Sending emails the family a pay link'+(c&&KR.region(c.location)==='KC'?' (Kansas City client emails are currently off, so you’ll get a link to send yourself)':'')+'.':'Link only: the offer shows as a card in their portal; you copy the link yourself.')+'</div></div>'+
    '<div id="of_err" class="kr-err" role="alert"></div></div>',
    '<button class="btn" onclick="closeModal()">Cancel</button><button class="btn btn-primary" id="of_send" onclick="KR.offerSend()" '+(can?'':'disabled')+'>'+(F.busy?'Sending…':'Send offer')+'</button>',600);};
KR.offerFind=function(v){clearTimeout(KR._ofT);KR._ofT=setTimeout(async function(){var box=document.getElementById('of_res');if(!box)return;var s=String(v||'').replace(/[,%()*]/g,' ').trim();if(s.length<2){box.innerHTML='';return;}
  var parts=s.split(/\s+/);var b=sb.from('clients').select('id,first_name,last_name,email,phone,location,parent_id');b=parts.length>1?b.ilike('first_name','%'+parts[0]+'%').ilike('last_name','%'+parts.slice(1).join(' ')+'%'):b.or('first_name.ilike.%'+s+'%,last_name.ilike.%'+s+'%,email.ilike.%'+s+'%,phone.ilike.%'+s+'%');
  var r=await b.limit(12);if(r.error){box.innerHTML='<div class="kr-err" style="display:block">'+esc(r.error.message)+'</div>';return;}KR._ofRows=(r.data||[]).filter(function(c){return staffLocMatches(c.location);});
  box.innerHTML=KR._ofRows.map(function(c,i){return '<div class="att" style="cursor:pointer" onclick="KR.offerPick('+i+')"><div style="flex:1"><b>'+esc(KR.nm(c))+'</b><div class="hint">'+esc(c.email||'')+' • '+esc(locShort(c.location)||'no location')+'</div></div></div>';}).join('')||'<div class="hint">No matches'+staffLocHint()+'.</div>';},250);};
KR.offerPick=function(i){var F=KR._of;F.client=KR._ofRows[i];if(F.productId&&!KR.offer.pkgs(F.client).some(function(p){return String(p.id)===String(F.productId);}))F.productId='';KR.offerDraw();};
KR.offerExpiry=function(F){if(!F.expDate)return null;return new Date(F.expDate+'T23:59:59').toISOString();};
KR.offerSend=async function(){var F=KR._of;if(F.busy||F.sent)return;var pr=KR.offerPrice();var e=document.getElementById('of_err');var bad=function(msg){if(e){e.textContent=msg;e.style.display='block';}return false;};
  if(!KR.offer.LIVE)return bad(KR.offer.COMING);if(!KR.offer.safeToSend())return bad(KR.offer.LIVE_BLOCK);if(!F.client||!pr)return bad('Pick a client and a package.');if(pr.bad)return bad(pr.bad);var exp=KR.offerExpiry(F);if(exp&&new Date(exp)<=new Date())return bad('The expiry must be in the future.');
  var fam=KR.nm(F.client);
  if(!confirm('Send this offer to '+fam+'?\n\n'+pr.p.name+'\nPrice '+KR.money(pr.p.price)+(pr.b.discount>0?'\nDiscount −'+KR.money(pr.b.discount)+'\nTheir price '+KR.money(pr.b.discounted):'')+'\n(card fee, if any, is added at checkout on the discounted price)\n\n'+(F.email?'This EMAILS the family a pay link (client emails are LIVE for San Diego).':'No email: link only.')))return;
  F.busy=true;KR.offerDraw();
  var r=await sb.rpc(KR.offer.N.create,{p_client:F.client.id,p_product:pr.p.id,p_discount_type:F.kind,p_discount_value:F.kind==='none'?0:Number(F.value),p_note:(F.note||'').trim()||null,p_expires_at:exp,p_shared:null,p_send_email:!!F.email,p_key:F.key});
  F.busy=false;
  if(r.error){KR.offerDraw();if(KR.missingFn(r.error)){F.on={on:false};return KR.offerDraw();}return bad(r.error.message||'Couldn’t send.');}
  var d=r.data||{};if(!d.ok){KR.offerDraw();return bad(d.message||('Couldn’t send ('+(d.code||'error')+').'));}
  F.sent=d;KR.bust();KR.offerDraw();};
KR.offerSentHtml=function(d){var m=KR.money;return '<div class="kr-banner">✅ Offer created — '+m(d.final_price)+(d.discount_amount>0?' <span class="hint">(list '+m(d.base_price)+', −'+m(d.discount_amount)+')</span>':'')+'.'+(d.replayed?' <b>This was already sent (double-click protection) — no second email.</b>':'')+'</div>'+
  '<div class="hint" style="margin-bottom:8px">'+KR.offer.emailText(d.email)+'</div>'+
  (d.pay_url?'<div class="field"><label>Pay link</label><div class="kr-disc-row"><input type="text" readonly value="'+esc(d.pay_url)+'" onclick="this.select()"><button class="btn btn-sm" onclick="KR.copy(\''+esc(d.pay_url)+'\',\'Pay link\')">Copy</button></div><div class="hint">Anyone with the link can see the package and price, but paying needs the family to sign in.</div></div>':'<div class="hint">The link isn’t shown again; use Resend on the Offers tab for a new one.</div>');};
/* ---- Offers tab (POS → Offers): status + resend + cancel ---- */
KR.renderOffers=async function(el){var f=state.krOffF||'';var liveOk=KR.offer.safeToSend();
  el.innerHTML=(liveOk?'':'<div class="kr-test">⚠️ <b>'+KR.offer.LIVE_BLOCK+'</b></div>')+'<div class="kr-chiprow">'+[['','All'],['pending','Pending'],['paid','Paid'],['canceled','Canceled'],['expired','Expired']].map(function(x){return '<button class="kr-chip'+(f===x[0]?' on':'')+'" onclick="state.krOffF=\''+x[0]+'\';renderPOS()">'+x[1]+'</button>';}).join('')+'<span style="flex:1"></span><button class="btn btn-primary btn-sm" '+KR.offer.sendDisabled()+' onclick="KR.offerOpen()">＋ Send to client</button></div>'+(KR.offer.LIVE?'':'<div class="kr-test">Offers coming soon — Send and Resend are off (OFFERS_LIVE is false). Checkout is live; nothing is emailed until this flag is turned on. You can still review offers and cancel one that’s pending.</div>')+'<div id="ofBody"><div class="hint">Loading…</div></div>';
  var body=document.getElementById('ofBody');var r;try{r=await sb.rpc(KR.offer.N.list,{p_client:null,p_status:f||null,p_limit:200});}catch(e){r={error:e};}
  if(state.mod!=='pos'||state.krPos!=='offers')return;
  if(r.error){body.innerHTML=KR.missingFn(r.error)?'<div class="kr-test">🧪 <b>'+KR.offer.NOT_ON+'.</b> The shared offers table and functions from the Client Portal haven’t been applied yet. Nothing has been sent.</div>':'<div class="kr-err" style="display:block">Couldn’t load offers: '+esc(r.error.message||r.error)+'</div>';return;}
  var d=r.data||{};var rows=(d.offers||[]).filter(function(o){return staffLocRegionOK(o.location);});KR._offRows=rows;var m=KR.money;
  var tr=rows.map(function(o,i){var pend=o.status==='pending';var when=function(t){return t?esc(String(t).slice(0,10)):'—';};
    return '<tr><td>'+when(o.created_at)+'</td><td><b>'+esc(o.player||'—')+'</b>'+(o.family&&o.family!==o.player?'<div class="hint">family: '+esc(o.family)+'</div>':'')+'</td><td>'+esc(o.package||'')+' <span class="hint">('+esc(o.location||'')+')</span></td>'+
      '<td>'+m(o.base_price)+'</td><td>'+(Number(o.discount_amount)>0?'−'+m(o.discount_amount)+'<div class="hint">'+(o.discount_type==='percent'?(+Number(o.discount_value)).toString()+'%':'$')+'</div>':'—')+'</td><td><b>'+m(o.final_price)+'</b></td>'+
      '<td><span class="kr-dstat '+KR.offer.statusClass(o.status)+'">'+esc(o.status)+'</span>'+(o.status==='paid'?'<div class="hint">'+when(o.paid_at)+'</div>':'')+(o.emailed_at?'<div class="hint">emailed '+when(o.emailed_at)+'</div>':'')+'</td>'+
      '<td>'+(o.expires_at?when(o.expires_at):'none')+'</td><td class="kr-acts">'+(pend&&liveOk?(KR.offer.LIVE?'<button class="btn btn-sm" onclick="KR.offerResend('+i+')">Resend</button> ':'')+'<button class="btn btn-sm" onclick="KR.offerCancel('+i+')">Cancel</button>':'')+'</td></tr>';}).join('');
  body.innerHTML='<div class="card"><div class="card-b" style="padding:0"><div class="kr-table-wrap"><table class="kr-table"><tr><th>Sent</th><th>Player</th><th>Package</th><th>List</th><th>Discount</th><th>Their price</th><th>Status</th><th>Expires</th><th></th></tr>'+
    (tr||'<tr><td colspan="9"><div class="empty" style="padding:18px">No offers'+(f?' with that status':' yet')+'. Tap “＋ Send to client” to push a package.</div></td></tr>')+'</table></div></div></div><div class="hint" style="margin-top:8px">Their price is the discounted price; the card fee (if any) is added at checkout. A paid offer can’t be canceled (refunds use the normal refund flow).</div>';};
KR.offerResend=async function(i){var o=KR._offRows[i];if(!o)return;if(!KR.offer.LIVE)return KR.err('Not sent',{message:KR.offer.COMING});if(!KR.offer.safeToSend())return KR.err('Not sent',{message:KR.offer.LIVE_BLOCK});if(!confirm('Send a NEW pay link to the family for '+(o.package||'this package')+'?\n\nThis emails them again (SD emails are live) and the old link stops working.'))return;
  var r=await sb.rpc(KR.offer.N.resend,{p_offer:o.id,p_send_email:true});if(r.error)return KR.err('Couldn’t resend',r.error);var d=r.data||{};
  if(!d.ok)return KR.err('Not resent',{message:d.code==='too_soon'?(d.message||'Wait a minute before sending again.'):d.code==='not_pending'?'That offer is '+(d.status||'no longer pending')+'.':'Offer not found.'});
  KR.modal('New link sent',KR.offerSentHtml(d),'<button class="btn btn-primary" onclick="closeModal();renderPOS()">Done</button>',560);};
KR.offerCancel=async function(i){var o=KR._offRows[i];if(!o)return;if(!KR.offer.safeToSend())return KR.err('Not canceled',{message:KR.offer.LIVE_BLOCK});var why=prompt('Cancel this offer for '+(o.player||'the family')+' ('+(o.package||'')+')? Optional reason (kept in the note):','');if(why===null)return;
  var r=await sb.rpc(KR.offer.N.cancel,{p_offer:o.id,p_reason:why||null});if(r.error)return KR.err('Couldn’t cancel',r.error);var d=r.data||{};
  if(!d.ok)return KR.err('Not canceled',{message:d.code==='already_paid'?'Already paid — use the refund flow.':(d.message||'Offer not found.')});
  KR.toast('Offer canceled',d.payment_in_flight?'The family has a payment open; if it goes through the offer will show Paid and the pack is delivered.':'');renderPOS();};

/* ---------- styles (staff/owner views only) ---------- */
(function(){if(document.getElementById('krStyles'))return;var s=document.createElement('style');s.id='krStyles';s.textContent=[
'.kr-tabs{display:flex;gap:6px;margin:0 0 14px;flex-wrap:wrap}.kr-tabs button{border:1px solid var(--line,#e3e7ef);background:#fff;border-radius:999px;padding:7px 14px;font-weight:600;cursor:pointer;font-size:13px}.kr-tabs button.active{background:var(--ink,#111);color:#fff;border-color:var(--ink,#111)}',
'.kr-disc-row{display:flex;gap:6px;align-items:center}.kr-disc-row select{flex:0 0 108px}.kr-disc-row input{flex:1;min-width:0}.kr-dmsg{font-size:12px;margin-top:4px}.kr-dmsg.ok{color:#15803d;font-weight:600}.kr-dmsg.bad{color:#b91c1c}.kr-feehint{margin:6px 0 2px;font-size:11.5px}',
'.kr-dstat{display:inline-block;font-size:11px;font-weight:700;border-radius:999px;padding:2px 9px;background:#f1f3f7;color:#6b7280;white-space:nowrap}.kr-dstat.on{background:#e3f6e8;color:#15803d}.kr-dstat.sched{background:#fff3cd;color:#8a5a00}.kr-dstat.exp{background:#fdecec;color:#9b1c1c}',
'.kr-prodlist{max-height:190px;overflow:auto;border:1px solid var(--line,#e3e7ef);border-radius:8px;padding:6px 10px}.kr-pcat{font-size:11px;font-weight:800;text-transform:uppercase;color:#6b7280;margin:6px 0 2px}.kr-pchk{display:block;font-size:13px;padding:2px 0;font-weight:500}',
'.kr-scope{white-space:normal;min-width:170px;max-width:280px;line-height:2}.kr-scope .kr-flag{display:inline-block;margin:0 3px 2px 0}.kr-acts{white-space:nowrap}',
'#modnav a[hidden],.nav-more-menu a[hidden]{display:none !important}.kr-dcform .grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:8px}@media(max-width:560px){.kr-dcform .grid2{grid-template-columns:1fr}}',
'.kr-err{display:none;background:#fdecec;color:#9b1c1c;border:1px solid #f5c2c2;border-radius:8px;padding:8px 12px;margin:0 0 12px;font-size:13px}',
'.kr-banner{background:#eef6ee;border:1px solid #cfe8cf;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:13px}.kr-test{background:#fff7e6;border:1px solid #ffe1a6;border-radius:8px;padding:8px 12px;margin-bottom:12px;font-size:13px}',
'.kr-acts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}.kr-ell{overflow:hidden;text-overflow:ellipsis}.kr-low .kr-ell{white-space:nowrap}',
'.kr-filters{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end}.kr-filters .field{min-width:150px}.kr-chks{display:flex;gap:12px;align-items:center;padding-bottom:8px}.kr-chk{display:inline-flex;gap:6px;align-items:center;font-size:13px}',
'.kr-table-wrap{overflow-x:auto;overflow-y:auto;-webkit-overflow-scrolling:touch;max-width:100%}.kr-table{width:max-content;min-width:100%;border-collapse:collapse;font-size:13px}.kr-table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:var(--ink-3,#6b7280);padding:6px 8px;border-bottom:1px solid var(--line,#e3e7ef);white-space:nowrap}.kr-table td{padding:7px 8px;border-bottom:1px solid #f1f3f7;vertical-align:top}',
'.kr-schedbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:-4px 0 12px}.kr-togs{display:flex;gap:6px}.kr-tog{border:1px solid var(--line,#e3e7ef);background:#fff;border-radius:999px;padding:6px 12px;font-size:13px;font-weight:600;cursor:pointer;opacity:.55}.kr-tog.on{opacity:1}.kr-tog.k-cls.on{border-color:#2e7dff;color:#2e7dff}.kr-tog.k-pv.on{border-color:#7c3aed;color:#7c3aed}.kr-tog.k-av.on{border-color:#16a34a;color:#16a34a}.kr-coach{font-size:13px;display:flex;gap:6px;align-items:center}',
'.kr-mi{font-size:11px;line-height:1.3;padding:2px 4px;border-radius:4px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-left:3px solid #2e7dff;background:#f3f7ff}.kr-mi.k-pv{border-color:#7c3aed;background:#f5f0ff}.kr-mi.k-av{border-color:#16a34a;background:#effaf2}.kr-mi.full .kr-mm{color:#b91c1c;font-weight:700}.kr-mi.off{text-decoration:line-through;opacity:.6}.kr-mc{color:#6b7280}.kr-mm{float:right;color:#374151;font-weight:600}.kr-more{font-size:11px;color:#6b7280;margin-top:2px}',
'.mcell .mcounts{display:block}.kr-agenda{display:none}.evt.kr-av{border-left:3px solid #16a34a;background:#effaf2}',
'@media (max-width:760px){.monthbody .mcell .kr-mi,.monthbody .mcell .kr-more{display:none}.kr-agenda{display:block;margin-top:12px}.kr-ag-day{margin-bottom:10px}.kr-ag-h{font-weight:700;font-size:13px;margin-bottom:2px;cursor:pointer}.kr-agenda .kr-mi{font-size:13px;white-space:normal;padding:5px 8px}}',
'.kr-ci-head{display:flex;gap:6px;align-items:center}.kr-ci-head input[type=date]{padding:6px 8px;border:1px solid var(--line,#e3e7ef);border-radius:8px}.kr-search{width:100%;padding:10px 12px;border:1px solid var(--line,#e3e7ef);border-radius:10px;font-size:15px}',
'.kr-ci-card{margin-bottom:12px}.kr-ci-row{display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid #f1f3f7;flex-wrap:wrap}.kr-ci-nm{flex:1;min-width:140px;font-weight:600}.kr-ci-st{min-width:100px}',
'#krBcSend:disabled,#krBcTestBtn:disabled,.kr-sellcart .btn:disabled{opacity:.5;cursor:not-allowed}.kr-bc-test{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.kr-bc-test input[type=email]{flex:1;min-width:180px;max-width:360px}.kr-bc-layout{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(280px,.95fr);gap:16px;align-items:start}.kr-bc-preview-wrap{border:1px solid var(--line,#e3e7ef);border-radius:12px;overflow:hidden;background:#f4f6f9}.kr-bc-preview-h{display:flex;justify-content:space-between;gap:8px;align-items:baseline;padding:10px 12px;background:#fff;border-bottom:1px solid var(--line,#e3e7ef);font-weight:700}.kr-bc-preview{display:block;width:100%;max-width:100%;height:560px;border:0;background:#f4f6f9;overflow:auto}@media (max-width:980px){.kr-bc-layout{grid-template-columns:1fr}.kr-bc-preview{height:480px}}.kr-sellcart .cart-b{max-height:none;overflow:visible}.field label.kr-radio,.kr-radio{display:flex;gap:8px;align-items:center;padding:4px 0;font-size:14px;font-weight:500;text-transform:none;letter-spacing:0;color:inherit;cursor:pointer}.field .kr-radio input[type=radio],.kr-radio input[type=radio]{width:auto;min-width:0;height:auto;flex:0 0 auto;margin:0;padding:0}.kr-radio.dis{opacity:.5}.pos-item.kr-dis{opacity:.5}.kr-sdnote{margin:8px 0}',
'.kr-chiprow{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;align-items:center}.kr-chip{border:1px solid var(--line,#e3e7ef);background:#fff;border-radius:999px;padding:5px 11px;font-size:12px;font-weight:600;cursor:pointer}.kr-chip.on{background:#111;color:#fff;border-color:#111}.kr-sep{width:1px;height:20px;background:#e3e7ef;margin:0 4px}',
'.kr-barcell{width:90px}.kr-bar{display:inline-block;height:8px;border-radius:4px;background:#2e7dff;min-width:2px}.kr-up{color:#15803d;font-weight:700}.kr-down{color:#b91c1c;font-weight:700}.kr-flag{font-size:10px;background:#fff3cd;color:#8a5a00;border-radius:999px;padding:1px 6px;margin-left:4px;white-space:nowrap}.kr-flag.cold{background:#f1f3f7;color:#6b7280}',
'.kr-segs{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;margin-bottom:16px}.kr-seg-n{font-size:26px;font-weight:800}',
'.kr-bcn{font-size:18px;font-weight:700;padding-top:6px}.kr-ret{font-size:11px;margin-top:4px;font-weight:600}.kr-ret.yes{color:#15803d}.kr-ret.no{color:#6b7280}.kr-lead-acts{display:flex;gap:4px;margin-top:6px;flex-wrap:wrap}.kcol.kr-over{outline:2px dashed #2e7dff}',
'.kr-merge-tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.kr-merge-tags .kr-chip{font-family:ui-monospace,Menlo,monospace;font-size:11px;min-height:36px}',
'.kr-staff-cards{display:none}.kr-staff-card{padding:12px 14px;border-bottom:1px solid #f1f3f7}.kr-staff-card-h{display:flex;justify-content:space-between;gap:8px;align-items:center}.kr-staff-card-pay{display:flex;justify-content:space-between;margin-top:6px;font-size:14px}@media(max-width:760px){.kr-staff-table{display:none}.kr-staff-cards{display:block}.card-h{flex-wrap:wrap;gap:6px}.card-h .hint{float:none;display:block;width:100%;font-weight:500;text-transform:none;letter-spacing:0}}',
'#krAcBody input[type=text],#krAcBody input[type=email],#krAcBody textarea,#krBcCard input[type=text],#krBcCard input[type=email],#krBcCard textarea{width:100%;max-width:none;padding:10px 12px;border:1px solid var(--line,#e3e7ef);border-radius:9px;font:inherit;font-size:14px;background:#fff}',
'@media (max-width:760px){.kr-tabs{overflow-x:auto;flex-wrap:nowrap}.kr-tabs button{white-space:nowrap}.kr-acts .btn{padding:6px 8px}.kr-low{flex-wrap:wrap}.kr-low .kr-acts{width:100%;justify-content:flex-start}.kr-filters .field{min-width:46%;flex:1}}'
].join('\n');document.head.appendChild(s);})();
})();
