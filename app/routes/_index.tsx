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
"Dashboard":"ড্যাশবোর্ড","Network Operations Center":"নেটওয়ার্ক অপারেশনস সেন্টার","DEVICE SETUP READY":"ডিভাইস সেটআপ প্রস্তুত",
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
  return <div className="full-dash">
    <style>{`
      .full-dash{--ink:#17324d;--muted:#687d92;--line:#dce5ef;--paper:#f3f6fa;color:var(--ink);padding:2px 0 24px;background:radial-gradient(ellipse at 85% 0%,#e7f0fa 0,transparent 34%),var(--paper);font-family:inherit}
      .fd-head{position:relative;isolation:isolate;display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 16px;padding:23px 22px 20px;border-radius:20px;overflow:hidden;background:linear-gradient(112deg,#102b46 0%,#174d78 62%,#1769a8 100%);color:#f6ffff;box-shadow:0 12px 28px #12394a24}
      .fd-head:after{content:"";position:absolute;z-index:-1;width:230px;height:230px;right:-50px;top:-125px;border:1px solid #ffffff20;border-radius:50%;box-shadow:0 0 0 24px #ffffff08,0 0 0 50px #ffffff06}
      .fd-head h1{font-size:clamp(23px,3vw,30px);margin:0;font-weight:850;letter-spacing:-.7px;color:#fff}.fd-head-brand{display:flex;align-items:center;gap:13px;min-width:0}.fd-head-logo{width:48px;height:48px;object-fit:contain;background:#fff;border-radius:12px;padding:4px;box-shadow:0 4px 12px #071b2a30;flex-shrink:0}.fd-muted{font-size:12px;color:#d5e5f3;margin-top:6px;letter-spacing:.25px}.fd-action{background:#ffffff18;color:#fff;padding:8px 12px;border:1px solid #ffffff2c;border-radius:10px;font-size:12px;font-weight:700}
      .fd-monitor{position:relative;margin:0 0 18px;padding:19px;border-radius:19px;background:#fff;color:var(--ink);border:1px solid #d9e6e5;box-shadow:0 8px 24px #173b4a0b;overflow:hidden}
      .fd-monitor:before{content:"";position:absolute;left:0;top:0;bottom:0;width:5px;background:linear-gradient(#1769c2,#f2a900)}
      .fd-monitor-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 14px}.fd-monitor-head h2{font-size:17px;margin:0;font-weight:850;letter-spacing:-.2px}.fd-monitor-head span{font-size:10px;color:#145da4;background:#eaf2fb;border:1px solid #d5e5f7;padding:5px 9px;border-radius:20px;font-weight:800;letter-spacing:.5px}
      .fd-monitor-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.fd-monitor-card{display:block;min-width:0;padding:14px;border:1px solid #dce5ef;border-radius:13px;background:linear-gradient(145deg,#fbfdff,#eff5fb);color:var(--ink);transition:transform .18s,border-color .18s}.fd-monitor-card:hover{transform:translateY(-2px);border-color:#8bb8e5}
      .fd-monitor-top{display:flex;align-items:center;justify-content:space-between;gap:6px}.fd-monitor-name{font-size:12px;font-weight:800;color:#365875}.fd-monitor-value{font-size:clamp(18px,2vw,23px);font-weight:850;margin-top:12px;line-height:1.1;letter-spacing:-.5px}.fd-monitor-meta{font-size:10px;color:#82949a;margin-top:7px;line-height:1.4}.fd-monitor-pill{font-size:9px;padding:4px 7px;border-radius:20px;background:#eaf2fb;color:#245d91;white-space:nowrap;font-weight:800}.fd-monitor-foot{font-size:10px;color:#819297;margin-top:13px;line-height:1.5}
      .fd-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px;margin:0 0 16px}
      .fd-card{color:var(--ink);border-radius:12px;min-height:96px;padding:10px 11px 23px;background:#fff;border:1px solid #e0e9e9;box-shadow:0 4px 12px #183d4b0a;position:relative;overflow:hidden;display:block;transition:transform .18s,box-shadow .18s,border-color .18s}
      .fd-card:before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:#078fa2}.fd-card:after{content:"";position:absolute;width:90px;height:90px;right:-42px;top:-44px;border-radius:50%;background:#eaf2fb;opacity:.95}.fd-card:hover{transform:translateY(-3px);box-shadow:0 12px 24px #183d4b16;border-color:#b9d9d4}
      .fd-card.blue:before{background:#1769c2}.fd-card.teal:before{background:#287fb9}.fd-card.purple:before{background:#4d78ad}.fd-card.dark:before{background:#526b83}.fd-card.orange:before{background:#f2a900}
      .fd-cardtop{position:relative;z-index:1;display:flex;align-items:center;gap:9px}.fd-icon{font-size:14px;font-weight:800;width:27px;height:27px;display:grid;place-items:center;border-radius:9px;background:#eaf2fb;color:#1769c2;line-height:1}.fd-card.teal .fd-icon,.fd-card.purple .fd-icon{background:#eaf2fb;color:#2875b6}.fd-card.dark .fd-icon{background:#edf2f8;color:#526b83}.fd-card.orange .fd-icon{background:#fff6df;color:#a86f00}
      .fd-label{font-size:11px;line-height:1.25;font-weight:800;color:#526a74}.fd-number{position:relative;z-index:1;font-size:25px;line-height:1;margin:8px 0 0 36px;font-weight:900;letter-spacing:-.7px;color:#142f40}.fd-note{position:absolute;bottom:0;left:0;right:0;background:#f0f5fb;color:#687d92;font-size:9px;text-align:left;padding:5px 9px 4px 11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fd-panel{background:#fff;border:1px solid #e0e9e9;border-radius:16px;margin:0;padding:17px;box-shadow:0 6px 20px #173b4a0a;min-width:0}.fd-panel h2{font-size:16px;margin:0 0 14px;font-weight:850;letter-spacing:-.2px}
      .fd-ops-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:0 0 18px}.fd-ops-grid>.fd-panel{min-height:205px}.fd-data-list{display:grid;gap:7px}.fd-data-list>div{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #edf1f1;padding:9px 4px;font-size:12px;color:#62767e}.fd-data-list strong{color:#1769a8;background:#eaf2fb;padding:3px 8px;border-radius:8px}
      .fd-status-stack{display:grid;grid-template-rows:repeat(4,1fr);gap:7px}.fd-mini{display:flex;align-items:center;gap:11px;color:white;padding:9px 11px;border-radius:12px;box-shadow:0 5px 13px #183d4b16}.fd-mini.red{background:linear-gradient(110deg,#173e63,#245b89)}.fd-mini.orange{background:linear-gradient(110deg,#1769a8,#3184bd)}.fd-mini>b{font-size:23px;line-height:1}.fd-mini span{font-size:11px;flex:1}.fd-mini strong{display:block;font-size:19px;line-height:1.2}.fd-mini small{display:block;text-align:left;font-size:9px;background:#00000012;margin:5px -11px -9px;padding:4px 11px;border-radius:0 0 12px 12px}
      .fd-two{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:0 0 18px}.fd-two .fd-panel{min-height:225px}.fd-chart{height:190px;display:flex;align-items:end;gap:8px;padding:8px 4px 0;border-bottom:1px solid #dce6e6;overflow-x:auto}.fd-barwrap{flex:1;min-width:20px;height:100%;display:flex;flex-direction:column;justify-content:end;align-items:center;gap:5px}.fd-bar{width:min(100%,30px);border-radius:7px 7px 2px 2px;background:linear-gradient(180deg,#3189d0,#1769c2);min-height:2px}.fd-barval{font-size:11px;color:#657b82}.fd-month{font-size:10px;color:#71858b}
      .fd-solver-chart{display:grid;gap:13px;padding:8px 2px}.fd-solver-row{display:grid;grid-template-columns:100px 1fr 25px;align-items:center;gap:8px;font-size:11px;color:#60747c}.fd-solver-row>div{height:10px;border-radius:20px;background:#edf3f2;overflow:hidden}.fd-solver-row i{display:block;height:10px;border-radius:20px;background:linear-gradient(90deg,#1769c2,#4a91d3);min-width:3px}.fd-solver-row strong{text-align:right;color:#1769a8}
      .fd-active-chart{height:190px;display:flex;align-items:end;justify-content:center;border-bottom:1px solid #dce6e6}.fd-active-chart>div{height:90%;width:90px;display:flex;flex-direction:column;align-items:center;justify-content:end;gap:5px}.fd-active-chart span{font-size:12px;color:#1769a8;font-weight:800}.fd-active-chart i{display:block;width:42px;border-radius:8px 8px 2px 2px;background:linear-gradient(180deg,#3189d0,#1769c2);min-height:3px}.fd-active-chart small{font-size:10px;color:#809196}
      .fd-tablewrap{overflow:auto;max-height:300px}.fd-table{border-collapse:collapse;width:100%;font-size:11px;min-width:440px}.fd-table th{background:#173e63;color:#fff;text-align:left;padding:11px 9px;position:sticky;top:0}.fd-table td{padding:10px 9px;border-bottom:1px solid #edf1f1;color:#536a73}.fd-empty{text-align:center;color:#91a0a4;padding:22px;font-size:12px}.fd-section-title{font-size:19px;margin:20px 0 12px;font-weight:850;letter-spacing:-.3px}
      .fd-finance{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:11px;margin-bottom:15px}.fd-fin{color:#fff;padding:10px 11px 24px;min-height:76px;border-radius:11px;background:linear-gradient(125deg,#164b7b,#1769a8);position:relative;box-shadow:0 4px 11px #173b4a16;overflow:hidden}.fd-fin:after{content:"";position:absolute;width:90px;height:90px;border:1px solid #ffffff25;border-radius:50%;right:-36px;top:-42px;box-shadow:0 0 0 12px #ffffff0c}.fd-fin:nth-child(4n+2){background:linear-gradient(125deg,#145b96,#287fb9)}.fd-fin:nth-child(4n+3){background:linear-gradient(125deg,#244d76,#426b91)}.fd-fin:nth-child(4n){background:linear-gradient(125deg,#344f68,#58738c)}.fd-fin small{font-size:11px;position:relative;z-index:1;opacity:.9}.fd-fin strong{display:block;font-size:19px;margin-top:5px;line-height:1.1;position:relative;z-index:1}.fd-fin em{position:absolute;bottom:0;left:0;right:0;background:#00000017;text-align:left;font-size:8px;padding:5px 9px;font-style:normal}
      @media(min-width:1000px){.fd-ops-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
      @media(max-width:900px){.fd-grid{grid-template-columns:repeat(3,minmax(0,1fr))}.fd-finance{grid-template-columns:repeat(3,minmax(0,1fr))}.fd-ops-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.fd-ops-grid>.fd-status-stack{grid-column:1/-1;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:none}.fd-monitor-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.fd-two{grid-template-columns:1fr 1fr}}
      @media(max-width:600px){.fd-head{padding:18px 16px;border-radius:15px}.fd-monitor{padding:14px}.fd-monitor-grid{grid-template-columns:1fr 1fr}.fd-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.fd-card{min-height:82px;padding:9px 8px 22px}.fd-number{font-size:23px;margin:7px 0 0 35px}.fd-label{font-size:11px}.fd-icon{width:29px;height:29px}.fd-ops-grid{grid-template-columns:1fr 1fr;gap:9px}.fd-ops-grid>.fd-panel{min-height:0;padding:12px}.fd-ops-grid>.fd-status-stack{grid-column:1/-1}.fd-two{grid-template-columns:1fr;gap:10px}.fd-two .fd-panel{min-height:0}.fd-finance{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.fd-fin{min-height:72px}.fd-panel h2{font-size:14px}.fd-section-title{font-size:17px}}
      @media(max-width:360px){.fd-monitor-grid{grid-template-columns:1fr}.fd-ops-grid{grid-template-columns:1fr}.fd-ops-grid>.fd-status-stack{grid-column:auto}.fd-mini{min-height:66px}.fd-finance{grid-template-columns:1fr 1fr}.fd-label{font-size:10px}}
      @media(pointer:coarse) and (max-width:1100px){.fd-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.fd-card{min-height:82px}.fd-ops-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.fd-ops-grid>.fd-status-stack{grid-column:1/-1;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:none}.fd-two{grid-template-columns:1fr 1fr}.fd-finance{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media(pointer:coarse) and (max-width:600px){.fd-two{grid-template-columns:1fr}.fd-ops-grid{grid-template-columns:1fr 1fr}.fd-monitor-grid{grid-template-columns:1fr 1fr}}
    `}</style>
    <header className="fd-head"><div className="fd-head-brand"><img className="fd-head-logo" src="/jupiter-logo.png" alt="Jupiter Online Services logo"/><div><h1>{tr("Dashboard")}</h1><div className="fd-muted">JupiterBD · ISP Management</div></div></div></header>
    {showNetwork&&<section className="fd-monitor">
      <div className="fd-monitor-head"><h2>{tr("Network Operations Center")}</h2><span>{tr("DEVICE SETUP READY")}</span></div>
      <div className="fd-monitor-grid">
        <Link to="/network" className="fd-monitor-card">
          <div className="fd-monitor-top"><span className="fd-monitor-name">{tr("OLT Monitoring")}</span><span className="fd-monitor-pill">{Number(network.olts||0)} {tr("REGISTERED")}</span></div>
          <div className="fd-monitor-value">{Number(network.olts||0)>0?`${Number(network.onlineOlts||0)} / ${Number(network.olts||0)}` :tr("Not configured")}</div><div className="fd-monitor-meta">{Number(network.olts||0)>0?tr("Last saved ERP status · Add live polling for health"):tr("Add OLT from Network configuration")}</div>
        </Link>
        <Link to="/network" className="fd-monitor-card">
          <div className="fd-monitor-top"><span className="fd-monitor-name">{tr("Core Router")}</span><span className="fd-monitor-pill">{Number(network.routers||0)} {tr("REGISTERED")}</span></div>
          <div className="fd-monitor-value">{Number(network.routers||0)>0?`${Number(network.onlineRouters||0)} / ${Number(network.routers||0)}`:"Not configured"}</div><div className="fd-monitor-meta">{Number(network.routers||0)>0?tr("Last saved ERP status · Live telemetry when connected"):tr("Add MikroTik from Network configuration")}</div>
        </Link>
        <Link to="/network" className="fd-monitor-card">
          <div className="fd-monitor-top"><span className="fd-monitor-name">{tr("Link Monitoring")}</span><span className="fd-monitor-pill">{Number(network.onlineLinks||0)+Number(network.offlineLinks||0)} {tr("TRACKED")}</span></div>
          <div className="fd-monitor-value">{Number(network.onlineLinks||0)+Number(network.offlineLinks||0)>0? <>{Number(network.onlineLinks||0)} <span style={{fontSize:12,color:"#9cf0ce"}}>{tr("UP")}</span> · {Number(network.offlineLinks||0)} <span style={{fontSize:12,color:"#ffc0c7"}}>{tr("DOWN")}</span></>:"Not configured"}</div><div className="fd-monitor-meta">{tr("Network link status from configured records")}</div>
        </Link>
      </div>
      <div className="fd-monitor-foot">{tr("Only configured ISP devices and received router telemetry are shown here. No public website response checks are presented as ISP network ping. Live OLT/ONU monitoring requires supported device polling.")}</div>
    </section>}
    <section className="fd-grid">{visibleCards.map(([label,value,note,color,icon,to])=><Link to={String(to)} className={"fd-card "+color} key={String(label)} title={tr("Open ")+tr(String(label))}><div className="fd-cardtop"><span className="fd-icon">{icon}</span><span className="fd-label">{tr(String(label))}</span></div><div className="fd-number">{typeof value==="number"?value.toLocaleString("en-BD"):value}</div><div className="fd-note">{tr(String(note))}</div></Link>)}</section>
    {showSupport&&<section className="fd-ops-grid">
      <div className="fd-panel"><h2>{tr("Zone Wise Problem Occurrence")}</h2>{operations[10]?.length?<div className="fd-data-list">{operations[10].map((row:any)=><div key={row.name}><span>{tr(String(row.name))}</span><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">{tr("No data")}</div>}</div>
      <div className="fd-panel"><h2>{tr("Sub-Zone Wise Problem Occurrence")}</h2>{operations[11]?.length?<div className="fd-data-list">{operations[11].map((row:any)=><div key={row.name}><span>{row.name}</span><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">{tr("No data")}</div>}</div>
      <div className="fd-status-stack">
        <Link to="/support" className="fd-mini red"><b>▣</b><span>{tr("Pending Tickets")}<strong>{tickets.filter((t:any)=>String(t.status).toLowerCase()==="pending").length}</strong><small>{tr("Support requests waiting")}</small></span></Link>
        <Link to="/support" className="fd-mini orange"><b>⟳</b><span>{tr("Processing Tickets")}<strong>{tickets.filter((t:any)=>["in_progress","processing"].includes(String(t.status).toLowerCase())).length}</strong><small>{tr("Support requests in progress")}</small></span></Link>
        <Link to="/modules/tasks" className="fd-mini red"><b>☷</b><span>{tr("Pending Task")}<strong>—</strong><small>{tr("Task data not available")}</small></span></Link>
        <Link to="/modules/tasks" className="fd-mini orange"><b>⟳</b><span>{tr("Processing Task")}<strong>—</strong><small>{tr("Task data not available")}</small></span></Link>
      </div>
      <div className="fd-panel"><h2>{tr("Monthly Problem Occurrence")}</h2>{operations[13]?.length?<div className="fd-data-list">{operations[13].map((row:any)=><div key={row.name}><span>{row.name}</span><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">{tr("No data")}</div>}</div>
    </section>}
    <div className="fd-two">
      {showSupport&&<section className="fd-panel"><h2>{tr("Most Problem Solver (Quantity)")}</h2>{operations[12]?.length?<div className="fd-solver-chart">{operations[12].map((row:any)=><div className="fd-solver-row" key={row.name}><span>{row.name}</span><div><i style={{width:(Number(row.total)/Math.max(1,...operations[12].map((item:any)=>Number(item.total)))*100)+"%"}}/></div><strong>{row.total}</strong></div>)}</div>:<div className="fd-empty">{tr("No data")}</div>}</section>}
      {showCustomers&&<section className="fd-panel"><h2>{tr("Monthly New Client")}</h2><div className="fd-chart">{monthly.map((m:any)=><div className="fd-barwrap" key={m.month}><span className="fd-barval">{m.total}</span><div className="fd-bar" style={{height:(Number(m.total)/maxMonth*78)+"%"}}/><span className="fd-month">{fmtMonth(m.month)}</span></div>)}</div>{!monthly.length&&<div className="fd-empty">{tr("No monthly customer data.")}</div>}</section>}
    </div>
    <div className="fd-two">
      {showCustomers&&<section className="fd-panel"><h2>{tr("Company Performance (Active Client)")}</h2><div className="fd-active-chart"><div style={{height:"100%"}}><span>{Number(stats.activeCustomers||0)}</span><i style={{height:Math.max(3,Math.min(100,Number(stats.activeCustomers||0)/Math.max(1,Number(stats.customers||1))*100))+"%"}}></i><small>{tr("Current")}</small></div></div></section>}
      {showBilling&&<section className="fd-panel"><h2>{tr("Top 20 Unpaid Client")}</h2><div className="fd-tablewrap"><table className="fd-table"><thead><tr><th>{tr("User Name")}</th><th>{tr("Mobile")}</th><th>{tr("Bill Amount")}</th><th>{tr("Due Amount")}</th></tr></thead><tbody>{unpaid.map((c:any)=><tr key={c.id}><td><Link to={"/customers/"+c.id}>{c.name}</Link></td><td>{c.phone||"—"}</td><td>{money(c.bill)}</td><td>{money(c.due)}</td></tr>)}</tbody></table>{!unpaid.length&&<div className="fd-empty">{tr("No unpaid invoice records.")}</div>}</div></section>}
    </div>
    {visibleFinanceCards.length>0&&<><h2 className="fd-section-title">{tr("Monthly Account Summary")}</h2>
    <section className="fd-finance">
      {visibleFinanceCards.map(([label,value,note,to])=><Link to={to} className="fd-fin" key={label}><small>{tr(String(label))}</small><strong>{value}</strong><em>{tr(String(note))} · {tr("Open")}</em></Link>)}
    </section></>}
  </div>;
}
