import { useParams, Link } from "react-router";
const modules:Record<string,{title:string;description:string;status:string}>={
 invoices:{title:"Invoices",description:"Customer invoice listing, generation and due tracking.",status:"Billing module not yet enabled"},
 payments:{title:"Payments",description:"Payment records, gateway verification and reconciliation.",status:"Payment confirmation remains disabled until gateway verification is implemented"},
 packages:{title:"Packages",description:"Internet packages, speed profiles and pricing.",status:"Package management page is planned"},
 mikrotik:{title:"MikroTik Routers",description:"Router inventory, API connection and PPPoE monitoring.",status:"No live router connection is configured"},
 olts:{title:"OLT Management",description:"ZTE, Huawei, VSOL and other OLT inventory and PON management.",status:"OLT inventory page is planned"},
 onus:{title:"ONU / Splitters",description:"ONU assignment, splitter ports and optical signal information.",status:"Use Network Diagram for existing PON/customer mappings"},
 bandwidth:{title:"Bandwidth",description:"Per-customer usage, sessions and traffic reports.",status:"Live collection is not connected"},
 radius:{title:"RADIUS / PPPoE",description:"Authentication, accounting and session management.",status:"RADIUS server is not connected"},
 tickets:{title:"Support Tickets",description:"Customer complaints, assignment and resolution.",status:"Support management page is planned"},
 sms:{title:"SMS & Alerts",description:"Bulk SMS, device alerts and payment reminders.",status:"Sending is disabled until provider and spending controls are configured"},
 "ai-kormi":{title:"AI Kormi",description:"Bengali voice support and automated customer assistance.",status:"Integration is not connected"},
 staff:{title:"Staff & HRM",description:"Staff, attendance, leave and payroll.",status:"HRM page is planned"},
 inventory:{title:"Inventory",description:"OLT, ONU, router, cable and stock management.",status:"Inventory page is planned"},
 reports:{title:"Reports",description:"Operational, billing and network reports.",status:"Reports page is planned"},
 settings:{title:"Settings",description:"Company, system and integration settings.",status:"Settings page is planned"},
 backup:{title:"Backup & Audit",description:"Backup verification, audit trail and retention controls.",status:"Backup workflow needs configuration"}
};
export default function ModulePlaceholder(){const {module=""}=useParams();const item=modules[module]||{title:"Module",description:"ERP module",status:"Not configured"};return <div style={{background:"#fff",border:"1px solid #e5eaf2",borderRadius:14,padding:24,maxWidth:760}}><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / Module</div><h1 style={{fontSize:25,margin:"8px 0"}}>{item.title}</h1><p style={{color:"#64748b"}}>{item.description}</p><div style={{padding:14,background:"#f6f8fc",borderRadius:10,color:"#475569",fontSize:13}}>{item.status}</div><p style={{fontSize:12,color:"#8792a6"}}>এই মেনুটি Navigation-এ রাখা হয়েছে; সংশ্লিষ্ট কার্যকরী পেজ ও API আলাদাভাবে audit ও implement না করা পর্যন্ত কোনো পরিবর্তন বা live action চালু করা হচ্ছে না।</p><Link to="/network" style={{color:"#2563eb",fontWeight:700}}>Network Diagram দেখুন →</Link></div>}