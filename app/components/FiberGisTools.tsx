import {useEffect,useRef,useState} from "react";
import {locateFiberEvent,mapPoint,nearestFreePort,routeVertices,type MapPoint} from "../lib/fiber-gis";
import "../styles/fiber-gis.css";

type Feed={splitter_id:number;route_id:number;vertex_index:number;core_number:number;joint_name:string};
type Extra={otdr:boolean;manageOtdr:boolean;feeds:Feed[];drops:{onu_id:number;onu_key:string;splitter_id:number;latitude:number;longitude:number;olt_device_id:number;pon_port_key:string}[];imagery:{template:string;attribution:string}|null;manageImagery:boolean};
type Splitter={id:number;name:string;latitude:unknown;longitude:unknown;free_ports:number;parent_splitter_id:number|null;parent_olt_device_id:number|null;parent_pon_key:string|null};
type Route={id:number;name:string;from_device_id:number;to_device_id:number;core_count:number;path_coordinates:unknown};
type Alert={entity_kind:string;entity_key:string;device_id:number;resolved_at:string|null};
type Props={map:any;street:any;splitters:Splitter[];routes:Route[];alerts:Alert[];edit:boolean;visible:{sites:boolean;cables:boolean;alarms:boolean;devices:boolean}};
const defaultExtra:Extra={otdr:false,manageOtdr:false,feeds:[],drops:[],imagery:null,manageImagery:false};
const label=(s:string)=>{const el=document.createElement("span");el.textContent=s;return el;};

export function FiberGisTools({map,street,splitters,routes,alerts,edit,visible}:Props){
  const [extra,setExtra]=useState<Extra>(defaultExtra),[revision,refresh]=useState(0),[notice,setNotice]=useState("");
  const [open,setOpen]=useState(false),[satellite,setSatellite]=useState(false),[picking,setPicking]=useState(false),[origin,setOrigin]=useState<MapPoint|null>(null);
  const [selected,setSelected]=useState(""),[routeId,setRoute]=useState(""),[writing,setWriting]=useState(false);
  const [trace,setTrace]=useState({route:"",length:"",distance:"",reverse:false});
  const traceRoute=routes.find(r=>String(r.id)===trace.route);
  const point=extra.otdr&&traceRoute&&trace.length&&trace.distance?locateFiberEvent(routeVertices(traceRoute.path_coordinates),Number(trace.distance),Number(trace.length),trace.reverse):null;
  useEffect(()=>{
    if(!map||!point||!open)return;
    const marker=(window as any).L.circleMarker(point,{radius:8,color:"#cf5027"}).bindPopup(label("Estimated OTDR event")).addTo(map);
    return ()=>{marker.remove();};
  },[map,point?.[0],point?.[1],open]);
  const writeLock=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    const load=async()=>{try{const response=await fetch("/api/nms?view=fiber_gis",{cache:"no-store",signal:controller.signal});
      if(!response.ok)throw Error("Fiber topology unavailable");
      const snapshot=await response.json() as Extra;if(!controller.signal.aborted){setExtra(snapshot);if(!snapshot.imagery)setSatellite(false);}
    }catch{if(!controller.signal.aborted){setExtra(defaultExtra);setNotice("Fiber topology unavailable");}}};
    void load();const timer=setInterval(load,30000);return()=>{controller.abort();clearInterval(timer)};
  },[revision]);
  useEffect(()=>{
    if(!map||!street||!satellite||!extra.imagery)return;
    const tiles=(window as any).L.tileLayer(extra.imagery.template,{maxZoom:21,attribution:label(extra.imagery.attribution).outerHTML});
    map.removeLayer(street);tiles.addTo(map);
    return()=>{map.removeLayer(tiles);street.addTo(map)};
  },[map,street,satellite,extra.imagery?.template,extra.imagery?.attribution]);
  useEffect(()=>{
    if(!map||!picking)return;
    const click=(event:any)=>{setOrigin([event.latlng.lat,event.latlng.lng]);setPicking(false)};
    map.once("click",click);return()=>{map.off("click",click)};
  },[map,picking]);
  const plan=origin?nearestFreePort(origin,splitters):null;
  useEffect(()=>{
    if(!map)return;
    const L=(window as any).L,group=L.layerGroup().addTo(map),renderer=L.svg();
    const nodes=new Map(splitters.map(s=>[s.id,s])),outages=new Set(alerts.filter(a=>visible.alarms&&a.entity_kind==="support_pon"&&!a.resolved_at).map(a=>a.device_id+"/"+a.entity_key));
    const line=(points:MapPoint[],fault:boolean,caption:string)=>{if(!visible.cables||points.length<2)return;
      L.polyline(points,{color:fault?"#b91c1c":"#2563eb",weight:fault?5:3,renderer,className:fault?"gis-outage":""}).bindPopup(label(caption)).addTo(group)};
    const marker=(p:MapPoint,caption:string,color:string)=>L.circleMarker(p,{radius:5,color,fillOpacity:1}).bindPopup(label(caption)).addTo(group);
    const pon=(s:Splitter)=>{const seen=new Set<number>();let root:Splitter|undefined=s;
      while(root?.parent_splitter_id&&!seen.has(root.id)){seen.add(root.id);root=nodes.get(root.parent_splitter_id)}
      return root?.parent_olt_device_id+"/"+root?.parent_pon_key;};
    for(const feed of extra.feeds){
      const s=nodes.get(feed.splitter_id),route=routes.find(r=>r.id===feed.route_id);
      if(!s||!route)continue;
      const path=routeVertices(route.path_coordinates),tj=path[feed.vertex_index],end=mapPoint(s.latitude,s.longitude);
      if(!tj)continue;
      const name=route.name+" · core "+feed.core_number+" · TJ "+feed.joint_name;
      if(visible.sites)marker(tj,name,"#9333ea");
      const from=route.from_device_id===s.parent_olt_device_id;
      const fault=outages.has(pon(s));
      line(from?path.slice(0,feed.vertex_index+1):path.slice(feed.vertex_index).reverse(),fault,name);
      if(end)line([tj,end],fault,feed.joint_name+" → "+s.name);
    }
    for(const s of splitters){
      const end=mapPoint(s.latitude,s.longitude),parent=nodes.get(s.parent_splitter_id??-1);
      const start=parent&&mapPoint(parent.latitude,parent.longitude);
      if(end&&start&&outages.has(pon(s)))line([start,end],true,s.name);
    }
    for(const drop of extra.drops){
      const s=nodes.get(drop.splitter_id),end=mapPoint(drop.latitude,drop.longitude);
      if(!s||!end)continue;
      const start=mapPoint(s.latitude,s.longitude),caption=s.name+" → ONU "+drop.onu_key;
      if(visible.devices)marker(end,caption,"#0f766e");
      if(start)line([start,end],outages.has(drop.olt_device_id+"/"+drop.pon_port_key),caption);
    }
    if(origin){marker(origin,"Proposed connection","#0e7490");if(plan)L.polyline([origin,plan.point],{dashArray:"6 5",color:"#0e7490",weight:3}).bindPopup(label("Proposed straight-line drop")).addTo(group);}
    return()=>{map.removeLayer(group);if(map.hasLayer(renderer))map.removeLayer(renderer)};
  },[map,visible,extra,splitters,routes,alerts,origin]);
  async function save(event:React.FormEvent<HTMLFormElement>,operation:string){
    event.preventDefault();if(writeLock.current)return;
    const form=event.currentTarget;writeLock.current=true;setWriting(true);
    try{const response=await fetch("/api/nms",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,...Object.fromEntries(new FormData(form))})});
      const data=await response.json() as {success?:boolean;error?:string};if(!response.ok||!data.success)throw Error(data.error||"Could not save");
      setNotice("Saved");refresh(v=>v+1);
    }catch(error){setNotice(error instanceof Error?error.message:"Could not save");}finally{writeLock.current=false;setWriting(false);}
  }
  const root=splitters.find(s=>s.id===Number(selected));
  const eligible=routes.filter(r=>root&&(r.from_device_id===root.parent_olt_device_id||r.to_device_id===root.parent_olt_device_id));
  const route=eligible.find(r=>r.id===Number(routeId));
  return <div className="gis-tools" data-menu-key="fiber-gis-tools">
    <button aria-expanded={open} onClick={()=>setOpen(v=>!v)}>Fiber planner</button>
    {open&&<aside aria-label="Fiber planner">
      {extra.imagery&&<fieldset><legend>Map view</legend><button aria-pressed={!satellite} onClick={()=>setSatellite(false)}>Street</button><button aria-pressed={satellite} onClick={()=>setSatellite(true)}>Satellite</button></fieldset>}
      <fieldset><legend>Nearest available splitter</legend><button onClick={()=>setPicking(v=>!v)} aria-pressed={picking}>{picking?"Click a location on the map":"Choose location on map"}</button>
        {origin&&<p>{plan?`${plan.splitter.name} · ${plan.splitter.free_ports} free ports · ${plan.meters} m straight-line distance`:"No free port on a mapped splitter in this view."} <button onClick={()=>setOrigin(null)}>Clear pin</button></p>}
      </fieldset>
      {edit&&<details><summary>Assign feeder core and TJ box</summary><form onSubmit={e=>void save(e,"gis_feed")}>
        <label>Root splitter<select required name="splitter" value={selected} onChange={e=>{setSelected(e.target.value);setRoute("")}}><option value="">Select splitter</option>{splitters.filter(s=>s.parent_olt_device_id&&!s.parent_splitter_id).map(s=><option key={s.id} value={s.id}>{s.name} · {s.free_ports} free</option>)}</select></label>
        <label>Core fiber<select required name="route" value={routeId} onChange={e=>setRoute(e.target.value)}><option value="">Select feeder</option>{eligible.map(r=><option key={r.id} value={r.id}>{r.name} · {r.core_count} cores</option>)}</select></label>
        {route&&<><label>Core number<input required type="number" min="1" max={route.core_count} name="core"/></label><label>TJ box name<input required maxLength={120} name="joint"/></label><label>TJ location along cable<select name="vertex">{routeVertices(route.path_coordinates).map(([lat,lon],i)=><option key={i} value={i}>{i+1} · {lat.toFixed(5)}, {lon.toFixed(5)}</option>)}</select></label><button disabled={writing}>Save feeder</button></>}
      </form></details>}
      {extra.otdr&&<fieldset><legend>OTDR fiber cut locator / ফাইবার কাটের আনুমানিক অবস্থান</legend>
      <label>Surveyed cable route<select value={trace.route} onChange={e=>setTrace({...trace,route:e.target.value})}><option value="">Choose route</option>{routes.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <label>End-to-end optical length (m)<input type="number" min="0" value={trace.length} onChange={e=>setTrace({...trace,length:e.target.value})}/></label>
      <label>OTDR event distance (m)<input type="number" min="0" value={trace.distance} onChange={e=>setTrace({...trace,distance:e.target.value})}/></label>
      <label><input type="checkbox" checked={trace.reverse} onChange={e=>setTrace({...trace,reverse:e.target.checked})}/>Measure from far end</label>
      <output>{point?point.map(n=>n.toFixed(6)).join(", "):"Enter a distance within the measured cable length."}</output>
      <small>Estimated position assumes evenly distributed slack. / কেবলের অতিরিক্ত দৈর্ঘ্য সমানভাবে ছড়ানো ধরে অবস্থান দেখানো হয়।</small></fieldset>}
      {extra.manageOtdr&&<form onSubmit={e=>void save(e,"gis_otdr")} key={String(extra.otdr)}><label>OTDR locator <select name="enabled" defaultValue={extra.otdr?"on":"off"}><option value="off">OFF</option><option value="on">ON</option></select></label><button disabled={writing}>Save</button></form>}
      {extra.manageImagery&&<details><summary>Satellite imagery source</summary><form key={extra.imagery?.template} onSubmit={e=>void save(e,"gis_imagery")}>
        <label>HTTPS tile URL with {"{z}, {x}, {y}"}<input name="template" defaultValue={extra.imagery?.template} maxLength={1024}/></label><label>Map attribution<input name="attribution" defaultValue={extra.imagery?.attribution} maxLength={180}/></label><small>Use your installation’s licensed or self-hosted imagery. Clear the URL to hide Satellite.</small><button disabled={writing}>Save source</button>
      </form></details>}
      {notice&&<p role="status">{notice}</p>}
    </aside>}
  </div>;
}
