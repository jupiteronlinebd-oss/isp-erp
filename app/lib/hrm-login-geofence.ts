export type LoginSite={id:number;name:string;latitude:number;longitude:number;radius_m:number};
export type GeoVerdict="inside"|"outside"|"boundary_uncertain"|"low_accuracy"|"no_sites"|"skipped";
export type GeoMode="disabled"|"alert"|"block";
export type GeoDecision="allow"|"alert"|"block";
export type GeoAssessment={verdict:GeoVerdict;nearest_location_id:number|null;nearest_distance_m:number|null};
const toRad=Math.PI/180;
export function distanceMeters(lat1:number,lon1:number,lat2:number,lon2:number):number{
 const dlat=(lat2-lat1)*toRad,dlon=(lon2-lon1)*toRad;
 const a=Math.sin(dlat/2)**2+Math.cos(lat1*toRad)*Math.cos(lat2*toRad)*Math.sin(dlon/2)**2;
 return 12742000*Math.asin(Math.min(1,Math.sqrt(a)));
}
/** Conservative check: only 'outside' when the entire accuracy circle is beyond every approved site. */
export function assessLoginLocation(latitude:number,longitude:number,accuracy_m:number,sites:LoginSite[]):GeoAssessment{
 if(!sites.length)return{verdict:"no_sites",nearest_location_id:null,nearest_distance_m:null};
 const distances=sites.map(site=>({site,distance:distanceMeters(latitude,longitude,site.latitude,site.longitude)}))
 .sort((a,b)=>a.distance-b.distance);
 const nearest=distances[0],nearest_location_id=nearest.site.id,nearest_distance_m=Math.round(nearest.distance);
 if(accuracy_m>150)return{verdict:"low_accuracy",nearest_location_id,nearest_distance_m};
 if(distances.some(x=>x.distance+accuracy_m<=x.site.radius_m))
  return{verdict:"inside",nearest_location_id,nearest_distance_m};
 if(distances.some(x=>x.distance-accuracy_m<=x.site.radius_m))
  return{verdict:"boundary_uncertain",nearest_location_id,nearest_distance_m};
 return{verdict:"outside",nearest_location_id,nearest_distance_m};
}
export function geoLoginDecision(mode:GeoMode,verdict:GeoVerdict,adminAccount=false):GeoDecision{
 if(mode==="disabled")return"allow";
 if(verdict==="outside")return mode==="block"&&!adminAccount?"block":"alert";
 if(verdict==="low_accuracy")return"alert";
 return"allow";
}
