const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {root,fixture,renderClients,previewDocument}=require("./fixtures/phase2-client-workspace.cjs");
const base=fixture(),html=renderClients(base),count=(text,pattern)=>(text.match(pattern)||[]).length;
assert.equal(count(html,/class="roster-kpi"/g),6,"Six summary filters render for the authorized role");
for(const key of ["total","online","offline","active","attention","disabled"])assert.match(html,new RegExp('data-menu-key="client-summary-'+key+'"'));
for(const field of ["q","router","zone","sub_zone","branch","pop","package","status","limit"]){
 assert.equal(count(html,new RegExp('name="'+field+'"','g')),1,"Each primary filter participates exactly once: "+field);
}
assert.match(html,/Name \/ PPPoE \/ mobile \/ IP \/ MAC/);
assert.match(html,/Fixture Core Router · #51/);
assert.match(html,/Router ID: 51/);
assert.match(html,/Fixture Branch \/ Fixture POP/);
assert.match(html,/192\.0\.2\.101/);
assert.equal(count(html,/data-menu-key="internet-onoff"/g),3,"Exactly one frozen ON/OFF control per customer");
assert.equal(count(html,/data-connection-status=/g),3,"Exactly one frozen status/timer per customer");
assert.match(html,/data-connection-status="online"[^>]*Online uptime: 02\.14\.35\.10/);
assert.match(html,/data-connection-status="offline"[^>]*Offline duration: 00\.03\.04\.10/);
assert.match(html,/data-connection-status="never"/);
assert.equal(count(html,/name="client_secret_reveal"/g),3);
assert.doesNotMatch(html,/fixture-only-pppoe-secret|revealedSecret|class="client-secret-value"/);
assert.equal(count(html,/class="list-row-actions"/g),3,"Existing single action menu retained per row");
assert.match(html,/data-menu-key="clients-edit"/);
assert.match(html,/Live graph/);

const composed={...base,search:"fixture",status:"active",page:2,totalPages:3,total:250,filters:{...base.filters,routerId:"51",branchId:"4",popId:"5",zone:"1",subZone:"2",packageId:"3",attention:"expired_due"}};
const filtered=renderClients(composed);
assert.match(filtered,/data-menu-key="client-remove-filter-router"/);
assert.match(filtered,/data-menu-key="client-remove-filter-branch"/);
const hrefs=[...filtered.matchAll(/href="([^"]+)"/g)].map(match=>match[1].replaceAll("&amp;","&"));
const page3=hrefs.find(href=>href.startsWith("/customers?")&&new URL(href,"https://fixture.invalid").searchParams.get("page")==="3");
assert.ok(page3,"Next-page navigation exists");
const query=new URL(page3,"https://fixture.invalid").searchParams;
for(const [key,value] of Object.entries({q:"fixture",status:"active",router:"51",branch:"4",pop:"5",zone:"1",sub_zone:"2",package:"3",attention:"expired_due"}))assert.equal(query.get(key),value,"Pagination preserves "+key);
const branchChip=filtered.match(/data-menu-key="client-remove-filter-branch"[^>]*href="([^"]+)"/);
assert.ok(branchChip);
const withoutBranch=new URL(branchChip[1].replaceAll("&amp;","&"),"https://fixture.invalid").searchParams;
for(const key of ["branch","pop","router"])assert.equal(withoutBranch.has(key),false,"Removing Branch clears dependent "+key);
assert.equal(withoutBranch.get("package"),"3","Unrelated filters persist");

const denied={...base,canRevealSecret:false,canFilterServer:false,canNetworkDetails:false,canFilterConnection:false,canFilterAttention:false,filterPayments:false,filterInternet:false,
 listView:{...base.listView,items:base.listView.items.filter(item=>!["c1","c10","c18","c19","c20","c23"].includes(item.id))}};
const hidden=renderClients(denied);
assert.doesNotMatch(hidden,/client_secret_reveal|data-menu-key="internet-onoff"|data-connection-status=|name="router"|name="branch"|name="pop"/);
assert.doesNotMatch(hidden,/Fixture Core Router|Fixture Branch|192\.0\.2\.101|fixture-pppoe-[ab]/);
assert.doesNotMatch(hidden,/client-summary-online|client-summary-offline|client-summary-attention|client-summary-unknown/);
const noSecretColumn=renderClients({...base,listView:{...base.listView,items:base.listView.items.filter(item=>item.id!=="c1")}});
assert.doesNotMatch(noSecretColumn,/client_secret_reveal|fixture-pppoe-[ab]/,"Disabled identity column does not mount its secret eye");
const observer=renderClients({...base,canBulk:false,canSync:false,listView:{...base.listView,items:base.listView.items.filter(item=>item.id!=="c23")}});
assert.equal(count(observer,/data-connection-status=/g),3,"Read-only presence is retained when ON/OFF field is disabled");
assert.doesNotMatch(observer,/data-menu-key="internet-onoff"/);
const custom=renderClients({...base,listView:{...base.listView,revision:4,items:base.listView.items.map(item=>item.id==="c2"?{...item,label:"Tenant Subscriber",text:"#135246",background:"#eef6f2"}:item)}});
assert.match(custom,/Tenant Subscriber/);assert.match(custom,/data-list-ink="#135246"/);assert.match(custom,/data-list-paper="#eef6f2"/);

if(process.argv.includes("--preview")){
 const destination=path.join(root,"docs/phase2-client-workspace-preview");fs.mkdirSync(destination,{recursive:true});
 for(const mode of ["light","dark"])fs.writeFileSync(path.join(destination,mode+".html"),previewDocument(mode));
 console.log("Wrote inert actual-component previews: docs/phase2-client-workspace-preview/{light,dark}.html");
}
console.log("PASS actual Phase 2 Client List: six KPI filters, composed form/pagination, permission-hidden metadata/secret/control, one frozen timer per row and tenant appearance retained.");
