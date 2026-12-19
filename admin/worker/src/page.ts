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
.cards.c4{grid-template-columns:repeat(4,minmax(0,1fr))}@media (max-width:640px){.cards.c4{grid-template-columns:repeat(2,minmax(0,1fr))}}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px 14px;min-width:0;container-type:inline-size}
.card .n{font:800 clamp(18px,17cqi,28px)/1.1 var(--font);color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap;letter-spacing:-.02em}.card .l{font:600 11px/1.35 var(--mono);letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin-top:4px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:14px 16px;min-width:0}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:12px;align-items:start}
.bar{display:grid;grid-template-columns:minmax(80px,150px) 1fr 64px;gap:10px;align-items:center;font-size:13px;margin:5px 0}.bar .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.track{height:8px;border-radius:99px;background:var(--line);overflow:hidden}.fill{height:100%;background:var(--blue)}.v{font:500 12px var(--mono);color:var(--muted);text-align:right}
.muted{color:var(--muted);font-size:13px}table{width:100%;border-collapse:collapse;font-size:13px}td,th{text-align:left;padding:5px 6px;border-top:1px solid var(--line);vertical-align:baseline}td{overflow-wrap:anywhere}th{font:600 11px var(--mono);letter-spacing:.05em;text-transform:uppercase;color:var(--muted);border-top:0;white-space:nowrap}td.r,th.r{text-align:right;white-space:nowrap;overflow-wrap:normal;width:1%;padding-left:16px}td.r{font-family:var(--mono);font-variant-numeric:tabular-nums}
.tools{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}.chip{border:1px solid var(--line2);background:var(--panel);border-radius:99px;padding:6px 12px;font:600 13px var(--font);cursor:pointer;color:var(--text)}.chip[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.lane{background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:hidden;min-width:0}.lane h3{font:700 15px var(--font);padding:12px 14px 4px;display:flex;justify-content:space-between}
ul{list-style:none;margin:0;padding:4px 6px 8px}.item{display:grid;grid-template-columns:auto 1fr;gap:10px;padding:7px 8px;border-radius:10px}.item:hover{background:var(--panel2)}
.dot{width:22px;height:22px;border-radius:50%;border:2px solid var(--line2);background:var(--panel);cursor:pointer;padding:0;margin-top:1px;display:grid;place-items:center;color:var(--panel);font-size:12px}
.dot.doing{border-color:var(--blue);background:conic-gradient(var(--blue) 0 50%,var(--panel) 50% 100%)}.dot.done{border-color:var(--ok);background:var(--ok)}.dot.decide{border-color:var(--violet);background:var(--violettint)}.dot.blocked{border-color:var(--danger);background:var(--dangertint)}
.body{cursor:pointer;min-width:0}.t{font-weight:500}.item.done .t{color:var(--muted);text-decoration:line-through}
.meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:3px}.tag{font:600 10px var(--mono);letter-spacing:.04em;padding:3px 6px;border-radius:6px;background:var(--panel2);color:var(--muted);text-transform:uppercase}.tag.you{background:var(--tint);color:var(--bluetext)}.tag.late{background:var(--dangertint);color:var(--danger)}
.note{font-size:13px;color:var(--muted);white-space:pre-wrap;margin-top:4px}.edit{display:grid;gap:8px;margin-top:8px;cursor:default}
textarea,input,select{font:400 14px var(--font);color:var(--text);background:var(--panel);border:1px solid var(--line2);border-radius:10px;padding:7px 10px;width:100%}select{width:auto}
.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.btn{border:0;border-radius:99px;padding:7px 14px;font:600 13px var(--font);cursor:pointer;background:var(--blue);color:var(--onblue)}.btn.q{background:var(--panel2);color:var(--text)}
.add{display:flex;gap:6px;padding:0 10px 10px}.toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:9px 16px;border-radius:99px;font:600 13px var(--font);opacity:0;transition:opacity .2s;pointer-events:none}.toast.on{opacity:1}
.hero{display:flex;gap:22px;align-items:center;flex-wrap:wrap;background:var(--panel);border:1px solid var(--line);border-radius:20px;padding:18px 20px;margin-top:14px}
.herobar{flex:1 1 240px;min-width:0;display:grid;gap:10px}.big{font:800 34px/1 var(--font);color:var(--ink)}
.stack{display:flex;height:14px;border-radius:99px;overflow:hidden;background:var(--line)}.stack i{display:block;height:100%}
.legend{display:flex;gap:6px 14px;flex-wrap:wrap;font-size:13px;color:var(--muted)}.legend span{display:inline-flex;align-items:center;gap:6px}.legend i{width:10px;height:10px;border-radius:50%;display:inline-block}
button.you{justify-self:start;border:1px solid var(--line2);background:var(--tint);color:var(--bluetext);border-radius:99px;padding:8px 16px;font:600 14px var(--font);cursor:pointer}button.you b{font-size:18px}button.you[aria-pressed=true]{background:var(--blue);color:var(--onblue);border-color:var(--blue)}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:10px;margin-top:12px}
.tile{display:grid;justify-items:center;gap:4px;background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:12px 8px;cursor:pointer;color:var(--text);font:inherit}
.tile:hover{border-color:var(--line2)}.tile[aria-pressed=true]{border-color:var(--blue);box-shadow:0 0 0 3px var(--tint)}.tn{font:600 13px/1.2 var(--font);text-align:center;color:var(--ink)}.tc{font:500 11px var(--mono);color:var(--muted)}
.err{color:var(--danger)}[hidden]{display:none!important}
@media (max-width:480px){.bar{grid-template-columns:90px 1fr 48px}}
/* Traffic over time. Series hues: brand blue first, then three validated categorical slots (light and dark sets
   each pass the colour-blind and contrast checks as a group). */
:root{--s1:#2f5bea;--s2:#00a383;--s3:#7a4ce0;--s4:#e0558f}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--s1:#6f8fff;--s2:#1fae88;--s3:#9478f5;--s4:#e2598f}}
:root[data-theme=dark]{--s1:#6f8fff;--s2:#1fae88;--s3:#9478f5;--s4:#e2598f}
.sect{display:flex;align-items:baseline;justify-content:space-between;gap:6px 14px;flex-wrap:wrap;margin:22px 0 0}.sect h2{margin:0}
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px}
@media (max-width:900px){.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
.kpi{position:relative;display:flex;flex-direction:column;gap:2px;text-align:left;background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:12px 14px 0;cursor:pointer;color:var(--text);font:inherit;min-width:0;overflow:hidden;container-type:inline-size;transition:border-color .15s,box-shadow .15s}
.kpi:hover{border-color:var(--line2)}.kpi[aria-pressed=true]{border-color:var(--sc);box-shadow:0 0 0 3px color-mix(in srgb,var(--sc) 22%,transparent)}
.kpi:focus-visible,.tl:focus-visible,.seg button:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.kpi .k{display:flex;align-items:center;gap:7px;font:600 11px/16px var(--mono);letter-spacing:.07em;text-transform:uppercase;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kpi .k i{flex:none;width:9px;height:9px;border-radius:3px;background:var(--sc)}
.kpi .nrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}
.kpi .n{font:800 clamp(22px,15cqi,32px)/1.05 var(--font);letter-spacing:-.025em;color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap}
.kpi .sub{font-size:12px;line-height:16px;color:var(--muted);min-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.kpi .sub b{color:var(--text);font-weight:600}
.kpi svg{display:block;width:calc(100% + 28px);height:46px;margin:6px -14px 0}
.kpi.off .n{color:var(--line2)}.kpi.off .sub{color:var(--muted)}
.kpi .empty{height:46px;margin:6px -14px 0;background:repeating-linear-gradient(135deg,transparent 0 6px,var(--panel2) 6px 12px)}
.delta{display:inline-flex;align-items:center;gap:3px;font:600 12px/1 var(--mono);padding:4px 7px;border-radius:99px;white-space:nowrap}
.delta.up{color:var(--ok);background:var(--oktint)}.delta.down{color:var(--danger);background:var(--dangertint)}.delta.flat{color:var(--muted);background:var(--panel2)}
.chart{margin-top:10px;padding:14px 16px 12px}
.chead{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap}
.chead h3{font:700 17px/1.3 var(--font)}.chead .muted{margin-top:2px}
.seg{display:inline-flex;background:var(--panel2);border:1px solid var(--line);border-radius:99px;padding:3px;gap:2px;max-width:100%;overflow-x:auto;scrollbar-width:none}
.seg button{border:0;background:none;border-radius:99px;padding:5px 11px;font:600 12px var(--font);color:var(--muted);cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:6px}
.seg button i{width:8px;height:8px;border-radius:2px;background:var(--sc)}
.seg button[aria-pressed=true]{background:var(--panel);color:var(--ink);box-shadow:0 1px 2px rgba(15,27,61,.12)}
.tl{position:relative;margin-top:10px;outline:none;touch-action:pan-y;-webkit-tap-highlight-color:transparent}.tl svg{display:block;overflow:visible}
.tl .ax{font:500 10.5px var(--mono);fill:var(--muted)}.tl .dl{font:500 11px var(--mono);fill:var(--muted)}.tl .dl.now{fill:var(--ink);font-weight:600}
.tl .rl{font:600 10.5px var(--mono);fill:var(--ink)}
.tl .b{transition:fill-opacity .12s}.tl .b.on{fill-opacity:.8}
.tip{position:absolute;top:0;z-index:2;min-width:168px;max-width:240px;background:var(--panel);border:1px solid var(--line2);border-radius:12px;box-shadow:0 10px 28px rgba(15,27,61,.18);padding:9px 11px;font-size:12px;pointer-events:none}
.tip .d{font:700 13px var(--font);color:var(--ink);margin-bottom:5px}.tip .d span{font:500 11px var(--mono);color:var(--muted);margin-left:6px}
.tip .r{display:flex;align-items:center;gap:7px;line-height:20px;color:var(--muted)}.tip .r b{font:600 13px var(--mono);color:var(--ink);margin-left:auto;padding-left:10px}
.tip .r i{width:12px;height:0;border-top:2px solid var(--sc);flex:none}.tip .r i.dash{border-top-style:dashed}.tip .r i.bar{height:8px;border:0;border-radius:2px;background:var(--sc);opacity:.55}
.tip .rel{margin-top:5px;padding-top:5px;border-top:1px solid var(--line);font:600 11px var(--mono);color:var(--ink)}
.key{display:flex;gap:6px 16px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-top:8px}.key span{display:inline-flex;align-items:center;gap:6px}
.key i{display:inline-block;flex:none}.key .kb{width:10px;height:10px;border-radius:2px;background:var(--sc);opacity:.5}.key .ka{width:16px;border-top:2.5px solid var(--sc)}
.key .kg{width:16px;border-top:2px dashed var(--muted)}.key .kt{width:10px;height:10px;border-radius:2px;border:1px dashed var(--sc);background:repeating-linear-gradient(45deg,color-mix(in srgb,var(--sc) 55%,transparent) 0 1.5px,transparent 1.5px 4px)}
.key .kr{width:0;height:11px;border-left:1.5px dashed var(--ink)}.key .kw{width:10px;height:10px;border-radius:2px;background:var(--panel2);border:1px solid var(--line)}
.foot{display:flex;justify-content:space-between;gap:4px 12px;flex-wrap:wrap;margin-top:8px}
.nodata{display:grid;place-items:center;text-align:center;gap:6px;min-height:220px;margin-top:10px;border:1.5px dashed var(--line2);border-radius:14px;padding:20px;background:repeating-linear-gradient(135deg,transparent 0 10px,color-mix(in srgb,var(--panel2) 60%,transparent) 10px 20px)}
.nodata b{font:700 15px var(--font);color:var(--ink)}.nodata p{margin:0;max-width:440px}.nodata code{font:500 12px var(--mono);background:var(--panel2);padding:1px 5px;border-radius:5px}
details.nums{margin-top:8px}details.nums summary{cursor:pointer;font-size:13px;color:var(--muted)}details.nums table{margin-top:6px}
.heat{display:grid;grid-template-columns:44px repeat(24,minmax(0,1fr));gap:3px;margin-top:12px;align-items:center}
.heat .hl{font:500 11px var(--mono);color:var(--muted);white-space:nowrap}.heat .hl.now{color:var(--ink);font-weight:600}
.heat .c{height:20px;border-radius:4px;background:var(--panel2);cursor:pointer;border:0;padding:0;outline-offset:1px}
.heat .c.l1{background:color-mix(in srgb,var(--s1) 22%,var(--panel2))}.heat .c.l2{background:color-mix(in srgb,var(--s1) 45%,var(--panel2))}
.heat .c.l3{background:color-mix(in srgb,var(--s1) 70%,var(--panel2))}.heat .c.l4{background:var(--s1)}
.heat .c.fut{background:none;border:1px dashed var(--line);cursor:default}.heat .c.sel{outline:2px solid var(--ink)}
.heat .tot{height:26px;display:flex;align-items:flex-end}.heat .tot i{display:block;width:100%;background:color-mix(in srgb,var(--s1) 55%,var(--panel2));border-radius:2px 2px 0 0;min-height:1px}
.heat .hx{font:500 10px var(--mono);color:var(--muted);text-align:left;white-space:nowrap;overflow:visible}
.hleg{display:inline-flex;align-items:center;gap:3px;font-size:12px;color:var(--muted)}.hleg i{width:12px;height:12px;border-radius:3px;display:inline-block}
.hread{min-height:20px;margin-top:8px;font-size:13px;color:var(--text)}.hread b{color:var(--ink)}
@media (max-width:480px){.kpi{padding:11px 12px 0}.kpi svg,.kpi .empty{width:calc(100% + 24px);margin:6px -12px 0}.heat{grid-template-columns:38px repeat(24,minmax(0,1fr));gap:2px}.seg{display:flex;width:100%}.seg button{flex:1;justify-content:center;padding:5px 4px;font-size:11.5px}.seg button i{display:none}.heat .c{height:16px;border-radius:3px}.chart{padding:12px 12px 10px}}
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
let items=[],view={sel:"you",open:null};
function toast(t){const e=$("toast");e.textContent=t;e.classList.add("on");clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove("on"),1500)}
async function api(path,opt){const r=await fetch(path,Object.assign({headers:{"x-admin":"1","content-type":"application/json"}},opt));if(!r.ok)throw new Error(String(r.status));return r.json()}
const num=(n)=>n==null?"–":Number(n).toLocaleString("en");
const pct=(a,b)=>b?Math.round(100*a/b)+"%":"–";
const card=(n,l)=>h("div",{class:"card"},h("div",{class:"n"},n),h("div",{class:"l"},l));
function bars(rows,key,val,max){const m=max||Math.max(1,...rows.map(r=>r[val]));return rows.map(r=>h("div",{class:"bar"},h("span",{class:"nm"},r[key]??"–"),h("div",{class:"track"},h("div",{class:"fill",style:"width:"+Math.round(100*r[val]/m)+"%"})),h("span",{class:"v"},num(r[val]))))}
const isNum=(c)=>/^[-–+▲▼ ]*[\d.,]+[%k]?$|^[–-]$/.test(String(c).trim());
function table(head,rows){const right=head.map((_,i)=>i>0&&rows.length>0&&rows.every(r=>isNum(r[i]))&&rows.some(r=>!/^[–-]$/.test(String(r[i]).trim())));
 return h("table",{},h("tr",{},head.map((x,i)=>h("th",{class:right[i]?"r":null},x))),rows.map(r=>h("tr",{},r.map((c,i)=>h("td",{class:right[i]?"r":null},c)))))}

async function save(id,patch){const it=items.find(x=>x.id===id);Object.assign(it,patch);renderBoard();try{await api("/api/items/"+encodeURIComponent(id),{method:"PATCH",body:JSON.stringify(patch)})}catch{toast("Couldn't save. Reload and try again")}}
function dot(r){return h("button",{class:"dot "+r.status,"aria-label":STATUS[r.status]+". Click to move along",onclick:(e)=>{e.stopPropagation();const s=NEXT[r.status]||"doing";save(r.id,{status:s});toast(STATUS[s])}},r.status==="done"?"✓":null)}
function item(r){const open=view.open===r.id,late=r.day&&r.status!=="done"&&r.day<today;let ed=null;
 if(open){const note=h("textarea",{value:r.note||"",placeholder:"Notes"});const own=h("select",{},OWNERS.map(o=>h("option",{value:o,selected:o===r.owner},o)));
  const st=h("select",{},Object.entries(STATUS).map(([k,n])=>h("option",{value:k,selected:k===r.status},n)));
  ed=h("div",{class:"edit",onclick:e=>e.stopPropagation()},note,h("div",{class:"row"},own,st,h("button",{class:"btn",onclick:()=>{view.open=null;save(r.id,{note:note.value.slice(0,2000),owner:own.value,status:st.value});toast("Saved")}},"Save"),h("button",{class:"btn q",onclick:()=>{view.open=null;renderBoard()}},"Close")))}
 return h("li",{class:"item "+r.status},dot(r),h("div",{class:"body",onclick:()=>{view.open=open?null:r.id;renderBoard()}},h("div",{class:"t"},r.title),
  h("div",{class:"meta"},h("span",{class:"tag"+(/you/i.test(r.owner||"")?" you":"")},r.owner||"No owner"),r.day?h("span",{class:"tag"+(late?" late":"")},r.day.slice(5)):null,r.status==="doing"?h("span",{class:"tag"},"In progress"):null,r.status==="decide"?h("span",{class:"tag"},"Needs decision"):null),
  r.note&&!open?h("div",{class:"note"},r.note):null,ed))}
const SVGNS="http://www.w3.org/2000/svg";
function svg(tag,attrs){const e=document.createElementNS(SVGNS,tag);for(const[k,v]of Object.entries(attrs||{}))e.setAttribute(k,String(v));return e}
/* A donut: segments [{n,color}] out of total, centre text lines. */
function ring(segs,total,size,stroke,l1,l2){const r=(size-stroke)/2,c=2*Math.PI*r,box=svg("svg",{viewBox:"0 0 "+size+" "+size,width:size,height:size,"aria-hidden":"true"});
 box.append(svg("circle",{cx:size/2,cy:size/2,r,fill:"none",stroke:"var(--line)","stroke-width":stroke}));let off=0;
 for(const g of segs){if(!g.n||!total)continue;const len=c*g.n/total;box.append(svg("circle",{cx:size/2,cy:size/2,r,fill:"none",stroke:g.color,"stroke-width":stroke,"stroke-dasharray":len+" "+(c-len),"stroke-dashoffset":-off,transform:"rotate(-90 "+size/2+" "+size/2+")"}));off+=len}
 const t=svg("text",{x:size/2,y:size/2+(l2?-1:5),"text-anchor":"middle",style:"font:800 "+Math.round(size/4.6)+"px var(--font);fill:var(--ink)"});t.textContent=l1;box.append(t);
 if(l2){const u=svg("text",{x:size/2,y:size/2+size/6,"text-anchor":"middle",style:"font:500 "+Math.max(9,Math.round(size/10))+"px var(--mono);fill:var(--muted)"});u.textContent=l2;box.append(u)}return box}
const COL={done:"var(--ok)",doing:"var(--blue)",decide:"var(--violet)",blocked:"var(--danger)"};
function counts(list){const c={done:0,doing:0,decide:0,blocked:0,todo:0};for(const r of list)c[r.status in c?r.status:"todo"]++;return c}
function segs(c){return [{n:c.done,color:COL.done},{n:c.doing,color:COL.doing},{n:c.decide+c.blocked,color:COL.decide}]}
function tile(key,label,list,emoji){const c=counts(list),tot=list.length,sel=view.sel===key;
 return h("button",{class:"tile","aria-pressed":String(sel),onclick:()=>{view.sel=sel?null:key;view.open=null;renderBoard()}},ring(segs(c),tot,76,9,tot?Math.round(100*c.done/tot)+"%":"–"),h("span",{class:"tn"},label),h("span",{class:"tc"},c.done+" of "+tot))}
function renderBoard(){const T=items.filter(r=>r.kind==="task"),D=items.filter(r=>r.kind==="decision"),R=items.filter(r=>r.kind==="risk"),c=counts(T),tot=T.length;
 const mine=T.filter(r=>/you/i.test(r.owner||"")),mineOpen=mine.filter(r=>r.status!=="done");
 const legend=[["done","Done",COL.done],["doing","In progress",COL.doing],["decide","Needs decision",COL.decide],["todo","To do","var(--line2)"]];
 const stack=h("div",{class:"stack"},legend.map(([k,,col])=>c[k]?h("i",{style:"width:"+(100*(k==="decide"?c.decide+c.blocked:c[k])/tot)+"%;background:"+col}):null));
 const hero=h("div",{class:"hero"},ring(segs(c),tot,150,16,Math.round(100*c.done/tot)+"%",c.done+" of "+tot),
  h("div",{class:"herobar"},h("div",{class:"big"},tot-c.done," left"),stack,h("div",{class:"legend"},legend.map(([k,n,col])=>h("span",{},h("i",{style:"background:"+col}),n+" "+(k==="decide"?c.decide+c.blocked:c[k])))),
   h("button",{class:"you","aria-pressed":String(view.sel==="you"),onclick:()=>{view.sel=view.sel==="you"?null:"you";view.open=null;renderBoard()}},h("b",{},mineOpen.length)," waiting on you")));
 const tiles=h("div",{class:"tiles"},AREAS.map(([k,n])=>{const l=T.filter(r=>r.area===k);return l.length?tile(k,n,l):null}),tile("decisions","Decisions",D),tile("risks","Risks",R));
 let list=null;const sel=view.sel;
 if(sel){let rows,title;
  if(sel==="you"){rows=mineOpen;title="Waiting on you"}
  else if(sel==="decisions"){rows=D;title="Decisions"}else if(sel==="risks"){rows=R;title="Risks"}
  else{rows=T.filter(r=>r.area===sel);title=(AREAS.find(a=>a[0]===sel)||[0,sel])[1]}
  const open=rows.filter(r=>r.status!=="done"),done=rows.filter(r=>r.status==="done"),isT=sel!=="decisions"&&sel!=="risks";
  const inp=h("input",{placeholder:"Add a task","aria-label":"New task"});
  const line=(r)=>r.kind==="task"?item(r):h("li",{class:"item "+(r.status==="done"?"done":"")},h("span",{class:"dot "+r.status,style:"cursor:default"},r.status==="done"?"✓":null),h("div",{class:"body",style:"cursor:default"},h("div",{class:"t"},r.title),h("div",{class:"note"},r.kind==="decision"?(r.status==="done"?(r.answer||r.rec):"Recommended: "+(r.rec||"")):(r.mitigation||"")),
   r.kind==="decision"?h("div",{class:"row",style:"margin-top:6px"},r.status==="done"?h("button",{class:"btn q",onclick:()=>save(r.id,{status:"decide"})},"Reopen"):h("button",{class:"btn",onclick:()=>save(r.id,{status:"done",answer:r.rec})},"Go with this")):null));
  list=h("section",{class:"lane",style:"margin-top:12px"},h("h3",{},title,h("span",{class:"v"},open.length+" open")),h("ul",{},open.length?open.sort((a,b)=>(a.ord||0)-(b.ord||0)).map(line):h("li",{class:"muted",style:"padding:8px"},"Nothing open here.")),
   done.length?h("details",{style:"padding:0 14px 10px"},h("summary",{class:"muted",style:"cursor:pointer"},"Show done ("+done.length+")"),h("ul",{},done.map(line))):null,
   isT&&sel!=="you"?h("form",{class:"add",onsubmit:async e=>{e.preventDefault();const t=inp.value.trim();if(!t)return;try{await api("/api/items",{method:"POST",body:JSON.stringify({title:t,area:sel})});await loadBoard();toast("Added")}catch{toast("Couldn't add")}}},inp,h("button",{class:"btn q",type:"submit"},"Add")):null)}
 $("main").replaceChildren(hero,tiles,list||h("p",{class:"muted",style:"text-align:center;margin-top:14px"},"Tap a circle to see its tasks."))}
async function loadBoard(){const d=await api("/api/board");items=d.items;$("who").textContent=d.email;renderBoard()}

async function loadUsage(){const d=await api("/api/usage");const last=d.daily[d.daily.length-1];const tot=d.outcomes.reduce((a,x)=>a+x.n,0),ok=(d.outcomes.find(x=>x.outcome==="ok")||{n:0}).n;
 $("main").replaceChildren(h("p",{class:"muted"},"Telemetry, last "+d.days+" days. Counts installs, not people."),
  h("div",{class:"cards c4"},card(num(last?last.installs:0),"Installs today"),card(num(tot),"Commands"),card(pct(ok,tot),"Commands OK"),card(pct(d.firstKey.ok,d.firstKey.n),"First key OK, of "+num(d.firstKey.n))),
  h("div",{class:"grid2",style:"margin-top:12px"},
   h("div",{class:"panel chart",style:"grid-column:1/-1;margin-top:0"},h("h3",{},"Installs, by day"),...((S)=>sum(S.vals)?timeline(S,dayAxis(),[]):[nothingYet(S)])({k:"installs",short:"Installs",name:"Installs reporting",col:"var(--s4)",avg:true,on:true,vals:onAxis(dayAxis(),d.daily,"day","installs")})),
   h("div",{class:"panel"},h("h3",{},"Commands"),d.actions.length?table(["action","runs","ok"],d.actions.map(a=>[a.action,num(a.n),pct(a.ok,a.n)])):h("p",{class:"muted"},"No events yet.")),
   h("div",{class:"panel"},h("h3",{},"Top sites (get)"),d.sites.length?table(["site","runs","ok"],d.sites.map(a=>[a.site,num(a.n),pct(a.ok,a.n)])):h("p",{class:"muted"},"None yet.")),
   h("div",{class:"panel"},h("h3",{},"Where runs fail"),d.failures.length?table(["site","kind","step","n"],d.failures.map(a=>[a.site,a.kind,a.step,num(a.n)])):h("p",{class:"muted"},"No failures reported.")),
   h("div",{class:"panel"},h("h3",{},"Installer downloads"),(d.installs||[]).length?table(["day","install.sh","install.ps1"],[["14 days",num(d.installs.reduce((a,x)=>a+x.sh,0)),num(d.installs.reduce((a,x)=>a+x.ps1,0))],...d.installs.slice(0,7).map(a=>[fmtDay(a.day),num(a.sh),num(a.ps1)])]):h("p",{class:"muted"},"No downloads counted yet.")),
   h("div",{class:"panel",style:"grid-column:1/-1"},h("h3",{},"Recipes requested"),(d.recipes||[]).length?table(["site","get","tour","search","dry runs","reported","ok"],d.recipes.map(a=>[a.site,num(a.get),num(a.tour),num(a.search),num(a.dry),num(a.reported),a.reported?pct(a.ok,a.reported):"-"])):h("p",{class:"muted"},"No requests counted yet.")),
   h("div",{class:"panel"},h("h3",{},"Top searches"),(d.terms||[]).length?table(["term","n"],d.terms.map(a=>[a.term,num(a.n)])):h("p",{class:"muted"},"No searches yet.")),
   h("div",{class:"panel"},h("h3",{},"Searches with no result"),(d.noResult||[]).length?table(["term","n"],d.noResult.map(a=>[a.term,num(a.n)])):h("p",{class:"muted"},"None yet.")),
   h("div",{class:"panel"},h("h3",{},"Versions in use"),h("p",{class:"muted",style:"margin:0 0 6px;font-size:13px"},"Top 6 by installs reporting; most people should be on the newest."),bars(d.versions,"version","n")),h("div",{class:"panel"},h("h3",{},"Systems and stores"),bars(d.os,"os","n"),h("div",{style:"height:8px"}),bars(d.stores,"store","n"))))}

/* ---- Traffic over time ----
   Every daily series sits on one fixed axis: the last 14 UTC days ending today, so a missing day reads as zero and
   all charts line up. Today is still running: it's drawn hatched and left out of averages and week-on-week deltas. */
const NDAYS=14,DAY=864e5;
function dayAxis(){const t=Date.parse(new Date().toISOString().slice(0,10));return Array.from({length:NDAYS},(_,i)=>new Date(t-(NDAYS-1-i)*DAY).toISOString().slice(0,10))}
const utc=(d)=>new Date(d+"T00:00:00Z");
const fmtDay=(d)=>utc(d).toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric",timeZone:"UTC"}).replace(",","");
const sum=(a)=>a.reduce((x,y)=>x+y,0);
const short=(n)=>n>=1e4?Math.round(n/1e3)+"k":n>=1e3?(n/1e3).toFixed(1).replace(/\.0$/,"")+"k":String(Math.round(n*10)/10);
function onAxis(days,rows,key,val){const m=new Map();for(const r of rows||[]){const k=String(r[key]).slice(0,10);m.set(k,(m.get(k)||0)+Number(r[val]||0))}return days.map(d=>m.get(d)||0)}
/* Trailing 7-day mean of the full days (today excluded); windows shorter than 7 at the start are marked partial. */
function rolling(v){const out=[];for(let i=0;i<v.length-1;i++){const w=v.slice(Math.max(0,i-6),i+1);out.push(sum(w)/w.length)}return out}
/* The last 7 full days against the full days before them, as daily averages so the 6-day stub compares fairly. */
function momentum(v,avg){const full=v.slice(0,-1),last=full.slice(-7),prev=full.slice(0,-7);const a=sum(last)/last.length,b=prev.length?sum(prev)/prev.length:0;
 return {value:avg?a:sum(last),today:v[v.length-1],pct:b?(a-b)/b*100:(a?Infinity:0)}}
function niceMax(m){const p=Math.pow(10,Math.floor(Math.log10(m))),f=m/p;return ([1,1.5,2,2.5,3,4,5,6,8,10].find(x=>f<=x+1e-9)||10)*p}
/* Monotone cubic through the points: smooth without inventing peaks between days. */
function smooth(P){const n=P.length;if(n<2)return n?"M"+P[0][0]+","+P[0][1]:"";const dx=[],m=[],t=[];
 for(let i=0;i<n-1;i++){dx[i]=P[i+1][0]-P[i][0];m[i]=(P[i+1][1]-P[i][1])/dx[i]}t[0]=m[0];t[n-1]=m[n-2];
 for(let i=1;i<n-1;i++)t[i]=m[i-1]*m[i]<=0?0:3*(dx[i-1]+dx[i])/((2*dx[i]+dx[i-1])/m[i-1]+(dx[i]+2*dx[i-1])/m[i]);
 const f=(x)=>x.toFixed(1);let d="M"+f(P[0][0])+","+f(P[0][1]);
 for(let i=0;i<n-1;i++){const k=dx[i]/3;d+="C"+f(P[i][0]+k)+","+f(P[i][1]+k*t[i])+" "+f(P[i+1][0]-k)+","+f(P[i+1][1]-k*t[i+1])+" "+f(P[i+1][0])+","+f(P[i+1][1])}return d}
let gradN=0;
function sparkArea(v,col){const W=240,H=46,n=v.length,mx=Math.max(1,...v),s=svg("svg",{viewBox:"0 0 "+W+" "+H,preserveAspectRatio:"none","aria-hidden":"true"});
 const P=v.map((x,i)=>[i*W/(n-1),H-3-(H-10)*x/mx]),id="ksg"+(++gradN),g=svg("linearGradient",{id,x1:0,y1:0,x2:0,y2:1}),defs=svg("defs");
 g.append(svg("stop",{offset:0,"stop-color":col,"stop-opacity":.32}),svg("stop",{offset:1,"stop-color":col,"stop-opacity":0}));defs.append(g);
 const x7=(n-7)*W/(n-1),line=smooth(P);
 s.append(defs,svg("rect",{x:x7,y:0,width:W-x7,height:H,fill:"var(--panel2)"}),svg("path",{d:line+"L"+W+","+H+"L0,"+H+"Z",fill:"url(#"+id+")"}),
  svg("path",{d:line,fill:"none",stroke:col,"stroke-width":2,"vector-effect":"non-scaling-stroke","stroke-linejoin":"round"}));return s}
function delta(p){const t="Daily average of the last 7 full days against the 6 full days before (today is left out: it isn't over).";
 if(p===Infinity)return h("span",{class:"delta up",title:t},"▲ new");const r=Math.round(p);
 if(Math.abs(r)<3)return h("span",{class:"delta flat",title:t},"→ flat");return h("span",{class:"delta "+(r>0?"up":"down"),title:t},(r>0?"▲ +":"▼ ")+r+"%")}
function kpi(S,on,pick){const a={class:"kpi"+(S.on?"":" off"),style:"--sc:"+S.col,"aria-pressed":String(on),onclick:()=>pick(S.k)};
 if(!S.on)return h("button",a,h("span",{class:"k"},h("i"),S.short),h("span",{class:"nrow"},h("span",{class:"n"},"–")),h("span",{class:"sub"},"Not connected yet"),h("div",{class:"empty"}));
 if(!sum(S.vals))return h("button",a,h("span",{class:"k"},h("i"),S.short),h("span",{class:"nrow"},h("span",{class:"n"},"0")),h("span",{class:"sub"},"Nothing in 14 days yet"),h("div",{class:"empty"}));
 const M=momentum(S.vals,S.avg),val=S.avg?(M.value<10?M.value.toFixed(1):num(Math.round(M.value))):num(M.value);
 return h("button",a,h("span",{class:"k"},h("i"),S.short),h("span",{class:"nrow"},h("span",{class:"n"},val),delta(M.pct)),
  h("span",{class:"sub"},S.avg?"per day · ":"7 days · ",h("b",{},num(M.today))," today"),sparkArea(S.vals.slice(0,-1),S.col))}
function barPath(x,y,w,ht,r){r=Math.min(r,w/2,ht);return "M"+x+","+(y+ht)+"V"+(y+r)+"Q"+x+","+y+" "+(x+r)+","+y+"H"+(x+w-r)+"Q"+(x+w)+","+y+" "+(x+w)+","+(y+r)+"V"+(y+ht)+"Z"}
/* The main chart: daily bars, the 7-day average, the same day a week earlier as a ghost, release markers, today hatched. */
function timeline(S,days,rels){const v=S.vals,n=v.length,last=n-1,avg=rolling(v),ghost=v.map((_,i)=>i>=7?v[i-7]:null);
 const inWin=(rels||[]).filter(r=>r.published&&days.includes(r.published)).sort((a,b)=>a.published<b.published?-1:1);
 const relAt=(i)=>inWin.filter(r=>r.published===days[i]).map(r=>r.tag);
 const wrap=h("div",{class:"tl",tabindex:"0",role:"group","aria-label":S.name+" per day, "+fmtDay(days[0])+" to "+fmtDay(days[last])+". Arrow keys step through the days."});
 const tip=h("div",{class:"tip"});tip.hidden=true;let cur=-1,G=null;
 function draw(){const W=Math.max(280,wrap.clientWidth||600),narrow=W<560,H=narrow?236:288;
  const rows=[];const lw=(t)=>t.length*6.6+14;// release markers: one tick per release day; ONE label row, newest first; a label that would touch a newer one is dropped (the tooltip names every release that day)
  const L=narrow?30:38,R=6,step0=(W-L-R)/n;
  const byDay=new Map();for(const r of inWin){const i=days.indexOf(r.published);if(!byDay.has(i))byDay.set(i,[]);byDay.get(i).push(r.tag)}
  const placed=[];for(const i of [...byDay.keys()].sort((a,b)=>b-a)){const tags=byDay.get(i),cx=L+step0*(i+.5),tag=tags[tags.length-1]+(tags.length>1?" +"+(tags.length-1):""),w=lw(tag);
   const hide=placed.some(o=>Math.abs(o.cx-cx)<(o.w+w)/2+4);if(!hide)placed.push({cx,w});rows.push({cx,w,row:0,tag,i,hide})}
  const nRows=rows.some(o=>!o.hide)?1:0,T=10+nRows*20,B=34,pw=W-L-R,ph=H-T-B,step=pw/n,bw=Math.max(6,Math.min(30,step*.64));
  const mx=niceMax(Math.max(4,...v,...ghost.filter(x=>x!=null))),x=(i)=>L+step*(i+.5),y=(q)=>T+ph-ph*q/mx;
  const s=svg("svg",{width:W,height:H,viewBox:"0 0 "+W+" "+H,"aria-hidden":"true"}),defs=svg("defs"),pid="hatch"+(++gradN);
  const pat=svg("pattern",{id:pid,width:5,height:5,patternUnits:"userSpaceOnUse",patternTransform:"rotate(45)"});
  pat.append(svg("rect",{width:5,height:5,fill:S.col,"fill-opacity":.1}),svg("rect",{width:2,height:5,fill:S.col,"fill-opacity":.55}));defs.append(pat);s.append(defs);
  days.forEach((d,i)=>{const w=utc(d).getUTCDay();if(w===0||w===6)s.append(svg("rect",{x:L+step*i-.5,y:T,width:step+1,height:ph,fill:"var(--panel2)"}))});
  for(const g of [0,.5,1]){const yy=Math.round(y(mx*g))+.5;s.append(svg("line",{x1:L,x2:W-R,y1:yy,y2:yy,stroke:g?"var(--line)":"var(--line2)","stroke-dasharray":g?"2 4":""}));
   const t=svg("text",{x:L-7,y:yy+3.5,"text-anchor":"end",class:"ax"});t.textContent=short(mx*g);s.append(t)}
  const hl=svg("rect",{x:0,y:T,width:step,height:ph,fill:"var(--ink)","fill-opacity":.05,rx:6,visibility:"hidden"});s.append(hl);
  const gp=[];ghost.forEach((q,i)=>{if(q!=null)gp.push([x(i),y(q)])});
  if(gp.length>1)s.append(svg("path",{d:smooth(gp),fill:"none",stroke:"var(--muted)","stroke-width":1.5,"stroke-dasharray":"4 4","stroke-opacity":.75}));
  const bars=v.map((q,i)=>{const bx=x(i)-bw/2,hh=ph*q/mx;if(i===last){const g=svg("g",{});
    g.append(svg("path",{d:barPath(bx,y(q),bw,Math.max(hh,2),4),fill:"url(#"+pid+")",stroke:S.col,"stroke-width":1,"stroke-dasharray":"3 2"}));s.append(g);return g}
   const b=q?svg("path",{class:"b",d:barPath(bx,y(q),bw,hh,4),fill:S.col,"fill-opacity":.42}):svg("rect",{class:"b",x:bx,y:y(0)-2,width:bw,height:2,rx:1,fill:"var(--line2)"});s.append(b);return b});
  for(const o of rows){const lx=Math.min(W-R-o.w/2,Math.max(L+o.w/2,o.cx)),ly=4+o.row*20;
   if(o.hide){s.append(svg("line",{x1:x(o.i),x2:x(o.i),y1:T,y2:T+ph,stroke:"var(--ink)","stroke-width":1.2,"stroke-dasharray":"3 3","stroke-opacity":.4}));continue}
   s.append(svg("line",{x1:x(o.i),x2:x(o.i),y1:ly+16,y2:T+ph,stroke:"var(--ink)","stroke-width":1.2,"stroke-dasharray":"3 3","stroke-opacity":.55}));
   s.append(svg("rect",{x:lx-o.w/2,y:ly,width:o.w,height:16,rx:8,fill:"var(--ink)"}));const t=svg("text",{x:lx,y:ly+11.5,"text-anchor":"middle",class:"rl",style:"fill:var(--panel)"});t.textContent=o.tag;s.append(t)}
  const ap=avg.map((q,i)=>[x(i),y(q)]);if(ap.length>1){const warm=ap.slice(0,7),full=ap.slice(6);
   s.append(svg("path",{d:smooth(ap),fill:"none",stroke:"var(--panel)","stroke-width":6,"stroke-linecap":"round","stroke-opacity":.9}));
   s.append(svg("path",{d:smooth(warm),fill:"none",stroke:S.col,"stroke-width":2,"stroke-dasharray":"1 4","stroke-linecap":"round"}));
   if(full.length>1)s.append(svg("path",{d:smooth(full),fill:"none",stroke:S.col,"stroke-width":2.5,"stroke-linecap":"round"}));
   const e=ap[ap.length-1];s.append(svg("circle",{cx:e[0],cy:e[1],r:4,fill:S.col,stroke:"var(--panel)","stroke-width":2}))}
  if(!narrow){const t=svg("text",{x:x(last),y:y(v[last])-7,"text-anchor":"middle",class:"ax"});t.textContent="so far";s.append(t)}
  const every=step<26?2:1;days.forEach((d,i)=>{if((last-i)%every)return;const dt=utc(d),t=svg("text",{x:x(i),y:T+ph+15,"text-anchor":"middle",class:"dl"+(i===last?" now":"")});
   t.textContent=i===last?"today":(i===0||dt.getUTCDate()===1||(every===2&&i<2)?dt.toLocaleDateString("en-US",{month:"short",day:"numeric",timeZone:"UTC"}):String(dt.getUTCDate()));s.append(t);
   const w=svg("text",{x:x(i),y:T+ph+28,"text-anchor":"middle",class:"ax"});w.textContent=dt.toLocaleDateString("en-US",{weekday:narrow?"narrow":"short",timeZone:"UTC"});s.append(w)});
  G={s,hl,bars,x,L,step,W,T};wrap.replaceChildren(s,tip);if(cur>=0)show(cur)}
 function show(i){if(!G)return;cur=i;G.bars.forEach((b,j)=>b.classList&&b.classList.toggle("on",j===i));G.hl.setAttribute("x",G.L+G.step*i);G.hl.setAttribute("visibility","visible");
  const d=days[i],rs=relAt(i),row=(cls,lab,val)=>h("div",{class:"r",style:"--sc:"+(cls==="g"?"var(--muted)":S.col)},h("i",{class:cls==="g"?"dash":cls==="b"?"bar":""}),lab,h("b",{},val));
  const wk=ghost[i],chg=wk?Math.round((v[i]-wk)/wk*100):null;
  tip.replaceChildren(...[h("div",{class:"d"},fmtDay(d),i===last?h("span",{},"today, so far"):null),row("b",S.short,num(v[i])),
   i<last?row("a",i<6?"Avg so far ("+(i+1)+"d)":"7-day average",avg[i]<10?avg[i].toFixed(1):num(Math.round(avg[i]))):null,
   wk!=null?row("g","Week before"+(chg!=null&&i<last?" ("+(chg>0?"+":"")+chg+"%)":""),num(wk)):null,rs.length?h("div",{class:"rel"},"▲ Released "+rs.join(", ")):null].filter(Boolean));
  tip.hidden=false;const tw=tip.offsetWidth||180,cx=G.x(i);let lx=cx+G.step/2+8;if(lx+tw>G.W)lx=cx-G.step/2-8-tw;tip.style.left=Math.max(0,lx)+"px";tip.style.top=(G.T)+"px"}
 function hide(){cur=-1;tip.hidden=true;if(G){G.hl.setAttribute("visibility","hidden");G.bars.forEach(b=>b.classList&&b.classList.remove("on"))}}
 const at=(e)=>{const r=wrap.getBoundingClientRect(),i=Math.floor((e.clientX-r.left-G.L)/G.step);return Math.max(0,Math.min(last,i))};
 wrap.addEventListener("pointermove",e=>{if(G)show(at(e))});wrap.addEventListener("pointerdown",e=>{if(G)show(at(e))});
 wrap.addEventListener("pointerleave",e=>{if(e.pointerType==="mouse"&&document.activeElement!==wrap)hide()});
 wrap.addEventListener("focus",()=>show(cur<0?last:cur));wrap.addEventListener("blur",hide);
 wrap.addEventListener("keydown",e=>{const k=e.key;if(k==="ArrowLeft"||k==="ArrowRight"||k==="Home"||k==="End"){e.preventDefault();show(k==="Home"?0:k==="End"?last:Math.max(0,Math.min(last,(cur<0?last:cur)+(k==="ArrowLeft"?-1:1))))}else if(k==="Escape")hide()});
 requestAnimationFrame(draw);if(typeof ResizeObserver!=="undefined"){let w0=0;new ResizeObserver(()=>{if(wrap.clientWidth!==w0){w0=wrap.clientWidth;draw()}}).observe(wrap)}
 const M=momentum(v,S.avg),before=(rels||[]).filter(r=>r.published&&r.published<days[0]).sort((a,b)=>a.published<b.published?1:-1)[0];
 const key=h("div",{class:"key",style:"--sc:"+S.col},h("span",{},h("i",{class:"kb"}),"Daily"),h("span",{},h("i",{class:"ka"}),"7-day avg"),h("span",{},h("i",{class:"kg"}),"Week before"),
  h("span",{},h("i",{class:"kt"}),"Today"),inWin.length?h("span",{},h("i",{class:"kr"}),"Release"):null,h("span",{},h("i",{class:"kw"}),"Weekend"));
 const foot=h("div",{class:"foot"},h("span",{class:"muted"},"UTC days"+(before?" · previous release "+before.tag+", "+fmtDay(before.published):"")),
  h("span",{class:"muted"},"Peak "+fmtDay(days[v.indexOf(Math.max(...v))])+": "+num(Math.max(...v))));
 const nums=h("details",{class:"nums"},h("summary",{},"Numbers"),table(["day",S.short,"7-day avg","week before"],days.map((d,i)=>[fmtDay(d)+(i===last?" (so far)":""),num(v[i]),i<last?(avg[i]<10?avg[i].toFixed(1):num(Math.round(avg[i]))):"–",ghost[i]==null?"–":num(ghost[i])]).reverse()));
 void M;return [wrap,key,foot,nums]}
function nothingYet(S){return h("div",{class:"nodata"},h("div",{},h("b",{},"No "+S.name.toLowerCase()+" in the last 14 days"),h("p",{class:"muted",style:"margin-top:6px"},"Connected and asking; nothing has been counted yet. The chart starts with the first one.")))}
function notConnected(S){return h("div",{class:"nodata"},h("div",{},h("b",{},S.name+" aren't connected yet"),h("p",{class:"muted",style:"margin-top:6px"},"Why: "+S.why+"."),
 S.fix?h("p",{class:"muted",style:"margin-top:4px"},S.fix):null))}
/* Hour by hour, the last 7 days, in this browser's time zone: when do people actually come? */
function heatStrip(hours){const m=new Map(),now=new Date(),key=(d,hr)=>d.getFullYear()+"-"+d.getMonth()+"-"+d.getDate()+"|"+hr;
 for(const r of hours){const t=new Date(r.hour);if(isNaN(t))continue;const k=key(t,t.getHours());m.set(k,(m.get(k)||0)+Number(r.pages||0))}
 const rows=Array.from({length:7},(_,i)=>new Date(now.getFullYear(),now.getMonth(),now.getDate()-6+i));
 const vals=rows.map(d=>Array.from({length:24},(_,hr)=>{const t=new Date(d);t.setHours(hr);return t>now?null:(m.get(key(d,hr))||0)}));
 const mx=Math.max(1,...vals.flat().filter(x=>x!=null)),byHour=Array.from({length:24},(_,hr)=>sum(vals.map(r=>r[hr]||0))),hmx=Math.max(1,...byHour);
 const lvl=(q)=>q?Math.min(4,Math.ceil(4*Math.sqrt(q/mx))):0,hname=(hr)=>{const t=new Date(2000,0,1,hr);return t.toLocaleTimeString("en-US",{hour:"numeric"}).replace(":00","").toLowerCase().replace(" ","")};
 const dname=(d)=>d.toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"}).replace(",","");
 const read=h("div",{class:"hread",role:"status"}),narrowHeat=innerWidth<480;let sel=null;
 let best=[0,0,-1];vals.forEach((r,i)=>r.forEach((q,hr)=>{if(q!=null&&q>best[2])best=[i,hr,q]}));
 const peakH=byHour.indexOf(Math.max(...byHour));
 const say=(i,hr)=>{const q=vals[i][hr];read.replaceChildren(h("b",{},dname(rows[i])+", "+hname(hr)+"–"+hname((hr+1)%24)),": "+(q==null?"not yet":num(q)+" page request"+(q===1?"":"s")))};
 const idle=()=>read.replaceChildren(best[2]>0?h("span",{},"Busiest: ",h("b",{},dname(rows[best[0]])+", "+hname(best[1])),
  " ("+num(best[2])+") · usual peak ",h("b",{},hname(peakH))):"No page requests in the last 7 days.");
 const g=h("div",{class:"heat",role:"grid","aria-label":"Page requests per hour, last 7 days, local time"});
 g.append(h("span",{class:"hl"},"all"),...byHour.map((q,hr)=>h("div",{class:"tot",title:hname(hr)+": "+num(q)},h("i",{style:"height:"+Math.max(4,Math.round(100*q/hmx))+"%"}))));
 rows.forEach((d,i)=>{g.append(h("span",{class:"hl"+(i===6?" now":"")},i===6?"Today":d.toLocaleDateString("en-US",{weekday:"short"})+(narrowHeat?"":" "+d.getDate())));
  vals[i].forEach((q,hr)=>{const c=h("button",{class:"c l"+lvl(q)+(q==null?" fut":""),"aria-label":dname(d)+" "+hname(hr)+": "+(q==null?"not yet":num(q)),tabindex:q==null?"-1":null});
   if(q!=null){const pick=()=>{if(sel)sel.classList.remove("sel");sel=c;c.classList.add("sel");say(i,hr)};c.addEventListener("pointerenter",e=>{if(e.pointerType==="mouse")pick()});c.addEventListener("click",pick);c.addEventListener("focus",pick)}
   g.append(c)})});
 g.append(h("span",{}),...Array.from({length:24},(_,hr)=>h("span",{class:"hx"},hr%6===0?hname(hr):"")));
 g.addEventListener("pointerleave",e=>{if(e.pointerType==="mouse"){if(sel)sel.classList.remove("sel");sel=null;idle()}});idle();
 const leg=h("span",{class:"hleg"},"less",[0,1,2,3,4].map(l=>h("i",{class:"c l"+l,style:"background:"+(["var(--panel2)","color-mix(in srgb,var(--s1) 22%,var(--panel2))","color-mix(in srgb,var(--s1) 45%,var(--panel2))","color-mix(in srgb,var(--s1) 70%,var(--panel2))","var(--s1)"][l])})),"more");
 return [g,h("div",{class:"foot"},read,leg)]}
function ghPanel(g){if(!g.connected)return h("div",{class:"panel"},h("h3",{},"GitHub repo traffic"),h("p",{class:"muted err"},"Not connected: "+g.why+"."));
 return h("div",{class:"panel"},h("h3",{},"GitHub repo, 14 days"),
  h("div",{class:"cards c4"},card(num(g.views.count),"Views"),card(num(g.views.uniques),"Visitors"),card(num(g.clones.count),"Clones"),card(num(g.clones.uniques),"Cloners")),
  h("h3",{style:"margin-top:14px"},"Referrers"),g.referrers.length?table(["from","views","unique"],g.referrers.map(r=>[r.referrer,num(r.count),num(r.uniques)])):h("p",{class:"muted"},"None yet."),
  h("h3",{style:"margin-top:14px"},"Top repo pages"),g.paths.length?table(["path","views","unique"],g.paths.map(r=>[r.path,num(r.count),num(r.uniques)])):h("p",{class:"muted"},"None yet."))}
let tsel=null;
async function loadTraffic(){const [t,s,g,u]=await Promise.all([api("/api/traffic"),api("/api/signals"),api("/api/ghtraffic").catch(()=>({connected:false,why:"couldn't load"})),api("/api/usage").catch(()=>null)]);
 const days=dayAxis(),rels=s.releases||[];
 const SER=[
  {k:"site",short:"Site views",name:"keystand.dev page views",col:"var(--s1)",on:!!t.connected,why:t.why,fix:"Give the Worker a CF_API_TOKEN secret with Analytics: read on the keystand.dev zone.",vals:t.connected?onAxis(days,t.days,"day","pageViews"):null},
  {k:"ghv",short:"GitHub views",name:"GitHub repo views",col:"var(--s2)",on:!!g.connected,why:g.why,fix:"Deliver a fine-grained token (keystandhq/keystand, Administration: read-only) into the GH_TRAFFIC_TOKEN secret.",vals:g.connected?onAxis(days,g.views.days,"day","count"):null},
  {k:"clones",short:"Clones",name:"GitHub clones",col:"var(--s3)",on:!!g.connected,why:g.why,fix:"Same token as GitHub views: GH_TRAFFIC_TOKEN.",vals:g.connected?onAxis(days,g.clones.days,"day","count"):null},
  {k:"installs",short:"Installs",name:"Installs reporting",col:"var(--s4)",avg:true,on:!!u,why:"the telemetry database didn't answer",fix:null,vals:u?onAxis(days,u.daily,"day","installs"):null}];
 if(!tsel||!SER.some(x=>x.k===tsel))tsel=(SER.find(x=>x.on)||SER[0]).k;
 const kpis=h("div",{class:"kpis"}),seg=h("div",{class:"seg",role:"group","aria-label":"Series"}),slot=h("div",{}),title=h("h3",{}),sub=h("div",{class:"muted"});
 function pick(k){tsel=k;const S=SER.find(x=>x.k===k);
  kpis.replaceChildren(...SER.map(x=>kpi(x,x.k===k,pick)));seg.replaceChildren(...SER.map(x=>h("button",{style:"--sc:"+x.col,"aria-pressed":String(x.k===k),onclick:()=>pick(x.k)},h("i"),x.short)));
  title.textContent=S.name+", by day";sub.textContent=S.k==="site"?"Bots included.":S.k==="installs"?"Installs that reported. Not people.":"GitHub's counts.";
  slot.replaceChildren(...(!S.on?[notConnected(S)]:sum(S.vals)?timeline(S,days,rels):[nothingYet(S)]))}
 pick(tsel);
 const heatPanel=h("div",{class:"panel chart"},h("div",{class:"chead"},h("div",{},h("h3",{},"By hour"),h("div",{class:"muted"},"Site requests, last 7 days, your time. Bots included."))),
  !t.connected?notConnected(SER[0]):t.hours&&t.hours.length?heatStrip(t.hours):h("div",{class:"nodata",style:"min-height:120px"},h("div",{},h("b",{},"No hourly data yet"),h("p",{class:"muted",style:"margin-top:6px"},"The Worker asks Cloudflare for hourly counts too; an older Worker or a token without that dataset sends none."))));
 let tp;
 if(!t.connected)tp=h("div",{class:"panel"},h("h3",{},"keystand.dev traffic"),h("p",{class:"muted err"},"Not connected: "+t.why+"."));
 else{const B=t.buckets,tot=Math.max(1,t.total.pages),cols={people:"var(--ok)",suspect:"var(--warn)",bot:"var(--danger)",other:"var(--line2)"},names={people:"People",suspect:"Suspect",bot:"Bots",other:"Other"};
  const stack=h("div",{class:"stack"},Object.keys(names).map(k=>B[k].pages?h("i",{style:"width:"+(100*B[k].pages/tot)+"%;background:"+cols[k]}):null));
  tp=h("div",{class:"panel",style:"grid-column:1/-1"},h("h3",{},"Who visits keystand.dev, 14 days"),
   h("p",{class:"muted"},"Sorted by user agent. An estimate: our own tests count too."),
   h("div",{class:"cards c4"},card(num(B.people.visits),"People, visits"),card(num(B.people.pages),"People, views"),card(num(B.suspect.pages+B.bot.pages),"Bots, views"),card(num(t.total.visits),"All visits")),
   h("div",{style:"margin-top:12px"},stack),h("div",{class:"legend",style:"margin-top:8px"},Object.keys(names).map(k=>h("span",{},h("i",{style:"background:"+cols[k]}),names[k]+" "+num(B[k].pages)))),
   h("div",{class:"grid2",style:"margin-top:14px"},h("div",{},h("h3",{},"Top agents"),table(["who","type","pages","visits"],t.topAgents.map(a=>[a.ua,a.bucket,num(a.pages),num(a.visits)]))),
    h("div",{},h("h3",{},"Top pages"),table(["path","views"],t.topPaths.map(x=>[x.path,num(x.pages)]))))) }
 $("main").replaceChildren(
  h("div",{class:"sect"},h("h2",{},"Momentum"),h("span",{class:"muted"},"Last 7 days vs the week before")),kpis,
  h("div",{class:"panel chart"},h("div",{class:"chead"},h("div",{},title,sub),seg),slot),heatPanel,
  h("div",{class:"sect"},h("h2",{},"Signals")),
  h("div",{class:"cards"},card(num(s.stars),"Stars"),card(num(s.forks),"Forks"),card(num(s.issues),"Open issues"),card(num(s.npmWeek),"npm, 7 days"),card(num(s.recipeStars),"Recipe stars")),
  h("div",{class:"grid2",style:"margin-top:12px"},ghPanel(g),h("div",{class:"panel"},h("h3",{},"Release downloads"),rels.length?table(["release","published","downloads"],rels.map(r=>[r.tag,r.published?fmtDay(r.published):"–",num(r.downloads)])):h("p",{class:"muted"},"None yet.")),tp),
  h("p",{class:"muted",style:"margin-top:12px"},"Chrome Web Store numbers: see the store dashboard."))}

const views={board:loadBoard,usage:loadUsage,traffic:loadTraffic};
async function route(){const k=(location.hash||"#board").slice(1);const f=views[k]||loadBoard;for(const a of $("nav").children)a.setAttribute("aria-current",String(a.getAttribute("href")==="#"+(views[k]?k:"board")));
 $("main").replaceChildren(h("p",{class:"muted"},"Loading…"));try{await f()}catch{$("main").replaceChildren(h("p",{class:"err"},"Couldn't load this view. Reload the page."))}}
addEventListener("hashchange",route);route();
</script></body></html>`;
