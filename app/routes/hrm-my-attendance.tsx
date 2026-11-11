import MobileAttendancePanel from "../components/hrm-mobile-attendance";
export default function MyMobileAttendance(){
 return <main style={{maxWidth:1170,margin:"0 auto",display:"grid",gap:15}}>
  <header><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / HR &amp; Payroll / Staff</div><h1 style={{fontSize:24,margin:"7px 0",color:"#18364d"}}>My Mobile Attendance</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>Your personal permission-based Attendance Panel. Other staff members' attendance and salary are not accessible here.</p></header>
  <MobileAttendancePanel/>
 </main>;
}
