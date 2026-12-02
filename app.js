// Replace these two values with your Supabase project URL and publishable/anon key.
const URL = 'https://pjjbarlccyijwadrizow.supabase.co';
const KEY = 'sb_publishable_f5FL28KU3DsN6IavnfEmwg_upmZgo9j';
const $ = id => document.getElementById(id);
const msg = t => $('msg').textContent=t;
let db, data={windows:[],bookings:[],owner:false}, selected=null, busy=false, revision=0;
const fmt=n=>`${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
$('day').value=$('day').min=today();
for(let n=0;n<=1440;n+=30){if(n<1440)$('start').add(new Option(fmt(n),n));if(n>0)$('end').add(new Option(fmt(n),n));} $('start').value=540;$('end').value=720;
function button(t,fn){const b=document.createElement('button');b.type='button';b.textContent=t;b.onclick=fn;return b;}
function line(parent,t,action,fn){const r=document.createElement('div');r.className='line';const d=document.createElement('div');d.textContent=t;r.append(d,button(action,fn));parent.append(r);}
function render(){ $('admin').hidden=!data.owner;$('guest').hidden=data.owner;$('slots').replaceChildren();$('windows').replaceChildren();$('bookings').replaceChildren();const dur=+$('duration').value;const now=new Date(Date.now()+8*3600000);let count=0;
for(let s=0;s+dur<=1440;s+=30){if($('day').value===today()&&s<=now.getUTCHours()*60+now.getUTCMinutes())continue;if(!data.windows.some(w=>w.s<=s&&w.e>=s+dur)||data.bookings.some(b=>b.s<s+dur&&b.e>s))continue;count++;const b=button(fmt(s),()=>{selected=s;render()});if(selected===s)b.className='chosen';$('slots').append(b);}
if(!count)$('slots').textContent='当天暂无可预约时间';$('submit').disabled=selected===null||busy;
if(data.owner){for(const w of data.windows)line($('windows'),`${fmt(w.s)} – ${fmt(w.e)}`,'关闭',()=>{if(confirm('关闭此时段？'))change('close',{p_id:w.id})});for(const b of data.bookings)line($('bookings'),`${fmt(b.s)} – ${fmt(b.e)}｜${b.nick}：${b.reason}`,'取消',()=>{if(confirm('取消此预约？'))change('cancel',{p_id:b.id})});if(!data.bookings.length)$('bookings').textContent='暂无预约';}}
async function load(){const r=++revision;selected=null;data={windows:[],bookings:[],owner:false};render();const {data:d,error}=await db.rpc('schedule',{p_day:$('day').value});if(r!==revision)return;if(error){msg(error.message);return;}data=d;render();}
async function change(action,args){if(busy)return;busy=true;render();try{const {error}=await db.rpc('change_schedule',{p_action:action,p_day:$('day').value,...args});if(error)throw error;msg(action==='book'?'预约成功！':'操作成功');if(action==='book'){$('nick').value='';$('reason').value='';}await load();}catch(e){msg(e.message);await load();}finally{busy=false;render();}}
$('day').onchange=()=>load();$('duration').onchange=()=>{selected=null;render()};$('refresh').onclick=()=>load();$('open').onclick=()=>change('open',{p_s:+$('start').value,p_e:+$('end').value});$('book').onsubmit=e=>{e.preventDefault();if(selected!==null)change('book',{p_s:selected,p_e:selected+(+$('duration').value),p_nick:$('nick').value,p_reason:$('reason').value})};
$('login').onsubmit=async e=>{e.preventDefault();const {error}=await db.auth.signInWithPassword({email:$('email').value,password:$('password').value});if(error){msg(error.message);return;}$('password').value='';$('loginbox').hidden=true;$('logout').hidden=false;await load();if(!data.owner)msg('此账号没有管理权限');};$('logout').onclick=async()=>{const {error}=await db.auth.signOut();if(error){msg(error.message);return;}$('loginbox').hidden=false;$('logout').hidden=true;await load();};
try{if(KEY==='YOUR_PUBLISHABLE_KEY')throw Error('请先在 app.js 填写 Supabase URL 和公开密钥');const {createClient}=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');db=createClient(URL,KEY);const {data:{session}}=await db.auth.getSession();$('loginbox').hidden=!!session;$('logout').hidden=!session;await load();}catch(e){msg('初始化失败：'+e.message);}
