import { Link, useLoaderData } from "react-router";
import { useEffect, useState } from "react";
import { translateText } from "../locales";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { getDashboardStats, getTickets } from "../lib/db";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const db = env.DB;
  const session = await getStaffSession(env as AuthEnv, request).catch(() => null);
  const [stats, tickets, unpaid, unpaidClientCount, monthly, finance, billingCounts, statuses, network, operations] = await Promise.all([
    getDashboardStats(db),
    getTickets(db).catch(() => []),
    db.prepare(`SELECT c.id,c.name,c.phone,COALESCE(SUM(i.amount),0) AS bill,COALESCE(SUM(MAX(0,i.amount-COALESCE(p.received,0))),0) AS due
      FROM invoices i JOIN customers c ON c.id=i.customer_id
      LEFT JOIN (SELECT invoice_id,SUM(amount) AS received FROM payments WHERE lower(payment_status)='completed' GROUP BY invoice_id) p ON p.invoice_id=i.id
      WHERE i.status IN ('unpaid','partial','overdue') AND i.archived_at IS NULL AND c.archived_at IS NULL
      GROUP BY c.id,c.name,c.phone ORDER BY due DESC LIMIT 20`).all().then(r=>r.results).catch(()=>[]),
    db.prepare(`SELECT COUNT(DISTINCT customer_id) AS total FROM invoices WHERE status IN ('unpaid','partial','overdue') AND archived_at IS NULL`).first().then(r=>Number(r?.total||0)).catch(()=>0),
    db.prepare(`SELECT strftime('%Y-%m',created_at) AS month,COUNT(*) AS total
      FROM customers WHERE created_at >= date('now','-11 months','start of month')
      GROUP BY strftime('%Y-%m',created_at) ORDER BY month`).all().then(r=>r.results).catch(()=>[]),
    db.prepare(`SELECT
      COALESCE(SUM(i.amount),0) AS billed,
      COALESCE(SUM(CASE WHEN i.status='paid' THEN i.amount ELSE COALESCE(p.received,0) END),0) AS collected,
      COALESCE(SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(0,i.amount-COALESCE(p.received,0)) ELSE 0 END),0) AS due
      FROM invoices i
      LEFT JOIN (SELECT invoice_id,SUM(amount) AS received FROM payments WHERE lower(payment_status)='completed' GROUP BY invoice_id) p ON p.invoice_id=i.id
      WHERE i.archived_at IS NULL`).first().catch(()=>null),
    db.prepare(`SELECT
      COUNT(DISTINCT customer_id) AS billingClients,
      COUNT(DISTINCT CASE WHEN status='paid' THEN customer_id END) AS paidClients,
      COUNT(DISTINCT CASE WHEN status='partial' THEN customer_id END) AS partialClients
      FROM invoices WHERE archived_at IS NULL`).first().catch(()=>null),
    db.prepare("SELECT status,COUNT(*) AS total FROM customers GROUP BY status").all().then(r=>r.results).catch(()=>[]),
    db.prepare(`SELECT
      SUM(CASE WHEN lower(type) LIKE '%olt%' THEN 1 ELSE 0 END) AS olts,
      SUM(CASE WHEN lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%' THEN 1 ELSE 0 END) AS routers,
      SUM(CASE WHEN lower(type) LIKE '%pop%' THEN 1 ELSE 0 END) AS pops,
      SUM(CASE WHEN lower(status)='online' THEN 1 ELSE 0 END) AS online,
      SUM(CASE WHEN lower(status)='offline' THEN 1 ELSE 0 END) AS offline,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineOlts,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineOlts,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineLinks,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineLinks,
      COUNT(*) AS total
      FROM network_devices`).first().catch(()=>null),
    Promise.all([
      db.prepare("SELECT COUNT(*) AS total FROM olt_pon_ports").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM pon_port_customers").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM splitters").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM inventory_items WHERE quantity <= min_quantity").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(net_salary),0) AS total FROM payroll WHERE status='pending'").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments").first().catch(()=>null),
      db.prepare("SELECT COUNT(DISTINCT customer_id) AS total FROM payments WHERE payment_date >= date('now','start of month') AND payment_status='completed'").first().catch(()=>null),
      db.prepare("SELECT COUNT(*) AS total FROM customers WHERE status='active' AND expire_date IS NOT NULL AND date(expire_date)<date('now')").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(monthly_bill),0) AS total FROM customers WHERE status='active'").first().catch(()=>null),
      db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE payment_date >= date('now','start of month') AND payment_status='completed'").first().catch(()=>null),
      db.prepare(`SELECT COALESCE(z.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' WHERE lower(t.status) IN ('open','pending','in_progress') GROUP BY z.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT COALESCE(sz.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' WHERE lower(t.status) IN ('open','pending','in_progress') GROUP BY sz.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT COALESCE(s.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN staff s ON s.id=t.assigned_to WHERE lower(t.status) IN ('resolved','closed') GROUP BY s.name ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[]),
      db.prepare(`SELECT subject AS name,COUNT(*) AS total FROM tickets WHERE created_at >= date('now','start of month') GROUP BY subject ORDER BY total DESC LIMIT 8`).all().then(r=>r.results).catch(()=>[])
    ])
  ]);
  const permissions=session?.permissions||[];
  const isAdmin=permissions.includes("*");
  const canRead=(...modules:string[])=>isAdmin||permissions.some(key=>modules.some(module=>key===module+".view"||key===module+".read"||key===module+".list"||key.startsWith(module+".")&&/\.(view|read|list|dashboard|report|status)$/.test(key)));
  const readCustomers=canRead("customers");
  const readBilling=canRead("billing","payments");
  const readNetwork=canRead("network");
  const readSupport=canRead("support","tickets");
  const readPop=canRead("pop");
  const readInventory=canRead("inventory");
  const readPayroll=canRead("hrm","payroll");
  // Scope the serialized loader payload by the staff member's read permissions.
  // A hidden card must never be the only protection for sensitive dashboard data.
  const scopedStats={...(stats as Record<string,unknown>),customers:readCustomers?(stats as any).customers:0,activeCustomers:readCustomers?(stats as any).activeCustomers:0,onlineDevices:readNetwork?(stats as any).onlineDevices:0};
  const scopedOperations=operations.map((value:any,index:number)=>{
    if([0,1,2].includes(index))return readPop?value:{total:0};
    if(index===3)return readInventory?value:{total:0};
    if(index===4)return readPayroll?value:{total:0};
    if([5,6,7,8,9].includes(index))return readBilling?value:{total:0};
    if([10,11,12,13].includes(index))return readSupport?value:[];
    return value;
  });
  return {
    stats:scopedStats,
    tickets:readSupport?tickets:[],
    unpaid:readBilling?unpaid:[],
    unpaidClientCount:readBilling?unpaidClientCount:0,
    monthly:readCustomers?monthly:[],
    finance:readBilling?finance||{collected:0,due:0,billed:0}:{collected:0,due:0,billed:0},
    billingCounts:readBilling?billingCounts||{billingClients:0,paidClients:0,partialClients:0}:{billingClients:0,paidClients:0,partialClients:0},
    statuses:readCustomers?statuses:[],
    network:readNetwork?network||{}:{},
    operations:scopedOperations,
    cardPermissions:permissions
  };
}

const money=(v:unknown)=>"৳ "+Number(v||0).toLocaleString("en-BD",{maximumFractionDigits:2});
const dashboardBn: Record<string,string> = {
"Dashboard":"ড্যাশবোর্ড","Company Overview":"কোম্পানির সারসংক্ষেপ","Indicators":"সূচক","Active":"সক্রিয়","Inactive":"নিষ্ক্রিয়","Left":"সেবা ত্যাগকারী","Support & Operations Summary":"সাপোর্ট ও অপারেশন সারসংক্ষেপ","Network Operations Center":"নেটওয়ার্ক অপারেশনস সেন্টার","DEVICE SETUP READY":"ডিভাইস সেটআপ প্রস্তুত",
"OLT Monitoring":"OLT মনিটরিং","Core Router":"কোর রাউটার","Link Monitoring":"লিংক মনিটরিং","REGISTERED":"নিবন্ধিত","TRACKED":"ট্র্যাক করা",
"Not configured":"কনফিগার করা হয়নি","Add OLT from Network configuration":"নেটওয়ার্ক কনফিগারেশন থেকে OLT যোগ করুন",
"Add MikroTik from Network configuration":"নেটওয়ার্ক কনফিগারেশন থেকে MikroTik যোগ করুন",
"Network link status from configured records":"কনফিগার করা রেকর্ড অনুযায়ী নেটওয়ার্ক লিংকের অবস্থা",
"Last saved ERP status · Add live polling for health":"ERP-তে সংরক্ষিত সর্বশেষ অবস্থা · লাইভ স্বাস্থ্য পর্যবেক্ষণ চালু করুন",
"Last saved ERP status · Live telemetry when connected":"ERP-তে সংরক্ষিত সর্বশেষ অবস্থা · সংযোগ হলে লাইভ টেলিমেট্রি",
"Only configured ISP devices and received router telemetry are shown here. No public website response checks are presented as ISP network ping. Live OLT/ONU monitoring requires supported device polling.":"এখানে শুধু কনফিগার করা ISP ডিভাইস ও রাউটার থেকে পাওয়া টেলিমেট্রি দেখানো হয়। পাবলিক ওয়েবসাইটের রেসপন্স টাইমকে ISP নেটওয়ার্ক পিং হিসেবে দেখানো হয় না। লাইভ OLT/ONU মনিটরিংয়ের জন্য সমর্থিত ডিভাইস পোলিং দরকার।",
"Total Client":"মোট ক্লায়েন্ট","Running Clients":"সক্রিয় ক্লায়েন্ট","Inactive Clients":"নিষ্ক্রিয় ক্লায়েন্ট","Waiver Clients":"ওয়েভার ক্লায়েন্ট",
"New Client":"নতুন ক্লায়েন্ট","Renewed Clients":"নবায়ন করা ক্লায়েন্ট","Deactivated Clients":"বন্ধ করা ক্লায়েন্ট","Left Clients":"সেবা ত্যাগকারী ক্লায়েন্ট",
"Billing Clients":"বিলিং ক্লায়েন্ট","Paid Clients":"পেমেন্ট সম্পন্ন ক্লায়েন্ট","Partially Paid":"আংশিক পেমেন্ট","Unpaid Clients":"বকেয়া ক্লায়েন্ট",
"Online Devices":"অনলাইন ডিভাইস","Blocked Clients":"ব্লক করা ক্লায়েন্ট","Bill Date Expire":"বিলের মেয়াদ শেষ",
"Unpaid Extension":"বকেয়া এক্সটেনশন","Total POP":"মোট POP","Total POP Clients":"মোট POP ক্লায়েন্ট",
"Enabled POP Clients":"সক্রিয় POP ক্লায়েন্ট","Disabled POP Clients":"নিষ্ক্রিয় POP ক্লায়েন্ট",
"All registered clients":"সকল নিবন্ধিত ক্লায়েন্ট","Active subscriptions":"সক্রিয় সাবস্ক্রিপশন","Clients marked inactive":"নিষ্ক্রিয় হিসেবে চিহ্নিত ক্লায়েন্ট",
"Waiver status clients":"ওয়েভার স্ট্যাটাসের ক্লায়েন্ট","Recently registered this month":"এই মাসে নতুন নিবন্ধিত","Clients who paid this month":"এই মাসে বিল পরিশোধ করেছেন",
"Deactivated status clients":"বন্ধ স্ট্যাটাসের ক্লায়েন্ট","Clients marked as left":"সেবা ত্যাগ করেছেন","Clients with invoices":"ইনভয়েস আছে এমন ক্লায়েন্ট",
"Clients with paid invoices":"পরিশোধিত ইনভয়েসের ক্লায়েন্ট","Clients with partial payment":"আংশিক পরিশোধিত ক্লায়েন্ট",
"Clients with an outstanding balance":"বকেয়া আছে এমন ক্লায়েন্ট","Online registered network devices":"নিবন্ধিত অনলাইন নেটওয়ার্ক ডিভাইস",
"Clients marked as blocked":"ব্লক হিসেবে চিহ্নিত ক্লায়েন্ট","Active clients past expiry date":"মেয়াদ পার হওয়া সক্রিয় ক্লায়েন্ট",
"Extension metrics unavailable":"এক্সটেনশনের তথ্য নেই","Registered POP locations":"নিবন্ধিত POP লোকেশন",
"Customer records linked to PON ports":"PON পোর্টের সঙ্গে যুক্ত ক্লায়েন্ট রেকর্ড","Enablement metrics unavailable":"সক্রিয়করণের তথ্য নেই",
"Zone Wise Problem Occurrence":"জোন অনুযায়ী সমস্যার সংখ্যা","Sub-Zone Wise Problem Occurrence":"সাব-জোন অনুযায়ী সমস্যার সংখ্যা",
"Pending Tickets":"অপেক্ষমাণ টিকিট","Processing Tickets":"প্রক্রিয়াধীন টিকিট","Pending Task":"অপেক্ষমাণ কাজ","Processing Task":"প্রক্রিয়াধীন কাজ",
"Support requests waiting":"অপেক্ষমাণ সাপোর্ট অনুরোধ","Support requests in progress":"চলমান সাপোর্ট অনুরোধ",
"Task data not available":"কাজের তথ্য পাওয়া যায়নি","Monthly Problem Occurrence":"মাসিক সমস্যার সংখ্যা",
"Most Problem Solver (Quantity)":"সর্বাধিক সমস্যা সমাধানকারী (সংখ্যা)","Monthly New Client":"মাসিক নতুন ক্লায়েন্ট",
"Company Performance (Active Client)":"কোম্পানির কার্যক্রম (সক্রিয় ক্লায়েন্ট)","Top 20 Unpaid Client":"শীর্ষ ২০ বকেয়া ক্লায়েন্ট",
"User Name":"ব্যবহারকারীর নাম","Mobile":"মোবাইল","Bill Amount":"বিলের পরিমাণ","Due Amount":"বকেয়া",
"No data":"কোনো তথ্য নেই","No monthly customer data.":"মাসিক ক্লায়েন্টের তথ্য নেই।","No unpaid invoice records.":"বকেয়া ইনভয়েসের তথ্য নেই।",
"Monthly Account Summary":"মাসিক হিসাবের সারসংক্ষেপ","Monthly Bill":"মাসিক বিল","Collected Bill":"আদায়কৃত বিল","Discount":"ছাড়",
"Total Due":"মোট বকেয়া","Service Sales Invoice":"সেবা বিক্রির ইনভয়েস","Product Sales Invoice":"পণ্য বিক্রির ইনভয়েস",
"Income":"আয়","Expense":"ব্যয়","Credited Amount":"জমাকৃত অর্থ","POP Fund":"POP ফান্ড","POP Bill":"POP বিল","Receivable Amount":"প্রাপ্য অর্থ",
"Bandwidth Provider Bill":"ব্যান্ডউইথ প্রোভাইডার বিল","Bandwidth Provider Due":"ব্যান্ডউইথ প্রোভাইডারের বকেয়া","Bandwidth POP Bill":"ব্যান্ডউইথ POP বিল","Paid Salary":"পরিশোধিত বেতন","SMS Balance":"SMS ব্যালেন্স","Purchase Payable Due":"ক্রয় বাবদ বকেয়া","Purchase Paid Amount":"ক্রয়ের পরিশোধিত অর্থ","Cash On Hand":"হাতে নগদ","Active clients monthly billing":"সক্রিয় ক্লায়েন্টদের মাসিক বিল","Payments received this month":"এই মাসে প্রাপ্ত পেমেন্ট","Discount records":"ডিসকাউন্টের রেকর্ড","Outstanding invoices":"অনাদায়ী ইনভয়েস","Service sales":"সেবা বিক্রি","Product sales":"পণ্য বিক্রি","Income records":"আয়ের রেকর্ড","Expense records":"ব্যয়ের রেকর্ড","POP credit records":"POP জমার রেকর্ড","POP funds":"POP তহবিল","POP billing":"POP বিলিং","POP receivables":"POP প্রাপ্য","Provider billing":"প্রোভাইডার বিলিং","Provider due":"প্রোভাইডারের বকেয়া","POP bandwidth billing":"POP ব্যান্ডউইথ বিলিং","Payroll":"পেরোল","SMS service":"SMS সেবা","Purchase payables":"ক্রয় বাবদ বকেয়া","Purchase payments":"ক্রয়ের পেমেন্ট","Daily account":"দৈনিক হিসাব","Open":"খুলুন","UP":"চালু","DOWN":"বন্ধ"
};
export default function DashboardPage() {
  const [lang, setLang] = useState<"bn"|"en">("bn");
  useEffect(() => { const sync=()=>{const saved=window.localStorage.getItem("jupiter-ui-language"); if(saved==="bn"||saved==="en") setLang(saved);}; sync(); window.addEventListener("jupiter-language-change",sync); return ()=>window.removeEventListener("jupiter-language-change",sync); }, []);
  const tr=(value:string)=>lang==="bn"?(dashboardBn[value]||translateText(value,lang)):translateText(value,lang);
  const {stats,tickets,unpaid,unpaidClientCount,monthly,finance,billingCounts,statuses,network,operations,internetChecks,cardPermissions}=useLoaderData<typeof loader>();
  const customerStatusCount=(status:string)=>Number(statuses.find((item:any)=>String(item.status||"").toLowerCase()===status)?.total||0);
  const cards=[
    ["Total Client",stats.customers,"All registered clients","blue","♙","/customers"],
    ["Running Clients",stats.activeCustomers,"Active subscriptions","teal","✓","/customers?status=active"],
    ["Inactive Clients",customerStatusCount("inactive"),"Clients marked inactive","purple","⊗","/customers?status=inactive"],
    ["Waiver Clients",customerStatusCount("waiver"),"Waiver status clients","dark","⊘","/customers"],
    ["New Client",Number(monthly.find((m:any)=>String(m.month)===new Date().toISOString().slice(0,7))?.total||0),"Recently registered this month","blue","+","/customers/new"],
    ["Renewed Clients",Number(operations[6]?.total||0),"Clients who paid this month","teal","↻","/billing/collections"],
    ["Deactivated Clients",customerStatusCount("deactivated"),"Deactivated status clients","purple","◉","/customers?status=inactive"],
    ["Left Clients",customerStatusCount("left"),"Clients marked as left","dark","↩","/customers?status=left"],
    ["Billing Clients",Number(billingCounts.billingClients||0),"Clients with invoices","blue","▤","/billing/list"],
    ["Paid Clients",Number(billingCounts.paidClients||0),"Clients with paid invoices","teal","✓","/billing/list?payment_status=paid"],
    ["Partially Paid",Number(billingCounts.partialClients||0),"Clients with partial payment","purple","◒","/billing/list?payment_status=partial"],
    ["Unpaid Clients",unpaidClientCount,"Clients with an outstanding balance","dark","৳","/billing/list?payment_status=due"],
    ["Online Devices",Number(stats.onlineDevices||0),"Online registered network devices","blue","▥","/network"],
    ["Blocked Clients",customerStatusCount("blocked"),"Clients marked as blocked","teal","⊘","/customers?status=blocked"],
    ["Bill Date Expire",Number(operations[7]?.total||0),"Active clients past expiry date","purple","◷","/billing/list"],
    ["Unpaid Extension","—","Extension metrics unavailable","dark","◷","/billing/list?payment_status=due"],
    ["Total POP",Number(network.pops||0),"Registered POP locations","blue","⌖","/pop/list"],
    ["Total POP Clients",Number(operations[1]?.total||0),"Customer records linked to PON ports","teal","♧","/pop/list"],
    ["Enabled POP Clients","—","Enablement metrics unavailable","purple","✓","/pop/list"],
    ["Disabled POP Clients","—","Enablement metrics unavailable","dark","×","/pop/list"]
  ];
  const allowedCards=new Set(cardPermissions as string[]);
  const isSuperUser=allowedCards.has("*");
  // A dashboard widget is visible only when the staff role has a read-level
  // permission for the underlying module. Write-only permissions do not expose data.
  const canViewModule=(...modules:string[])=>isSuperUser||((cardPermissions as string[]).some(key=>modules.some(module=>key===module+".view"||key===module+".read"||key===module+".list"||key.startsWith(module+".")&&/\.(view|read|list|dashboard)$/.test(key))));
  const dashboardKey=(label:unknown)=>"dashboard.cards."+String(label).toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"")+".view";
  const cardModule:Record<string,string[]>={ "Total Client":["customers"],"Running Clients":["customers"],"Inactive Clients":["customers"],"Waiver Clients":["customers"],"New Client":["customers"],"Renewed Clients":["billing"],"Deactivated Clients":["customers"],"Left Clients":["customers"],"Billing Clients":["billing"],"Paid Clients":["billing"],"Partially Paid":["billing"],"Unpaid Clients":["billing"],"Online Devices":["network"],"Blocked Clients":["customers"],"Bill Date Expire":["billing"],"Unpaid Extension":["billing"],"Total POP":["pop"],"Total POP Clients":["pop"],"Enabled POP Clients":["pop"],"Disabled POP Clients":["pop"]};
  const visibleCards=isSuperUser?cards:cards.filter(([label])=>allowedCards.has(dashboardKey(label))&&canViewModule(...(cardModule[String(label)]||[])));
  const showNetwork=canViewModule("network");
  const showSupport=canViewModule("support","tickets");
  const showCustomers=canViewModule("customers");
  const showBilling=canViewModule("billing","payments");
  const financeCards=[
    ["Monthly Bill",money(operations[8]?.total),"Active clients monthly billing","/billing/list","billing"],
    ["Collected Bill",money(operations[9]?.total),"Payments received this month","/billing/collections","billing"],
    ["Discount","—","Discount records","/billing/list","billing"],
    ["Total Due",money(finance.due),"Outstanding invoices","/billing/list?payment_status=due","billing"],
    ["Service Sales Invoice","—","Service sales","/modules/sales-service","sales"],
    ["Product Sales Invoice","—","Product sales","/modules/sales-service","sales"],
    ["Income","—","Income records","/modules/income","income"],
    ["Expense","—","Expense records","/modules/expense","expense"],
    ["Credited Amount","—","POP credit records","/pop/funding","pop"],
    ["POP Fund","—","POP funds","/pop/funding","pop"],
    ["POP Bill","—","POP billing","/pop/payments","pop"],
    ["Receivable Amount","—","POP receivables","/pop/settlement","pop"],
    ["Bandwidth Provider Bill","—","Provider billing","/modules/bandwidth-buy","bandwidth"],
    ["Bandwidth Provider Due","—","Provider due","/modules/bandwidth-buy","bandwidth"],
    ["Bandwidth POP Bill","—","POP bandwidth billing","/modules/bandwidth-sale","bandwidth"],
    ["Paid Salary","—","Payroll","/modules/hr-payroll","hrm"],
    ["SMS Balance","—","SMS service","/modules/sms","sms"],
    ["Purchase Payable Due","—","Purchase payables","/modules/purchase","purchase"],
    ["Purchase Paid Amount","—","Purchase payments","/modules/purchase","purchase"],
    ["Cash On Hand","—","Daily account","/modules/daily-account","daily_account"]
  ] as const;
  const visibleFinanceCards=financeCards.filter(([, , , , module])=>canViewModule(module));
  const maxMonth=Math.max(1,...monthly.map((m:any)=>Number(m.total)));
  const fmtMonth=(m:string)=>{const [y,mo]=m.split("-");return new Date(Number(y),Number(mo)-1,1).toLocaleString(lang==="bn"?"bn-BD":"en",{month:"short"});};
  // Dashboard-only sample fallbacks; no sample data is ever written to the database.
  // Real records take precedence independently for each panel as soon as they exist.
  const demoNetwork = Number(network.total || 0) === 0;
  const demoMonthly = monthly.length === 0;
  const demoFinance = Number(finance.billed || 0) === 0 && Number(finance.collected || 0) === 0 && Number(finance.due || 0) === 0;
  const demoAlerts = demoNetwork;
  const demoActivities = (tickets as any[]).length === 0;
  const hasDemoPreview = demoNetwork || demoMonthly || demoFinance || demoAlerts || demoActivities;
  const demoNetworkStats = demoNetwork ? {olts:8,routers:10,total:25,online:23,offline:2,onlineOlts:7,offlineOlts:1,onlineRouters:9,offlineRouters:1} : network;
  const demoMonths = demoMonthly ? [{month:"2026-08",total:280},{month:"2026-09",total:320},{month:"2026-10",total:275},{month:"2026-11",total:310}] : monthly;
  const demoAlertRows = [
    {time:"04:15 PM",device:"OLT-01 (ZTE)",event:"Link Down",status:"Offline"},
    {time:"02:48 PM",device:"MikroTik-03",event:"Ping Loss",status:"Offline"},
    {time:"12:20 PM",device:"OLT-03 (Huawei)",event:"Port Down",status:"Offline"},
    {time:"11:05 AM",device:"Router-07",event:"High Latency",status:"Warning"}
  ];
  const demoActivityRows = [
    {subject:"নতুন গ্রাহক যোগ করা হয়েছে",customer_name:"C-20456 · Rahim Uddin",status:"আজ 04:10 PM"},
    {subject:"বিল পরিশোধ হয়েছে",customer_name:"Rahim (C-19876) · ৳1,200",status:"আজ 03:52 PM"},
    {subject:"গ্রাহক তথ্য আপডেট",customer_name:"Karim (C-17654)",status:"আজ 02:30 PM"},
    {subject:"প্যাকেজ পরিবর্তন",customer_name:"C-16543 → 20 Mbps (PPPoE)",status:"আজ 11:18 AM"}
  ];
  const primaryCards:any[] = [
    ...visibleCards.filter(([label]:any)=>["Total Client","Running Clients","Inactive Clients"].includes(String(label))),
    ...(showBilling && (isSuperUser || allowedCards.has(dashboardKey("Overdue Clients")))
      ? [["Overdue Clients", unpaidClientCount, "Clients with an outstanding balance", "purple", "৳", "/billing/list?payment_status=due"]]
      : [])
  ];
  const demoFinanceValues:Record<string,string>={"Monthly Bill":"৳ 48,50,000","Collected Bill":"৳ 24,75,000","Discount":"৳ 1,20,000","Total Due":"৳ 24,75,000","Service Sales Invoice":"৳ 3,50,000","Product Sales Invoice":"৳ 1,75,000","Income":"৳ 28,00,000","Expense":"৳ 8,25,000"};
  const financePreview = visibleFinanceCards.map(([label,value,note,to,module]:any)=>[label,demoFinance && (value==="—" || value==="৳ 0") ? (demoFinanceValues[label]||value) : value,note,to,module]);
  const offlineCount = Number(demoNetworkStats.offline || 0);
  const onlineCount = Number(demoNetworkStats.online || 0);
  const recentTickets = (tickets as any[]).slice(0, 4);
  const activityRows:any[] = recentTickets.length ? recentTickets : demoActivityRows;
  return <div className="jbd-dashboard">
    <style>{`
      .jbd-dashboard{--navy:#062c63;--blue:#0877d5;--ink:#122b4c;--muted:#62748b;--line:#d8e2ee;background:linear-gradient(180deg,#f4f8fd,#eaf2fb);color:var(--ink);padding:10px 8px 24px;font-family:inherit}
      .jbd-hero{position:relative;isolation:isolate;overflow:hidden;display:flex;align-items:center;min-height:112px;margin:0 0 12px;padding:18px 22px;border-radius:16px;color:white;background:linear-gradient(110deg,#062c63 0%,#064d9c 58%,#0783cf 100%);box-shadow:0 7px 18px #0b37651c}
      .jbd-hero:before{content:"";position:absolute;z-index:-1;right:0;top:0;width:58%;height:100%;opacity:.42;background:radial-gradient(circle at 70% 60%,#14b8ff 0 2px,transparent 3px),repeating-radial-gradient(ellipse at 70% 110%,transparent 0 24px,#56c7ff55 25px 26px,transparent 27px 48px)}
      .jbd-hero:after{content:"";position:absolute;z-index:-1;right:5%;bottom:-75px;width:220px;height:180px;border:1px solid #63caff66;border-radius:50%;box-shadow:0 0 0 20px #ffffff08,0 0 0 45px #ffffff08}
      .jbd-hero-brand{display:flex;align-items:center;gap:14px}.jbd-demo-badge{margin-left:auto;align-self:flex-start;background:#fff2c9;color:#805400;border:1px solid #f3d98c;border-radius:20px;padding:6px 10px;font-size:10px;font-weight:900;white-space:nowrap}.jbd-demo-note{padding:7px 9px;margin-top:6px;background:#fff8e5;border:1px dashed #e5c36d;border-radius:8px;color:#805b12;font-size:10px;line-height:1.4}.jbd-logo{width:56px;height:56px;object-fit:contain;background:#fff;border-radius:12px;padding:4px}.jbd-hero h1{font-size:clamp(23px,3vw,32px);font-weight:900;line-height:1.1;margin:0;color:#fff}.jbd-hero p{font-size:13px;margin:5px 0 0;color:#dbeeff}
      .jbd-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px}
      .jbd-kpi{display:flex;align-items:center;gap:12px;min-width:0;min-height:102px;padding:13px;border:1px solid #dce5ef;border-radius:15px;background:linear-gradient(145deg,#fff,#f7faff);box-shadow:0 4px 12px #14365a12;text-decoration:none;color:inherit}
      .jbd-kpi-icon{width:48px;height:48px;flex:0 0 48px;display:grid;place-items:center;border-radius:14px;color:#fff;font-size:23px;font-weight:900;background:linear-gradient(145deg,#35a9f6,#0873d0)}
      .jbd-kpi:nth-child(2) .jbd-kpi-icon{background:linear-gradient(145deg,#28c78b,#07965f)}.jbd-kpi:nth-child(3) .jbd-kpi-icon{background:linear-gradient(145deg,#ff7777,#e53d49)}.jbd-kpi:nth-child(4) .jbd-kpi-icon{background:linear-gradient(145deg,#a45cf2,#7134c8)}
      .jbd-kpi>span:last-child{display:flex;flex:1;min-width:0;flex-direction:column;align-items:flex-start;gap:2px}.jbd-kpi-label{display:block;width:100%;font-size:12px;font-weight:800;color:#53677f;line-height:1.35;white-space:normal}.jbd-kpi-value{display:block;width:100%;font-size:clamp(20px,2.4vw,27px);font-weight:950;line-height:1.2;margin-top:4px;color:#0c2445;white-space:nowrap}.jbd-kpi-note{display:block;width:100%;font-size:10px;color:#73859a;margin-top:2px;line-height:1.35}
      .jbd-row{display:grid;grid-template-columns:1.15fr .85fr;gap:12px;margin-bottom:12px}
      .jbd-panel{min-width:0;background:linear-gradient(145deg,#fff,#fbfdff);border:1px solid #dce5ef;border-radius:16px;padding:14px;box-shadow:0 4px 14px #14365a10}
      .jbd-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}.jbd-panel h2{font-size:17px;font-weight:900;margin:0;color:#102d54}.jbd-pill{font-size:11px;font-weight:800;color:#164f91;background:#eaf3ff;border:1px solid #d5e6fa;border-radius:20px;padding:5px 10px}
      .jbd-network-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}
      .jbd-network-item{border:1px solid #dce5ef;border-radius:12px;padding:12px;background:linear-gradient(145deg,#fff,#f3f8fe);min-width:0}
      .jbd-network-item{display:block;text-decoration:none;color:inherit}.jbd-network-title{font-size:12px;font-weight:800;color:#4b6078}.jbd-network-count{font-size:24px;font-weight:950;margin:4px 0;color:#0c2d55}.jbd-network-meta{font-size:11px;color:#16864d;font-weight:700}.jbd-network-meta.offline{color:#d63c45}
      .jbd-bars{height:150px;display:flex;align-items:end;gap:12px;padding:8px 4px 0;border-bottom:1px solid #cbd8e7}.jbd-bar-col{flex:1;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:end;gap:5px;min-width:0}.jbd-bar{width:min(58px,75%);border-radius:8px 8px 0 0;background:linear-gradient(180deg,#42b4fa,#0877d5);min-height:2px}.jbd-bar-value{font-size:12px;font-weight:800}.jbd-bar-label{font-size:11px;color:#5f7289}
      .jbd-finance-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
      .jbd-finance{display:flex;align-items:center;gap:11px;min-height:82px;min-width:0;padding:12px;border:1px solid #d9e3ed;border-radius:13px;background:linear-gradient(145deg,#fff,#f6faff);text-decoration:none;color:inherit}
      .jbd-fin-icon{width:43px;height:43px;flex:0 0 43px;display:grid;place-items:center;border-radius:13px;background:#e9f3ff;color:#0877d5;font-size:20px;font-weight:900}
      .jbd-finance:nth-child(2) .jbd-fin-icon{background:#e2f8ee;color:#139a62}.jbd-finance:nth-child(3) .jbd-fin-icon{background:#fff0ef;color:#e44b52}.jbd-finance:nth-child(4) .jbd-fin-icon{background:#f2eaff;color:#8748cf}.jbd-finance:nth-child(5) .jbd-fin-icon{background:#fff3df;color:#df8b10}.jbd-finance:nth-child(6) .jbd-fin-icon{background:#e5f2ff;color:#0877d5}.jbd-finance:nth-child(7) .jbd-fin-icon{background:#e0f8f7;color:#0d9b9b}.jbd-finance:nth-child(8) .jbd-fin-icon{background:#edf2f8;color:#5c7189}
      .jbd-finance>span:last-child{display:flex;flex:1;min-width:0;flex-direction:column;align-items:flex-start;gap:2px}.jbd-fin-label{display:block;width:100%;font-size:12px;font-weight:800;color:#53677f;line-height:1.35;white-space:normal}.jbd-fin-value{display:block;width:100%;font-size:19px;font-weight:950;color:#102b4e;margin-top:2px}.jbd-fin-note{display:block;width:100%;font-size:10px;color:#78899b;line-height:1.35}
      .jbd-lower{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}.jbd-table{width:100%;border-collapse:collapse;font-size:11px}.jbd-table th{background:#eaf2fc;color:#18385f;text-align:left;padding:9px 7px}.jbd-table td{border-bottom:1px solid #e6edf5;padding:9px 7px;color:#4d627b}.jbd-status{display:inline-block;padding:4px 8px;border-radius:20px;background:#ffebed;color:#c93442;font-weight:800}.jbd-empty{padding:20px 8px;text-align:center;color:#8999a9;font-size:12px}.jbd-activity{display:flex;align-items:center;gap:10px;padding:10px 2px;border-bottom:1px solid #e7edf5}.jbd-activity-icon{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:#e8f3ff;color:#0877d5;font-size:17px}.jbd-activity-main{flex:1;min-width:0}.jbd-activity-title{font-size:12px;font-weight:800;color:#203b5c}.jbd-activity-sub{font-size:10px;color:#8291a3;margin-top:3px}

      .jbd-dashboard{max-width:1560px;margin:0 auto;padding:18px 18px 34px}
      .jbd-hero{min-height:124px;padding:22px 26px;margin-bottom:16px}
      .jbd-kpis{gap:13px;margin-bottom:16px}
      .jbd-kpi{min-height:112px;padding:15px;transition:transform .18s ease,box-shadow .18s ease}
      .jbd-kpi:hover,.jbd-finance:hover{transform:translateY(-2px);box-shadow:0 9px 22px #14365a1c}
      .jbd-panel{padding:18px;margin-bottom:15px}
      .jbd-panel-head{margin-bottom:15px}
      .jbd-row{gap:15px;margin-bottom:15px}
      .jbd-insights{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:15px;margin:0 0 15px}
      .jbd-metric-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
      .jbd-metric{display:flex;align-items:center;gap:10px;min-width:0;min-height:72px;padding:11px;border:1px solid #dce5ef;border-radius:12px;background:#fff;color:inherit;text-decoration:none}
      .jbd-metric-icon{width:36px;height:36px;flex:0 0 36px;border-radius:10px;display:grid;place-items:center;background:#eaf3ff;color:#0877d5;font-size:17px;font-weight:900}
      .jbd-metric:nth-child(4n+2) .jbd-metric-icon{background:#e2f8ee;color:#139a62}
      .jbd-metric:nth-child(4n+3) .jbd-metric-icon{background:#fff0ef;color:#e44b52}
      .jbd-metric:nth-child(4n+4) .jbd-metric-icon{background:#f2eaff;color:#8748cf}
      .jbd-metric-label{font-size:11px;color:#64748b;font-weight:800;line-height:1.35}
      .jbd-metric-value{font-size:20px;font-weight:900;color:#102b4e;margin-top:2px}
      .jbd-status-bars{display:grid;gap:12px}
      .jbd-status-row{display:grid;grid-template-columns:105px minmax(0,1fr) 42px;gap:10px;align-items:center;font-size:12px;color:#52677e}
      .jbd-status-track{height:12px;background:#edf2f7;border-radius:20px;overflow:hidden}
      .jbd-status-fill{height:100%;border-radius:20px;background:linear-gradient(90deg,#29bd86,#0c9661)}
      .jbd-status-row:nth-child(2) .jbd-status-fill{background:linear-gradient(90deg,#f6bd4b,#e18b16)}
      .jbd-status-row:nth-child(3) .jbd-status-fill{background:linear-gradient(90deg,#ef8585,#dc4654)}
      .jbd-table-wrap{max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
      .jbd-table{min-width:520px}
      .jbd-table td a{color:#145da4;font-weight:800}
      .jbd-finance-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:11px}
      .jbd-lower{gap:15px}
      .jbd-ops-list{display:grid;gap:9px}
      .jbd-ops-item{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;background:#f7faff;border:1px solid #e3ebf4;border-radius:9px;font-size:12px}
      .jbd-ops-item strong{color:#153a63;font-size:14px}
      @media(max-width:1100px){.jbd-metric-grid{grid-template-columns:repeat(3,minmax(0,1fr))}.jbd-finance-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
      @media(max-width:760px){.jbd-dashboard{padding:12px 10px 28px}.jbd-insights{grid-template-columns:1fr}.jbd-metric-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-finance-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-row{grid-template-columns:1fr}.jbd-panel{padding:15px}.jbd-kpi{min-height:98px}}
      @media(max-width:420px){.jbd-dashboard{padding:9px 8px 24px}.jbd-hero{padding:15px;min-height:88px}.jbd-demo-badge{font-size:8px;padding:4px 6px}.jbd-logo{width:42px;height:42px}.jbd-hero h1{font-size:21px}.jbd-hero p{font-size:10px}.jbd-kpi{min-height:86px;padding:9px;gap:8px}.jbd-kpi-icon{width:34px;height:34px;flex-basis:34px;font-size:17px}.jbd-kpi-label{font-size:10px}.jbd-kpi-value{font-size:18px}.jbd-kpi-note{font-size:9px}.jbd-metric{padding:8px;gap:7px}.jbd-metric-icon{width:30px;height:30px;flex-basis:30px;font-size:14px}.jbd-metric-label{font-size:9px}.jbd-metric-value{font-size:17px}.jbd-finance{min-height:76px;padding:9px;gap:8px}.jbd-fin-icon{width:32px;height:32px;flex-basis:32px;font-size:15px}.jbd-fin-label{font-size:10px}.jbd-fin-value{font-size:15px}.jbd-fin-note{font-size:9px}.jbd-status-row{grid-template-columns:80px minmax(0,1fr) 30px;font-size:10px}}

      @media(max-width:850px){.jbd-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-finance-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-row{grid-template-columns:1fr 1fr}}
      @media(max-width:560px){.jbd-demo-badge{font-size:8px;padding:4px 7px}.jbd-dashboard{padding:7px 6px 20px}.jbd-hero{min-height:88px;padding:14px;border-radius:13px}.jbd-logo{width:43px;height:43px}.jbd-hero p{font-size:11px}.jbd-kpis{gap:8px}.jbd-kpi{min-height:88px;padding:9px;gap:8px;border-radius:12px}.jbd-kpi-icon{width:37px;height:37px;flex-basis:37px;font-size:18px;border-radius:11px}.jbd-kpi-label{font-size:10px}.jbd-kpi-value{font-size:19px}.jbd-kpi-note{font-size:9px}.jbd-row{grid-template-columns:1fr;gap:10px}.jbd-panel{padding:12px;border-radius:13px}.jbd-panel h2{font-size:15px}.jbd-network-item{padding:9px}.jbd-network-count{font-size:21px}.jbd-finance-grid{gap:8px}.jbd-finance{padding:9px;gap:8px}.jbd-fin-icon{width:34px;height:34px;flex-basis:34px;font-size:16px}.jbd-fin-label{font-size:10px}.jbd-fin-value{font-size:16px}.jbd-fin-note{font-size:9px}.jbd-lower{grid-template-columns:1fr;gap:10px}}
      /* Final responsive overrides: placed last to win over legacy breakpoints. */
      @media(max-width:850px){.jbd-insights{grid-template-columns:1fr}.jbd-metric-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-finance-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-row{grid-template-columns:1fr}}
      @media(max-width:560px){.jbd-dashboard{padding:9px 8px 24px}.jbd-hero{min-height:88px;padding:14px}.jbd-hero-brand{gap:9px}.jbd-logo{width:42px;height:42px}.jbd-hero h1{font-size:21px}.jbd-hero p{font-size:10px}.jbd-kpis{gap:8px}.jbd-kpi{min-height:86px;padding:9px;gap:8px}.jbd-kpi-icon{width:34px;height:34px;flex-basis:34px;font-size:17px}.jbd-kpi-label{font-size:10px}.jbd-kpi-value{font-size:18px}.jbd-kpi-note{font-size:9px}.jbd-panel{padding:12px}.jbd-panel h2{font-size:14px}.jbd-network-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.jbd-network-item{padding:8px}.jbd-network-title{font-size:10px}.jbd-network-count{font-size:19px}.jbd-network-meta{font-size:9px}.jbd-metric{min-height:64px;padding:8px;gap:7px}.jbd-metric-icon{width:30px;height:30px;flex-basis:30px;font-size:14px}.jbd-metric-label{font-size:9px}.jbd-metric-value{font-size:17px}.jbd-finance{min-height:74px;padding:8px;gap:7px}.jbd-fin-icon{width:30px;height:30px;flex-basis:30px;font-size:14px}.jbd-fin-label{font-size:9px}.jbd-fin-value{font-size:15px}.jbd-fin-note{font-size:8px}.jbd-bars{height:140px;gap:7px}.jbd-lower{grid-template-columns:1fr}.jbd-lower>.jbd-panel{min-height:0}.jbd-status-row{grid-template-columns:72px minmax(0,1fr) 28px;font-size:10px}}
      @media(max-width:360px){.jbd-kpi{padding:7px;gap:6px}.jbd-kpi-icon{width:29px;height:29px;flex-basis:29px}.jbd-kpi-value{font-size:16px}.jbd-network-grid{grid-template-columns:1fr}.jbd-demo-badge{font-size:7px;padding:3px 5px}}
    `}</style>
    <header className="jbd-hero">
      <div className="jbd-hero-brand"><img className="jbd-logo" src="/jupiter-logo.png" alt="JupiterBD logo"/><div><h1>{tr("Dashboard")}</h1><p>JupiterBD ISP Management System</p></div></div>{hasDemoPreview&&<span className="jbd-demo-badge">DEMO DATA · SAMPLE ONLY</span>}
    </header>
    <section className="jbd-kpis">
      {primaryCards.map(([label,value,note,color,icon,to]:any)=><Link to={String(to)} className="jbd-kpi" key={String(label)}>
        <span className="jbd-kpi-icon">{icon}</span><span><span className="jbd-kpi-label">{tr(String(label))}</span><span className="jbd-kpi-value">{typeof value==="number"?value.toLocaleString("en-BD"):value}</span><span className="jbd-kpi-note">{tr(String(note))}</span></span>
      </Link>)}
    </section>
    {visibleCards.filter(([label]:any)=>!["Total Client","Running Clients","Inactive Clients"].includes(String(label))).length>0&&<section className="jbd-panel">
      <div className="jbd-panel-head"><h2>▦ {tr("Company Overview")}</h2><span className="jbd-pill">{visibleCards.length} {tr("Indicators")}</span></div>
      <div className="jbd-metric-grid">{visibleCards.filter(([label]:any)=>!["Total Client","Running Clients","Inactive Clients"].includes(String(label))).map(([label,value,note,color,icon,to]:any)=><Link className="jbd-metric" to={String(to)} key={String(label)}>
        <span className="jbd-metric-icon">{icon}</span><span style={{minWidth:0}}><span className="jbd-metric-label">{tr(String(label))}</span><div className="jbd-metric-value">{typeof value==="number"?value.toLocaleString("en-BD"):value}</div></span>
      </Link>)}</div>
    </section>}
    <div className="jbd-row">
      {showNetwork&&<section className="jbd-panel"><div className="jbd-panel-head"><h2>♧ {tr("Network Summary")}</h2><Link className="jbd-pill" to="/network">{tr("View details")} →</Link></div>
        <div className="jbd-network-grid">
          <Link to="/network" className="jbd-network-item"><div className="jbd-network-title">OLT</div><div className="jbd-network-count">{Number(demoNetworkStats.olts||0)}</div><div className="jbd-network-meta">● {Number(demoNetworkStats.onlineOlts||0)} {tr("Online")}</div><div className="jbd-network-meta offline">● {Number(demoNetworkStats.offlineOlts||0)} {tr("Offline")}</div></Link>
          <Link to="/network" className="jbd-network-item"><div className="jbd-network-title">{tr("Router (MikroTik)")}</div><div className="jbd-network-count">{Number(demoNetworkStats.routers||0)}</div><div className="jbd-network-meta">● {Number(demoNetworkStats.onlineRouters||0)} {tr("Online")}</div><div className="jbd-network-meta offline">● {Number(demoNetworkStats.offlineRouters||0)} {tr("Offline")}</div></Link>
          <Link to="/network" className="jbd-network-item"><div className="jbd-network-title">{tr("Network Devices")}</div><div className="jbd-network-count">{Number(demoNetworkStats.total||0)}</div><div className="jbd-network-meta">● {onlineCount} {tr("Online")}</div><div className="jbd-network-meta offline">● {offlineCount} {tr("Offline")}</div></Link>
        </div>
      </section>}
      {showCustomers&&<section className="jbd-panel"><div className="jbd-panel-head"><h2>👥 {tr("Monthly New Client")}</h2><span className="jbd-pill">{tr("Total")}: {demoMonths.reduce((n:number,m:any)=>n+Number(m.total||0),0)}</span></div>
        <div className="jbd-bars">{demoMonths.slice(-6).map((m:any)=><div className="jbd-bar-col" key={m.month}><span className="jbd-bar-value">{m.total}</span><div className="jbd-bar" style={{height:(Number(m.total)/Math.max(1,...demoMonths.map((x:any)=>Number(x.total)))*82)+"%"}}/><span className="jbd-bar-label">{fmtMonth(m.month)}</span></div>)}</div>
        {demoMonthly&&<div className="jbd-demo-note">Sample chart · live customer registrations will replace this automatically</div>}
      </section>}
    </div>
    <div className="jbd-insights">
      {showCustomers&&<section className="jbd-panel">
        <div className="jbd-panel-head"><h2>▥ {tr("Company Performance (Active Client)")}</h2><Link className="jbd-pill" to="/customers">{tr("View details")} →</Link></div>
        <div className="jbd-status-bars">
          {[
            ["Active",customerStatusCount("active")],
            ["Inactive",customerStatusCount("inactive")],
            ["Left",customerStatusCount("left")]
          ].map(([label,value]:any,i:number)=><div className="jbd-status-row" key={label}>
            <span>{tr(String(label))}</span><div className="jbd-status-track"><div className="jbd-status-fill" style={{width:(Number(value)/Math.max(1,Number(stats.customers||0))*100)+"%"}}/></div><strong>{Number(value).toLocaleString("en-BD")}</strong>
          </div>)}
        </div>
        {demoMonthly&&<div className="jbd-demo-note">Sample dashboard preview · actual customer records are shown when available</div>}
      </section>}
      {showBilling&&<section className="jbd-panel">
        <div className="jbd-panel-head"><h2>৳ {tr("Top 20 Unpaid Client")}</h2><Link className="jbd-pill" to="/billing/list?payment_status=due">{tr("View all")} →</Link></div>
        {unpaid.length?<div className="jbd-table-wrap"><table className="jbd-table"><thead><tr><th>{tr("User Name")}</th><th>{tr("Mobile")}</th><th>{tr("Bill Amount")}</th><th>{tr("Due Amount")}</th></tr></thead><tbody>
          {(unpaid as any[]).slice(0,20).map((row:any)=><tr key={row.id}><td><Link to={"/customers/"+row.id}>{row.name||("Customer #"+row.id)}</Link></td><td>{row.phone||"—"}</td><td>{money(row.bill)}</td><td><strong style={{color:"#d0444d"}}>{money(row.due)}</strong></td></tr>)}
        </tbody></table></div>:<div className="jbd-empty">{tr("No unpaid invoice records.")}</div>}
      </section>}
    </div>
    {showSupport&&<section className="jbd-panel">
      <div className="jbd-panel-head"><h2>◷ {tr("Support & Operations Summary")}</h2><Link className="jbd-pill" to="/support">{tr("View all")} →</Link></div>
      <div className="jbd-ops-list">
        <div className="jbd-ops-item"><span>{tr("Pending Tickets")}</span><strong>{(tickets as any[]).filter((t:any)=>["open","pending"].includes(String(t.status||"").toLowerCase())).length}</strong></div>
        <div className="jbd-ops-item"><span>{tr("Processing Tickets")}</span><strong>{(tickets as any[]).filter((t:any)=>["in_progress","processing"].includes(String(t.status||"").toLowerCase())).length}</strong></div>
        <div className="jbd-ops-item"><span>{tr("Support requests waiting")}</span><strong>{(operations[10] as any[]).reduce((n:number,x:any)=>n+Number(x.total||0),0)}</strong></div>
        <div className="jbd-ops-item"><span>{tr("Support requests in progress")}</span><strong>{(operations[11] as any[]).reduce((n:number,x:any)=>n+Number(x.total||0),0)}</strong></div>
      </div>
    </section>}
    {visibleFinanceCards.length>0&&<section className="jbd-panel">
      <div className="jbd-panel-head"><h2>▰ {tr("Monthly Account Summary")}</h2><span className="jbd-pill">{tr("This month")}</span></div>
      <div className="jbd-finance-grid">{financePreview.map(([label,value,note,to]:any,i:number)=><Link to={to} className="jbd-finance" key={label}><span className="jbd-fin-icon">{["▤","✓","◷","%","🛒","◇","↗","↘"][i%8]}</span><span><span className="jbd-fin-label">{tr(String(label))}</span><span className="jbd-fin-value">{value}</span><span className="jbd-fin-note">{tr(String(note))}</span></span></Link>)}</div>
    </section>}
    <div className="jbd-lower">
      {showNetwork&&<section className="jbd-panel"><div className="jbd-panel-head"><h2>⚠ {tr("Recent Link Down / Alerts")}</h2><Link className="jbd-pill" to="/network">{tr("View all")}</Link></div>
        {demoAlerts ? <>{demoAlertRows.map((a:any,i:number)=><div className="jbd-activity" key={i}><span className="jbd-activity-icon">{i===3?"!":"×"}</span><span className="jbd-activity-main"><span className="jbd-activity-title">{a.device}</span><span className="jbd-activity-sub">{a.time} · {a.event}</span></span><span className={i===3?"jbd-status warning":"jbd-status"}>{a.status}</span></div>)}<div className="jbd-demo-note">Demo alerts only · actual device events appear after live monitoring is connected</div></> : offlineCount>0?<><div className="jbd-activity"><span className="jbd-activity-icon">!</span><span className="jbd-activity-main"><span className="jbd-activity-title">{offlineCount} {tr("network devices currently offline")}</span><span className="jbd-activity-sub">{tr("Current saved device status; live polling timestamps are not available here.")}</span></span><span className="jbd-status">{tr("Offline")}</span></div></>:<div className="jbd-empty">{tr("No offline devices are currently recorded.")}</div>}
      </section>}
      {showSupport&&<section className="jbd-panel"><div className="jbd-panel-head"><h2>◷ {tr("Recent Activities")}</h2><Link className="jbd-pill" to="/support">{tr("View all")}</Link></div>
        {activityRows.map((ticket:any,i:number)=><div className="jbd-activity" key={ticket.id||i}><span className="jbd-activity-icon">{i===0?"＋":"◉"}</span><span className="jbd-activity-main"><span className="jbd-activity-title">{ticket.subject||ticket.title||tr("Support ticket")}</span><span className="jbd-activity-sub">{ticket.customer_name||ticket.customerName||""} · {tr(String(ticket.status||""))}</span></span></div>)}{demoActivities&&<div className="jbd-demo-note">Demo activity only · actual tickets and payment events will replace this automatically</div>}
      </section>}
    </div>
  </div>;
}
