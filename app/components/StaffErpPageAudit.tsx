import {useEffect} from "react";
import {useLocation} from "react-router";
/** Records only authenticated ERP page navigation, never personal browser history. */
export default function StaffErpPageAudit(){
 const location=useLocation();
 useEffect(()=>{
  void fetch("/api/hrm/erp-page-view",{
   method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({path:location.pathname})
  }).catch(()=>{});
 },[location.pathname]);
 return null;
}
