'use strict';
const el=id=>document.getElementById(id);
let refreshing=false,csrf='',poll,seen=new Set(),audio,routerRevision=null,routers=[],routerDirty=false;
async function api(path,value){
 const response=await fetch(path,{signal:AbortSignal.timeout(30000),cache:'no-store',...(value===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(value)})});
 if(!response.ok)throw Error('Request failed; check authorization and settings');return response;
}
function error(e){el('message').textContent=e.message;}
function renderRouters(){
 const rows=routers.map((row,i)=>{const tr=document.createElement('tr');
 for(const [key,type] of [['name','text'],['source','text'],['expectedInterval','number'],['enabled','checkbox']]){
  const td=document.createElement('td'),input=document.createElement('input');
  input.type=type;input.setAttribute('aria-label',key+' router '+(i+1));
  if(type==='checkbox')input.checked=row[key];else input.value=row[key];
  if(type==='number'){input.min=0;input.max=86400;}
  input.oninput=()=>{row[key]=type==='checkbox'?input.checked:type==='number'?Number(input.value):input.value;routerDirty=true;};
  td.append(input);tr.append(td);
 }
 const action=document.createElement('td'),remove=document.createElement('button');remove.type='button';remove.textContent='Remove';remove.onclick=()=>{routers.splice(i,1);routerDirty=true;renderRouters();};action.append(remove);tr.append(action);return tr;});el('router-rows').replaceChildren(...rows);
}
el('router-add').onclick=()=>{if(routers.length>=32)return;routers.push({name:'',source:'',expectedInterval:0,enabled:false});routerDirty=true;renderRouters();};
el('router-save').onclick=async()=>{try{const saved=await (await api('/routers',{revision:routerRevision,routers})).json();routerRevision=saved.revision;routers=saved.routers;routerDirty=false;renderRouters();el('message').textContent='Router profiles saved';}catch(e){error(e);}};
async function refresh(){
 if(refreshing)return false;refreshing=true;
 try{
  const data=await (await api('/status')).json();csrf=data.csrf;delete data.csrf;
  const alerts=data.alerts??[];delete data.alerts;
  const profiles=data.routerProfiles;delete data.routerProfiles;
  el('router-editor').hidden=!profiles;
  if(profiles&&!routerDirty&&(routerRevision!==profiles.revision)){routerRevision=profiles.revision;routers=profiles.routers;renderRouters();}
  el('status').textContent=JSON.stringify(data,null,2);
  el('alerts').replaceChildren(...alerts.map(a=>{const li=document.createElement('li');li.textContent=a.label+' — '+a.at;return li;}));
  if(el('chime').checked&&audio&&alerts.some(a=>!seen.has(a.at+a.key))){const tone=audio.createOscillator(),gain=audio.createGain();tone.connect(gain);gain.connect(audio.destination);gain.gain.value=.1;tone.start();tone.stop(audio.currentTime+.25);}
  seen=new Set(alerts.map(a=>a.at+a.key));el('login').hidden=true;el('workspace').hidden=false;return true;
 }catch(e){clearInterval(poll);el('workspace').hidden=true;el('login').hidden=false;error(e);return false;}finally{refreshing=false;}
}
el('chime').onchange=()=>{if(el('chime').checked){audio??=new AudioContext();audio.resume().catch(()=>{});}};
el('login').onsubmit=async e=>{e.preventDefault();try{await api('/login',{password:el('password').value});el('password').value='';clearInterval(poll);if(await refresh())poll=setInterval(refresh,10000);}catch(e){error(e);}};
el('logout').onclick=async()=>{clearInterval(poll);try{await api('/logout',{});location.reload();}catch(e){el('workspace').hidden=true;el('login').hidden=false;error(e);}};
el('controls').onclick=async e=>{const action=e.target.dataset.action;if(action)try{await api('/control',{action});await refresh();}catch(e){error(e);}};
const criteria=()=>{const q=Object.fromEntries([...new FormData(el('search'))].filter(([,v])=>v));q.from=new Date(q.from).toISOString();q.to=new Date(q.to).toISOString();if(q.port)q.port=Number(q.port);return q;};
el('search').onsubmit=async e=>{e.preventDefault();try{el('results').textContent=JSON.stringify(await (await api('/search',criteria())).json(),null,2);}catch(e){error(e);}};
el('export').onclick=async()=>{try{const url=URL.createObjectURL(await (await api('/export',criteria())).blob());const a=document.createElement('a');a.href=url;a.download='raw-syslog.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){error(e);}};
el('print').onclick=async()=>{try{const url=URL.createObjectURL(await (await api('/pdf',criteria())).blob());const a=document.createElement('a');a.href=url;a.download='raw-syslog.pdf';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){error(e);}};
