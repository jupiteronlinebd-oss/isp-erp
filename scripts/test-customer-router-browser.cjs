// Actual React routes and components, isolated synthetic API, no device/network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const repo = path.resolve(__dirname, '..');
const output = path.join(repo, 'artifacts/customer-router-support');

async function buildPreview() {
  const source = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {createMemoryRouter,RouterProvider} from 'react-router';
    import SupportNoc from './app/routes/support.noc';
    import {CustomerRouterSupportSettings} from './app/components/CustomerRouterSupport';
    import {UnifiedAppShell} from './app/components/ThemeAppearanceProvider';
    const params=new URLSearchParams(location.search),theme=params.get('theme')==='dark'?'dark':'light';
    const mode=params.get('access')||'admin',off=params.has('off'),settingsPage=params.get('page')==='settings';
    localStorage.setItem('jupiter-ui-language',params.get('language')==='bn'?'bn':'en');
    const now=Date.now(),connectorId='11111111-1111-4111-8111-111111111111';
    const profile={connector_id:connectorId,acs_device_id:'fixture-device',expected_serial:'FIXTURE-01',expected_manufacturer:'TP-Link',expected_product_class:'Fixture',enabled:1,verified_at:new Date(now).toISOString(),capability_current:true,capabilities:{reboot:true,wifi:true},ssid_path:'Device.WiFi.SSID.1.SSID',password_path:'Device.WiFi.AccessPoint.1.Security.KeyPassphrase'};
    const state={ok:true,enabled:!off,canManage:mode!=='reader',canConfigure:mode==='admin',settings:{enabled:off?0:1,batch_size:25,concurrency:2,job_ttl_seconds:600,batch_window_seconds:3600},
      connectors:[{id:connectorId,name:'POP support ACS',node_id:'22222222-2222-4222-8222-222222222222',acs_url:'https://acs.example.invalid',enabled:1,has_credentials:true}],nodes:[{id:'22222222-2222-4222-8222-222222222222',name:'Enrolled support node',pop_id:3,enabled:1,enrolled:true},{id:'unavailable',name:'Unenrolled node',pop_id:3,enabled:1,enrolled:false}],
      branches:[{id:1,name:'North branch'},{id:2,name:'South branch'}],pops:[{id:3,name:'North POP',branch_id:1},{id:4,name:'South POP',branch_id:2}],
      rows:[
        {customer_id:11,customer_name:'Amina Rahman',customer_code:'C-1001',pppoe_username:'amina.home',inventory_id:101,brand:'TP-Link',model:'Pilot model A',serial_number:'FIXTURE-01',firmware_version:'Fixture firmware',branch_id:1,pop_id:3,live_pppoe_ip:'192.0.2.11',ip_state:'live',profile},
        {customer_id:12,customer_name:'Karim Ahmed',customer_code:'C-1002',pppoe_username:'karim.home',inventory_id:102,brand:'Tenda',model:'Pilot model B',serial_number:'FIXTURE-02',firmware_version:'Fixture firmware',branch_id:1,pop_id:3,live_pppoe_ip:null,ip_state:'stale',profile:{...profile,expected_serial:'FIXTURE-02',expected_manufacturer:'Tenda',verified_at:new Date(now-172800000).toISOString(),capability_current:false}},
        {customer_id:13,customer_name:'Meghna Office',customer_code:'C-1003',pppoe_username:'meghna.office',inventory_id:103,brand:'TP-Link',model:'Pilot model C',serial_number:'FIXTURE-03',firmware_version:'Fixture firmware',branch_id:2,pop_id:4,live_pppoe_ip:'192.0.2.13',ip_state:'offline',profile:null}
      ],page:1,total:10000,page_size:25,pagination:{page:1,page_size:25,total:10000,total_pages:400},batches:[{id:'fixture-batch',operation:'cpe-reboot',state:'queued',target_count:10000,created_ms:now-60000,queued_ms:now-59000,job_expires_ms:now+3541000,counts:{pending:9800,running:2,verified:150,acknowledged:20,uncertain:10,failed:8,expired:5,cancelled:5,preview:0}}],jobs:[{id:'fixture-history',batch_id:'fixture-batch',customer_id:11,inventory_id:101,customer_name:'Amina Rahman',operation:'cpe-reboot',status:'passed',result_state:'acknowledged',created_at:now-60000,updated_at:now-30000,result:{message:'Router acknowledged. Recovery verification is pending.'}}]};
    window.__routerRequests=[];window.__fixtureState=state;window.__previewSelections=[];let pending=null,fixtureJob=0;
    window.fetch=async(input,options={})=>{
      const url=new URL(typeof input==='string'?input:input.url,location.href);
      if(url.pathname!=='/api/customer-router-support')throw Error('Fixture blocked external request');
      if(options.signal?.aborted)throw new DOMException('Aborted','AbortError');
      if(!options.body){const result=structuredClone(state);result.canConfigure=mode==='admin';if(!result.canConfigure){result.connectors=[];result.nodes=[];}if(!result.enabled&&mode!=='admin'){result.rows=[];result.jobs=[];}window.__routerRequests.push({method:'GET'});return Response.json(result);}
      const body=JSON.parse(options.body);const safe=structuredClone(body);if(safe.wifi?.password)safe.wifi.password='[REDACTED]';if(safe.password)safe.password='[REDACTED]';window.__routerRequests.push(safe);
      if(body.op==='preview'){
        window.__previewSelections.push(body.selection);let count=body.selection.mode==='all'?10000:body.selection.mode==='branch'?2500:body.selection.mode==='pop'?600:(body.selection.inventory_ids||[]).length;
        if(params.has('skip'))count=0;
        const preview={id:'33333333-3333-4333-8333-333333333333',count,eligible:count,total:count||1,skipped:count?0:1,reasons:count?[]:[{reason:'Read-only check required',count:1}],expires_ms:Date.now()+(params.has('expired')?-1:120000),batch_window_seconds:3600,job_ttl_seconds:600};
        pending={preview,operation:body.operation};return Response.json({ok:true,preview});
      }
      if(body.op==='enqueue'){
        if(params.has('reject'))return Response.json({ok:false,error:'Device mapping changed. Review the scope again.'},{status:409});
        if(!pending||body.confirmed_count!==pending.preview.eligible)return Response.json({ok:false,error:'Preview mismatch'},{status:409});
        const batchId='new-batch-'+(++fixtureJob);state.jobs.unshift({id:'fixture-job-'+fixtureJob,batch_id:batchId,customer_id:11,inventory_id:101,customer_name:'Amina Rahman',operation:pending.operation,status:'pending',created_at:Date.now()});state.batches.unshift({id:batchId,operation:pending.operation,state:'queued',target_count:pending.preview.eligible,created_ms:Date.now(),queued_ms:Date.now(),job_expires_ms:Date.now()+3600000,counts:{pending:pending.preview.eligible,running:0,verified:0,acknowledged:0,uncertain:0,failed:0,expired:0,cancelled:0,preview:0}});return Response.json({ok:true,batch_id:batchId});
      }
      if(body.op==='cancel'){state.jobs=state.jobs.map(job=>job.batch_id===body.batch_id?{...job,status:'cancelled',result_state:'cancelled'}:job);state.batches=state.batches.map(batch=>batch.id===body.batch_id?{...batch,state:'cancelled',counts:{...batch.counts,pending:0,cancelled:batch.counts.cancelled+batch.counts.pending}}:batch);return Response.json({ok:true});}
      if(body.op==='save-settings'){state.settings={...state.settings,...body};state.enabled=body.enabled;return Response.json({ok:true});}
      if(body.op==='save-profile')return Response.json({ok:true});
      if(body.op==='save-connector')return Response.json({ok:true,id:connectorId});
      return Response.json({ok:false,error:'Unknown fixture operation'},{status:400});
    };
    function Settings(){return <main className='support-workspace'><h1>Network &amp; Connectors</h1><CustomerRouterSupportSettings/></main>}
    const router=createMemoryRouter([
      {path:'/support/noc',Component:SupportNoc,loader:()=>({id:0,admin:mode==='admin',chatAvailable:true,routerAvailable:state.enabled,tab:state.enabled?'routers':'chat',chats:[],tickets:[],messages:[]})},
      {path:'/settings/network-connectors',Component:Settings}
    ],{initialEntries:[settingsPage?'/settings/network-connectors':'/support/noc?tab=routers']});
    createRoot(document.getElementById('root')).render(<UnifiedAppShell mode={theme} data-theme={theme}><aside className='fixture-note'>Synthetic local preview · No router connection · <a href='?theme=light'>Light</a> / <a href='?theme=dark'>Dark</a> / <a href='?page=settings'>Settings</a></aside><RouterProvider router={router}/></UnifiedAppShell>);
  `;
  const bundle = await build({stdin:{contents:source,resolveDir:repo,loader:'tsx'},bundle:true,write:false,outfile:path.join(output,'fixture.js'),minify:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'server-fixtures',setup(builder){builder.onResolve({filter:/\.server$/},args=>({path:args.path,namespace:'server-fixture'}));builder.onLoad({filter:/.*/,namespace:'server-fixture'},()=>({contents:'module.exports={}',loader:'js'}));}}]});
  const css=bundle.outputFiles.filter(file=>file.path.endsWith('.css')).map(file=>file.text).join('\n')+'\n'+fs.readFileSync(path.join(repo,'app/styles/theme-tokens.css'),'utf8')+'\n'+fs.readFileSync(path.join(repo,'app/styles/support-assistant.css'),'utf8');
  const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Customer Router Support · Synthetic Preview</title><style>'+css+'\n*{box-sizing:border-box}html,body{margin:0;min-width:0}body{font-family:system-ui,sans-serif}.appearance-shell{min-height:100vh;background:var(--bg-app);color:var(--color-text-main)}a{color:var(--color-text-main)}.fixture-note{padding:.8rem 1.5rem;border-bottom:1px solid #94a3b8;font-size:.8rem}.fixture-note a{margin-left:.4rem}</style></head><body><div id="root"></div><script>'+bundle.outputFiles.find(file=>file.path.endsWith('.js')).text.replace(/<\/script/gi,'<\\/script')+'</script></body></html>';
  fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'preview.html'),html);
  return html;
}

async function run(){
  const html=await buildPreview(),browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||(fs.existsSync('/usr/lib/chromium/chromium')?'/usr/lib/chromium/chromium':undefined)}),results=[];
  async function open(query='',width=1440){
    const page=await browser.newPage({viewport:{width,height:width>1000?1000:844}}),errors=[];
    page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.request().isNavigationRequest()?route.fulfill({contentType:'text/html',body:html}):route.abort());
    await page.goto('http://router-support.test/?'+query);return {page,errors};
  }
  async function posts(page){return page.evaluate(()=>window.__routerRequests.filter(item=>item.op));}
  async function screenshot(page,name){await page.screenshot({path:path.join(output,name+'.png'),fullPage:!name.endsWith('-restart-preview')});}
  try{
    for(const width of [1440,390])for(const theme of ['light','dark']){
      const {page,errors}=await open('theme='+theme,width),label=width+'-'+theme;
      try{
        await page.getByRole('heading',{name:'Router Support',exact:true}).waitFor();await page.locator('[data-router-inventory="101"]').waitFor();
        assert.deepEqual(await posts(page),[],'Loading the actual route must not enqueue or inspect a device');
        assert.equal(await page.locator('a[data-menu-key="client-remote-ip"]').count(),1,'Only the live canonical IP produces a link');
        assert.equal(await page.locator('[data-router-inventory="102"]').getByRole('button',{name:'Restart',exact:true}).isDisabled(),true,'Expired identity evidence blocks writes in the UI');
        assert.equal(await page.locator('input[type=password]').count(),0,'No password input or value is preloaded');
        assert.match(await page.locator('[data-router-batch="fixture-batch"]').innerText(),/10,000 routers/,'Batch totals represent all targets, not the recent command limit');
        assert.match(await page.locator('[data-router-batch="fixture-batch"]').innerText(),/9,800/);
        await page.getByRole('heading',{name:'Recent commands (up to 100)',exact:true}).waitFor();
        await screenshot(page,label+'-workspace');
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);assert.equal(overflow,false,'No horizontal page overflow');
        await page.getByRole('combobox',{name:'Restart scope'}).selectOption('all');await page.getByRole('button',{name:'Preview restart',exact:true}).click();
        const modal=page.getByRole('dialog');await modal.waitFor();assert.equal(await modal.locator('.crs-preview-count').innerText(),'10000');
        assert.match(await modal.locator('.crs-preview-window').innerText(),/3600 seconds.*600 seconds/,'Preview distinguishes total queue window and execution expiry');
        assert.equal(await modal.getByRole('button',{name:'Confirm and queue'}).isDisabled(),true);
        assert.equal((await posts(page)).filter(item=>item.op==='enqueue').length,0,'Preview alone sends no command');
        await screenshot(page,label+'-restart-preview');
        const box=await modal.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1&&box.y>=0&&box.y+box.height<=844+(width>1000?156:0));
        if(theme==='dark')assert.notEqual(await modal.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
        await modal.getByRole('checkbox').check();await modal.getByRole('button',{name:'Confirm and queue'}).click();await modal.waitFor({state:'detached'});
        assert.equal((await posts(page)).find(item=>item.op==='enqueue').confirmed_count,10000);
        await page.getByRole('button',{name:'Cancel pending batch'}).first().click();await page.getByText('Pending work in this batch has been cancelled.').waitFor();
        const first=page.locator('[data-router-inventory="101"]');await first.getByRole('button',{name:'Change Wi-Fi',exact:true}).click();
        const password=first.getByLabel('New Wi-Fi password');assert.equal(await password.inputValue(),'');await password.fill('Synthetic-only-42');await first.getByRole('button',{name:'Review Wi-Fi change'}).click();
        await modal.waitFor();assert.equal(await page.locator('input[type=password]').count(),0,'Password form is removed immediately after preparing encrypted preview');assert.doesNotMatch(await modal.innerText(),/Synthetic-only/);
        await modal.getByRole('button',{name:'Cancel',exact:true}).click();
        await first.getByRole('button',{name:'Check connection',exact:true}).click();await page.getByText('Connection check queued. Check Command history for the actual result.').waitFor();assert.equal(await page.getByRole('dialog').count(),0,'Read-only single check does not add a second confirmation');
        assert.deepEqual(errors,[]);results.push({width,theme,status:'PASS'});
      }finally{await page.close();}
    }
    for(const access of ['reader','operator']){
      const {page,errors}=await open('access='+access,390);
      try{await page.locator('[data-router-inventory="101"]').waitFor();assert.equal(await page.getByRole('button',{name:'Setup',exact:true}).count(),0);if(access==='reader'){assert.equal(await page.getByRole('button',{name:'Preview restart'}).count(),0);assert.equal(await page.getByRole('button',{name:'Check connection'}).count(),0);}assert.deepEqual(await posts(page),[]);assert.deepEqual(errors,[]);results.push({access,status:'PASS'});}finally{await page.close();}
    }
    {
      const {page,errors}=await open('',390);
      try{
        await page.locator('[data-router-inventory="101"]').getByRole('checkbox').check();
        await page.getByRole('button',{name:'Preview restart',exact:true}).click();
        const modal=page.getByRole('dialog');await modal.waitFor();
        assert.deepEqual((await posts(page)).at(-1).selection,{mode:'selected',inventory_ids:[101],customer_ids:[11]},'Selected preview preserves exact inventory and customer identity');
        assert.equal(await modal.locator('.crs-preview-count').innerText(),'1');await modal.getByRole('button',{name:'Cancel',exact:true}).click();
        for(const [scope,count] of [['branch',2500],['pop',600]]){
          await page.getByRole('combobox',{name:'Branch',exact:true}).selectOption('1');
          if(scope==='pop')await page.getByRole('combobox',{name:'POP',exact:true}).selectOption('3');
          await page.getByRole('combobox',{name:'Restart scope',exact:true}).selectOption(scope);await page.getByRole('button',{name:'Preview restart',exact:true}).click();await modal.waitFor();
          assert.equal(await modal.locator('.crs-preview-count').innerText(),String(count));
          assert.deepEqual((await posts(page)).at(-1).selection,scope==='branch'?{mode:'branch',branch_id:1}:{mode:'pop',pop_id:3});
          await modal.getByRole('button',{name:'Cancel',exact:true}).click();
        }
        assert.equal((await posts(page)).filter(item=>item.op==='enqueue').length,0,'Cancelled scope previews never enqueue');assert.deepEqual(errors,[]);results.push({selection:'selected/branch/pop',status:'PASS'});
      }finally{await page.close();}
    }
    for(const query of ['off=1','expired=1','reject=1','skip=1']){
      const {page,errors}=await open(query,390);
      try{
        if(query==='off=1'){await page.getByRole('heading',{name:'Smart NOC & Live Chat',exact:true}).waitFor();assert.equal(await page.locator('[data-menu-key="router-support-tab"]').count(),0);assert.equal(await page.locator('[data-menu-key="customer-router-support"]').count(),0);assert.deepEqual(await posts(page),[]);}
        else{await page.locator('[data-router-inventory="101"]').getByRole('button',{name:'Restart',exact:true}).click();const modal=page.getByRole('dialog');await modal.waitFor();if(query==='expired=1'||query==='skip=1'){assert.equal(await modal.getByRole('button',{name:'Confirm and queue'}).isDisabled(),true);assert.equal((await posts(page)).filter(item=>item.op==='enqueue').length,0);}else{await modal.getByRole('checkbox').check();await modal.getByRole('button',{name:'Confirm and queue'}).click();await modal.getByRole('alert').waitFor();assert.match(await modal.innerText(),/Device mapping changed/);assert.equal(await modal.isVisible(),true);}}
        assert.deepEqual(errors,[]);results.push({query,status:'PASS'});
      }finally{await page.close();}
    }
    for(const width of [1440,390])for(const theme of ['light','dark']){
      const {page,errors}=await open('page=settings&theme='+theme,width);
      try{
        await page.getByRole('button',{name:'Save support settings',exact:true}).waitFor();assert.deepEqual(await posts(page),[]);
        await page.getByRole('combobox',{name:'Saved connection'}).selectOption('11111111-1111-4111-8111-111111111111');assert.equal(await page.getByLabel('ACS password',{exact:true}).inputValue(),'');
        assert.equal(await page.getByRole('combobox',{name:'Collector',exact:true}).locator('option').count(),2,'Only enrolled and enabled Collectors are selectable');
        await page.getByLabel('Concurrent jobs',{exact:true}).fill('3');await page.getByRole('button',{name:'Save support settings',exact:true}).click();await page.getByText('Settings saved.',{exact:true}).waitFor();assert.equal((await posts(page)).find(item=>item.op==='save-settings').concurrency,3);
        await screenshot(page,width+'-'+theme+'-settings');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.deepEqual(errors,[]);results.push({page:'settings',width,theme,status:'PASS'});
        if(width===1440&&theme==='light'){
          await page.getByLabel('ACS password',{exact:true}).fill('Synthetic-only-42');await page.getByRole('button',{name:'Save connection',exact:true}).click();
          await page.getByText('Enter both the ACS username and password to save new credentials.',{exact:true}).waitFor();assert.equal((await posts(page)).filter(item=>item.op==='save-connector').length,0,'A partial credential pair is rejected before submission');assert.equal(await page.getByLabel('ACS password',{exact:true}).inputValue(),'');
          await page.getByRole('button',{name:'Save connection',exact:true}).click();await page.getByText('Settings saved.',{exact:true}).waitFor();
          const saved=(await posts(page)).find(item=>item.op==='save-connector');assert.equal(saved.id,'11111111-1111-4111-8111-111111111111');assert.equal(saved.username,undefined);assert.equal(saved.password,undefined,'Omitting both credentials preserves the encrypted saved pair');
          await page.getByRole('combobox',{name:'Saved connection'}).selectOption('');assert.equal(await page.getByLabel('ACS username',{exact:true}).evaluate(input=>input.required),true);assert.equal(await page.getByLabel('ACS password',{exact:true}).evaluate(input=>input.required),true);
        }
      }finally{await page.close();}
    }
    fs.writeFileSync(path.join(output,'browser-results.json'),JSON.stringify(results,null,2));console.log('PASS actual Smart NOC Router Support: PC/Mobile Light/Dark, no calls on load, live IP reuse, exact previews, expired/rejected scopes, password clearing, independent permissions, OFF hiding and admin settings.');
  }finally{await browser.close();}
}
if(require.main===module)run().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={buildPreview};
