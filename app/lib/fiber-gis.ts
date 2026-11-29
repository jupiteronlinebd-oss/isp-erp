export type MapPoint = [number, number];
export function mapPoint(latitude:unknown,longitude:unknown):MapPoint|null {
  if(latitude==null||longitude==null||typeof latitude==="boolean"||typeof longitude==="boolean"||!String(latitude).trim()||!String(longitude).trim())return null;
  const lat=Number(latitude),lon=Number(longitude);
  return Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180?[lat,lon]:null;
}
export function routeVertices(raw:unknown):MapPoint[]{
  let value=raw;
  if(typeof value==="string")try{value=JSON.parse(value)}catch{return []}
  if(!value||typeof value!=="object")return [];
  if("type" in value && value.type==="Feature" && "geometry" in value)return routeVertices(value.geometry);
  const geo="type" in value && value.type==="LineString" && "coordinates" in value;
  const coords=geo&&"coordinates" in value?value.coordinates:value;
  if(!Array.isArray(coords))return [];
  const path:MapPoint[]=[];
  for(const row of coords){
    const point=Array.isArray(row)?mapPoint(row[geo?1:0],row[geo?0:1]):null;
    if(!point)return [];
    path.push(point);
  }
  return path.length>=2?path:[];
}
export function nearestFreePort<T extends {id:number;latitude:unknown;longitude:unknown;free_ports:number}>(origin:MapPoint,splitters:T[]){
  const rad=Math.PI/180;
  let best:{splitter:T;point:MapPoint;meters:number}|null=null;
  for(const splitter of splitters){
    const point=mapPoint(splitter.latitude,splitter.longitude);
    if(!point||!(splitter.free_ports>0))continue;
    const h=Math.sin((point[0]-origin[0])*rad/2)**2+Math.cos(origin[0]*rad)*Math.cos(point[0]*rad)*Math.sin((point[1]-origin[1])*rad/2)**2;
    const meters=Math.round(12742000*Math.asin(Math.sqrt(Math.min(1,h))));
    if(!best||meters<best.meters||meters===best.meters&&splitter.id<best.splitter.id)best={splitter,point,meters};
  }
  return best;
}
export function validImagery(template:string){
  if(template.length>1024||!["{z}","{x}","{y}"].every(token=>template.includes(token)))return false;
  const expanded=template.replace(/\{[zxy]\}/g,"0");
  if(/[{}\s\\]/.test(expanded))return false;
  try{const url=new URL(expanded);return url.protocol==="https:"&&!url.username&&!url.password&&!url.search&&!url.hash&& !template.slice(0,template.indexOf("/",8)).includes("{");}catch{return false}
}

/** Project the measured optical distance onto a surveyed path, allowing for slack. */
export function locateFiberEvent(path:MapPoint[],meters:number,cableLength:number,reverse=false):MapPoint|null{
 if(path.length<2||!Number.isFinite(meters)||!Number.isFinite(cableLength)||cableLength<=0||meters<0||meters>cableLength)return null;
 const points=reverse?[...path].reverse():path,rad=Math.PI/180;
 const lengths=points.slice(1).map(([lat,lon],i)=>{
  const a=points[i],h=Math.sin((lat-a[0])*rad/2)**2+Math.cos(a[0]*rad)*Math.cos(lat*rad)*Math.sin((lon-a[1])*rad/2)**2;
  return 12742000*Math.asin(Math.sqrt(Math.min(1,h)));
 });
 const total=lengths.reduce((a,b)=>a+b,0);
 if(!total)return null;
 let remaining=total*(meters/cableLength);
 for(let i=0;i<lengths.length;i++){
  if(lengths[i]&&remaining<=lengths[i]){
   const ratio=remaining/lengths[i],a=points[i],b=points[i+1],dlon=((b[1]-a[1]+540)%360)-180;
   return [a[0]+(b[0]-a[0])*ratio,((a[1]+dlon*ratio+540)%360)-180];
  }
  remaining-=lengths[i];
 }
 return points[points.length-1];
}
