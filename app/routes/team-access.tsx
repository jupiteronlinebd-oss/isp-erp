import {presets} from "../lib/access-levels";
import {useState} from "react";
import {useFetcher,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {cascade,type Capability} from "../lib/cascade.server";

async function policy({context,request}:LoaderFunctionArgs|ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const actor=await getStaffSession(env,request);
 if(!actor)throw new Response("Sign in required",{status:401});
 return cascade(env,actor);
}
export async function loader(args:LoaderFunctionArgs){
 return (await policy(args)).editor();
}
export async function action(args:ActionFunctionArgs){
 if(args.request.method!=="POST"||!isSameOrigin(args.request))throw new Response(null,{status:403});
 const rights=await policy(args),form=await args.request.formData();
 const value=form.get("on");
 if(!form.has("level")&&value!=="0"&&value!=="1")throw new Response(null,{status:400});
 const level=form.get("level");
 await rights.save(String(form.get("id")),String(form.get("key")) as Capability,level===null?value==="1":Number(level)>0,level===null?undefined:Number(level));
 return {saved:true};
}
export default function TeamAccess(){
 const {targets,labels,tier,pages,actions}=useLoaderData<typeof loader>(),save=useFetcher<typeof action>();
 const [selected,select]=useState("");
 const [filter,setFilter]=useState("");
 const target=targets.find(t=>t.id===selected)??targets[0];
 return <main style={{maxWidth:760,margin:"auto",padding:18}}>
  <h1>Team access</h1>
  <p>{tier==="ISP"?"Set branch ceilings first, then POPs, roles and staff. Staff choices override roles.":"Manage staff within your assigned area."}</p>
  {target?<><label>Manage <select value={target.id} onChange={e=>select(e.target.value)}>
   {targets.map(t=><option value={t.id} key={t.id}>{t.label}</option>)}</select></label>
   <p><input type="search" placeholder="Find menu, card or action" aria-label="Filter permissions" value={filter} onChange={e=>setFilter(e.target.value)}/></p>
   {["page","widget","card"].map(group=><details key={group}><summary>{{page:"Menus and submenus",widget:"Dashboard widgets",card:"Summary cards"}[group]}</summary>
    {pages.filter(p=>p.key.startsWith(group+".")&&(p.label+" "+p.path).toLowerCase().includes(filter.toLowerCase())).map(p=>
     <save.Form key={p.key} method="post" style={{margin:"12px 0",paddingInlineStart:p.parent?14:0}}>
      <input type="hidden" name="id" value={target.id}/><input type="hidden" name="key" value={p.key}/>
      <div>{p.label} <small>{p.path}</small></div>
      {presets.slice(0,p.max+1).map((label,i)=><button key={label} name="level" value={i} disabled={save.state!=="idle"} aria-pressed={target.levels[p.key]===i}>{target.levels[p.key]===i?"✓ ":""}{label}</button>)}
     </save.Form>)}
   </details>)}
   <h2>Action limits</h2><p>These limits apply within the assigned role and parent permissions.</p>
   {[...new Set(actions.map(p=>p.module))].map(module=>{
    const rows=actions.filter(p=>p.module===module&&(module+" "+p.label).toLowerCase().includes(filter.toLowerCase()));
    return rows.length?<details key={module}><summary>{module}</summary>{rows.map(p=>{
     const permitted=target.levels[p.key]!==0;
     return <label key={p.key} style={{display:"block",margin:8}}><input type="checkbox" checked={permitted} disabled={save.state!=="idle"} onChange={()=>save.submit({id:target.id,key:p.key,level:permitted?"0":"3"},{method:"post"})}/> {p.label}</label>;
    })}</details>:null;
   })}
   <h2>Data access and delegation</h2>
   {target.options.map(key=>{
    const on=target.on.includes(key);
    return <save.Form method="post" key={target.id+key} style={{display:"flex",justifyContent:"space-between",padding:"12px 0",borderBottom:"1px solid #94a3b844"}}>
     <input type="hidden" name="id" value={target.id}/><input type="hidden" name="key" value={key}/>
     <span>{labels[key]}</span>
     <button role="switch" aria-label={labels[key]} aria-checked={on} disabled={save.state!=="idle"} name="on" value={on?"0":"1"}>{on?"ON":"OFF"}</button>
    </save.Form>;
   })}
   <p role="status">{save.state!=="idle"?"Saving…":save.data?.saved?"Saved":""}</p></>:<p>No eligible assignments.</p>}
 </main>;
}
