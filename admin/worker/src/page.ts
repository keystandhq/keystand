// The admin page: one self-contained document. Data is only ever put on the page as text (never as markup).
export const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Keystand Admin</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&display=swap">
<style>
:root{color-scheme:light;--bg:#f6f8fc;--panel:#fff;--panel2:#f1f4fa;--line:#e3e8f2;--line2:#c9d2e3;--ink:#0f1b3d;--text:#1f2a44;--muted:#5a6683;
--blue:#2f5bea;--onblue:#fff;--bluetext:#2549c9;--tint:#e8eeff;--ok:#15803d;--oktint:#dcfce7;--warn:#a16207;--danger:#c2410c;--dangertint:#ffedd5;--violet:#6d3fd6;--violettint:#efe9ff;
--font:"Hanken Grotesk",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;--mono:"IBM Plex Mono",ui-monospace,Menlo,monospace}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--bg:#0a0f1e;--panel:#111830;--panel2:#161f3a;--line:#233052;--line2:#34426a;--ink:#eef2ff;--text:#d5dcf0;--muted:#9aa6c4;--blue:#6f8fff;--onblue:#0a0f1e;--bluetext:#8ea7ff;--tint:#1a2550;--ok:#4ade80;--oktint:#0f2a1a;--warn:#fbbf24;--danger:#fb923c;--dangertint:#2b160a;--violet:#b49bff;--violettint:#241a45}}
:root[data-theme=dark]{color-scheme:dark;--bg:#0a0f1e;--panel:#111830;--panel2:#161f3a;--line:#233052;--line2:#34426a;--ink:#eef2ff;--text:#d5dcf0;--muted:#9aa6c4;--blue:#6f8fff;--onblue:#0a0f1e;--bluetext:#8ea7ff;--tint:#1a2550;--ok:#4ade80;--oktint:#0f2a1a;--warn:#fbbf24;--danger:#fb923c;--dangertint:#2b160a;--violet:#b49bff;--violettint:#241a45}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:400 15px/1.5 var(--font)}
.wrap{max-width:1100px;margin:0 auto;padding-block:22px 80px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
h1,h2,h3{color:var(--ink);margin:0;text-wrap:balance}h1{font:800 22px/1.2 var(--font)}h2{font:700 18px/1.3 var(--font);margin:26px 0 10px}
.top{display:flex;align-items:center;gap:14px;flex-wrap:wrap;justify-content:space-between}
.brand{display:flex;align-items:center;gap:10px}.logo{width:30px;height:30px;border-radius:9px;background:#2f5bea;color:#fff;display:grid;place-items:center;font:700 12px var(--mono)}
.who{font:500 12px var(--mono);color:var(--muted)}
nav{display:flex;gap:6px;margin:16px 0 4px;flex-wrap:wrap}nav a{padding:7px 14px;border-radius:99px;border:1px solid var(--line2);background:var(--panel);color:var(--text);text-decoration:none;font-weight:600;font-size:14px}
nav a[aria-current=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:14px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px 14px;min-width:0}
.card .n{font:800 28px/1.1 var(--font);color:var(--ink);font-variant-numeric:tabular-nums}.card .l{font:600 11px var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-top:4px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:14px 16px;min-width:0}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:12px;align-items:start}
.bar{display:grid;grid-template-columns:minmax(80px,150px) 1fr 56px;gap:10px;align-items:center;font-size:13px;margin:5px 0}.bar .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.track{height:8px;border-radius:99px;background:var(--line);overflow:hidden}.fill{height:100%;background:var(--blue)}.v{font:500 12px var(--mono);color:var(--muted);text-align:right}
.spark{display:flex;align-items:flex-end;gap:4px;height:70px;margin-top:8px}.spark i{flex:1;background:var(--blue);border-radius:3px 3px 0 0;min-height:2px}
.muted{color:var(--muted);font-size:13px}table{width:100%;border-collapse:collapse;font-size:13px}td,th{text-align:left;padding:5px 6px;border-top:1px solid var(--line)}th{font:600 11px var(--mono);letter-spacing:.05em;text-transform:uppercase;color:var(--muted);border-top:0}td.r{text-align:right;font-family:var(--mono)}
.tools{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}.chip{border:1px solid var(--line2);background:var(--panel);border-radius:99px;padding:6px 12px;font:600 13px var(--font);cursor:pointer;color:var(--text)}.chip[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.lane{background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:hidden;min-width:0}.lane h3{font:700 15px var(--font);padding:12px 14px 4px;display:flex;justify-content:space-between}
ul{list-style:none;margin:0;padding:4px 6px 8px}.item{display:grid;grid-template-columns:auto 1fr;gap:10px;padding:7px 8px;border-radius:10px}.item:hover{background:var(--panel2)}
.dot{width:22px;height:22px;border-radius:50%;border:2px solid var(--line2);background:var(--panel);cursor:pointer;padding:0;margin-top:1px;display:grid;place-items:center;color:var(--panel);font-size:12px}
.dot.doing{border-color:var(--blue);background:conic-gradient(var(--blue) 0 50%,var(--panel) 50% 100%)}.dot.done{border-color:var(--ok);background:var(--ok)}.dot.decide{border-color:var(--violet);background:var(--violettint)}.dot.blocked{border-color:var(--danger);background:var(--dangertint)}
.body{cursor:pointer;min-width:0}.t{font-weight:500}.item.done .t{color:var(--muted);text-decoration:line-through}
.meta{display:flex;gap:6px;flex-wrap:wrap;margin-top:3px}.tag{font:600 10px var(--mono);letter-spacing:.04em;padding:3px 6px;border-radius:6px;background:var(--panel2);color:var(--muted);text-transform:uppercase}.tag.you{background:var(--tint);color:var(--bluetext)}.tag.late{background:var(--dangertint);color:var(--danger)}
.note{font-size:13px;color:var(--muted);white-space:pre-wrap;margin-top:4px}.edit{display:grid;gap:8px;margin-top:8px;cursor:default}
textarea,input,select{font:400 14px var(--font);color:var(--text);background:var(--panel);border:1px solid var(--line2);border-radius:10px;padding:7px 10px;width:100%}select{width:auto}
.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.btn{border:0;border-radius:99px;padding:7px 14px;font:600 13px var(--font);cursor:pointer;background:var(--blue);color:var(--onblue)}.btn.q{background:var(--panel2);color:var(--text)}
.add{display:flex;gap:6px;padding:0 10px 10px}.toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:9px 16px;border-radius:99px;font:600 13px var(--font);opacity:0;transition:opacity .2s;pointer-events:none}.toast.on{opacity:1}
.err{color:var(--danger)}[hidden]{display:none!important}
@media (max-width:480px){.bar{grid-template-columns:90px 1fr 48px}}
</style></head><body><div class="wrap">
<div class="top"><div class="brand"><div class="logo">o&gt;&gt;</div><h1>Keystand Admin</h1></div><span class="who" id="who"></span></div>
<nav id="nav"><a href="#board">Launch board</a><a href="#usage">Usage</a><a href="#traffic">Traffic and downloads</a></nav>
<main id="main"><p class="muted">Loading…</p></main></div><div class="toast" id="toast" role="status"></div>
<script>
const $=(i)=>document.getElementById(i);
function h(tag,props,...kids){const e=document.createElement(tag);for(const[k,v]of Object.entries(props||{})){if(v==null||v===false)continue;
 if(k==="class")e.className=v;else if(k.startsWith("on"))e.addEventListener(k.slice(2),v);else if(k==="value")e.value=v;else e.setAttribute(k,v===true?"":String(v));}
 for(const c of kids.flat())if(c!=null&&c!==false)e.append(c instanceof Node?c:document.createTextNode(String(c)));return e}
const AREAS=[["dev","Product dev"],["test","Product test"],["ux","User experience"],["visibility","Visibility"],["distribution","Distribution"],["marketing","Marketing"],["discovery","Customer discovery"],["business","Business model"],["legal","Legal"]];
const NEXT={todo:"doing",doing:"done",done:"todo",decide:"doing",blocked:"doing"},STATUS={todo:"To do",doing:"In progress",done:"Done",decide:"Needs decision",blocked:"Blocked"};
const OWNERS=["You","Claude","Taylor","You + Claude"];const today=new Date().toISOString().slice(0,10);
let items=[],view={owner:"all",hide:false,open:null};
function toast(t){const e=$("toast");e.textContent=t;e.classList.add("on");clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove("on"),1500)}
async function api(path,opt){const r=await fetch(path,Object.assign({headers:{"x-admin":"1","content-type":"application/json"}},opt));if(!r.ok)throw new Error(String(r.status));return r.json()}
const num=(n)=>n==null?"–":Number(n).toLocaleString("en");
const pct=(a,b)=>b?Math.round(100*a/b)+"%":"–";
const card=(n,l)=>h("div",{class:"card"},h("div",{class:"n"},n),h("div",{class:"l"},l));
function bars(rows,key,val,max){const m=max||Math.max(1,...rows.map(r=>r[val]));return rows.map(r=>h("div",{class:"bar"},h("span",{class:"nm"},r[key]??"–"),h("div",{class:"track"},h("div",{class:"fill",style:"width:"+Math.round(100*r[val]/m)+"%"})),h("span",{class:"v"},num(r[val]))))}
function spark(vals,labels){const m=Math.max(1,...vals);return h("div",{},h("div",{class:"spark"},vals.map((v,i)=>h("i",{style:"height:"+Math.max(3,Math.round(100*v/m))+"%",title:labels[i]+": "+v}))),h("div",{class:"muted"},labels[0]," to ",labels[labels.length-1]))}
function table(head,rows){return h("table",{},h("tr",{},head.map(x=>h("th",{},x))),rows.map(r=>h("tr",{},r.map((c,i)=>h("td",{class:i?"r":""},c)))))}

async function save(id,patch){const it=items.find(x=>x.id===id);Object.assign(it,patch);renderBoard();try{await api("/api/items/"+encodeURIComponent(id),{method:"PATCH",body:JSON.stringify(patch)})}catch{toast("Couldn't save. Reload and try again")}}
function dot(r){return h("button",{class:"dot "+r.status,"aria-label":STATUS[r.status]+". Click to move along",onclick:(e)=>{e.stopPropagation();const s=NEXT[r.status]||"doing";save(r.id,{status:s});toast(STATUS[s])}},r.status==="done"?"✓":null)}
function item(r){const open=view.open===r.id,late=r.day&&r.status!=="done"&&r.day<today;let ed=null;
 if(open){const note=h("textarea",{value:r.note||"",placeholder:"Notes"});const own=h("select",{},OWNERS.map(o=>h("option",{value:o,selected:o===r.owner},o)));
  const st=h("select",{},Object.entries(STATUS).map(([k,n])=>h("option",{value:k,selected:k===r.status},n)));
  ed=h("div",{class:"edit",onclick:e=>e.stopPropagation()},note,h("div",{class:"row"},own,st,h("button",{class:"btn",onclick:()=>{view.open=null;save(r.id,{note:note.value.slice(0,2000),owner:own.value,status:st.value});toast("Saved")}},"Save"),h("button",{class:"btn q",onclick:()=>{view.open=null;renderBoard()}},"Close")))}
 return h("li",{class:"item "+r.status},dot(r),h("div",{class:"body",onclick:()=>{view.open=open?null:r.id;renderBoard()}},h("div",{class:"t"},r.title),
  h("div",{class:"meta"},h("span",{class:"tag"+(/you/i.test(r.owner||"")?" you":"")},r.owner||"No owner"),r.day?h("span",{class:"tag"+(late?" late":"")},r.day.slice(5)):null,r.status==="doing"?h("span",{class:"tag"},"In progress"):null,r.status==="decide"?h("span",{class:"tag"},"Needs decision"):null),
  r.note&&!open?h("div",{class:"note"},r.note):null,ed))}
function renderBoard(){const T=items.filter(r=>r.kind==="task"),done=T.filter(r=>r.status==="done").length;
 const shown=r=>(view.owner==="all"||(r.owner||"").includes(view.owner))&&!(view.hide&&r.status==="done");
 const youOpen=T.filter(r=>/you/i.test(r.owner||"")&&r.status!=="done").length;
 const D=items.filter(r=>r.kind==="decision"),R=items.filter(r=>r.kind==="risk");
 const lanes=AREAS.map(([k,n])=>{const all=T.filter(r=>r.area===k),its=all.filter(shown);if(!its.length)return null;const d=all.filter(r=>r.status==="done").length;
  const inp=h("input",{placeholder:"Add a task","aria-label":"New task in "+n});
  return h("section",{class:"lane"},h("h3",{},n,h("span",{class:"v"},d+"/"+all.length)),h("ul",{},its.map(item)),
   h("form",{class:"add",onsubmit:async e=>{e.preventDefault();const t=inp.value.trim();if(!t)return;try{await api("/api/items",{method:"POST",body:JSON.stringify({title:t,area:k})});await loadBoard();toast("Added")}catch{toast("Couldn't add")}}},inp,h("button",{class:"btn q",type:"submit"},"Add")))});
 const chip=(label,own)=>h("button",{class:"chip","aria-pressed":String(view.owner===own),onclick:()=>{view.owner=own;renderBoard()}},label);
 $("main").replaceChildren(
  h("div",{class:"cards"},card(done+"/"+T.length,"tasks done ("+pct(done,T.length)+")"),card(youOpen,"waiting on you"),card(T.filter(r=>r.status==="doing").length,"in progress"),card(T.filter(r=>r.status==="decide").length+D.filter(r=>r.status!=="done").length,"decisions open")),
  h("div",{class:"tools"},chip("All","all"),chip("You","You"),chip("Claude","Claude"),chip("Taylor","Taylor"),h("button",{class:"chip","aria-pressed":String(view.hide),onclick:()=>{view.hide=!view.hide;renderBoard()}},"Hide done")),
  h("div",{class:"grid2"},lanes),
  h("h2",{},"Decisions"),h("div",{class:"panel"},D.sort((a,b)=>a.ord-b.ord).map(r=>h("div",{style:"padding:8px 0;border-top:1px solid var(--line)"},h("div",{class:"t"},r.title," ",h("span",{class:"tag"},r.status==="done"?"Decided":"Open")),
   h("div",{class:"muted"},r.status==="done"?(r.answer||r.rec):"Recommended: "+(r.rec||"")),r.status!=="done"?h("div",{class:"row",style:"margin-top:6px"},h("button",{class:"btn",onclick:()=>save(r.id,{status:"done",answer:r.rec})},"Go with this")):h("div",{class:"row",style:"margin-top:6px"},h("button",{class:"btn q",onclick:()=>save(r.id,{status:"decide"})},"Reopen"))))),
  h("h2",{},"Risks"),h("div",{class:"panel"},R.sort((a,b)=>a.ord-b.ord).map(r=>h("div",{style:"padding:8px 0;border-top:1px solid var(--line)"},h("div",{class:"t"},r.title," ",h("span",{class:"tag"},STATUS[r.status]||r.status)),h("div",{class:"muted"},r.mitigation||"")))))}
async function loadBoard(){const d=await api("/api/board");items=d.items;$("who").textContent=d.email;renderBoard()}

async function loadUsage(){const d=await api("/api/usage");const last=d.daily[d.daily.length-1];const tot=d.outcomes.reduce((a,x)=>a+x.n,0),ok=(d.outcomes.find(x=>x.outcome==="ok")||{n:0}).n;
 $("main").replaceChildren(h("p",{class:"muted"},"Anonymous aggregates from the telemetry database, last "+d.days+" days. No install id exists, so this counts installs that reported, not people."),
  h("div",{class:"cards"},card(num(last?last.installs:0),"installs reporting (latest day)"),card(num(tot),"commands run"),card(pct(ok,tot),"commands ok"),card(pct(d.firstKey.ok,d.firstKey.n),"first key ok ("+num(d.firstKey.n)+")")),
  h("div",{class:"grid2",style:"margin-top:12px"},
   h("div",{class:"panel"},h("h3",{},"Installs reporting per day"),d.daily.length?spark(d.daily.map(x=>x.installs),d.daily.map(x=>x.day.slice(5))):h("p",{class:"muted"},"No reports yet.")),
   h("div",{class:"panel"},h("h3",{},"Commands"),d.actions.length?table(["action","runs","ok"],d.actions.map(a=>[a.action,num(a.n),pct(a.ok,a.n)])):h("p",{class:"muted"},"No events yet.")),
   h("div",{class:"panel"},h("h3",{},"Most requested sites (get)"),d.sites.length?table(["site","runs","ok"],d.sites.map(a=>[a.site,num(a.n),pct(a.ok,a.n)])):h("p",{class:"muted"},"None yet.")),
   h("div",{class:"panel"},h("h3",{},"Where runs fail"),d.failures.length?table(["site","kind","step","n"],d.failures.map(a=>[a.site,a.kind,a.step,num(a.n)])):h("p",{class:"muted"},"No failures reported.")),
   h("div",{class:"panel"},h("h3",{},"Versions"),bars(d.versions,"version","n")),h("div",{class:"panel"},h("h3",{},"Systems and stores"),bars(d.os,"os","n"),h("div",{style:"height:8px"}),bars(d.stores,"store","n"))))}

async function loadTraffic(){const [t,s]=await Promise.all([api("/api/traffic"),api("/api/signals")]);
 const tp=t.connected?h("div",{class:"panel"},h("h3",{},"keystand.dev, last 14 days"),h("div",{class:"cards"},card(num(t.days.reduce((a,x)=>a+x.pageViews,0)),"page views"),card(num(t.days.reduce((a,x)=>a+x.visitors,0)),"visitors (daily sum)")),spark(t.days.map(x=>x.pageViews),t.days.map(x=>x.day.slice(5)))):
  h("div",{class:"panel"},h("h3",{},"keystand.dev traffic"),h("p",{class:"muted err"},"Not connected: "+t.why+". Add a read-only analytics token as the Worker secret CF_API_TOKEN."));
 $("main").replaceChildren(h("div",{class:"cards"},card(num(s.stars),"GitHub stars"),card(num(s.forks),"forks"),card(num(s.issues),"open issues"),card(num(s.npmWeek),"npm downloads, week"),card(num(s.recipeStars),"recipes stars")),
  h("div",{class:"grid2",style:"margin-top:12px"},tp,h("div",{class:"panel"},h("h3",{},"Release downloads"),s.releases.length?table(["release","downloads"],s.releases.map(r=>[r.tag,num(r.downloads)])):h("p",{class:"muted"},"None yet."))),
  h("p",{class:"muted",style:"margin-top:12px"},"Chrome Web Store installs and weekly users are in the store dashboard; the store has no public API for them."))}

const views={board:loadBoard,usage:loadUsage,traffic:loadTraffic};
async function route(){const k=(location.hash||"#board").slice(1);const f=views[k]||loadBoard;for(const a of $("nav").children)a.setAttribute("aria-current",String(a.getAttribute("href")==="#"+(views[k]?k:"board")));
 $("main").replaceChildren(h("p",{class:"muted"},"Loading…"));try{await f()}catch{$("main").replaceChildren(h("p",{class:"err"},"Couldn't load this view. Reload the page."))}}
addEventListener("hashchange",route);route();
</script></body></html>`;
