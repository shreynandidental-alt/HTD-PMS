/* =====================================================================
   HT Neo AI — the PMS's AI command center (sidebar → Neo AI, Ctrl+K).
   Loaded after index.html's main script and uses its helpers
   (dbGetAll, dbPut, openSheet, aiRequest, openWhatsAppComposer, …).
   Written for old iPads too (iOS 12): no ?. / ?? / class fields.
   Features: Hey HT command bar · Ambient scribe · Lost-revenue radar ·
   Treatment explainer · No-show predictor 2.0 · Mission control ·
   Morning briefing · Inventory autopilot · 3D tooth timeline ·
   X-ray second look.
   ===================================================================== */
(function(){
"use strict";
var NEO = window.NEO = window.NEO || {};
NEO.F = {};

// ---------- small helpers ----------
var $ = function(id){ return document.getElementById(id); };
var esc = function(s){ return escapeHtml(s==null? "" : String(s)); };
var escA = function(s){ return escapeAttr(s==null? "" : String(s)); };
var sleep = function(ms){ return new Promise(function(r){ setTimeout(r, ms); }); };
NEO.money = function(n){ return "₹" + Math.round(Number(n)||0).toLocaleString("en-IN"); };
NEO.canFin = function(){ try{ return currentUserIsAdmin || canAccessModule("financial"); }catch(e){ return false; } };
NEO.today = function(){ return toDateKey(new Date()); };
NEO.addDays = function(key, n){ var d = new Date(key+"T12:00:00"); d.setDate(d.getDate()+n); return toDateKey(d); };
NEO.t12 = function(hm){ var m = /^(\d{1,2}):(\d{2})/.exec(String(hm||"")); if(!m) return ""; var h = +m[1]; var ap = h>=12? "PM":"AM"; h = h%12||12; return h+":"+m[2]+" "+ap; };
NEO.mins = function(hm){ var m = /^(\d{1,2}):(\d{2})/.exec(String(hm||"")); return m? (+m[1])*60 + (+m[2]) : null; };
NEO.nowMins = function(){ var d = new Date(); return d.getHours()*60 + d.getMinutes(); };
NEO.initials = function(n){ var p = String(n||"?").trim().split(/\s+/); return ((p[0]||"?")[0] + (p.length>1? p[p.length-1][0] : "")).toUpperCase(); };
NEO.num = function(p){ return p ? (p.whatsappNumber || p.mobile || "") : ""; };
NEO.fmtDate = function(d){ try{ return new Date(d).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"}); }catch(e){ return ""; } };
NEO.dayLabel = function(key){ var t = NEO.today(); if(key===t) return "Today"; if(key===NEO.addDays(t,1)) return "Tomorrow"; try{ return new Date(key+"T12:00:00").toLocaleDateString("en-IN",{weekday:"short",day:"numeric",month:"short"}); }catch(e){ return key; } };
NEO.docName = function(n){ n = String(n||"").trim(); return n? (/^dr\.?\s/i.test(n)? n : "Dr. "+n) : "Unassigned"; };
NEO.busy = function(btn, on, txt){ if(!btn) return; if(on){ btn._t = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="neo-spin"></span> '+esc(txt||"Working…"); } else { btn.disabled = false; if(btn._t) btn.innerHTML = btn._t; } };

var _cache = {};
NEO.load = async function(store, maxAgeMs){
  var c = _cache[store];
  if(c && Date.now()-c.at < (maxAgeMs||30000)) return c.rows;
  var rows = await dbGetAll(store).catch(function(){ return []; });
  _cache[store] = {at: Date.now(), rows: rows};
  return rows;
};
NEO.patients = async function(){ return (await NEO.load("patients", 60000)).filter(function(p){ return p.status!=="Archived"; }); };
NEO.settings = async function(){ return (await dbGetAll("settings"))[0] || {id:"settings"}; };
NEO.saveNeoSetting = async function(key, val){
  var all = await dbGetAll("settings"); var s = all[0] || {id:"settings"};
  s.neo = Object.assign({}, s.neo||{}); s.neo[key] = val; s.updatedAt = nowIso();
  await dbPut("settings", s);
};
NEO.neoSetting = async function(key, def){ var s = await NEO.settings(); var v = (s.neo||{})[key]; return v===undefined? def : v; };
NEO.doctors = async function(){
  var users = await NEO.load("users", 120000);
  return users.filter(function(u){ return u.name && !u.archived; }).map(function(u){ return u.name; });
};
NEO.clinics = async function(){ return (await NEO.load("clinics", 120000)).filter(function(c){ return !c.archived; }); };
NEO.clinicShort = function(c){ return String((c&&c.name)||"").replace(/^Healing Touch Dental\s*[|–—-]\s*/,"").replace(/\s*\|.*$/,""); };

// Find patients by name or mobile, best match first.
NEO.findPatients = async function(q, limit){
  q = String(q||"").trim(); if(!q) return [];
  var list = await NEO.patients();
  var digits = q.replace(/\D/g,"");
  if(digits.length>=5){
    return list.filter(function(p){ return String(p.mobile||"").replace(/\D/g,"").indexOf(digits)>=0 || String(p.whatsappNumber||"").replace(/\D/g,"").indexOf(digits)>=0 || String(p.code||"").indexOf(q)>=0; }).slice(0, limit||8);
  }
  var nq = normalizeStr(q).replace(/^(mr|mrs|ms|miss|dr)\.?\s+/,"");
  var toks = nq.split(" ").filter(Boolean);
  var scored = [];
  list.forEach(function(p){
    var n = normalizeStr(p.name||""); if(!n) return;
    var s = 0;
    if(n===nq) s = 100; else if(n.indexOf(nq)===0) s = 80; else if(n.indexOf(nq)>=0) s = 60;
    else if(toks.every(function(t){ return n.indexOf(t)>=0; })) s = 50;
    else { var hit = toks.filter(function(t){ return t.length>2 && n.indexOf(t)>=0; }).length; if(hit) s = 20 + hit*5; }
    if(s){ if(p.lastVisitDate) s += 1; scored.push([s,p]); }
  });
  scored.sort(function(a,b){ return b[0]-a[0]; });
  return scored.slice(0, limit||8).map(function(x){ return x[1]; });
};

// A reusable "search a patient" box. onPick(patient).
NEO.patientPicker = function(host, onPick, opts){
  opts = opts || {};
  host.innerHTML = '<div class="neo-pick"><span class="neo-pick-ico">'+icon('search',16)+'</span><input class="neo-pick-in" placeholder="'+escA(opts.placeholder||"Search patient by name or mobile…")+'" autocomplete="off"><div class="neo-pick-res"></div></div>';
  var inp = host.querySelector("input"), res = host.querySelector(".neo-pick-res"), t = null;
  inp.oninput = function(){
    clearTimeout(t);
    t = setTimeout(async function(){
      var found = await NEO.findPatients(inp.value, 7);
      res.innerHTML = found.map(function(p){ return '<div class="neo-pick-row" data-id="'+escA(p.id)+'"><span class="neo-av">'+esc(NEO.initials(p.name))+'</span><span><b>'+esc(p.name)+'</b><small>'+esc((p.mobile||"")+(p.code? " · "+p.code:""))+'</small></span></div>'; }).join("") || (inp.value.trim()? '<div class="neo-pick-empty">No patient found</div>' : "");
      res.querySelectorAll(".neo-pick-row").forEach(function(r){ r.onclick = function(){ var p = found.filter(function(x){ return x.id===r.dataset.id; })[0]; res.innerHTML = ""; inp.value = p.name; onPick(p); }; });
    }, 160);
  };
  if(opts.autofocus) setTimeout(function(){ inp.focus(); }, 60);
  return inp;
};

// Count-up animation for big numbers.
NEO.countUp = function(el, to, fmt){
  if(!el) return; fmt = fmt || function(v){ return Math.round(v).toLocaleString("en-IN"); };
  var t0 = null, dur = 900;
  function step(ts){ if(!t0) t0 = ts; var k = Math.min(1, (ts-t0)/dur); var e = 1-Math.pow(1-k,3); el.textContent = fmt(to*e); if(k<1) requestAnimationFrame(step); }
  requestAnimationFrame(step);
};

// Outstanding money per patient (invoices + Payment to be Made).
NEO.outstandingByPatient = async function(){
  var out = {};
  try{
    var inv = await aisOpenInvoices();
    (inv.list||[]).forEach(function(i){ if(i.patientId) out[i.patientId] = (out[i.patientId]||0) + (Number(i.balance)||0); });
  }catch(e){}
  try{
    var dues = await dbGetAll("paymentsDue");
    dues.forEach(function(d){ var b = computeDueStatus(d).balance; if(b>0.5 && d.patientId) out[d.patientId] = (out[d.patientId]||0) + b; });
  }catch(e){}
  return out;
};

// ---------- the 10 tools ----------
NEO.TOOLS = [
  {key:"command",  name:"Hey HT",               tag:"Voice & command bar",     icon:"mic",      desc:"Say “Book Nupur Thakur Friday 5 pm for RCT” — HT does it. Ctrl + K anywhere."},
  {key:"radar",    name:"Lost-Revenue Radar",   tag:"Money left on the table", icon:"trendUp",  desc:"Unstarted plans, unfinished RCTs, unpaid balances and overdue recalls — ranked by ₹."},
  {key:"scribe",   name:"Ambient Scribe",       tag:"AI listens at the chair", icon:"note",    desc:"Tap record during the consultation; get case notes, plan and Rx to approve."},
  {key:"explainer",name:"Treatment Explainer",  tag:"Personal patient page",   icon:"share",    desc:"Their X-ray, animated procedure, EMI options and an Accept button — on WhatsApp."},
  {key:"noshow",   name:"No-Show Predictor 2.0",tag:"History + weather",       icon:"alert",    desc:"Risk for every upcoming visit, auto-confirm the risky ones, safe double-book slots."},
  {key:"mission",  name:"Mission Control",      tag:"Live clinic floor",       icon:"clinic",   desc:"Every chair live with timers, who's waiting, who's running late — one tap to inform."},
  {key:"briefing", name:"Morning Briefing",     tag:"9 AM on your WhatsApp",   icon:"sun",      desc:"A 60-second summary of the day — read it, hear it, or get it on WhatsApp."},
  {key:"inventory",name:"Inventory Autopilot",  tag:"Stock from the schedule", icon:"box",      desc:"Reads next week's bookings and works out exactly what to order."},
  {key:"timeline", name:"3D Tooth Timeline",    tag:"Time-travel the mouth",   icon:"tooth",    desc:"A rotating 3D jaw — drag the slider to watch every treatment appear over the years."},
  {key:"xray",     name:"X-Ray Second Look",    tag:"Experimental · AI + image tools",        icon:"image",    desc:"Enhance any RVG image and let AI point out areas worth a closer look."}
];
NEO.openKey = null;

NEO.render = async function(){
  var main = $("main");
  if(NEO.openKey){ return NEO.renderTool(NEO.openKey); }
  main.innerHTML = '<div class="page page-wide neo-page" id="neoRoot">'+
    '<div class="neo-hero">'+
      '<div class="neo-hero-orb"></div>'+
      '<div class="neo-hero-l"><div class="neo-kicker">✦ NEO AI · COMMAND CENTER</div>'+
        '<h1>Your clinic, on autopilot.</h1>'+
        '<p>Ten AI tools that listen, predict, explain and act — built into Healing Touch Dental PMS.</p>'+
        '<div class="neo-hero-btns"><button class="neo-talk" id="neoTalk"><span class="neo-talk-dot"></span>'+icon('mic',18)+' Talk to HT</button><span class="neo-kbd">Ctrl</span><span class="neo-kbd">K</span></div>'+
      '</div>'+
      '<div class="neo-hero-stats" id="neoStats">'+
        '<div class="neo-stat"><b id="nsAppts">–</b><span>appointments today</span></div>'+
        '<div class="neo-stat"><b id="nsChair">–</b><span>in the chair now</span></div>'+
        '<div class="neo-stat"><b id="nsRisk">–</b><span>high no-show risk</span></div>'+
        '<div class="neo-stat"><b id="nsRadar">–</b><span>recoverable revenue</span></div>'+
      '</div>'+
    '</div>'+
    '<div class="neo-grid">'+NEO.TOOLS.map(function(t,i){
      return '<div class="neo-tile" data-k="'+t.key+'" style="animation-delay:'+(i*45)+'ms">'+
        '<div class="neo-tile-ico">'+icon(t.icon,22)+'</div>'+
        '<div class="neo-tile-tag">'+esc(t.tag)+'</div><div class="neo-tile-name">'+esc(t.name)+'</div><div class="neo-tile-desc">'+esc(t.desc)+'</div>'+
        '<div class="neo-tile-go">Open '+icon('chevron',14)+'</div></div>';
    }).join("")+'</div>'+
    '<div class="neo-foot"><span>Look:</span> <button class="neo-chip-btn" id="neoLookNew">New (Neo)</button><button class="neo-chip-btn" id="neoLookClassic">Classic</button><span class="neo-foot-note">AI results are suggestions for the doctor to check — nothing is saved or sent without your tap.</span></div>'+
  '</div>';
  $("neoTalk").onclick = function(){ NEO.openCmd(true); };
  main.querySelectorAll(".neo-tile").forEach(function(el){ el.onclick = function(){ el.dataset.k==="command"? NEO.openCmd(false) : NEO.openTool(el.dataset.k); }; });
  var setLook = function(classic){ try{ localStorage.setItem("htdClassicUI", classic? "1":"0"); }catch(e){} document.body.classList.toggle("neo", !classic); showToast(classic? "Classic look on" : "New Neo look on"); };
  $("neoLookNew").onclick = function(){ setLook(false); };
  $("neoLookClassic").onclick = function(){ setLook(true); };
  NEO.heroStats();
};

NEO.heroStats = async function(){
  try{
    var t = NEO.today();
    var appts = (await NEO.load("appointments", 20000)).filter(function(a){ return a.date===t && ["Cancelled","Rescheduled","Reserved"].indexOf(a.status)<0; });
    if($("nsAppts")) NEO.countUp($("nsAppts"), appts.length);
    if($("nsChair")) NEO.countUp($("nsChair"), appts.filter(function(a){ return a.status==="InChair"; }).length);
    var risk = await NEO.noshowScores(0, 0).catch(function(){ return []; });
    if($("nsRisk")) NEO.countUp($("nsRisk"), risk.filter(function(r){ return r.level==="HIGH"; }).length);
    if(NEO.canFin()){
      var rad = await NEO.radarCompute().catch(function(){ return null; });
      if(rad && $("nsRadar")) NEO.countUp($("nsRadar"), rad.total, NEO.money);
    } else if($("nsRadar")){ $("nsRadar").textContent = "🔒"; }
  }catch(e){ console.warn("neo stats", e); }
};

NEO.openTool = function(key){
  NEO.openKey = key;
  if(typeof currentPage!=="undefined" && currentPage==="neo") NEO.renderTool(key); else goTo("neo");
};
NEO.renderTool = async function(key){
  var t = NEO.TOOLS.filter(function(x){ return x.key===key; })[0];
  if(!t || !NEO.F[key]){ NEO.openKey = null; return NEO.render(); }
  if(NEO._stop){ try{ NEO._stop(); }catch(e){} NEO._stop = null; }
  var main = $("main");
  main.innerHTML = '<div class="page page-wide neo-page" id="neoRoot">'+
    '<div class="neo-tool-head"><button class="neo-back" id="neoBack">'+icon('back',16)+' Neo AI</button>'+
    '<div class="neo-tool-ico">'+icon(t.icon,20)+'</div><div><div class="neo-tool-tag">'+esc(t.tag)+'</div><h2>'+esc(t.name)+'</h2></div></div>'+
    '<div id="neoBody" class="neo-body"><div class="neo-loading"><span class="neo-spin"></span> Loading…</div></div></div>';
  $("neoBack").onclick = function(){ if(NEO._stop){ try{ NEO._stop(); }catch(e){} NEO._stop = null; } NEO.openKey = null; NEO.render(); };
  try{ await NEO.F[key]($("neoBody")); }
  catch(e){ console.error(e); $("neoBody").innerHTML = '<div class="ais-err">'+esc(e.message||e)+'</div>'; }
};

// Leaving the Neo page stops timers, voice and 3D rendering.
NEO.onLeave = function(){ if(NEO._stop){ try{ NEO._stop(); }catch(e){} NEO._stop = null; } };

// ---------- hook into the PMS ----------
NEO.install = function(){
  if(NEO._installed) return; NEO._installed = true;
  try{ PAGE_RENDERERS.neo = function(){ NEO.render(); }; }catch(e){}
  var _goTo = window.goTo;
  if(typeof _goTo==="function" && !_goTo._neo){
    window.goTo = function(page){ if(page!=="neo"){ NEO.onLeave(); NEO.openKey = null; } return _goTo.apply(this, arguments); };
    window.goTo._neo = true;
    try{ goTo = window.goTo; }catch(e){}
  }
  // header button
  var hi = document.querySelector("header .header-icons");
  if(hi && !$("btnNeoHey")){
    var b = document.createElement("button");
    b.className = "icon-btn neo-hey-btn"; b.id = "btnNeoHey"; b.title = "Hey HT — voice & command (Ctrl+K)";
    b.innerHTML = icon('sparkle',17);
    b.onclick = function(){ NEO.openCmd(false); };
    hi.insertBefore(b, hi.firstChild);
  }
  document.addEventListener("keydown", function(e){
    if((e.ctrlKey||e.metaKey) && (e.key==="k" || e.key==="K")){ e.preventDefault(); NEO.openCmd(false); }
    if(e.key==="Escape" && $("neoCmd")) NEO.closeCmd();
  });
};

// Deep links from WhatsApp alerts: ?neo=briefing / explainer / …
NEO.deepLink = function(){
  try{
    var k = new URLSearchParams(location.search).get("neo");
    if(!k) return;
    history.replaceState(null, "", location.pathname);
    NEO.openTool(k);
  }catch(e){}
};

(function boot(){
  var tries = 0;
  var iv = setInterval(function(){
    tries++;
    if(typeof PAGE_RENDERERS!=="undefined" && typeof goTo==="function" && document.querySelector("header .header-icons")){
      NEO.install();
      if(window.fbCurrentUserEmail || (typeof fbCurrentUserEmail!=="undefined" && fbCurrentUserEmail)){
        if($("main") && $("main").children.length){ clearInterval(iv); NEO.deepLink(); }
      }
    }
    if(tries>400) clearInterval(iv);
  }, 150);
})();

// =====================================================================
// 1. HEY HT — voice & command bar (Ctrl+K, ✦ button, or Neo AI → Talk)
// =====================================================================
NEO.SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
NEO.PAGES = [
  ["home","Home"],["patients","Patients"],["appointments","Appointments"],["clinical","Clinical"],["assist","Assist"],["htbuddy","HT Buddy"],
  ["mos","Marketing OS"],["aiskills","AI Skills"],["crm","Loyalty & CRM"],["financial","Billing & Finance"],["inventory","Inventory"],
  ["reports","Reports"],["communication","Communication"],["pharmacy","Pharmacy"],["labcases","Lab Cases"],["neo","Neo AI"]
];
NEO.EXAMPLES = ["Book Nupur Thakur tomorrow 5 pm for RCT","Who owes more than ₹5,000?","Show today's appointments","Open Aishwarya","Remind Nikhil Grover about his crown","How was last month's collection?","Open lost revenue radar"];

NEO.openCmd = function(voice){
  if($("neoCmd")){ if(voice) NEO.cmdListen(); return; }
  var ov = document.createElement("div");
  ov.id = "neoCmd"; ov.className = "neo-cmd-ov";
  ov.innerHTML = '<div class="neo-cmd">'+
    '<div class="neo-cmd-bar"><span class="neo-cmd-spark">✦</span><input id="neoCmdIn" placeholder="Ask or tell HT anything… (e.g. book, find, show, remind)" autocomplete="off">'+
    '<button class="neo-cmd-mic" id="neoCmdMic" title="Speak">'+icon('mic',18)+'</button></div>'+
    '<div class="neo-cmd-wave" id="neoCmdWave"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>'+
    '<div class="neo-cmd-out" id="neoCmdOut"></div>'+
    '<div class="neo-cmd-foot"><span>Enter to run · Esc to close</span><span>'+(NEO.SR? "🎙 Voice ready (English / Hinglish)" : "Voice: use your keyboard's mic")+'</span></div></div>';
  document.body.appendChild(ov);
  ov.addEventListener("mousedown", function(e){ if(e.target===ov) NEO.closeCmd(); });
  var inp = $("neoCmdIn");
  NEO.cmdShowHome();
  var t = null;
  inp.oninput = function(){ clearTimeout(t); t = setTimeout(NEO.cmdLocal, 120); };
  inp.onkeydown = function(e){ if(e.key==="Enter"){ e.preventDefault(); NEO.cmdRun(inp.value); } };
  $("neoCmdMic").onclick = function(){ NEO._rec? NEO.cmdStop() : NEO.cmdListen(); };
  setTimeout(function(){ inp.focus(); }, 30);
  if(voice) NEO.cmdListen();
};
NEO.closeCmd = function(){ NEO.cmdStop(); var o = $("neoCmd"); if(o) o.remove(); };

NEO.cmdShowHome = function(){
  var out = $("neoCmdOut"); if(!out) return;
  out.innerHTML = '<div class="neo-cmd-lbl">Try saying</div><div class="neo-cmd-ex">'+NEO.EXAMPLES.map(function(x){ return '<button class="neo-chip-btn">'+esc(x)+'</button>'; }).join("")+'</div>'+
    '<div class="neo-cmd-lbl">Neo AI tools</div><div class="neo-cmd-tools">'+NEO.TOOLS.filter(function(t){ return t.key!=="command"; }).map(function(t){ return '<button class="neo-cmd-tool" data-k="'+t.key+'">'+icon(t.icon,15)+' '+esc(t.name)+'</button>'; }).join("")+'</div>';
  out.querySelectorAll(".neo-cmd-ex .neo-chip-btn").forEach(function(b){ b.onclick = function(){ $("neoCmdIn").value = b.textContent; NEO.cmdRun(b.textContent); }; });
  out.querySelectorAll(".neo-cmd-tool").forEach(function(b){ b.onclick = function(){ NEO.closeCmd(); NEO.openTool(b.dataset.k); }; });
};

// Instant results while typing: sections + patients.
NEO.cmdLocal = async function(){
  var q = ($("neoCmdIn")||{}).value || "";
  var out = $("neoCmdOut"); if(!out) return;
  if(!q.trim()) return NEO.cmdShowHome();
  var nq = normalizeStr(q);
  var pages = NEO.PAGES.filter(function(p){ return normalizeStr(p[1]).indexOf(nq)>=0; }).slice(0,4);
  var tools = NEO.TOOLS.filter(function(t){ return normalizeStr(t.name+" "+t.tag).indexOf(nq)>=0; }).slice(0,3);
  var words = nq.split(" ").length;
  var pts = words<=3 ? await NEO.findPatients(q, 5) : [];
  var html = '<div class="neo-cmd-row neo-cmd-ai" data-act="ai">✦ <b>Ask HT:</b> “'+esc(q)+'” <span class="neo-enter">Enter ↵</span></div>';
  pts.forEach(function(p){ html += '<div class="neo-cmd-row" data-act="pt" data-id="'+escA(p.id)+'"><span class="neo-av">'+esc(NEO.initials(p.name))+'</span> '+esc(p.name)+' <small>'+esc(p.mobile||"")+'</small><span class="neo-cmd-kind">Patient</span></div>'; });
  pages.forEach(function(p){ html += '<div class="neo-cmd-row" data-act="page" data-id="'+p[0]+'">'+icon('chevron',14)+' Open '+esc(p[1])+'<span class="neo-cmd-kind">Section</span></div>'; });
  tools.forEach(function(t){ html += '<div class="neo-cmd-row" data-act="tool" data-id="'+t.key+'">'+icon(t.icon,14)+' '+esc(t.name)+'<span class="neo-cmd-kind">Neo AI</span></div>'; });
  out.innerHTML = html;
  out.querySelectorAll(".neo-cmd-row").forEach(function(r){ r.onclick = function(){
    var a = r.dataset.act, id = r.dataset.id;
    if(a==="ai") return NEO.cmdRun(q);
    NEO.closeCmd();
    if(a==="pt") openPatientProfile(id);
    if(a==="page") goTo(id);
    if(a==="tool") NEO.openTool(id);
  }; });
};

NEO.cmdListen = function(){
  if(!NEO.SR){ showToast("Voice isn't available in this browser — tap the keyboard's 🎙 mic and speak instead"); var i = $("neoCmdIn"); if(i) i.focus(); return; }
  NEO.cmdStop();
  var rec = new NEO.SR(); NEO._rec = rec;
  rec.lang = "en-IN"; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
  var finalText = "";
  var ov = $("neoCmd"); if(ov) ov.classList.add("listening");
  rec.onresult = function(e){
    var interim = ""; finalText = "";
    for(var i=0;i<e.results.length;i++){ var r = e.results[i]; if(r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript; }
    var inp = $("neoCmdIn"); if(inp) inp.value = (finalText || interim);
  };
  rec.onerror = function(e){ if(e.error==="not-allowed") showToast("Microphone permission is blocked — allow it in the browser's site settings"); };
  rec.onend = function(){
    NEO._rec = null; var o = $("neoCmd"); if(o) o.classList.remove("listening");
    var v = (($("neoCmdIn")||{}).value||"").trim();
    if(v) NEO.cmdRun(v);
  };
  try{ rec.start(); }catch(e){ NEO._rec = null; }
};
NEO.cmdStop = function(){ if(NEO._rec){ try{ NEO._rec.onend = null; NEO._rec.stop(); }catch(e){} NEO._rec = null; } var o = $("neoCmd"); if(o) o.classList.remove("listening"); };

NEO.cmdSay = function(html, cls){ var out = $("neoCmdOut"); if(out) out.innerHTML = '<div class="neo-cmd-say '+(cls||"")+'">'+html+'</div>'; };

NEO.cmdRun = async function(text){
  text = String(text||"").trim(); if(!text) return;
  var nq = normalizeStr(text);
  // fast paths without AI
  var page = NEO.PAGES.filter(function(p){ return nq==="open "+normalizeStr(p[1]) || nq===normalizeStr(p[1]) || nq==="go to "+normalizeStr(p[1]); })[0];
  if(page){ NEO.closeCmd(); return goTo(page[0]); }
  NEO.cmdSay('<span class="neo-think"><i></i><i></i><i></i></span> HT is thinking…');
  var r;
  try{
    var d = new Date();
    r = await aiRequest("neo_command", { text: text, today: NEO.today(), weekday: d.toLocaleDateString("en-IN",{weekday:"long"}), now: d.toTimeString().slice(0,5),
      doctors: await NEO.doctors(), pages: NEO.PAGES.map(function(p){ return p[0]; }) });
  }catch(e){ return NEO.cmdSay("⚠ "+esc(e.message), "err"); }
  r = r || {};
  var say = r.say ? '<div class="neo-cmd-heard">✦ '+esc(r.say)+'</div>' : "";
  var intent = String(r.intent||"unknown");
  var pickPatient = async function(name, then){
    var found = await NEO.findPatients(name, 6);
    if(!found.length){ NEO.cmdSay(say+'<div>I couldn\'t find a patient called “'+esc(name)+'”.</div>', "err"); return; }
    if(found.length===1 || normalizeStr(found[0].name)===normalizeStr(name)) return then(found[0]);
    NEO.cmdSay(say+'<div class="neo-cmd-lbl">Which patient?</div>'+found.map(function(p){ return '<div class="neo-cmd-row" data-id="'+escA(p.id)+'"><span class="neo-av">'+esc(NEO.initials(p.name))+'</span> '+esc(p.name)+' <small>'+esc(p.mobile||"")+(p.lastVisitDate? " · last visit "+esc(NEO.fmtDate(p.lastVisitDate)):"")+'</small></div>'; }).join(""));
    $("neoCmdOut").querySelectorAll(".neo-cmd-row").forEach(function(row){ row.onclick = function(){ then(found.filter(function(p){ return p.id===row.dataset.id; })[0]); }; });
  };
  if(intent==="book"){
    return pickPatient(r.patient, async function(p){
      var docs = await NEO.doctors();
      var doc = "";
      if(r.doctor){ var nd = normalizeStr(r.doctor).replace(/^dr\.?\s*/,""); doc = docs.filter(function(n){ return normalizeStr(n)===nd; })[0] || docs.filter(function(n){ return normalizeStr(n).indexOf(nd)>=0 || nd.indexOf(normalizeStr(n).split(" ")[0])>=0; })[0] || ""; }
      var clinics = await NEO.clinics();
      var prefill = { patientId: p.id, patientName: p.name, date: /^\d{4}-\d{2}-\d{2}$/.test(r.date||"")? r.date : NEO.today(),
        startTime: /^\d{1,2}:\d{2}$/.test(r.time||"")? (r.time.length===4? "0"+r.time : r.time) : "10:30",
        treatmentType: r.treatment||"", durationMinutes: Number(r.durationMinutes)||30 };
      if(doc) prefill.doctor = doc;
      if(p.preferredClinicId && clinics.some(function(c){ return c.id===p.preferredClinicId; })) prefill.clinicId = p.preferredClinicId;
      NEO.closeCmd();
      await openAppointmentForm(null, prefill);
      showToast("✦ "+(r.say||"Booking ready — check and tap Save"));
    });
  }
  if(intent==="open_patient") return pickPatient(r.patient, function(p){ NEO.closeCmd(); openPatientProfile(p.id); });
  if(intent==="remind") return pickPatient(r.patient, function(p){
    NEO.closeCmd();
    openWhatsAppComposer({ toName: p.name, toNumber: NEO.num(p), patientId: p.id, title: "Message from HT",
      message: r.message || ("Hi "+p.name+", this is Healing Touch Dental. ") });
  });
  if(intent==="navigate" && r.page && PAGE_RENDERERS[r.page]){ NEO.closeCmd(); return goTo(r.page); }
  if(intent==="feature" && NEO.F[r.feature]){ NEO.closeCmd(); return NEO.openTool(r.feature); }
  if(intent==="schedule"){
    var date = /^\d{4}-\d{2}-\d{2}$/.test(r.date||"")? r.date : NEO.today();
    var appts = (await NEO.load("appointments", 10000)).filter(function(a){ return a.date===date && ["Cancelled","Rescheduled"].indexOf(a.status)<0; });
    if(r.doctor){ var dn = normalizeStr(r.doctor).replace(/^dr\.?\s*/,""); appts = appts.filter(function(a){ return normalizeStr(a.doctor).indexOf(dn.split(" ")[0])>=0; }); }
    appts.sort(function(a,b){ return String(a.startTime).localeCompare(String(b.startTime)); });
    NEO.cmdSay(say+'<div class="neo-cmd-lbl">'+esc(NEO.dayLabel(date))+' · '+appts.length+' appointment'+(appts.length===1?"":"s")+'</div>'+
      (appts.map(function(a){ return '<div class="neo-cmd-row" data-id="'+escA(a.patientId||"")+'"><b class="neo-time">'+esc(NEO.t12(a.startTime))+'</b> '+esc(a.patientName||"")+' <small>'+esc((a.treatmentType||"")+(a.doctor? " · "+NEO.docName(a.doctor):""))+'</small><span class="neo-cmd-kind">'+esc(a.status||"")+'</span></div>'; }).join("") || '<div class="neo-muted">Nothing booked.</div>'));
    $("neoCmdOut").querySelectorAll(".neo-cmd-row[data-id]").forEach(function(row){ row.onclick = function(){ if(row.dataset.id){ NEO.closeCmd(); openPatientProfile(row.dataset.id); } }; });
    return;
  }
  if(intent==="dues"){
    if(!NEO.canFin()) return NEO.cmdSay(say+"Outstanding balances need Billing & Finance access.", "err");
    var min = Number(r.minAmount)||0;
    var ob = await NEO.outstandingByPatient();
    var pts = await NEO.patients(); var byId = {}; pts.forEach(function(p){ byId[p.id] = p; });
    var rows = Object.keys(ob).filter(function(id){ return ob[id] >= Math.max(1,min) && byId[id]; }).sort(function(a,b){ return ob[b]-ob[a]; });
    var tot = rows.reduce(function(s,id){ return s+ob[id]; }, 0);
    NEO.cmdSay(say+'<div class="neo-cmd-lbl">'+rows.length+' patient'+(rows.length===1?"":"s")+' owe'+(rows.length===1?"s":"")+' '+(min? "more than "+NEO.money(min)+" · ":"")+'total '+NEO.money(tot)+'</div>'+
      rows.slice(0,40).map(function(id){ var p = byId[id]; return '<div class="neo-cmd-row" data-id="'+escA(id)+'"><span class="neo-av">'+esc(NEO.initials(p.name))+'</span> '+esc(p.name)+' <small>'+esc(p.mobile||"")+'</small><b class="neo-amt">'+NEO.money(ob[id])+'</b><button class="neo-mini" data-rem="'+escA(id)+'">Remind</button></div>'; }).join(""));
    $("neoCmdOut").querySelectorAll(".neo-cmd-row").forEach(function(row){ row.onclick = function(e){
      var id = row.dataset.id, p = byId[id];
      if(e.target && e.target.dataset && e.target.dataset.rem){ NEO.closeCmd(); return sendOutstandingPaymentMessage(p); }
      NEO.closeCmd(); openPatientProfile(id);
    }; });
    return;
  }
  if(intent==="ask"){
    if(!NEO.canFin()) return NEO.cmdSay(say+"Clinic numbers need Billing & Finance access.", "err");
    NEO.closeCmd();
    try{ aisOpenKey = "analyst"; }catch(e){}
    goTo("aiskills");
    var q = r.question || text;
    for(var i=0;i<30;i++){ await sleep(120); var box = $("aisAnQ"); if(box){ box.value = q; var go = $("aisAnGo"); if(go) go.click(); break; } }
    return;
  }
  NEO.cmdSay(say + (r.say? "" : "I'm not sure what to do with that — try “book…”, “show…”, “open…”, “who owes…” or “remind…”."));
};

// =====================================================================
// 2. LOST-REVENUE RADAR
// =====================================================================
NEO.radarCompute = async function(){
  var ctx = await aisLoadCore();
  var today = NEO.today();
  var done = await NEO.neoSetting("radarDone", {});
  var recallValue = Number(await NEO.neoSetting("recallValue", 800)) || 800;
  var byId = {}; ctx.patients.forEach(function(p){ byId[p.id] = p; });
  var future = {};
  ctx.appts.forEach(function(a){ if(a.patientId && a.date>=today && ["Cancelled","Rescheduled","NoShow"].indexOf(a.status)<0){ if(!future[a.patientId] || a.date<future[a.patientId]) future[a.patientId] = a.date; } });
  var lastVisit = function(pid){ var v = ctx.visitsByPatient[pid]; return v && v.length ? v[v.length-1] : ""; };
  var R = {};
  var add = function(pid, type, label, value, extra){
    if(!byId[pid] || !(value>0)) return;
    var r = R[pid] = R[pid] || { pid: pid, p: byId[pid], items: [], total: 0, types: {} };
    r.items.push(Object.assign({type:type, label:label, value:value}, extra||{})); r.total += value; r.types[type] = (r.types[type]||0) + value;
  };
  var itemNet = function(it){ try{ return computePlanTotals([it], 0, "flat").final; }catch(e){ return (Number(it.fee)||0)*(Number(it.qty)||1) - (Number(it.discount)||0); } };
  ctx.plans.forEach(function(pl){
    var created = aisDateOnly(pl.createdDate||pl.createdAt) || today;
    (pl.items||[]).forEach(function(it){
      if(it.status==="Proposed" && aisDaysBetween(created, today) >= 3 && aisDaysBetween(created, today) <= 540){
        add(pl.patientId, "plan", (it.treatment||"Treatment")+(it.tooth? " ("+it.tooth+")":""), itemNet(it), {age: aisDaysBetween(created, today)});
      }
      if(it.status==="Started"){
        var lv = lastVisit(pl.patientId) || created;
        var idle = aisDaysBetween(lv, today);
        if(idle >= 21 && idle <= 365) add(pl.patientId, "unfinished", (it.treatment||"Treatment")+(it.tooth? " ("+it.tooth+")":""), Math.max(itemNet(it)*0.5, 500), {age: idle});
      }
    });
  });
  var ob = await NEO.outstandingByPatient();
  Object.keys(ob).forEach(function(pid){ if(ob[pid] >= 1) add(pid, "unpaid", "Unpaid balance", ob[pid]); });
  ctx.patients.forEach(function(p){
    var lv = lastVisit(p.id); if(!lv || future[p.id]) return;
    var d = aisDaysBetween(lv, today);
    if(d >= 180 && d <= 540) add(p.id, "recall", "Check-up overdue ("+Math.round(d/30)+" months)", recallValue, {age: d});
  });
  var list = Object.keys(R).map(function(k){ var r = R[k]; r.booked = future[k] || ""; r.doneAt = done[k] || ""; return r; });
  list.sort(function(a,b){ return b.total - a.total; });
  var active = list.filter(function(r){ return !r.doneAt || aisDaysBetween(r.doneAt, today) > 14; });
  var byType = {plan:0, unfinished:0, unpaid:0, recall:0};
  active.forEach(function(r){ Object.keys(r.types).forEach(function(t){ byType[t] += r.types[t]; }); });
  var total = active.reduce(function(s,r){ return s + r.total; }, 0);
  return { list: list, active: active, total: total, byType: byType };
};

NEO.RADAR_TYPES = { plan:["Unstarted plans","#1E9E78"], unfinished:["Unfinished treatment","#D97706"], unpaid:["Unpaid balances","#E11D48"], recall:["Overdue check-ups","#6B7280"] };
NEO.radarFilter = "all";
NEO.F.radar = async function(body){
  var fin = NEO.canFin();
  body.innerHTML = '<div class="neo-loading"><span class="neo-spin"></span> Scanning every plan, invoice and visit…</div>';
  var R = await NEO.radarCompute();
  var draw = function(){
    var f = NEO.radarFilter;
    var rows = f==="done" ? R.list.filter(function(r){ return r.doneAt && aisDaysBetween(r.doneAt, NEO.today())<=14; }) : R.active.filter(function(r){ return f==="all" || r.types[f]; });
    var bar = Object.keys(NEO.RADAR_TYPES).map(function(t){ return '<div class="neo-radar-seg" style="flex:'+Math.max(R.byType[t],1)+';background:'+NEO.RADAR_TYPES[t][1]+'"></div>'; }).join("");
    body.innerHTML =
      '<div class="neo-radar-top">'+
        '<div class="neo-radar-scope"><div class="neo-radar-sweep"></div><div class="neo-radar-rings"></div>'+R.active.slice(0,14).map(function(r,i){ var a = (i*137.5)%360, d = 18 + (i%5)*14; return '<i style="transform:rotate('+a+'deg) translate('+d+'px)"></i>'; }).join("")+'</div>'+
        '<div class="neo-radar-sum"><div class="neo-kicker">RECOVERABLE NOW</div><div class="neo-big" id="nrTotal">'+(fin? "₹0" : R.active.length+" patients")+'</div>'+
        '<div class="neo-muted">'+R.active.length+' patients · refreshed just now</div><div class="neo-radar-bar">'+bar+'</div>'+
        '<div class="neo-radar-legend">'+Object.keys(NEO.RADAR_TYPES).map(function(t){ return '<span><i style="background:'+NEO.RADAR_TYPES[t][1]+'"></i>'+NEO.RADAR_TYPES[t][0]+(fin? " "+NEO.money(R.byType[t]) : "")+'</span>'; }).join("")+'</div></div>'+
      '</div>'+
      '<div class="neo-tabs">'+[["all","All"],["plan","Unstarted plans"],["unfinished","Unfinished"],["unpaid","Unpaid"],["recall","Check-ups"],["done","Contacted"]].map(function(x){ return '<button class="filter-chip'+(f===x[0]?" active":"")+'" data-f="'+x[0]+'">'+x[1]+'</button>'; }).join("")+'</div>'+
      '<div class="neo-list">'+(rows.slice(0,120).map(function(r){
        var top = r.items.slice().sort(function(a,b){ return b.value-a.value; });
        return '<div class="neo-rrow" data-id="'+escA(r.pid)+'"><span class="neo-av">'+esc(NEO.initials(r.p.name))+'</span>'+
          '<div class="neo-rmain"><b class="neo-link" data-act="open">'+esc(r.p.name)+'</b><div class="neo-rchips">'+top.slice(0,4).map(function(it){ return '<span class="neo-rchip" style="--c:'+NEO.RADAR_TYPES[it.type][1]+'">'+esc(it.label)+(fin? " · "+NEO.money(it.value):"")+'</span>'; }).join("")+(top.length>4? '<span class="neo-rchip">+'+(top.length-4)+' more</span>':"")+'</div>'+
          '<div class="neo-muted">'+esc(r.p.mobile||"")+(r.booked? ' · <span style="color:var(--green)">next visit '+esc(NEO.dayLabel(r.booked))+'</span>':"")+(r.doneAt? ' · contacted '+esc(NEO.fmtDate(r.doneAt)):"")+'</div></div>'+
          (fin? '<b class="neo-amt">'+NEO.money(r.total)+'</b>':"")+
          '<div class="neo-ractions"><button class="neo-mini neo-mini-pri" data-act="nudge">'+icon('message',13)+' Nudge</button><button class="neo-mini" data-act="book">'+icon('calendar',13)+' Book</button><button class="neo-mini" data-act="done" title="Mark contacted">✓</button></div></div>';
      }).join("") || '<div class="empty-card"><b>Nothing here</b>Great — no money waiting in this group.</div>')+'</div>';
    if(fin) NEO.countUp($("nrTotal"), R.total, NEO.money);
    body.querySelectorAll(".neo-tabs .filter-chip").forEach(function(b){ b.onclick = function(){ NEO.radarFilter = b.dataset.f; draw(); }; });
    body.querySelectorAll(".neo-rrow").forEach(function(row){
      row.onclick = async function(e){
        var act = e.target.closest("[data-act]"); if(!act) return;
        var r = R.list.filter(function(x){ return x.pid===row.dataset.id; })[0]; var p = r.p;
        var a = act.dataset.act;
        if(a==="open") return openPatientProfile(p.id);
        if(a==="book") return openAppointmentForm(null, { patientId: p.id, patientName: p.name, treatmentType: (r.items.filter(function(i){ return i.type==="plan"||i.type==="unfinished"; })[0]||{}).label || (r.types.recall? "Check-up & Scaling":"") });
        if(a==="done"){ await NEO.radarMark(p.id); r.doneAt = NEO.today(); R = await NEO.radarCompute(); draw(); return showToast("Marked as contacted for 14 days"); }
        if(a==="nudge"){
          openWhatsAppComposer({ toName: p.name, toNumber: NEO.num(p), patientId: p.id, title: "Revenue Radar · nudge", message: NEO.radarMessage(r),
            onSent: async function(){ await NEO.radarMark(p.id); logActivity("Revenue Radar nudge sent to "+p.name, {patientId: p.id}); } });
        }
      };
    });
  };
  draw();
};
NEO.radarMark = async function(pid){
  var done = Object.assign({}, await NEO.neoSetting("radarDone", {}));
  var t = NEO.today(); done[pid] = t;
  Object.keys(done).forEach(function(k){ if(aisDaysBetween(done[k], t) > 30) delete done[k]; });
  await NEO.saveNeoSetting("radarDone", done);
};
NEO.radarMessage = function(r){
  var n = (r.p.name||"").split(" ")[0] || "there";
  var t = Object.keys(r.types).sort(function(a,b){ return r.types[b]-r.types[a]; })[0];
  var tr = r.items.filter(function(i){ return i.type===t; }).map(function(i){ return i.label.replace(/\s*\(.*\)$/,""); });
  tr = tr.filter(function(x,i){ return tr.indexOf(x)===i; }).slice(0,3).join(", ");
  if(t==="unpaid") return "Hi "+n+", a gentle reminder from Healing Touch Dental: there is a pending balance of "+NEO.money(r.types.unpaid)+" on your account. You can clear it at your next visit or by UPI. Thank you! 🙏";
  if(t==="unfinished") return "Hi "+n+", your "+tr+" at Healing Touch Dental isn't complete yet. Leaving it unfinished can let the tooth get infected again — please reply with a convenient time and we'll book your next sitting. 😊";
  if(t==="recall") return "Hi "+n+", it's been a while since your last dental check-up at Healing Touch Dental. A quick check-up & cleaning every 6 months keeps bigger problems away — shall we book you in this week? Reply with a convenient day.";
  return "Hi "+n+", this is Healing Touch Dental. Your recommended treatment ("+tr+") is still pending. Dental problems usually get bigger (and costlier) when delayed — reply with a convenient time and we'll book it for you. 😊";
};

// =====================================================================
// 3. AMBIENT SCRIBE
// =====================================================================
NEO.F.scribe = async function(body){
  var docs = await NEO.doctors();
  var me = (await NEO.settings()).doctorName || "";
  var state = { patient: null, text: "", interim: "", rec: null, on: false, t0: 0 };
  body.innerHTML =
    '<div class="neo-two">'+
      '<div class="neo-card">'+
        '<div class="field"><label>Patient</label><div id="nsPick"></div></div>'+
        '<div class="field"><label>Doctor</label><select id="nsDoc">'+docs.map(function(d){ return '<option'+(normalizeStr(d)===normalizeStr(me)?" selected":"")+'>'+esc(d)+'</option>'; }).join("")+'</select></div>'+
        '<div class="neo-orb-wrap"><button class="neo-orb" id="nsOrb"><span class="neo-orb-core">'+icon('mic',30)+'</span><span class="neo-orb-ring"></span><span class="neo-orb-ring r2"></span></button>'+
        '<div class="neo-orb-lbl" id="nsLbl">'+(NEO.SR? "Tap to start listening" : "Type or use your keyboard's mic below")+'</div><div class="neo-orb-time" id="nsTime">00:00</div></div>'+
        '<div class="neo-note">Ask the patient before recording. Speech is turned into text by the browser'+(NEO.SR? " (Chrome uses Google's speech service)":"")+'; no audio is stored.</div>'+
      '</div>'+
      '<div class="neo-card"><div class="neo-card-h">Live transcript</div>'+
        '<textarea id="nsText" class="neo-transcript" placeholder="The conversation appears here as you speak. You can also type or paste notes."></textarea>'+
        '<div id="nsInterim" class="neo-interim"></div>'+
        '<button class="btn btn-primary btn-block" id="nsWrite">'+icon('sparkle',16)+' Write case notes</button>'+
      '</div>'+
    '</div><div id="nsOut"></div>';
  NEO.patientPicker($("nsPick"), function(p){ state.patient = p; });
  var ta = $("nsText");
  var tick = setInterval(function(){ if(state.on && $("nsTime")){ var s = Math.floor((Date.now()-state.t0)/1000); $("nsTime").textContent = String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0"); } }, 500);
  var stop = function(){
    state.on = false;
    if(state.rec){ try{ state.rec.onend = null; state.rec.stop(); }catch(e){} state.rec = null; }
    var o = $("nsOrb"); if(o) o.classList.remove("on");
    var l = $("nsLbl"); if(l) l.textContent = "Paused — tap to continue";
    var it = $("nsInterim"); if(it) it.textContent = "";
  };
  NEO._stop = function(){ stop(); clearInterval(tick); };
  var start = function(){
    if(!NEO.SR){ ta.focus(); return showToast("Voice isn't available in this browser — tap the keyboard's 🎙 mic to dictate"); }
    var rec = new NEO.SR(); state.rec = rec; state.on = true; if(!state.t0) state.t0 = Date.now();
    rec.lang = "en-IN"; rec.continuous = true; rec.interimResults = true;
    rec.onresult = function(e){
      var interim = "";
      for(var i=e.resultIndex;i<e.results.length;i++){
        var r = e.results[i];
        if(r.isFinal){ ta.value = (ta.value ? ta.value.replace(/\s*$/,"")+" " : "") + r[0].transcript.trim(); ta.scrollTop = ta.scrollHeight; }
        else interim += r[0].transcript;
      }
      $("nsInterim").textContent = interim;
    };
    rec.onerror = function(e){ if(e.error==="not-allowed"){ showToast("Microphone permission is blocked"); stop(); } };
    rec.onend = function(){ if(state.on){ try{ rec.start(); }catch(e){ stop(); } } };
    try{ rec.start(); }catch(e){}
    $("nsOrb").classList.add("on"); $("nsLbl").textContent = "Listening… tap to pause";
  };
  $("nsOrb").onclick = function(){ state.on ? stop() : start(); };
  $("nsWrite").onclick = async function(e){
    var btn = e.currentTarget; stop();
    var txt = ta.value.trim();
    if(!state.patient) return showToast("Choose the patient first");
    if(txt.length < 15) return showToast("Not enough conversation yet — record or type a little more");
    NEO.busy(btn, true, "Writing notes…");
    try{
      var p = state.patient;
      var r = await aiRequest("neo_scribe", { transcript: txt.slice(-20000), doctor: $("nsDoc").value, patient: { name: p.name, age: p.age || "", gender: p.gender || "" } });
      NEO.scribeReview($("nsOut"), r || {}, state.patient, $("nsDoc").value);
    }catch(err){ $("nsOut").innerHTML = '<div class="ais-err">'+esc(err.message)+'</div>'; }
    NEO.busy(btn, false);
  };
};
NEO.scribeReview = function(host, r, p, doctor){
  var F = [["chiefComplaint","Chief complaint"],["observations","Findings"],["diagnosis","Diagnosis"],["investigations","Investigations"],["treatmentAdvised","Treatment advised"],["notes","Notes"]];
  var rx = (r.rx||[]).filter(function(x){ return x && x.drug; });
  var items = (r.planItems||[]).filter(function(x){ return x && x.treatment; });
  host.innerHTML = '<div class="neo-card neo-reveal"><div class="neo-card-h">✦ Draft case record — check and edit before saving</div>'+
    F.map(function(f){ return '<div class="field"><label>'+f[1]+'</label><textarea rows="'+(f[0]==="observations"||f[0]==="notes"?3:2)+'" data-f="'+f[0]+'">'+esc(r[f[0]]||"")+'</textarea></div>'; }).join("")+
    (items.length? '<div class="neo-card-h" style="margin-top:6px">Proposed treatments</div>'+items.map(function(it,i){ return '<label class="neo-check"><input type="checkbox" data-pi="'+i+'" checked> '+(it.tooth? '<b>'+esc(it.tooth)+'</b> · ':"")+esc(it.treatment)+'</label>'; }).join("") : "")+
    (rx.length? '<div class="neo-card-h" style="margin-top:10px">Prescription draft</div><div class="neo-rx">'+rx.map(function(x){ return '<div>℞ <b>'+esc(x.drug)+'</b> '+esc([x.dose,x.frequency,x.days? x.days+(/\d$/.test(x.days)?" days":""):""].filter(Boolean).join(" · "))+'</div>'; }).join("")+'</div>' : "")+
    (r.patientSummary? '<div class="field" style="margin-top:10px"><label>Summary for the patient</label><textarea rows="3" id="nsSum">'+esc(r.patientSummary)+'</textarea></div>' : "")+
    '<div class="neo-btnrow"><button class="btn btn-primary" id="nsSave">'+icon('check',15)+' Save to case sheet</button>'+
    (items.length? '<button class="btn btn-outline" id="nsPlan">'+icon('plus',15)+' Add to treatment plan</button>':"")+
    (rx.length? '<button class="btn btn-outline" id="nsRx">'+icon('clip',15)+' Copy prescription</button>':"")+
    (r.patientSummary? '<button class="btn btn-outline" id="nsSend">'+icon('message',15)+' Send summary</button>':"")+'</div>'+
    '<div class="ai-note">✦ AI draft'+(aiRequest.last? " · "+esc(aiRequest.last):"")+' — only what was said in the room. The doctor confirms everything.</div></div>';
  var val = function(k){ var el = host.querySelector('[data-f="'+k+'"]'); return el? el.value.trim() : ""; };
  $("nsSave").onclick = async function(e){
    NEO.busy(e.currentTarget, true, "Saving…");
    var clinics = await NEO.clinics();
    var rec = { id: uid("exam"), patientId: p.id, date: nowIso(), doctor: doctor, clinicId: (typeof clinicIdForNewRecord==="function"? clinicIdForNewRecord(p, clinics) : (p.preferredClinicId||"")),
      chiefComplaint: val("chiefComplaint"), observations: val("observations"), diagnosis: val("diagnosis"), investigations: val("investigations"),
      treatmentAdvised: val("treatmentAdvised"), notes: (val("notes")+"\n[Written with Neo AI scribe]").trim(), toothFindings: [], createdAt: nowIso() };
    await dbPut("examinations", rec);
    logActivity("Case notes saved with Neo AI scribe for "+p.name, {patientId: p.id});
    NEO.busy(e.currentTarget, false); e.currentTarget.innerHTML = icon('check',15)+" Saved"; e.currentTarget.disabled = true;
    showToast("Saved to "+p.name+"'s examinations");
  };
  if($("nsPlan")) $("nsPlan").onclick = async function(e){
    var sel = items.filter(function(it,i){ var c = host.querySelector('[data-pi="'+i+'"]'); return c && c.checked; });
    if(!sel.length) return showToast("Tick at least one treatment");
    NEO.busy(e.currentTarget, true, "Adding…");
    var n = await addAdvisedItemsToPlan(p, sel.map(function(it){ return { tooth: it.tooth||"", treatment: it.treatment }; }), { doctor: doctor });
    NEO.busy(e.currentTarget, false); e.currentTarget.disabled = true; e.currentTarget.innerHTML = icon('check',15)+" Added "+n;
    showToast(n+" treatment"+(n===1?"":"s")+" added to today's plan");
  };
  if($("nsRx")) $("nsRx").onclick = function(){
    var t = rx.map(function(x){ return x.drug+" "+[x.dose,x.frequency,x.days? x.days+" days":""].filter(Boolean).join(" - "); }).join("\n");
    try{ navigator.clipboard.writeText(t); showToast("Prescription copied — paste it into the Rx"); }catch(e){ showToast(t); }
  };
  if($("nsSend")) $("nsSend").onclick = function(){
    openWhatsAppComposer({ toName: p.name, toNumber: NEO.num(p), patientId: p.id, title: "Visit summary", message: "Hi "+p.name.split(" ")[0]+", here's a summary of today's visit at Healing Touch Dental:\n\n"+($("nsSum").value||"")+"\n\nCall or WhatsApp us anytime with questions." });
  };
};

// =====================================================================
// 4. TREATMENT EXPLAINER — personal patient page (explain.html)
// =====================================================================
NEO.procKind = function(t){
  t = String(t||"").toLowerCase();
  if(/consult|check.?up|examination|x.?ray|iopa|opg|rvg|review|follow.?up|opinion/.test(t) && !/implant|root canal|rct|crown|filling|extract/.test(t)) return "consult";
  if(/implant/.test(t)) return "implant";
  if(/root canal|rct|endo|pulpect|pulpot|access opening|bmp|obturation/.test(t)) return "rct";
  if(/crown|bridge|cap|onlay|inlay|veneer|pfm|zirconia|emax/.test(t)) return "crown";
  if(/extract|removal|impact|exo/.test(t)) return "extraction";
  if(/scal|clean|prophy|polish|curett|gum|perio|flap/.test(t)) return "scaling";
  if(/align|invisalign|brace|ortho/.test(t)) return "aligner";
  if(/whiten|bleach/.test(t)) return "whitening";
  if(/fill|restor|composite|gic|amalgam|cavity|core|build.?up/.test(t)) return "filling";
  return "general";
};
NEO.compressImage = function(src, maxSide, quality, maxBytes){
  return new Promise(function(res){
    var img = new Image();
    img.onload = function(){
      var s = Math.min(1, maxSide/Math.max(img.width, img.height));
      var c = document.createElement("canvas"); c.width = Math.round(img.width*s); c.height = Math.round(img.height*s);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      var q = quality, out = c.toDataURL("image/jpeg", q);
      while(maxBytes && out.length*0.75 > maxBytes && q > 0.35){ q -= 0.1; out = c.toDataURL("image/jpeg", q); }
      res(out);
    };
    img.onerror = function(){ res(""); };
    img.src = src;
  });
};
NEO.F.explainer = async function(body){
  var st = { patient: null, plan: null, xray: null, text: "", lang: "english", emi: [3,6,9] };
  body.innerHTML =
    '<div class="neo-two">'+
      '<div class="neo-card"><div class="neo-step"><span>1</span> Patient & plan</div><div id="nePick"></div><div id="nePlans" class="neo-plans"></div>'+
        '<div class="neo-step"><span>2</span> X-ray to show <small>(optional)</small></div><div id="neXr" class="neo-xr-grid"><div class="neo-muted">Choose a patient first.</div></div></div>'+
      '<div class="neo-card"><div class="neo-step"><span>3</span> Explanation</div>'+
        '<div class="field-row"><div class="field"><label>Language</label><select id="neLang"><option value="english">English</option><option value="hinglish">Hinglish</option><option value="hindi">हिंदी</option></select></div>'+
        '<div class="field"><label>EMI options shown</label><div class="neo-emi-pick">'+[3,6,9,12].map(function(m){ return '<label><input type="checkbox" value="'+m+'"'+(m<12?" checked":"")+'> '+m+'m</label>'; }).join("")+'</div></div></div>'+
        '<button class="btn btn-outline btn-block" id="neGen">'+icon('sparkle',15)+' Write the explanation with AI</button>'+
        '<textarea id="neText" class="neo-transcript" style="min-height:150px;margin-top:10px" placeholder="A friendly explanation of each treatment appears here — edit freely."></textarea>'+
        '<div class="neo-step"><span>4</span> Send</div>'+
        '<button class="btn btn-primary btn-block" id="neSend">'+icon('share',15)+' Publish page & send on WhatsApp</button>'+
        '<div id="neLink" class="neo-muted" style="margin-top:8px"></div></div>'+
    '</div>'+
    '<div class="neo-card" style="margin-top:14px"><div class="neo-card-h">Sent explainers — who opened, who accepted</div><div id="neTrack"><div class="neo-loading"><span class="neo-spin"></span> Checking…</div></div></div>';
  NEO.patientPicker($("nePick"), async function(p){
    st.patient = p; st.plan = null; st.xray = null;
    var plans = (await dbGetAll("treatmentPlans")).filter(function(pl){ return pl.patientId===p.id && (pl.items||[]).some(function(it){ return it.status!=="Completed"; }); });
    plans.sort(function(a,b){ return String(b.createdDate||"").localeCompare(String(a.createdDate||"")); });
    $("nePlans").innerHTML = plans.length? plans.slice(0,6).map(function(pl){
      var t = computePlanTotals(pl.items||[], pl.overallDiscount, pl.overallDiscountType);
      return '<div class="neo-plan" data-id="'+escA(pl.id)+'"><b>'+esc(pl.title||"Treatment plan")+'</b> <small>'+esc(NEO.fmtDate(pl.createdDate))+'</small><div>'+(pl.items||[]).filter(function(it){ return it.status!=="Completed"; }).map(function(it){ return '<span class="neo-rchip">'+esc((it.tooth? it.tooth+" · ":"")+it.treatment)+'</span>'; }).join("")+'</div><div class="neo-amt">'+esc(t.finalTotalStr||NEO.money(t.final))+'</div></div>';
    }).join("") : '<div class="neo-muted">No pending treatment plan for '+esc(p.name)+'. Add one in the patient\'s profile first.</div>';
    $("nePlans").querySelectorAll(".neo-plan").forEach(function(el){ el.onclick = function(){ $("nePlans").querySelectorAll(".neo-plan").forEach(function(x){ x.classList.remove("on"); }); el.classList.add("on"); st.plan = plans.filter(function(x){ return x.id===el.dataset.id; })[0]; }; });
    if(plans.length===1) $("nePlans").querySelector(".neo-plan").click();
    var xr = (await dbGetAll("xrays")).filter(function(x){ return x.patientId===p.id && x.imageData; }).sort(function(a,b){ return String(b.date).localeCompare(String(a.date)); }).slice(0,8);
    $("neXr").innerHTML = xr.length? xr.map(function(x){ return '<div class="neo-xr" data-id="'+escA(x.id)+'"><img src="'+x.imageData+'"><small>'+esc((x.category||"X-ray")+" · "+NEO.fmtDate(x.date))+'</small></div>'; }).join("")+'<div class="neo-xr none on" data-id=""><span>No X-ray</span></div>' : '<div class="neo-muted">No X-rays saved for this patient.</div>';
    $("neXr").querySelectorAll(".neo-xr").forEach(function(el){ el.onclick = function(){ $("neXr").querySelectorAll(".neo-xr").forEach(function(x){ x.classList.remove("on"); }); el.classList.add("on"); st.xray = xr.filter(function(x){ return x.id===el.dataset.id; })[0] || null; }; });
  });
  $("neGen").onclick = async function(e){
    if(!st.plan) return showToast("Choose the patient and plan first");
    NEO.busy(e.currentTarget, true, "Writing…");
    try{
      var r = await aiRequest("plan_explainer", { language: $("neLang").value, patient: { name: st.patient.name, age: st.patient.age||"", gender: st.patient.gender||"" },
        items: (st.plan.items||[]).filter(function(it){ return it.status!=="Completed"; }).map(function(it){ return { tooth: it.tooth, treatment: it.treatment, diagnosis: it.diagnosis||"" }; }) });
      $("neText").value = (r && r.text) || "";
    }catch(err){ showToast(err.message); }
    NEO.busy(e.currentTarget, false);
  };
  $("neSend").onclick = async function(e){
    if(!st.plan) return showToast("Choose the patient and plan first");
    var btn = e.currentTarget; NEO.busy(btn, true, "Publishing…");
    try{
      var link = await NEO.publishExplainer(st.patient, st.plan, { text: $("neText").value.trim(), language: $("neLang").value, xray: st.xray,
        emi: Array.prototype.slice.call(body.querySelectorAll(".neo-emi-pick input:checked")).map(function(i){ return Number(i.value); }) });
      if(link){
        $("neLink").innerHTML = 'Page ready: <a href="'+escA(link)+'" target="_blank" rel="noopener">'+esc(link)+'</a>';
        var s = await NEO.settings();
        var tpl = (s.interaktPlanTemplate||"treatment_estimate").trim();
        openWhatsAppComposer({ toName: st.patient.name, toNumber: NEO.num(st.patient), patientId: st.patient.id, title: "Treatment explainer",
          message: "Hi "+st.patient.name+", here is your personal treatment plan from Healing Touch Dental — with your X-ray, what each treatment involves and easy EMI options: "+link+"\n\nTap “Accept treatment” on the page when you're ready, or call us with any questions.",
          templateName: tpl, templateParams: [st.patient.name, link],
          onSent: function(){ logActivity("Treatment explainer sent to "+st.patient.name, {patientId: st.patient.id}); } });
      }
    }catch(err){ showToast(err.message||"Couldn't publish"); }
    NEO.busy(btn, false);
  };
  NEO.explainerTrack($("neTrack"));
};
NEO.publishExplainer = async function(patient, plan, o){
  var prev = plan.publicToken ? await window.__fb.get("publicTreatmentPlans", plan.publicToken).catch(function(){ return null; }) : null;
  var base = await publishTreatmentPlanLink(plan, patient);
  if(!base) return null;
  var token = new URL(base, location.href).searchParams.get("t");
  var snap = await window.__fb.get("publicTreatmentPlans", token);
  if(!snap) throw new Error("Couldn't read the plan page back — please try again");
  var xray = "";
  if(o.xray && o.xray.imageData) xray = await NEO.compressImage(o.xray.imageData, 1100, 0.8, 260000);
  var keep = {};
  if(prev) ["neoViews","neoFirstViewedAt","neoLastViewedAt","neoAcceptedAt","neoAcceptedName","neoAcceptedOption"].forEach(function(k){ if(prev[k]!==undefined) keep[k] = prev[k]; });
  var items = (plan.items||[]).filter(function(it){ return it.status!=="Completed"; });
  snap.neo = { v: 1, text: o.text || "", language: o.language || "english", xray: xray, xrayLabel: o.xray? ((o.xray.category||"X-ray")+(o.xray.tooth? " · tooth "+o.xray.tooth : "")) : "",
    procedures: items.map(function(it){ return { tooth: it.tooth||"", treatment: it.treatment||"", kind: NEO.procKind(it.treatment) }; }),
    emi: (o.emi||[]).filter(function(m){ return m>=2; }), firstName: (patient.name||"").split(" ")[0], publishedAt: nowIso() };
  Object.assign(snap, keep);
  delete snap.id; snap.id = token;
  await window.__fb.put("publicTreatmentPlans", snap);
  var sent = Object.assign({}, await NEO.neoSetting("explainers", {}));
  sent[token] = { patientId: patient.id, name: patient.name, planId: plan.id, at: nowIso() };
  var keys = Object.keys(sent).sort(function(a,b){ return String(sent[b].at).localeCompare(String(sent[a].at)); });
  keys.slice(60).forEach(function(k){ delete sent[k]; });
  await NEO.saveNeoSetting("explainers", sent);
  return location.origin + "/explain.html?t=" + token;
};
NEO.explainerTrack = async function(host){
  var sent = await NEO.neoSetting("explainers", {});
  var keys = Object.keys(sent).sort(function(a,b){ return String(sent[b].at).localeCompare(String(sent[a].at)); }).slice(0,20);
  if(!keys.length){ host.innerHTML = '<div class="neo-muted">Nothing sent yet. When a patient opens their page or taps Accept, it shows here — and you get a WhatsApp alert on Accept.</div>'; return; }
  var docs = await Promise.all(keys.map(function(k){ return window.__fb.get("publicTreatmentPlans", k).catch(function(){ return null; }); }));
  host.innerHTML = keys.map(function(k,i){
    var d = docs[i] || {}, s = sent[k];
    var status = d.neoAcceptedAt ? '<span class="neo-badge ok">✓ Accepted '+esc(NEO.fmtDate(d.neoAcceptedAt))+(d.neoAcceptedOption? " · "+esc(d.neoAcceptedOption):"")+'</span>' :
      d.neoViews ? '<span class="neo-badge mid">👁 Opened '+d.neoViews+'×</span>' : '<span class="neo-badge">Not opened yet</span>';
    return '<div class="neo-rrow" data-pid="'+escA(s.patientId)+'"><span class="neo-av">'+esc(NEO.initials(s.name))+'</span><div class="neo-rmain"><b class="neo-link">'+esc(s.name)+'</b><div class="neo-muted">Sent '+esc(NEO.fmtDate(s.at))+(d.total? " · "+NEO.money(d.total):"")+'</div></div>'+status+
      '<div class="neo-ractions"><a class="neo-mini" href="/explain.html?t='+escA(k)+'" target="_blank" rel="noopener">View</a>'+(d.neoAcceptedAt? '<button class="neo-mini neo-mini-pri" data-book="1">Book</button>':"")+'</div></div>';
  }).join("");
  host.querySelectorAll(".neo-rrow").forEach(function(r){ r.onclick = async function(e){
    if(e.target.dataset.book){ var p = (await NEO.patients()).filter(function(x){ return x.id===r.dataset.pid; })[0]; if(p) openAppointmentForm(null, {patientId:p.id, patientName:p.name}); return; }
    if(e.target.classList.contains("neo-link")) openPatientProfile(r.dataset.pid);
  }; });
};

// =====================================================================
// 5. NO-SHOW PREDICTOR 2.0 (history + booking pattern + live weather)
// =====================================================================
NEO.weather = async function(){
  if(NEO._wx && Date.now()-NEO._wx.at < 1800000) return NEO._wx.data;
  try{
    var r = await fetch("https://api.open-meteo.com/v1/forecast?latitude=28.44&longitude=77.04&hourly=precipitation_probability,temperature_2m&timezone=Asia%2FKolkata&forecast_days=5");
    var j = await r.json(); var m = {};
    (j.hourly.time||[]).forEach(function(t,i){ m[t.slice(0,13)] = { rain: j.hourly.precipitation_probability[i], temp: j.hourly.temperature_2m[i] }; });
    NEO._wx = { at: Date.now(), data: m }; return m;
  }catch(e){ return {}; }
};
NEO.noshowScores = async function(fromOffset, toOffset){
  var today = NEO.today(), from = NEO.addDays(today, fromOffset||0), to = NEO.addDays(today, toOffset==null? 3 : toOffset);
  var appts = await NEO.load("appointments", 20000);
  var wx = await NEO.weather();
  var ptById = {}; (await NEO.patients()).forEach(function(p){ ptById[p.id] = p; });
  var ob = {};
  if(NEO.canFin()) ob = await NEO.outstandingByPatient().catch(function(){ return {}; });
  var hist = {};
  appts.forEach(function(a){ if(!a.patientId || a.date>=today) return; var h = hist[a.patientId] = hist[a.patientId] || {n:0, ns:0, cx:0, done:0}; h.n++; if(a.status==="NoShow") h.ns++; if(a.status==="Cancelled") h.cx++; if(a.status==="Completed") h.done++; });
  var nowM = NEO.nowMins();
  var up = appts.filter(function(a){ return a.date>=from && a.date<=to && (a.status==="Scheduled" || a.status==="Confirmed") && !(a.date===today && NEO.mins(a.startTime)!=null && NEO.mins(a.startTime) < nowM - 30); });
  return up.map(function(a){
    var h = hist[a.patientId] || {n:0, ns:0, cx:0, done:0};
    var s = 12, why = [];
    if(h.n >= 2){ var nsr = h.ns/h.n, cxr = h.cx/h.n; if(h.ns){ s += Math.min(40, nsr*70); why.push(h.ns+" past no-show"+(h.ns>1?"s":"")); } if(cxr >= .25){ s += 12; why.push(Math.round(cxr*100)+"% cancel rate"); } if(!h.ns && h.done>=3){ s -= 8; why.push("reliable regular"); } }
    var pp = ptById[a.patientId] || {};
    if(!h.n && !(pp.lastVisitDate && aisDateOnly(pp.lastVisitDate) < a.date)){ s += 12; why.push("first visit"); }
    var lead = a.createdAt ? aisDaysBetween(aisDateOnly(a.createdAt), a.date) : 0;
    if(lead >= 14){ s += 10; why.push("booked "+lead+" days ago"); } else if(lead === 0){ s -= 6; why.push("booked today"); }
    var m = NEO.mins(a.startTime);
    if(m!=null && m < 11*60){ s += 5; why.push("early slot"); } else if(m!=null && m >= 18*60){ s += 4; why.push("late slot"); }
    if(new Date(a.date+"T12:00:00").getDay()===1){ s += 3; }
    if(ob[a.patientId] > 2000){ s += 7; why.push("₹ balance due"); }
    if(a.neoConfirmSentAt || a.confirmed){ s -= 10; why.push("confirmation sent"); }
    var w = wx[a.date+"T"+String(a.startTime||"10:00").slice(0,2).padStart(2,"0")];
    if(w && w.rain >= 50){ s += Math.round((w.rain-40)/3); why.push("rain "+w.rain+"%"); }
    else if(w && w.temp >= 42){ s += 6; why.push(Math.round(w.temp)+"°C heat"); }
    s = Math.max(3, Math.min(96, Math.round(s)));
    return { a: a, score: s, level: s>=55? "HIGH" : s>=32? "MEDIUM" : "LOW", why: why, wx: w || null };
  }).sort(function(x,y){ return y.score - x.score; });
};
NEO.F.noshow = async function(body){
  body.innerHTML = '<div class="neo-loading"><span class="neo-spin"></span> Reading history and the weather forecast…</div>';
  var rows = await NEO.noshowScores(0, 3);
  var pts = await NEO.patients(); var byId = {}; pts.forEach(function(p){ byId[p.id] = p; });
  var wx = await NEO.weather();
  var high = rows.filter(function(r){ return r.level==="HIGH"; });
  var days = [0,1,2,3].map(function(i){ return NEO.addDays(NEO.today(), i); });
  var wxDay = function(k){ var v = []; for(var h=10; h<=19; h++){ var w = wx[k+"T"+String(h).padStart(2,"0")]; if(w) v.push(w); } if(!v.length) return ""; var rain = Math.max.apply(null, v.map(function(x){ return x.rain||0; })); var t = Math.max.apply(null, v.map(function(x){ return x.temp||0; })); return (rain>=50? "🌧":"☀️")+" "+Math.round(t)+"° · rain "+rain+"%"; };
  // overbooking: slots where the expected no-shows add up
  var slots = rows.filter(function(r){ return r.score >= 55; }).slice(0, 6);
  body.innerHTML =
    '<div class="neo-kpis">'+
      '<div class="neo-kpi"><b>'+rows.length+'</b><span>upcoming visits (4 days)</span></div>'+
      '<div class="neo-kpi bad"><b>'+high.length+'</b><span>high risk</span></div>'+
      '<div class="neo-kpi"><b>'+rows.filter(function(r){ return r.level==="MEDIUM"; }).length+'</b><span>medium risk</span></div>'+
      '<div class="neo-kpi"><b>'+Math.round(rows.reduce(function(s,r){ return s + r.score/100; }, 0))+'</b><span>expected no-shows</span></div>'+
    '</div>'+
    '<div class="neo-wx">'+days.map(function(k){ return '<div><b>'+esc(NEO.dayLabel(k))+'</b><span>'+esc(wxDay(k)||"—")+'</span></div>'; }).join("")+'</div>'+
    (high.length? '<button class="btn btn-primary" id="nnAll" style="margin:10px 0">'+icon('message',15)+' Send confirmation to all '+high.length+' high-risk patients</button>' : "")+
    (slots.length? '<div class="neo-card" style="margin-bottom:12px"><div class="neo-card-h">✦ Safe double-book slots</div>'+slots.map(function(r){ return '<div class="neo-slot"><b>'+esc(NEO.dayLabel(r.a.date))+' '+esc(NEO.t12(r.a.startTime))+'</b> · '+esc(NEO.docName(r.a.doctor))+' — '+r.score+'% chance '+esc(r.a.patientName||"")+' won\'t come. A short walk-in or emergency can go here.</div>'; }).join("")+'</div>' : "")+
    '<div class="neo-list">'+(rows.map(function(r){
      var a = r.a, c = r.level==="HIGH"? "#E11D48" : r.level==="MEDIUM"? "#D97706" : "#1E9E78";
      return '<div class="neo-rrow" data-id="'+escA(a.id)+'"><div class="neo-risk" style="--p:'+r.score+';--c:'+c+'"><b>'+r.score+'</b></div>'+
        '<div class="neo-rmain"><b class="neo-link" data-act="open">'+esc(a.patientName||"")+'</b> <small class="neo-muted">'+esc(NEO.dayLabel(a.date)+" · "+NEO.t12(a.startTime)+" · "+NEO.docName(a.doctor))+'</small>'+
        '<div class="neo-rchips">'+r.why.map(function(w){ return '<span class="neo-rchip">'+esc(w)+'</span>'; }).join("")+'</div></div>'+
        aisBadge(r.level)+'<div class="neo-ractions"><button class="neo-mini neo-mini-pri" data-act="confirm">'+(a.neoConfirmSentAt? "Sent ✓":"Confirm")+'</button></div></div>';
    }).join("") || '<div class="empty-card"><b>No upcoming scheduled visits</b>Nothing to predict for the next 4 days.</div>')+'</div>'+
    '<div class="ai-note">Scores combine each patient\'s own history, how far ahead they booked, slot time, balance due and the Gurgaon weather forecast (Open-Meteo).</div>';
  var send = async function(r){
    var p = byId[r.a.patientId]; if(!p || !NEO.num(p)) return false;
    var prov = new InteraktProvider();
    var res = await prov.sendTemplate({ toNumber: NEO.num(p), templateName: "appointment_update", templateParams: [p.name] });
    if(res && res.success){ var all = await dbGetAll("appointments"); var a = all.filter(function(x){ return x.id===r.a.id; })[0]; if(a){ a.neoConfirmSentAt = nowIso(); await dbPut("appointments", a); r.a.neoConfirmSentAt = a.neoConfirmSentAt; } logActivity("No-show predictor: confirmation sent to "+p.name, {patientId: p.id}); return true; }
    throw new Error((res && res.error) || "Couldn't send");
  };
  body.querySelectorAll(".neo-rrow").forEach(function(row){ row.onclick = async function(e){
    var act = e.target.closest("[data-act]"); if(!act) return;
    var r = rows.filter(function(x){ return x.a.id===row.dataset.id; })[0];
    if(act.dataset.act==="open") return openPatientProfile(r.a.patientId);
    var p = byId[r.a.patientId]; if(!p) return;
    openWhatsAppComposer({ toName: p.name, toNumber: NEO.num(p), patientId: p.id, title: "Confirm appointment",
      message: "Hi "+p.name+", this is to confirm your appointment with Healing Touch Dental on "+NEO.dayLabel(r.a.date)+" at "+NEO.t12(r.a.startTime)+". Please reply YES to confirm or let us know if you need another time.",
      templateName: "appointment_update", templateParams: [p.name],
      onSent: async function(){ var all = await dbGetAll("appointments"); var a = all.filter(function(x){ return x.id===r.a.id; })[0]; if(a){ a.neoConfirmSentAt = nowIso(); await dbPut("appointments", a); } act.textContent = "Sent ✓"; } });
  }; });
  if($("nnAll")) $("nnAll").onclick = async function(e){
    if(!confirm("Send the WhatsApp appointment confirmation (template appointment_update) to "+high.length+" high-risk patients now?")) return;
    var btn = e.currentTarget, ok = 0, fail = 0;
    for(var i=0;i<high.length;i++){
      btn.innerHTML = '<span class="neo-spin"></span> Sending '+(i+1)+' / '+high.length+'…'; btn.disabled = true;
      if(high[i].a.neoConfirmSentAt){ ok++; continue; }
      try{ (await send(high[i])) ? ok++ : fail++; }catch(err){ fail++; }
    }
    btn.innerHTML = icon('check',15)+" Sent "+ok+(fail? " · "+fail+" failed":"");
    showToast("Confirmations sent: "+ok+(fail? ", failed: "+fail : ""));
  };
};

// =====================================================================
// 6. MISSION CONTROL — live clinic floor
// =====================================================================
NEO.F.mission = async function(body){
  var clinics = await NEO.clinics();
  var cid = (typeof selectedClinicId!=="undefined" && selectedClinicId!=="ALL") ? selectedClinicId : getDefaultClinicId(clinics);
  var chairsMap = await NEO.neoSetting("chairs", {});
  var data = { appts: [] };
  body.innerHTML =
    '<div class="neo-mc-top"><select id="mcClinic" class="neo-select">'+clinics.map(function(c){ return '<option value="'+escA(c.id)+'"'+(c.id===cid?" selected":"")+'>'+esc(NEO.clinicShort(c)||c.name)+'</option>'; }).join("")+'</select>'+
    '<span class="neo-live"><i></i> LIVE</span><span class="neo-clock" id="mcClock"></span>'+
    '<button class="neo-mini" id="mcChairs">'+icon('settings',13)+' Chairs</button><button class="neo-mini" id="mcFull">⛶ TV mode</button></div>'+
    '<div class="neo-kpis" id="mcKpis"></div>'+
    '<div class="neo-mc-floor" id="mcFloor"></div>'+
    '<div class="neo-mc-cols"><div class="neo-card"><div class="neo-card-h">🛋 Waiting room</div><div id="mcWait"></div></div>'+
    '<div class="neo-card"><div class="neo-card-h">⏭ Up next</div><div id="mcNext"></div></div>'+
    '<div class="neo-card"><div class="neo-card-h">👨‍⚕️ Doctors</div><div id="mcDocs"></div></div></div>';
  var fmtDur = function(ms){ var s = Math.max(0, Math.floor(ms/1000)); var m = Math.floor(s/60); return m>=60? Math.floor(m/60)+"h "+(m%60)+"m" : m+":"+String(s%60).padStart(2,"0"); };
  var since = function(iso){ return iso? Date.now()-new Date(iso).getTime() : 0; };
  var load = async function(){
    var t = NEO.today();
    var all = await dbGetAll("appointments");
    data.appts = all.filter(function(a){ return a.date===t && (!a.clinicId || a.clinicId===cid) && ["Cancelled","Rescheduled","Reserved"].indexOf(a.status)<0; });
    draw();
  };
  var draw = function(){
    if(!$("mcFloor")) return;
    var n = Number(chairsMap[cid]) || 3;
    var inChair = data.appts.filter(function(a){ return a.status==="InChair"; });
    var waiting = data.appts.filter(function(a){ return a.status==="Arrived"; }).sort(function(a,b){ return String(a.arrivedAt||"").localeCompare(String(b.arrivedAt||"")); });
    var nowM = NEO.nowMins();
    var upcoming = data.appts.filter(function(a){ return a.status==="Scheduled" || a.status==="Confirmed"; }).sort(function(a,b){ return String(a.startTime).localeCompare(String(b.startTime)); });
    var done = data.appts.filter(function(a){ return a.status==="Completed"; });
    // place patients on chairs
    var chairs = []; for(var i=1;i<=Math.max(n, inChair.length);i++) chairs.push({ n: i, a: null });
    var free = inChair.slice();
    inChair.forEach(function(a){ var m = /(\d+)/.exec(String(a.chair||"")); var k = m? +m[1] : 0; if(k && chairs[k-1] && !chairs[k-1].a){ chairs[k-1].a = a; free.splice(free.indexOf(a),1); } });
    free.forEach(function(a){ var c = chairs.filter(function(x){ return !x.a; })[0]; if(c) c.a = a; });
    $("mcFloor").innerHTML = chairs.map(function(c){
      if(!c.a) return '<div class="neo-chair free"><div class="neo-chair-n">Chair '+c.n+'</div><svg viewBox="0 0 120 120" class="neo-ring"><circle cx="60" cy="60" r="52"/></svg><div class="neo-chair-mid"><b>Free</b><span>ready</span></div></div>';
      var a = c.a, el = since(a.startedAt), dur = (Number(a.durationMinutes)||30)*60000, pct = Math.min(1, el/dur), over = el > dur;
      var col = over? "#E11D48" : pct > .8 ? "#D97706" : "#34C59A";
      return '<div class="neo-chair'+(over?" over":"")+'" data-pid="'+escA(a.patientId||"")+'"><div class="neo-chair-n">Chair '+c.n+'</div>'+
        '<svg viewBox="0 0 120 120" class="neo-ring"><circle cx="60" cy="60" r="52"/><circle class="bar" cx="60" cy="60" r="52" style="stroke:'+col+';stroke-dasharray:'+(326.7*pct)+' 326.7"/></svg>'+
        '<div class="neo-chair-mid"><b data-t="'+escA(a.startedAt||"")+'">'+fmtDur(el)+'</b><span>of '+(Number(a.durationMinutes)||30)+' min</span></div>'+
        '<div class="neo-chair-who"><b>'+esc(a.patientName||"")+'</b><small>'+esc((a.treatmentType||"Treatment")+" · "+NEO.docName(a.doctor))+'</small></div>'+(over? '<div class="neo-chair-alert">Over by '+Math.round((el-dur)/60000)+' min</div>':"")+'</div>';
    }).join("");
    $("mcWait").innerHTML = waiting.map(function(a){ var w = since(a.arrivedAt||a.updatedAt); return '<div class="neo-mc-row" data-pid="'+escA(a.patientId||"")+'"><span class="neo-av">'+esc(NEO.initials(a.patientName))+'</span><div><b>'+esc(a.patientName||"")+'</b><small>'+esc(NEO.t12(a.startTime)+" · "+NEO.docName(a.doctor))+'</small></div><span class="neo-wait'+(w>20*60000?" long":"")+'">'+Math.round(w/60000)+' min</span></div>'; }).join("") || '<div class="neo-muted">Nobody waiting.</div>';
    $("mcNext").innerHTML = upcoming.slice(0,8).map(function(a){ var m = NEO.mins(a.startTime), late = m!=null && nowM > m + 5; return '<div class="neo-mc-row" data-pid="'+escA(a.patientId||"")+'"><b class="neo-time">'+esc(NEO.t12(a.startTime))+'</b><div><b>'+esc(a.patientName||"")+'</b><small>'+esc((a.treatmentType||"")+" · "+NEO.docName(a.doctor))+'</small></div>'+(late? '<span class="neo-wait long">late '+(nowM-m)+'m</span>':"")+'</div>'; }).join("") || '<div class="neo-muted">No more bookings today.</div>';
    // doctors running late
    var docs = {};
    data.appts.forEach(function(a){ var d = a.doctor||"Unassigned"; docs[d] = docs[d] || { inChair: 0, waiting: [], late: 0, done: 0 }; });
    inChair.forEach(function(a){ var D = docs[a.doctor||"Unassigned"]; D.inChair++; var over = (since(a.startedAt) - (Number(a.durationMinutes)||30)*60000)/60000; if(over>0) D.late = Math.max(D.late, Math.round(over)); });
    waiting.concat(upcoming).forEach(function(a){ var D = docs[a.doctor||"Unassigned"]; var m = NEO.mins(a.startTime); if(m!=null && nowM >= m - 15) D.waiting.push(a); if(a.status==="Arrived" && m!=null && nowM > m) D.late = Math.max(D.late, nowM - m); });
    done.forEach(function(a){ docs[a.doctor||"Unassigned"].done++; });
    $("mcDocs").innerHTML = Object.keys(docs).map(function(d){ var D = docs[d]; return '<div class="neo-mc-doc"><div><b>'+esc(NEO.docName(d))+'</b><small>'+D.inChair+' in chair · '+D.waiting.length+' waiting · '+D.done+' done</small></div>'+
      (D.late >= 10 ? '<span class="neo-wait long">'+D.late+' min behind</span><button class="neo-mini neo-mini-pri" data-doc="'+escA(d)+'">Inform '+D.waiting.length+'</button>' : '<span class="neo-wait">on time</span>')+'</div>'; }).join("") || '<div class="neo-muted">No appointments today.</div>';
    $("mcDocs").querySelectorAll("[data-doc]").forEach(function(b){ b.onclick = function(){ NEO.informLate(docs[b.dataset.doc], b.dataset.doc); }; });
    var util = n? Math.round(inChair.length/n*100) : 0;
    $("mcKpis").innerHTML = '<div class="neo-kpi"><b>'+inChair.length+'/'+n+'</b><span>chairs busy ('+util+'%)</span></div><div class="neo-kpi"><b>'+waiting.length+'</b><span>waiting</span></div><div class="neo-kpi"><b>'+upcoming.length+'</b><span>still to come</span></div><div class="neo-kpi"><b>'+done.length+'</b><span>completed today</span></div>';
    body.querySelectorAll("[data-pid]").forEach(function(r){ r.onclick = function(e){ if(e.target.closest("button")) return; if(r.dataset.pid) openPatientProfile(r.dataset.pid); }; });
  };
  var tick = setInterval(function(){
    if(!$("mcFloor")){ clearInterval(tick); return; }
    $("mcClock").textContent = new Date().toLocaleTimeString("en-IN",{hour:"numeric",minute:"2-digit",second:"2-digit"});
    body.querySelectorAll("[data-t]").forEach(function(b){ if(b.dataset.t) b.textContent = fmtDur(since(b.dataset.t)); });
  }, 1000);
  var poll = setInterval(function(){ if(!$("mcFloor")){ clearInterval(poll); return; } load(); }, 20000);
  NEO._stop = function(){ clearInterval(tick); clearInterval(poll); };
  $("mcClinic").onchange = function(){ cid = this.value; load(); };
  $("mcChairs").onclick = async function(){
    var v = prompt("How many treatment chairs at this clinic?", String(Number(chairsMap[cid])||3));
    var k = parseInt(v,10); if(!(k>=1 && k<=20)) return;
    chairsMap = Object.assign({}, chairsMap); chairsMap[cid] = k; await NEO.saveNeoSetting("chairs", chairsMap); draw();
  };
  $("mcFull").onclick = function(){ var r = $("neoRoot"); if(document.fullscreenElement) document.exitFullscreen(); else if(r.requestFullscreen) r.requestFullscreen(); else if(r.webkitRequestFullscreen) r.webkitRequestFullscreen(); };
  await load();
};
NEO.informLate = async function(D, doctor){
  var pts = await NEO.patients(); var byId = {}; pts.forEach(function(p){ byId[p.id] = p; });
  var q = D.waiting.map(function(a){ return byId[a.patientId]; }).filter(function(p){ return p && NEO.num(p); });
  if(!q.length) return showToast("No WhatsApp numbers for the waiting patients");
  var mins = Math.max(10, Math.round(D.late/5)*5);
  var i = 0;
  var next = function(){
    if(i >= q.length) return showToast("Informed "+q.length+" patient"+(q.length===1?"":"s"));
    var p = q[i++];
    openWhatsAppComposer({ toName: p.name, toNumber: NEO.num(p), patientId: p.id, title: "Running late ("+i+"/"+q.length+")",
      message: "Hi "+p.name.split(" ")[0]+", "+NEO.docName(doctor)+" is running about "+mins+" minutes behind schedule today. We're sorry for the wait — we'll see you as soon as possible. – Healing Touch Dental",
      onSent: function(){ setTimeout(next, 300); } });
  };
  next();
};

// =====================================================================
// 7. MORNING BRIEFING
// =====================================================================
NEO.briefingData = async function(){
  var t = NEO.today(), y = NEO.addDays(t, -1);
  var [appts, pts, labs, pays] = await Promise.all([NEO.load("appointments", 20000), NEO.patients(), NEO.load("labCases", 60000), NEO.load("payments", 60000)]);
  var byId = {}; pts.forEach(function(p){ byId[p.id] = p; });
  var today = appts.filter(function(a){ return a.date===t && ["Cancelled","Rescheduled","Reserved"].indexOf(a.status)<0; }).sort(function(a,b){ return String(a.startTime).localeCompare(String(b.startTime)); });
  var byDoc = {}; today.forEach(function(a){ var k = NEO.docName(a.doctor); byDoc[k] = (byDoc[k]||0)+1; });
  var paid = {}; pays.forEach(function(p){ if(p.patientId) paid[p.patientId] = (paid[p.patientId]||0) + (Number(p.amount)||0); });
  var vals = Object.keys(paid).map(function(k){ return paid[k]; }).sort(function(a,b){ return b-a; });
  var vipCut = vals.length? vals[Math.max(0, Math.floor(vals.length*0.05)-1)] : Infinity;
  var vips = today.filter(function(a){ return paid[a.patientId] >= vipCut && vipCut > 0; }).map(function(a){ return a.patientName; });
  var firstVisit = today.filter(function(a){ var p = byId[a.patientId] || {}; return !(p.lastVisitDate && aisDateOnly(p.lastVisitDate) < t) && !appts.some(function(b){ return b.patientId===a.patientId && b.date < t; }); }).map(function(a){ return a.patientName; });
  var risk = (await NEO.noshowScores(0,0).catch(function(){ return []; })).filter(function(r){ return r.level==="HIGH"; }).map(function(r){ return r.a.patientName; });
  var labDue = labs.filter(function(l){ return l.patientPromisedDate && l.patientPromisedDate <= t && !/deliver/i.test(String(l.status||"")); });
  var md = t.slice(5);
  var bdays = pts.filter(function(p){ return p.dob && String(p.dob).slice(5,10)===md; }).map(function(p){ return p.name; });
  var yRev = pays.filter(function(p){ return aisDateOnly(p.date)===y; }).reduce(function(s,p){ return s + (Number(p.amount)||0); }, 0);
  var collect = 0, collectNames = [];
  if(NEO.canFin()){ var ob = await NEO.outstandingByPatient(); today.forEach(function(a){ if(ob[a.patientId] > 0 && collectNames.indexOf(a.patientName)<0){ collect += ob[a.patientId]; collectNames.push(a.patientName); } }); }
  return { date: t, weekday: new Date().toLocaleDateString("en-IN",{weekday:"long", day:"numeric", month:"long"}),
    appointments: today.length, firstAppointment: today[0]? NEO.t12(today[0].startTime)+" — "+today[0].patientName : "", byDoctor: byDoc,
    vips: vips, newPatients: firstVisit, highNoShowRisk: risk, toCollectFromTodaysPatients: NEO.canFin()? Math.round(collect) : null, patientsWithDues: collectNames,
    labCasesDue: labDue.map(function(l){ return l.patientName+" ("+(l.caseType||"lab")+")"; }), birthdays: bdays, yesterdaysReceipts: NEO.canFin()? Math.round(yRev) : null };
};
NEO.F.briefing = async function(body){
  body.innerHTML = '<div class="neo-loading"><span class="neo-spin"></span> Preparing today\'s briefing…</div>';
  var d = await NEO.briefingData();
  var cfg = null; try{ cfg = await htbApi("briefing_get"); }catch(e){}
  var hour = new Date().getHours(), greet = hour<12? "Good morning" : hour<17? "Good afternoon" : "Good evening";
  var me = ((await NEO.settings()).doctorName||"").split(" ")[0];
  var li = function(arr, empty){ return arr && arr.length? arr.slice(0,8).map(function(x){ return '<span class="neo-rchip">'+esc(x)+'</span>'; }).join("")+(arr.length>8? '<span class="neo-rchip">+'+(arr.length-8)+'</span>':"") : '<span class="neo-muted">'+esc(empty)+'</span>'; };
  body.innerHTML =
    '<div class="neo-brief">'+
      '<div class="neo-brief-head"><div><div class="neo-kicker">'+esc(d.weekday.toUpperCase())+'</div><h1>'+greet+(me? ", Dr. "+esc(me):"")+' ☀️</h1>'+
        '<p>'+(d.appointments? d.appointments+' patients today'+(d.firstAppointment? ' · first: '+esc(d.firstAppointment) : "") : "No appointments booked yet today")+'</p></div>'+
        '<button class="neo-talk" id="nbPlay"><span class="neo-talk-dot"></span>▶ Play briefing</button></div>'+
      '<div class="neo-kpis">'+
        '<div class="neo-kpi"><b>'+d.appointments+'</b><span>appointments</span></div>'+
        '<div class="neo-kpi"><b>'+d.newPatients.length+'</b><span>new patients</span></div>'+
        '<div class="neo-kpi bad"><b>'+d.highNoShowRisk.length+'</b><span>may not show</span></div>'+
        (d.toCollectFromTodaysPatients!=null? '<div class="neo-kpi"><b>'+NEO.money(d.toCollectFromTodaysPatients)+'</b><span>to collect today</span></div>':"")+
        (d.yesterdaysReceipts!=null? '<div class="neo-kpi"><b>'+NEO.money(d.yesterdaysReceipts)+'</b><span>yesterday\'s receipts</span></div>':"")+
      '</div>'+
      '<div class="neo-brief-grid">'+
        '<div class="neo-card"><div class="neo-card-h">👑 VIPs coming in</div>'+li(d.vips, "No top-5% patients today")+'</div>'+
        '<div class="neo-card"><div class="neo-card-h">⚠️ Might not show</div>'+li(d.highNoShowRisk, "Nobody high-risk")+'</div>'+
        '<div class="neo-card"><div class="neo-card-h">💰 Dues to collect</div>'+li(d.patientsWithDues, d.toCollectFromTodaysPatients==null? "Needs finance access" : "No dues among today's patients")+'</div>'+
        '<div class="neo-card"><div class="neo-card-h">🧪 Lab cases due</div>'+li(d.labCasesDue, "None due")+'</div>'+
        '<div class="neo-card"><div class="neo-card-h">🎂 Birthdays</div>'+li(d.birthdays, "No birthdays today")+'</div>'+
        '<div class="neo-card"><div class="neo-card-h">🩺 Doctors today</div>'+li(Object.keys(d.byDoctor).map(function(k){ return k+" · "+d.byDoctor[k]; }), "—")+'</div>'+
      '</div>'+
      '<div class="neo-card" id="nbAiCard" style="display:none"><div class="neo-card-h">✦ HT\'s briefing</div><div id="nbAi" class="neo-brief-text"></div></div>'+
      '<div class="neo-card"><div class="neo-card-h">📲 On your WhatsApp</div>'+
        '<label class="neo-check"><input type="checkbox" id="nbAuto"'+(cfg && cfg.on!==false? " checked":"")+'> Send this briefing automatically every day at 9 AM</label>'+
        '<div class="neo-muted" style="margin:6px 0 10px">Goes to the numbers in HT Buddy → 🔔 Alerts'+(cfg && cfg.lastSentAt? ' · last sent '+esc(new Date(cfg.lastSentAt).toLocaleString("en-IN")) : "")+'.</div>'+
        '<div class="neo-btnrow"><button class="btn btn-primary" id="nbSend">'+icon('message',15)+' Send to my WhatsApp now</button><button class="btn btn-outline" id="nbAlerts">'+icon('bell',15)+' Alert numbers</button>'+
        ((typeof currentUserIsAdmin!=="undefined" && currentUserIsAdmin)? '<button class="btn btn-outline" id="nbTpl">Submit briefing template to Meta</button>':"")+'</div></div>'+
    '</div>';
  var aiText = null;
  var getAi = async function(){
    if(aiText) return aiText;
    var key = "neoBrief_"+d.date;
    try{ var c = sessionStorage.getItem(key); if(c) return (aiText = c); }catch(e){}
    var r = await aiRequest("neo_briefing", { data: d });
    aiText = (r && r.text) || "";
    try{ sessionStorage.setItem(key, aiText); }catch(e){}
    return aiText;
  };
  $("nbPlay").onclick = async function(e){
    var btn = e.currentTarget;
    if(window.speechSynthesis && speechSynthesis.speaking){ speechSynthesis.cancel(); btn.innerHTML = '<span class="neo-talk-dot"></span>▶ Play briefing'; return; }
    NEO.busy(btn, true, "Preparing…");
    try{
      var txt = await getAi();
      $("nbAiCard").style.display = ""; $("nbAi").textContent = txt;
      NEO.busy(btn, false);
      if(window.speechSynthesis){
        var u = new SpeechSynthesisUtterance(txt.replace(/₹/g,"rupees "));
        var vs = speechSynthesis.getVoices(); var v = vs.filter(function(x){ return /en[-_]IN/i.test(x.lang); })[0] || vs.filter(function(x){ return /^en/i.test(x.lang); })[0];
        if(v) u.voice = v; u.rate = 1.02; u.pitch = 1;
        u.onend = function(){ btn.innerHTML = '<span class="neo-talk-dot"></span>▶ Play again'; };
        btn.innerHTML = '<span class="neo-talk-dot"></span>■ Stop'; speechSynthesis.speak(u);
      }
    }catch(err){ NEO.busy(btn, false); showToast(err.message); }
  };
  NEO._stop = function(){ try{ if(window.speechSynthesis) speechSynthesis.cancel(); }catch(e){} };
  $("nbAuto").onchange = async function(){ try{ await htbApi("briefing_save", { on: this.checked }); showToast(this.checked? "Daily 9 AM briefing on" : "Daily briefing off"); }catch(e){ showToast(e.message); } };
  $("nbSend").onclick = async function(e){
    var btn = e.currentTarget; NEO.busy(btn, true, "Sending…");
    try{ var txt = ""; try{ txt = await getAi(); }catch(x){} var r = await htbApi("briefing_send", { text: txt }); showToast("Briefing sent to "+r.sent+" number"+(r.sent===1?"":"s")); }
    catch(err){ showToast(err.message + (/numbers/i.test(err.message)? " — add your number in HT Buddy → 🔔 Alerts" : "")); }
    NEO.busy(btn, false);
  };
  $("nbAlerts").onclick = function(){ goTo("htbuddy"); setTimeout(function(){ if(typeof htbOpenAlerts==="function") htbOpenAlerts(); }, 600); };
  if($("nbTpl")) $("nbTpl").onclick = async function(e){
    var btn = e.currentTarget; NEO.busy(btn, true, "Submitting…");
    try{
      var tok = await window.__fbAuth.getIdToken();
      var r = await fetch("/api/wa-admin", { method:"POST", headers:{ "Content-Type":"application/json", Authorization:"Bearer "+tok }, body: JSON.stringify({ action:"create_briefing_template" }) }).then(function(x){ return x.json(); });
      var stt = (r.status && r.status[0] && r.status[0].status) || (r.result && r.result.status) || "";
      showToast(r.ok || stt? "Template submitted — status: "+(stt||"pending") : ((r.result && r.result.error && r.result.error.message) || r.error || "Couldn't submit"));
    }catch(err){ showToast(err.message); }
    NEO.busy(btn, false);
  };
};

// =====================================================================
// 8. INVENTORY AUTOPILOT
// =====================================================================
NEO.DEFAULT_KITS = [
  { key:"implant",   label:"Implant surgery",     items:[["Implant fixture",1],["Cover screw / healing abutment",1],["Suture pack",1],["Bone graft 0.5 cc",0.5],["LA cartridge",3],["Sterile surgical drape kit",1]] },
  { key:"rct",       label:"Root canal",          items:[["Rotary file set",0.34],["Gutta-percha points (box)",0.1],["Paper points (box)",0.1],["Sodium hypochlorite (100 ml)",0.2],["RCT sealer",0.05],["LA cartridge",2],["Rubber dam sheet",1]] },
  { key:"crown",     label:"Crown / bridge",      items:[["Impression material (mix)",1],["Temporary crown material",1],["Retraction cord (cm)",10],["Luting cement",0.1]] },
  { key:"filling",   label:"Filling",             items:[["Composite syringe",0.2],["Bonding agent",0.02],["Etchant",0.05],["Matrix band",1]] },
  { key:"extraction",label:"Extraction",          items:[["LA cartridge",2],["Suture pack",0.5],["Gauze pack",1],["Haemostatic sponge",0.5]] },
  { key:"scaling",   label:"Scaling / cleaning",  items:[["Prophy paste (cup)",1],["Polishing cup",1],["Scaler tip",0.05]] },
  { key:"aligner",   label:"Aligners / braces",   items:[["Aligner attachment kit",0.1],["Brackets set",0.2]] },
  { key:"whitening", label:"Whitening",           items:[["Whitening kit",1],["Gingival barrier",0.5]] },
  { key:"consult",   label:"Consultation / check-up", items:[["Examination kit (use)",1]] },
  { key:"general",   label:"Every visit",         items:[["Gloves (pair)",2],["Mask",1],["Patient bib",1],["Suction tip",1],["Disposable tumbler",1]] }
];
NEO.F.inventory = async function(body){
  var kits = await NEO.neoSetting("kits", null) || NEO.DEFAULT_KITS;
  var days = 7;
  var run = async function(){
    var t = NEO.today(), end = NEO.addDays(t, days);
    var appts = (await NEO.load("appointments", 20000)).filter(function(a){ return a.date>=t && a.date<end && ["Cancelled","Rescheduled","NoShow"].indexOf(a.status)<0; });
    var plans = await NEO.load("treatmentPlans", 60000);
    var pend = {}; plans.forEach(function(pl){ (pl.items||[]).forEach(function(it){ if(it.status==="Proposed"||it.status==="Started"){ (pend[pl.patientId] = pend[pl.patientId]||[]).push(it.treatment); } }); });
    var count = {}; kits.forEach(function(k){ count[k.key] = 0; });
    appts.forEach(function(a){
      var kind = a.treatmentType ? NEO.procKind(a.treatmentType) : (pend[a.patientId] && pend[a.patientId][0] ? NEO.procKind(pend[a.patientId][0]) : "general");
      if(kind!=="general" && count[kind]!==undefined) count[kind]++;
      count.general = (count.general||0) + 1;
    });
    var need = {};
    kits.forEach(function(k){ (k.items||[]).forEach(function(it){ var n = it[0]; need[n] = (need[n]||0) + (Number(it[1])||0) * (count[k.key]||0); }); });
    var stock = await dbGetAll("inventoryItems").catch(function(){ return []; });
    var vendors = await dbGetAll("vendors").catch(function(){ return []; });
    var rows = Object.keys(need).filter(function(n){ return need[n] > 0; }).map(function(n){
      var nn = normalizeStr(n).replace(/\(.*?\)/g,"").trim();
      var s = stock.filter(function(i){ var x = normalizeStr(i.name||""); return x && (x.indexOf(nn)>=0 || nn.indexOf(x)>=0 || nn.split(" ").filter(function(w){ return w.length>3; }).every(function(w){ return x.indexOf(w)>=0; })); })[0];
      var have = s? Number(s.quantityInStock)||0 : null;
      var req = Math.ceil(need[n]*10)/10;
      var order = have==null? Math.ceil(req*1.2) : Math.max(0, Math.ceil(req*1.2 - have));
      return { name: n, need: req, have: have, unit: s? (s.unit||"") : "", order: order, item: s };
    }).sort(function(a,b){ return (b.order>0) - (a.order>0) || b.need - a.need; });
    var short = rows.filter(function(r){ return r.order > 0; });
    body.innerHTML =
      '<div class="neo-mc-top"><span class="neo-muted">Based on</span><select id="niDays" class="neo-select">'+[7,14,30].map(function(d){ return '<option value="'+d+'"'+(d===days?" selected":"")+'>next '+d+' days</option>'; }).join("")+'</select><span class="neo-muted">of bookings · '+appts.length+' visits</span><button class="neo-mini" id="niKits">'+icon('edit',13)+' Edit kits</button></div>'+
      '<div class="neo-kpis">'+kits.filter(function(k){ return k.key!=="general" && count[k.key]; }).map(function(k){ return '<div class="neo-kpi"><b>'+count[k.key]+'</b><span>'+esc(k.label)+'</span></div>'; }).join("")+'<div class="neo-kpi bad"><b>'+short.length+'</b><span>items to order</span></div></div>'+
      (stock.length? "" : '<div class="neo-note" style="margin-bottom:10px">Your Inventory has no stock items yet, so every item shows as “order”. Add items (with quantity in stock) under Inventory and Autopilot will subtract what you have.</div>')+
      '<div class="neo-card"><table class="neo-table"><thead><tr><th>Item</th><th>Needed</th><th>In stock</th><th>Order</th></tr></thead><tbody>'+
      rows.map(function(r){ return '<tr class="'+(r.order>0?"short":"")+'"><td>'+esc(r.name)+'</td><td>'+r.need+'</td><td>'+(r.have==null? '<span class="neo-muted">—</span>' : r.have+" "+esc(r.unit))+'</td><td><b>'+(r.order>0? r.order : "✓")+'</b></td></tr>'; }).join("")+'</tbody></table></div>'+
      (short.length? '<div class="neo-card"><div class="neo-card-h">✦ Draft purchase order</div><textarea id="niPo" class="neo-transcript" style="min-height:140px">'+esc(NEO.poText(short))+'</textarea>'+
        '<div class="neo-btnrow"><select id="niVendor" class="neo-select"><option value="">Choose supplier…</option>'+vendors.map(function(v){ return '<option value="'+escA(v.id)+'">'+esc(v.name)+(v.phone? "":" (no phone)")+'</option>'; }).join("")+'</select>'+
        '<button class="btn btn-primary" id="niSend">'+icon('message',15)+' Send on WhatsApp</button><button class="btn btn-outline" id="niCopy">Copy</button></div></div>' : '<div class="empty-card"><b>You\'re stocked</b>Nothing to order for the coming bookings.</div>');
    $("niDays").onchange = function(){ days = Number(this.value); run(); };
    $("niKits").onclick = function(){ NEO.editKits(kits, async function(k){ kits = k; await NEO.saveNeoSetting("kits", k); run(); }); };
    if($("niCopy")) $("niCopy").onclick = function(){ try{ navigator.clipboard.writeText($("niPo").value); showToast("Copied"); }catch(e){} };
    if($("niSend")) $("niSend").onclick = function(){
      var v = vendors.filter(function(x){ return x.id===$("niVendor").value; })[0];
      if(!v) return showToast("Choose the supplier");
      if(!v.phone) return showToast(v.name+" has no phone number saved (Inventory → Vendors)");
      openWhatsAppComposer({ toName: v.name, toNumber: v.phone, title: "Purchase order", message: $("niPo").value });
    };
  };
  body.innerHTML = '<div class="neo-loading"><span class="neo-spin"></span> Reading the schedule…</div>';
  await run();
};
NEO.poText = function(rows){
  return "Hello, this is Healing Touch Dental, Gurgaon. Please send the following:\n\n" + rows.map(function(r,i){ return (i+1)+". "+r.name+" — "+r.order+(r.unit? " "+r.unit:""); }).join("\n") + "\n\nPlease confirm availability, price and delivery date. Thank you!";
};
NEO.editKits = function(kits, onSave){
  openSheet('<button class="sheet-close" onclick="closeSheet()">'+icon('close',18)+'</button><h2>Procedure kits</h2>'+
    '<p>What one procedure uses. One item per line as <b>Item name = quantity</b> (decimals OK, e.g. a file set used for 3 RCTs = 0.34).</p>'+
    kits.map(function(k,i){ return '<div class="field"><label>'+esc(k.label)+'</label><textarea rows="4" data-k="'+i+'">'+esc((k.items||[]).map(function(it){ return it[0]+" = "+it[1]; }).join("\n"))+'</textarea></div>'; }).join("")+
    '<div class="neo-btnrow"><button class="btn btn-primary" id="nkSave">Save</button><button class="btn btn-outline" id="nkReset">Reset to defaults</button></div>');
  $("nkSave").onclick = function(){
    var out = kits.map(function(k,i){ var t = document.querySelector('[data-k="'+i+'"]').value; return { key: k.key, label: k.label, items: t.split("\n").map(function(l){ var m = /^(.+?)\s*=\s*([\d.]+)\s*$/.exec(l.trim()); return m? [m[1].trim(), Number(m[2])] : null; }).filter(Boolean) }; });
    closeSheet(); onSave(out); showToast("Kits saved");
  };
  $("nkReset").onclick = function(){ closeSheet(); onSave(NEO.DEFAULT_KITS); };
};

// =====================================================================
// 9. 3D TOOTH TIMELINE (three.js, loaded on demand)
// =====================================================================
NEO.loadScript = function(src){
  return new Promise(function(res, rej){
    if(document.querySelector('script[src="'+src+'"]')){ var w = 0, iv = setInterval(function(){ if(window.THREE || ++w>100){ clearInterval(iv); window.THREE? res() : rej(new Error("3D engine didn't load")); } }, 100); return; }
    var s = document.createElement("script"); s.src = src; s.onload = function(){ res(); }; s.onerror = function(){ rej(new Error("Couldn't load the 3D engine — check the internet connection")); };
    document.head.appendChild(s);
  });
};
NEO.TOOTH_KIND = {
  filling:   { c:"#7FB3E6", label:"Filling" },
  rct:       { c:"#F2A93B", label:"Root canal" },
  crown:     { c:"#E8C46A", label:"Crown / bridge" },
  implant:   { c:"#B8C4CC", label:"Implant" },
  extraction:{ c:"#E11D48", label:"Extracted" },
  scaling:   { c:"#34C59A", label:"Cleaning" },
  aligner:   { c:"#9CA3AF", label:"Aligners / braces" },
  whitening: { c:"#FFFFFF", label:"Whitening" },
  general:   { c:"#34C59A", label:"Other treatment" }
};
NEO.parseTeeth = function(t){
  var out = [], m, re = /\b([1-8][1-8])\b/g; t = String(t||"");
  while((m = re.exec(t))){ var q = +m[1][0], i = +m[1][1]; if(q>=5){ if(i>5) continue; q = q-4; } if(i>=1 && i<=8) out.push(q*10+i); }
  return out.filter(function(x,i){ return out.indexOf(x)===i; });
};
NEO.toothEvents = async function(pid){
  var ev = [];
  var charts = (await dbGetAll("dentalCharts")).filter(function(c){ return c.patientId===pid; });
  charts.forEach(function(c){ (c.entries||[]).forEach(function(e){
    var teeth = (e.teeth||[]).map(function(x){ return NEO.parseTeeth(x)[0]; }).filter(Boolean);
    var name = e.treatmentType || e.examination || e.cond || "";
    var cat = String(e.category||"");
    if(!teeth.length || !name) return;
    var kind = /missing/i.test(name) ? "extraction" : NEO.procKind(name);
    if(/finding|caries|decay/i.test(cat+" "+name) && kind==="general") return;
    ev.push({ date: aisDateOnly(c.date || e.createdAt), teeth: teeth, kind: kind, name: name, src: "chart" });
  }); });
  var plans = (await dbGetAll("treatmentPlans")).filter(function(p){ return p.patientId===pid; });
  plans.forEach(function(pl){ (pl.items||[]).forEach(function(it){
    if(it.status!=="Completed" && it.status!=="Started") return;
    var kind = NEO.procKind(it.treatment);
    var teeth = NEO.parseTeeth(it.tooth);
    if(!teeth.length && (kind==="scaling"||kind==="aligner"||kind==="whitening")) teeth = [11,12,13,14,15,16,17,21,22,23,24,25,26,27,31,32,33,34,35,36,37,41,42,43,44,45,46,47];
    if(!teeth.length) return;
    ev.push({ date: aisDateOnly(it.completedAt || it.treatmentDate || pl.createdDate), teeth: teeth, kind: kind, name: it.treatment, src: "plan", started: it.status==="Started" });
  }); });
  ev = ev.filter(function(e){ return e.date && e.kind!=="consult"; });
  var seen = {};
  ev = ev.filter(function(e){ var k = e.date+"|"+e.kind+"|"+e.teeth.join(","); if(seen[k]) return false; seen[k] = 1; return true; });
  ev.sort(function(a,b){ return a.date.localeCompare(b.date); });
  return ev;
};
NEO.F.timeline = async function(body){
  body.innerHTML = '<div class="neo-card"><div id="ntPick"></div></div><div id="ntStage"></div>';
  NEO.patientPicker($("ntPick"), function(p){ NEO.timelineFor(p); }, { autofocus: true });
};
NEO.timelineFor = async function(p){
  var stage = $("ntStage");
  stage.innerHTML = '<div class="neo-loading"><span class="neo-spin"></span> Building '+esc(p.name)+'\'s 3D jaw…</div>';
  try{ await NEO.loadScript("https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"); }
  catch(e){ stage.innerHTML = '<div class="ais-err">'+esc(e.message)+'</div>'; return; }
  var ev = await NEO.toothEvents(p.id);
  var dates = ev.map(function(e){ return e.date; }).filter(function(d,i,a){ return a.indexOf(d)===i; });
  stage.innerHTML =
    '<div class="neo-3d-wrap"><div class="neo-3d" id="nt3d"><div class="neo-3d-hint">Drag to rotate · scroll / pinch to zoom · tap a tooth</div><div class="neo-3d-tip" id="ntTip"></div></div>'+
    '<div class="neo-3d-side"><div class="neo-card-h">'+esc(p.name)+'</div><div class="neo-legend">'+Object.keys(NEO.TOOTH_KIND).filter(function(k){ return ev.some(function(e){ return e.kind===k; }); }).map(function(k){ return '<span><i style="background:'+NEO.TOOTH_KIND[k].c+'"></i>'+NEO.TOOTH_KIND[k].label+'</span>'; }).join("")+'</div>'+
    '<div class="neo-3d-events" id="ntEv">'+(ev.length? ev.map(function(e,i){ return '<div class="neo-3d-ev" data-i="'+i+'"><b>'+esc(NEO.fmtDate(e.date))+'</b><span><i style="background:'+NEO.TOOTH_KIND[e.kind].c+'"></i>'+esc(e.name)+' · '+e.teeth.slice(0,6).join(", ")+(e.teeth.length>6?"…":"")+(e.started? " (in progress)":"")+'</span></div>'; }).join("") : '<div class="neo-muted">No completed treatments on record yet — the jaw shows healthy teeth.</div>')+'</div></div></div>'+
    (dates.length? '<div class="neo-3d-time"><button class="neo-mini neo-mini-pri" id="ntPlay">▶ Play</button><input type="range" id="ntSlider" min="0" max="'+(dates.length-1)+'" value="'+(dates.length-1)+'"><b id="ntDate"></b></div>' : "");
  var THREE = window.THREE, host = $("nt3d");
  var W = host.clientWidth, H = host.clientHeight;
  var renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio||1)); renderer.setSize(W, H);
  host.appendChild(renderer.domElement);
  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(38, W/H, 0.1, 100); camera.position.set(0, 1.2, 13); camera.lookAt(0, 0, 0);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x223322, 0.75));
  var key = new THREE.DirectionalLight(0xffffff, 0.75); key.position.set(4, 8, 10); scene.add(key);
  var rim = new THREE.PointLight(0x34C59A, 0.9, 40); rim.position.set(-6, 3, -6); scene.add(rim);
  var jaw = new THREE.Group(); scene.add(jaw);
  var R1 = 3.5, R2 = 3.9;
  var posFor = function(q, i, upper){ var th = (i-0.55)/8 * Math.PI*0.5*1.02; var side = (q===1||q===4)? -1 : 1; return new THREE.Vector3(side*R1*Math.sin(th), upper? 0.75 : -0.75, R2*Math.cos(th) - 2.0); };
  var size = function(i){ return i<=2? [0.34,0.62,0.22] : i===3? [0.36,0.68,0.32] : i<=5? [0.38,0.52,0.42] : [0.52,0.48,0.52]; };
  var toothGeo = new THREE.SphereGeometry(1, 22, 16);
  var teeth = {};
  [1,2,3,4].forEach(function(q){ for(var i=1;i<=8;i++){
    var upper = q<=2, p3 = posFor(q, i, upper), s = size(i);
    var mat = new THREE.MeshStandardMaterial({ color: 0xF4EFE4, roughness: 0.32, metalness: 0.02 });
    var m = new THREE.Mesh(toothGeo, mat); m.scale.set(s[0], s[1], s[2]); m.position.copy(p3);
    m.rotation.y = Math.atan2(p3.x, p3.z+2.0); m.userData = { n: q*10+i };
    var post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.08, 0.9, 12), new THREE.MeshStandardMaterial({ color: 0x9aa4ab, metalness: 0.85, roughness: 0.25 }));
    post.position.copy(p3); post.position.y += upper? 0.75 : -0.75; post.visible = false;
    jaw.add(m); jaw.add(post); teeth[q*10+i] = { mesh: m, post: post, base: s, upper: upper };
  } });
  var gumMat = new THREE.MeshStandardMaterial({ color: 0xE58A97, roughness: 0.6, transparent: true, opacity: 0.92 });
  [true,false].forEach(function(up){
    var pts = []; for(var k=-8;k<=8;k++){ if(k===0) continue; var q = k<0? (up?1:4) : (up?2:3); var v = posFor(q, Math.abs(k), up); v.y += up? 0.55 : -0.55; pts.push(v); }
    pts.sort(function(a,b){ return a.x-b.x; });
    var g = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 0.42, 10, false), gumMat); jaw.add(g);
  });
  var apply = function(uptoDate){
    Object.keys(teeth).forEach(function(n){ var T = teeth[n]; T.mesh.visible = true; T.post.visible = false; T.mesh.material.color.set(0xF4EFE4); T.mesh.material.emissive.set(0x000000); T.mesh.material.metalness = 0.02; T.mesh.material.opacity = 1; T.mesh.material.transparent = false; T.state = []; });
    ev.forEach(function(e){
      if(e.date > uptoDate) return;
      e.teeth.forEach(function(n){ var T = teeth[n]; if(!T) return; var mt = T.mesh.material, k = NEO.TOOTH_KIND[e.kind];
        T.state.push(e);
        if(e.kind==="extraction"){ mt.transparent = true; mt.opacity = 0.12; return; }
        if(e.kind==="implant"){ mt.transparent = false; mt.opacity = 1; mt.color.set(0xFFFFFF); T.post.visible = true; return; }
        if(e.kind==="crown"){ mt.color.set(k.c); mt.metalness = 0.55; return; }
        if(e.kind==="rct"){ mt.emissive.set(0xF2A93B); mt.emissiveIntensity = 0.45; return; }
        if(e.kind==="filling"){ mt.color.lerp(new THREE.Color(k.c), 0.45); return; }
        if(e.kind==="whitening"){ mt.color.set(0xFFFFFF); return; }
        if(e.kind==="general"){ mt.emissive.set(0x1E9E78); mt.emissiveIntensity = 0.25; }
      });
    });
    var de = $("ntDate"); if(de) de.textContent = uptoDate ? NEO.fmtDate(uptoDate) : "";
    document.querySelectorAll(".neo-3d-ev").forEach(function(el){ var e = ev[+el.dataset.i]; el.classList.toggle("past", e.date <= uptoDate); el.classList.toggle("now", e.date === uptoDate); });
  };
  apply(dates.length? dates[dates.length-1] : "9999");
  // interaction
  var rotY = -0.35, rotX = 0.28, dist = 13, drag = null, pinch = 0, alive = true, auto = true;
  var dom = renderer.domElement;
  dom.style.touchAction = "none";
  dom.addEventListener("pointerdown", function(e){ drag = { x: e.clientX, y: e.clientY, moved: 0 }; auto = false; try{ dom.setPointerCapture(e.pointerId); }catch(x){} });
  dom.addEventListener("pointermove", function(e){ if(!drag) return; var dx = e.clientX-drag.x, dy = e.clientY-drag.y; drag.moved += Math.abs(dx)+Math.abs(dy); rotY += dx*0.008; rotX = Math.max(-0.9, Math.min(1.1, rotX + dy*0.006)); drag.x = e.clientX; drag.y = e.clientY; });
  dom.addEventListener("pointerup", function(e){ if(drag && drag.moved < 6) pick(e); drag = null; });
  dom.addEventListener("wheel", function(e){ e.preventDefault(); dist = Math.max(7, Math.min(22, dist + e.deltaY*0.01)); }, { passive: false });
  dom.addEventListener("touchmove", function(e){ if(e.touches.length===2){ var d = Math.hypot(e.touches[0].clientX-e.touches[1].clientX, e.touches[0].clientY-e.touches[1].clientY); if(pinch) dist = Math.max(7, Math.min(22, dist - (d-pinch)*0.03)); pinch = d; } }, { passive: true });
  dom.addEventListener("touchend", function(){ pinch = 0; });
  var ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  var pick = function(e){
    var r = dom.getBoundingClientRect(); mouse.x = ((e.clientX-r.left)/r.width)*2-1; mouse.y = -((e.clientY-r.top)/r.height)*2+1;
    ray.setFromCamera(mouse, camera);
    var hit = ray.intersectObjects(Object.keys(teeth).map(function(n){ return teeth[n].mesh; }))[0];
    var tip = $("ntTip"); if(!tip) return;
    if(!hit){ tip.style.display = "none"; return; }
    var n = hit.object.userData.n, T = teeth[n];
    tip.innerHTML = '<b>Tooth '+n+'</b>'+(T.state.length? T.state.map(function(e){ return '<div>'+esc(NEO.fmtDate(e.date))+' · '+esc(e.name)+'</div>'; }).join("") : '<div>No treatment on record</div>');
    tip.style.display = "block"; tip.style.left = Math.min(r.width-190, e.clientX-r.left+10)+"px"; tip.style.top = Math.max(6, e.clientY-r.top-20)+"px";
  };
  var t0 = performance.now();
  var loop = function(now){
    if(!alive) return;
    if(!document.body.contains(dom)){ alive = false; renderer.dispose(); return; }
    if(auto) rotY = -0.35 + Math.sin((now-t0)/2600)*0.5;
    jaw.rotation.y = rotY; jaw.rotation.x = rotX;
    camera.position.set(0, 1.2, dist); camera.lookAt(0, 0, 0);
    var w = host.clientWidth, h = host.clientHeight; if(w!==W || h!==H){ W = w; H = h; renderer.setSize(W, H); camera.aspect = W/H; camera.updateProjectionMatrix(); }
    renderer.render(scene, camera);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  NEO._stop = function(){ alive = false; try{ renderer.dispose(); }catch(e){} };
  var sl = $("ntSlider");
  if(sl){
    sl.oninput = function(){ apply(dates[+sl.value]); };
    apply(dates[+sl.value]);
    var playing = null;
    $("ntPlay").onclick = function(){
      if(playing){ clearInterval(playing); playing = null; this.textContent = "▶ Play"; return; }
      var b = this; b.textContent = "■ Stop"; var i = 0; apply("0000"); sl.value = 0;
      playing = setInterval(function(){ if(!document.body.contains(sl) || i>=dates.length){ clearInterval(playing); playing = null; b.textContent = "▶ Play"; return; } sl.value = i; apply(dates[i]); i++; }, 1100);
    };
  }
  document.querySelectorAll(".neo-3d-ev").forEach(function(el){ el.onclick = function(){ var e = ev[+el.dataset.i]; var i = dates.indexOf(e.date); if(sl){ sl.value = i; } apply(e.date); }; });
};

// =====================================================================
// 10. X-RAY SECOND LOOK
// =====================================================================
NEO.F.xray = async function(body){
  var all = (await dbGetAll("xrays")).filter(function(x){ return x.imageData; }).sort(function(a,b){ return String(b.date).localeCompare(String(a.date)); });
  var pts = await NEO.patients(); var byId = {}; pts.forEach(function(p){ byId[p.id] = p; });
  body.innerHTML =
    '<div class="neo-card"><div id="nxPick"></div><div class="neo-card-h" style="margin-top:10px" id="nxListH">Recent X-rays</div><div class="neo-xr-grid" id="nxList"></div></div><div id="nxView"></div>';
  var list = function(rows){
    $("nxList").innerHTML = rows.slice(0,16).map(function(x){ var p = byId[x.patientId]||{}; return '<div class="neo-xr" data-id="'+escA(x.id)+'"><img src="'+x.imageData+'" loading="lazy"><small>'+esc((p.name||"")+" · "+(x.category||"X-ray")+" · "+NEO.fmtDate(x.date))+'</small></div>'; }).join("") || '<div class="neo-muted">No X-rays found.</div>';
    $("nxList").querySelectorAll(".neo-xr").forEach(function(el){ el.onclick = function(){ NEO.xrayView(all.filter(function(x){ return x.id===el.dataset.id; })[0], byId); }; });
  };
  NEO.patientPicker($("nxPick"), function(p){ $("nxListH").textContent = p.name+"'s X-rays"; list(all.filter(function(x){ return x.patientId===p.id; })); }, { placeholder: "Filter by patient…" });
  list(all);
};
NEO.xrayView = function(x, byId){
  var host = $("nxView"), p = byId[x.patientId] || {};
  host.innerHTML =
    '<div class="neo-xv">'+
      '<div class="neo-xv-canvas"><canvas id="nxCv"></canvas><div class="neo-xv-scan"></div></div>'+
      '<div class="neo-xv-side">'+
        '<div class="neo-card-h">'+esc(p.name||"")+' · '+esc(x.category||"X-ray")+(x.tooth? " · tooth "+esc(x.tooth):"")+'</div><div class="neo-muted">'+esc(NEO.fmtDate(x.date))+'</div>'+
        '<div class="neo-xv-tools">'+
          '<label>Brightness <input type="range" id="nxB" min="-80" max="80" value="0"></label>'+
          '<label>Contrast <input type="range" id="nxC" min="-60" max="120" value="0"></label>'+
          '<div class="neo-btnrow">'+[["inv","Invert"],["eq","Equalise"],["sharp","Sharpen"],["heat","Heat map"],["reset","Reset"]].map(function(b){ return '<button class="neo-mini" data-tool="'+b[0]+'">'+b[1]+'</button>'; }).join("")+'</div></div>'+
        '<button class="btn btn-primary btn-block" id="nxAi">'+icon('sparkle',16)+' AI second look <small style="opacity:.8">(experimental)</small></button>'+
        '<div id="nxOut"></div>'+
      '</div></div>';
  host.scrollIntoView({ behavior: "smooth", block: "start" });
  var img = new Image(), cv = $("nxCv"), ctx = cv.getContext("2d"), base = null;
  var opt = { b: 0, c: 0, inv: false, eq: false, sharp: false, heat: false };
  img.onload = function(){
    var s = Math.min(1, 1400/Math.max(img.width, img.height));
    cv.width = Math.round(img.width*s); cv.height = Math.round(img.height*s);
    ctx.drawImage(img, 0, 0, cv.width, cv.height); base = ctx.getImageData(0, 0, cv.width, cv.height); draw();
  };
  img.src = x.imageData;
  var draw = function(){
    if(!base) return;
    var w = cv.width, h = cv.height, src = base.data, out = ctx.createImageData(w, h), d = out.data, n = w*h, i, g;
    var gray = new Uint8ClampedArray(n);
    for(i=0;i<n;i++) gray[i] = (src[i*4]*0.299 + src[i*4+1]*0.587 + src[i*4+2]*0.114);
    if(opt.eq){ var hist = new Array(256).fill(0); for(i=0;i<n;i++) hist[gray[i]]++; var cdf = 0, map = new Array(256), min = hist.find(function(v){ return v>0; })||0; for(i=0;i<256;i++){ cdf += hist[i]; map[i] = Math.round((cdf-min)/Math.max(1,n-min)*255); } for(i=0;i<n;i++) gray[i] = map[gray[i]]; }
    if(opt.sharp){ var cp = new Uint8ClampedArray(gray); for(var yy=1;yy<h-1;yy++) for(var xx=1;xx<w-1;xx++){ var k = yy*w+xx; gray[k] = 5*cp[k] - cp[k-1] - cp[k+1] - cp[k-w] - cp[k+w]; } }
    var cf = (259*(opt.c+255))/(255*(259-opt.c));
    for(i=0;i<n;i++){
      g = cf*(gray[i]-128)+128+opt.b; if(opt.inv) g = 255-g; g = g<0?0:g>255?255:g;
      if(opt.heat){ var t = g/255; d[i*4] = Math.min(255, Math.max(0, 255*Math.min(1, t*2.2-0.3))); d[i*4+1] = Math.min(255, Math.max(0, 255*(t<0.5? t*1.6 : 1.6-t*1.2))); d[i*4+2] = Math.min(255, Math.max(0, 255*(1-t*1.8))); }
      else { d[i*4] = d[i*4+1] = d[i*4+2] = g; }
      d[i*4+3] = 255;
    }
    ctx.putImageData(out, 0, 0);
  };
  $("nxB").oninput = function(){ opt.b = +this.value; draw(); };
  $("nxC").oninput = function(){ opt.c = +this.value; draw(); };
  host.querySelectorAll("[data-tool]").forEach(function(b){ b.onclick = function(){
    var t = b.dataset.tool;
    if(t==="reset"){ opt = { b:0, c:0, inv:false, eq:false, sharp:false, heat:false }; $("nxB").value = 0; $("nxC").value = 0; host.querySelectorAll("[data-tool]").forEach(function(z){ z.classList.remove("neo-mini-pri"); }); }
    else { opt[t] = !opt[t]; b.classList.toggle("neo-mini-pri", opt[t]); }
    draw();
  }; });
  $("nxAi").onclick = async function(e){
    var btn = e.currentTarget; NEO.busy(btn, true, "Looking closely…");
    host.querySelector(".neo-xv-canvas").classList.add("scanning");
    try{
      var small = await NEO.compressImage(x.imageData, 1024, 0.85, 600000);
      var r = await aiRequest("neo_xray", { image: small, category: x.category||"", tooth: x.tooth||"", notes: String(x.notes||"").slice(0,300) });
      var obs = (r.observations||[]).filter(function(o){ return o && (o.finding||o.area); });
      $("nxOut").innerHTML = '<div class="neo-card neo-reveal" style="margin-top:12px"><div class="neo-card-h">✦ Areas worth a closer look</div>'+
        (r.imageType||r.quality? '<div class="neo-muted" style="margin-bottom:6px">'+esc([r.imageType, r.quality].filter(Boolean).join(" · "))+'</div>':"")+
        (r.contents? '<div style="font-size:13px;margin-bottom:6px"><b>Seen:</b> '+esc(r.contents)+'</div>':"")+
        (obs.length? obs.map(function(o){ var c = String(o.confidence||"low").toLowerCase(); return '<div class="neo-obs"><span class="neo-badge '+(c==="high"?"bad":c==="medium"?"mid":"")+'">'+esc(c)+'</span><div><b>'+esc(o.area||"")+'</b> '+esc(o.finding||"")+'</div></div>'; }).join("") : "")+
        (r.summary? '<p style="margin:8px 0 0">'+esc(r.summary)+'</p>':"")+
        ((r.suggestedChecks||[]).filter(Boolean).length? '<div class="neo-card-h" style="margin-top:10px">Suggested checks</div>'+r.suggestedChecks.filter(Boolean).map(function(s){ return '<div>• '+esc(s)+'</div>'; }).join(""):"")+
        '<div class="neo-warn">Assistive only — not a diagnosis. AI can miss things or see things that aren\'t there; always confirm clinically.</div>'+
        '<button class="neo-mini" id="nxSave" style="margin-top:8px">Save to X-ray notes</button>'+
        '<div class="ai-note">✦ '+esc(aiRequest.last||"AI")+'</div></div>';
      $("nxSave").onclick = async function(){
        var rec = (await dbGetAll("xrays")).filter(function(z){ return z.id===x.id; })[0]; if(!rec) return;
        var line = "[AI second look "+new Date().toLocaleDateString("en-IN")+"] "+(r.summary || obs.map(function(o){ return (o.area? o.area+": ":"")+o.finding; }).join("; "));
        rec.notes = (rec.notes? rec.notes+"\n" : "") + line.slice(0, 900); rec.updatedAt = nowIso();
        await dbPut("xrays", rec); this.textContent = "Saved ✓"; this.disabled = true;
      };
    }catch(err){ $("nxOut").innerHTML = '<div class="ais-err" style="margin-top:12px">'+esc(err.message)+'</div>'; }
    host.querySelector(".neo-xv-canvas").classList.remove("scanning");
    NEO.busy(btn, false);
  };
};
})();
