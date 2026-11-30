// Run in a supported browser environment (CI installs pinned Playwright/Chromium).
// Uses synthetic fixtures, serves repository assets locally and blocks all external requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { buildPreview } = require('./client-roster-preview.cjs');
const repo = path.resolve(__dirname, '..');
const output = path.join(repo, 'artifacts/client-roster');
// The approved light preset is the palette contract, not the pre-branding blue fixture.
const {theme:shippedTheme}=require('../docs/white-label/jupiter-defaults.json');
const shippedLight=shippedTheme.presets.find(preset=>preset.key===shippedTheme.activePreset).light;
const paletteRgb=hex=>{
  assert.match(hex,/^#[0-9a-f]{6}$/i);
  return 'rgb('+[1,3,5].map(offset=>parseInt(hex.slice(offset,offset+2),16)).join(', ')+')';
};
const canonicalGroups=['code-pppoe','ref-contact','ref-package','ref-billing','ref-optical','ref-control','ref-status'];
const canonicalIdentity='td[data-phone-field="code-pppoe"] .roster-phone-id-stack>[data-list-col="c0"],td[data-phone-field="code-pppoe"] .roster-phone-id-stack>[data-list-col="c1"],td[data-phone-field="ref-contact"] [data-list-col="c2"]';
const readGroups=table=>table.locator('thead>tr>th[data-phone-field]').evaluateAll(cells=>cells.map(cell=>cell.dataset.phoneField));
const referenceActions=['profile','extend-date','message','package-scheduler','status-scheduler','history','laser','edit'];

async function serve() {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const base = ['/app.js', '/index.html', '/'].includes(pathname) ? output : path.join(repo, 'public');
    const file = path.resolve(base, pathname === '/' ? 'index.html' : pathname.slice(1));
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end('Fixture asset unavailable'); return; }
    const type = { '.html': 'text/html', '.js': 'application/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream';
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}
async function metrics(page) {
  return page.evaluate(() => {
    const visible = element => Boolean(element.offsetWidth || element.offsetHeight || element.getClientRects().length) && getComputedStyle(element).visibility !== 'hidden';
    const table = document.querySelector('table.client-roster-table');
    const scrollTable=Boolean(table.closest('.roster-phone-table'));
  const rows = [...table.querySelectorAll('tbody > tr')];
    const tallestRow=rows.reduce((tallest,row)=>!tallest||row.getBoundingClientRect().height>tallest.getBoundingClientRect().height?row:tallest,null);
    const renderedGroups = [...table.querySelectorAll('tbody>tr>td[data-phone-field]')].filter(visible);
    const controls = [...table.querySelectorAll('button[role="switch"],.billing-status-button')].filter(visible);
    const controlBounds = controls.map(element => {
      const box = element.getBoundingClientRect(), cell = element.closest('td').getBoundingClientRect();
      return { kind: element.getAttribute('role') === 'switch' ? 'connection' : 'billing', label: element.textContent.trim(),
        left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width),
        cellLeft: Math.round(cell.left), cellRight: Math.round(cell.right),
        overflow: box.left < cell.left - 1 || box.right > cell.right + 1 || (!scrollTable && (box.left < -1 || box.right > innerWidth + 1)) || element.scrollWidth > element.clientWidth + 1 };
    });
    const wrappedSwitchLabels = [...table.querySelectorAll('button[role="switch"] > span')].filter(visible).filter(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      return range.getClientRects().length > 1;
    }).map(element => element.textContent);
    const paymentInk=[...table.querySelectorAll('.billing-status-button.paid,.billing-status-button.unpaid')].filter(visible).map(element=>({status:element.classList.contains('paid')?'paid':'unpaid',colors:[element,...element.querySelectorAll('span')].filter(visible).map(node=>getComputedStyle(node).color)}));
    const monitoringLinkProblems=[...table.querySelectorAll('.ocm-monitor-link')].filter(element=>visible(element)&&!element.closest('details:not([open])')).flatMap(element=>{
      const text=[...element.childNodes].find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim()),range=document.createRange();
      if(text)range.selectNodeContents(text);
      const box=element.getBoundingClientRect(),panel=(element.closest('.ocm-details')?.querySelector(':scope>div')||element.closest('td')).getBoundingClientRect(),lines=text?range.getClientRects().length:0;
      return lines!==1||box.left<panel.left-1||box.right>panel.right+1||box.left<0||box.right>innerWidth+1||element.scrollWidth>element.clientWidth+1?[{text:element.textContent.trim(),lines,left:box.left,right:box.right,panelLeft:panel.left,panelRight:panel.right}]:[];
    });
    return {
      viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
      searches: [...document.querySelectorAll('input[type="search"],input[name="q"]')].filter(visible).length,
      tableCount: document.querySelectorAll('table.client-roster-table').length,
      rowCount: rows.length, controlCount: table.querySelectorAll('button[role="switch"]').length,
      rowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
      tallestRowCells:tallestRow?[...tallestRow.children].map(cell=>({group:cell.dataset.phoneField||cell.dataset.rosterGroup||'select',width:Math.round(cell.getBoundingClientRect().width),contentHeight:Math.round(cell.firstElementChild?.getBoundingClientRect().height||0)})):[],
      rowWidths: rows.map(row => Math.round(row.getBoundingClientRect().width)),
      groupOverflows: renderedGroups.filter(element => element.getBoundingClientRect().right > (scrollTable?table.getBoundingClientRect().right:innerWidth) + 1).map(element => element.dataset.phoneField),
      controlBounds, controlOverflows: controlBounds.filter(control => control.overflow), wrappedSwitchLabels,paymentInk,monitoringLinkProblems,
      billingStatusCount: table.querySelectorAll('.billing-status-button').length,
      rowActionIds: rows[0]?[...rows[0].querySelectorAll('[data-roster-action]')].map(element=>element.dataset.rosterAction):[],
      legacyReceiveCount: table.querySelectorAll('.bill-receive-button').length,
      mobileHeader: (()=>{const header=document.querySelector('.j-topbar'),brand=document.querySelector('.j-list-mobile-brand');const box=header.getBoundingClientRect();return{height:Math.round(box.height),brand:brand?.textContent,brandWidth:brand?.clientWidth,brandScrollWidth:brand?.scrollWidth,brandVisible:brand?visible(brand):false};})(),
      duplicateMobileLists: document.querySelectorAll('.customer-mobile-list,.bl-mobile-list').length,
      theme: document.querySelector('.j-shell')?.dataset.theme,
    };
  });
}
async function settleLayout(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function assertMenuBounds(page, panel, label) {
  await panel.waitFor({state:'visible'});await settleLayout(page);
  const bounds=await panel.evaluate(element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:innerWidth,height:innerHeight,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth};});
  assert.ok(bounds.left>=0&&bounds.right<=bounds.width+1&&bounds.top>=0&&bounds.bottom<=bounds.height+1,`${label} remains inside viewport: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.scrollWidth<=bounds.clientWidth+1,`${label} content is not clipped horizontally`);
}
async function checkMenus(page, name, label) {
  const table=page.locator('table.client-roster-table');
  const rowCount=await table.locator('tbody>tr').count();
  for(const index of [0,rowCount-1]){
    const row=table.locator('tbody>tr').nth(index);
      const menu=row.locator('.list-row-actions');
      // Scrolling an off-screen customer into view legitimately hydrates its
      // lazy ON/OFF state. Settle that read before measuring the menu itself.
      await menu.locator('summary').scrollIntoViewIfNeeded();
      await row.locator('button[role="switch"]:not([disabled])').waitFor({state:'visible'});
      await settleLayout(page);
      const before=await row.evaluate(element=>element.getBoundingClientRect().height);
      await menu.locator('summary').click();
      const actionPanel=menu.locator(':scope > .roster-menu-panel');
      await assertMenuBounds(page,actionPanel,'Action menu');
      const anchorRoom=await menu.locator('summary').evaluate(trigger=>{
        const viewport=window.visualViewport;
        return (viewport?.offsetTop??0)+(viewport?.height??innerHeight)-12-trigger.getBoundingClientRect().bottom-6;
      });
      if(anchorRoom>=58)assert.equal(await actionPanel.getAttribute('data-placement'),'below','A scrollable Action list opens directly beneath its row whenever one complete item fits');
      assert.ok((await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().height))).every(height=>height>=44),'Action items keep 44px touch targets while scrolling');
      assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),referenceActions,'All three pages expose the same eight canonical actions in the reference order');
      for(const action of referenceActions)assert.equal(await menu.locator(`[data-roster-action="${action}"]`).isVisible(),true,action+' is visible in the open shared Action menu');
      assert.equal(await menu.locator('[data-roster-action="extend-date"]').getAttribute('aria-haspopup'),'dialog','Expiry now opens the scoped billing settings dialog');
      for(const [action,pathname] of [['edit',`/customers/${index+1}/edit`]]){
        const href=await menu.locator(`[data-roster-action="${action}"]`).getAttribute('href');
        assert.ok(href,action+' retains its existing customer-scoped route');assert.equal(new URL(href,page.url()).pathname,pathname);
      }
      for(const [action,kind] of [['package-scheduler','package'],['status-scheduler','status']]){
        const href=await menu.locator(`[data-roster-action="${action}"]`).getAttribute('href'),target=new URL(href,page.url());
        assert.equal(target.pathname,'/customers/scheduler');assert.equal(target.searchParams.get('customer_id'),String(index+1));assert.equal(target.searchParams.get('kind'),kind,'The scheduler opens the intended customer and schedule type');
      }
      const after=await row.evaluate(element=>element.getBoundingClientRect().height);
      assert.ok(Math.abs(after-before)<2,`Opening an Action menu does not change row height: ${before.toFixed(2)}px to ${after.toFixed(2)}px`);
      if(index===rowCount-1)await page.screenshot({path:path.join(output,label+'-action-menu.png'),fullPage:false});
      await page.keyboard.press('Escape');
      assert.equal(await menu.getAttribute('open'),null,'Escape closes the native Action disclosure');
  }
  const paidMenus=table.locator('.billing-status-menu'),paidCount=await paidMenus.count();
  for(const index of [...new Set([0,paidCount-1])].filter(index=>index>=0&&paidCount>0)){
    const paid=paidMenus.nth(index);
    await paid.locator('summary').click();
    await paid.locator('a[href*="payment-receipt"]').waitFor();
    await assertMenuBounds(page,paid.locator(':scope > .roster-menu-panel'),'Paid receipt menu');
    if(index===paidCount-1)await page.screenshot({path:path.join(output,label+'-paid-menu.png'),fullPage:false});
    await page.keyboard.press('Escape');
    assert.equal(await paid.getAttribute('open'),null,'Escape closes Paid and restores its trigger focus');
  }
  if(name!=='billing'&&paidCount>0)assert.ok(await page.evaluate(()=>window.__fixtureRequests.some(request=>request.url.includes('view=approved-receipt'))),'An aggregate payment status resolves its approved receipt when opened');
}
async function checkMonitoringDetails(page) {
  const table=page.locator('table.client-roster-table');
  assert.equal(await table.locator('a[data-menu-key="client-monitoring-profile"]').count(),5);
  assert.equal(await table.locator('.ocm-status[data-status="online"]').count(),3);
  assert.equal(await table.locator('.ocm-status[data-status="offline"]').count(),1);
  assert.equal(await table.locator('.ocm-status[data-status="unknown"]').count(),1);
  const row=table.locator('tbody>tr').first();
  assert.equal(await row.locator('a[data-menu-key="client-monitoring-profile"]').getAttribute('href'),'/customers/1?tab=monitoring#customer-profile-monitoring');
  const details=row.locator('.ocm-details');
  await details.locator('summary').click();
  await details.getByText('Last Checked',{exact:true}).waitFor();
  await details.getByText('Online duration',{exact:true}).waitFor();
  // The desktop panel deliberately overlays a wider area than its summary.
  // Measure the displayed panel and its fields, not the summary's scroll area.
  const panel=details.locator(':scope>div');
  await panel.scrollIntoViewIfNeeded();
  const bounds=await panel.evaluate(element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,viewport:innerWidth,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth,clippedFields:[...element.querySelectorAll('dt,dd,small,a')].filter(field=>{const rect=field.getBoundingClientRect();return rect.width<=0||rect.height<=0||rect.left<box.left-1||rect.right>box.right+1||field.scrollWidth>field.clientWidth+1;}).map(field=>field.textContent)};});
  assert.ok(bounds.left>=0&&bounds.right<=bounds.viewport+1&&bounds.scrollWidth<=bounds.clientWidth+1,'Monitoring details retain the diagnostic fields without horizontal clipping');
  assert.deepEqual(bounds.clippedFields,[],'All Monitoring diagnostic labels, values and links remain visibly inside the panel');
  assert.deepEqual((await metrics(page)).monitoringLinkProblems,[],'The open Monitoring link stays on one line inside its diagnostic panel and viewport');
  if(page.viewportSize().width>1200){
    const control=await row.locator('td[data-phone-field="ref-control"]').boundingBox();
    assert.ok(control&&bounds.right<=control.x+1,'The diagnostic panel opens away from Internet ON/OFF controls');
  }
  await details.locator('summary').click();
  assert.equal(await details.getAttribute('open'),null);
}
async function checkActionDialogs(page,name,label,readOnly=false){
  const row=page.locator('table.client-roster-table tbody>tr').first(),menu=row.locator('.list-row-actions');
  const start=await page.evaluate(()=>window.__fixtureRequests.length);
  for(const action of readOnly?['profile','message']:['profile','message','history','laser']){
    if(await menu.getAttribute('open')===null)await menu.locator('summary').click();
    if(readOnly)assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),['profile','message'],'Read-only staff can only read the profile and compose a message for the scoped phone');
    await menu.locator(`[data-roster-action="${action}"]`).click();
    const dialog=page.locator(`dialog[data-roster-dialog="${action}"]`);await dialog.waitFor({state:'visible'});
    if(action==='profile'){
      await dialog.locator('.roster-profile-fields').waitFor();assert.match(await dialog.innerText(),/Rafiqul Islam/);
      assert.equal(await dialog.locator('iframe').count(),0,'Profile content uses the bounded customer read instead of a frame blocked by production headers');
      if(readOnly){assert.doesNotMatch(await dialog.innerText(),/Monthly Bill|৳/,'The read-only profile response does not invent financial access');assert.equal(await dialog.locator('[data-menu-key="profile-generated-bills-tab"]').count(),0,'Generated Bills requires its independent financial permission');}
    }else if(action==='message'){
      await dialog.locator('textarea').waitFor();await dialog.locator('textarea').fill('Fixture message — do not send');
      const whatsapp=dialog.locator('[data-menu-key="client-message-whatsapp"]'),target=new URL(await whatsapp.getAttribute('href'));
      assert.equal(target.origin,'https://wa.me');assert.equal(target.pathname,'/8801712345670');assert.equal(target.searchParams.get('text'),'Fixture message — do not send');
      assert.equal(await whatsapp.getAttribute('rel'),'noopener noreferrer');
      assert.equal(await dialog.locator('[data-menu-key="client-message-send"]').count(),readOnly?0:1,'SMS gateway submission requires its independent permission');
    }else if(action==='history'){
      await dialog.locator('a[href*="payment-receipt"]').waitFor();
      assert.equal(await dialog.locator('a[href*="payment-receipt"]').getAttribute('href'),'/billing/payment-receipt?payment_id=1');
    }else{
      await dialog.getByText('Fixture OLT',{exact:true}).waitFor();assert.match(await dialog.innerText(),/-18\.4 dBm/);
      const before=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.url.startsWith('/api/nms')).length);
      await dialog.locator('[data-menu-key="refresh-laser"]').click();
      await dialog.getByText('Fixture OLT',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.url.startsWith('/api/nms')).length),before+1,'Refresh Laser repeats only the scoped read');
    }
    await assertMenuBounds(page,dialog,action+' dialog');
    if(await page.locator('.j-shell').getAttribute('data-theme')==='dark')assert.notEqual(await dialog.evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(255, 255, 255)','Portal dialogs inherit the dark shell palette');
    await page.screenshot({path:path.join(output,label+'-'+action+'-dialog.png'),fullPage:false});
    await dialog.locator('header button').first().click();await dialog.waitFor({state:'hidden'});await settleLayout(page);
    assert.equal(await menu.locator('summary').evaluate(element=>element===document.activeElement),true,'Closing a portal dialog returns focus to the visible Action trigger');
    await page.keyboard.press('Escape');
  }
  const requests=await page.evaluate(index=>window.__fixtureRequests.slice(index),start);
  assert.deepEqual(requests.filter(request=>!['GET','HEAD','LOADER'].includes(request.method)&&!['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(new URL(request.url, 'https://fixture.invalid').pathname)),[],'Opening the four customer dialogs performs no send, payment, scheduler or router mutation');
  assert.ok(requests.some(request=>request.url==='/api/customers?view=profile&customer_id=1'));
  assert.ok(requests.some(request=>request.url==='/api/sms-send?customer_id=1'));
}
async function checkVisibility(page, name) {
  const columns=page.locator('.list-columns');
  await columns.locator('summary').click();
  const server=columns.getByLabel('Server',{exact:true});
  await server.uncheck();await settleLayout(page);
  const compactBilling=name==='billing';
  const compactClient=name==='customers';
  const network='[data-phone-field="ref-optical"]';
  const groups=page.locator('table.client-roster-table '+network);
  assert.equal(await groups.count(),6,'The same permitted header and five network fields remain mounted');
  assert.equal(await page.locator('button[data-menu-key="client-optical-details"]:visible').count(),0,'Nested optical source markers honor Server visibility');
  assert.equal(await page.locator('.client-traffic-sparkline:visible').count(),0,'Nested traffic source markers honor Server visibility');
  assert.equal(await page.locator('a[data-menu-key="client-remote-ip"]:visible').count(),0,'Hiding the network source also hides derived remote-IP links');
  assert.equal(await page.locator('.client-remote-fallback:visible').first().innerText(),'rafiq1081','The PPPoE username remains readable when its network source is hidden');
  // The compact Client presentation puts separately controlled serial and
  // last-seen fields beside Server. Hide only those that were on, and
  // preserve their distinct defaults when restoring the group.
  const otherNetworkLabels=[];
  if(compactClient){
    for(const label of ['Device MAC / Serial','M.Status / Last Seen']){
      const setting=columns.getByLabel(label,{exact:true});
      if(await setting.count()&&await setting.isChecked()){otherNetworkLabels.push(label);await setting.uncheck();}
    }
  }
  assert.equal(await page.locator('table.client-roster-table '+network+':visible').count(),0,'Hiding every member hides the whole group');
  await page.reload();await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
  assert.equal(await page.locator('table.client-roster-table '+network+':visible').count(),0,'Saved visibility survives a reload');
  await page.locator('.list-columns>summary').click();await page.locator('.list-columns').getByLabel('Server',{exact:true}).check();
  for(const label of otherNetworkLabels)await columns.getByLabel(label,{exact:true}).check();
  await page.locator('.list-columns>summary').click();await settleLayout(page);
  assert.equal(await page.locator('table.client-roster-table tbody '+network+':visible').count(),5,'Restoring a source field restores every group');
  assert.equal(await page.locator('button[data-menu-key="client-optical-details"]:visible').count(),compactBilling?0:5,'Compact Billing keeps optical details inline without a network read trigger');
  await checkRemoteIpLinks(page);
  assert.equal(await page.locator('table.client-roster-table thead '+network+':visible').count(),1);
}
async function checkRemoteIpLinks(page) {
  const rows=page.locator('table.client-roster-table tbody>tr');
  for(const [index,text,href] of [[0,'rafiq1081','http://100.64.1.11/'],[2,'fatema3001','http://[2001:db8::13]/']]){
    const link=rows.nth(index).locator('a[data-menu-key="client-remote-ip"]:visible').filter({hasText:text});
    assert.equal(await link.count(),1);
    assert.equal(await link.innerText(),text,'The username itself is the live-IP link');
    assert.equal(await link.getAttribute('href'),href);
    assert.equal(await link.getAttribute('target'),'_blank');
    assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  }
  for(const index of [1,4])assert.equal(await rows.nth(index).locator('a[data-menu-key="client-remote-ip"]').count(),0,'Offline or stale observations never create a remote link');
  const addressLinks=rows.locator('.bl-router-addresses a[data-menu-key="client-remote-ip"]:visible');
  assert.equal((await rows.locator('a[data-menu-key="client-remote-ip"]:visible').count())-await addressLinks.count(),3);
  for(const addr of await addressLinks.all()){
    const observed=(await addr.innerText()).trim(), href=await addr.getAttribute('href');
    assert.equal(href,observed.includes(':')?'http://['+observed+']/':'http://'+observed+'/');
  }
  assert.equal(await rows.locator('svg[data-brand="whatsapp"]').count(),5,'Each permitted phone uses the real local WhatsApp icon');
}
async function checkDirectConnectionToggle(page,label){
  const row=page.locator('table.client-roster-table tbody>tr').first(),button=row.locator('button[role="switch"]');
  await button.scrollIntoViewIfNeeded();await row.locator('button[data-connection-state="on"]').waitFor();
  const confirmations=[],listener=dialog=>{confirmations.push(dialog.type());void dialog.dismiss();};page.on('dialog',listener);
  await button.click();await row.locator('button[data-connection-state="pending"]').waitFor();await settleLayout(page);
  const requests=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&new URL(request.url,location.origin).pathname==='/api/customer-connection-control'));
  assert.deepEqual(confirmations,[],'A single Internet ON/OFF click never opens a native confirmation');
  assert.equal(await page.locator('dialog[open]').count(),0,'A single Internet ON/OFF click never opens an application confirmation');
  assert.equal(requests.length,1,'One click submits one guarded router request');
  assert.deepEqual(requests[0].body,{customer_id:1,desired_state:'off',expected_version:7});
  if(await button.getAttribute('data-presence-in-switch')){
    assert.equal(await button.locator('.bl-switch-thumb').innerText(),'OFF');
    assert.equal(await button.locator('.bl-switch-thumb').evaluate(el=>getComputedStyle(el).borderTopStyle),'dashed','A queued OFF is not shown as acknowledged');
    assert.equal(await button.locator('.bl-switch-presence').innerText(),'Online','The observed session does not change when the request is queued');
  }else assert.equal(await button.locator('span').nth(1).evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(100, 116, 139)','A queued OFF request stays gray until the router acknowledges it');
  assert.equal(await row.locator('.connection-sync-toast').count(),0,'Queue acceptance never claims MikroTik Sync Completed');
  await page.screenshot({path:path.join(output,label+'-connection-pending.png'),fullPage:false});page.off('dialog',listener);
}
async function assertReceiveBrand(dialog,label){
  const palette=await dialog.evaluate(element=>{
    const style=node=>getComputedStyle(node);
    const theme=element.closest('.j-shell').dataset.theme;
    const title=element.querySelector('h2');
    const primary=element.querySelector('.quick-collect-sticky button[type="submit"]');
    const panel=element.querySelector('.quick-collect-customer');
    const entry=element.querySelector('input[type=month]');
    return {theme,heading:style(title).color,headingBg:style(title.closest("header")).backgroundColor,background:style(element).backgroundColor,body:style(element).color,
      accent:style(panel).borderInlineStartColor,cta:style(primary).backgroundColor,ctaInk:style(primary).color,
      ctaHovered:primary.matches(':hover'),entryLine:style(entry).borderTopColor,entryBg:style(entry).backgroundColor};
  });
  const expected=palette.theme==='dark'
    ? {heading:'rgb(255, 255, 255)',background:'rgb(25, 23, 41)',accent:'rgb(83, 204, 248)',hover:'rgb(152, 47, 153)'}
    : {heading:'rgb(255, 255, 255)',background:'rgb(255, 255, 255)',accent:'rgb(0, 152, 210)',hover:'rgb(112, 32, 113)'};
  for(const key of ['heading','background','accent'])assert.equal(palette[key],expected[key],label+' '+key+' matches logo palette');
  assert.equal(palette.cta,palette.ctaHovered?expected.hover:'rgb(140, 37, 142)');
  const lum=color=>color.match(/\d+/g).map(x=>Number(x)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>{const levels=[lum(a),lum(b)].sort((x,y)=>y-x);return(levels[0]+.05)/(levels[1]+.05);};
  for(const [fg,bg] of [[palette.heading,palette.headingBg],[palette.body,palette.background],[palette.ctaInk,palette.cta]])assert.ok(contrast(fg,bg)>=4.5,label+' text meets 4.5:1 contrast');
  assert.ok(contrast(palette.entryLine,palette.entryBg)>=3,label+' input outline meets 3:1 contrast');
}
async function openDailyReceive(page){
  await page.locator('.collection .receive-cta').click();
  await page.getByRole('dialog',{name:'Select customer for Receive Bill'}).getByRole('textbox').fill('Mamun');
  await page.locator('[data-collection-customer-result]').first().click();
}
async function checkSavedCollection(page,name,label){
  const rows=page.locator('table.client-roster-table tbody>tr'),paid=rows.first().locator('.billing-status-menu');
  await paid.locator('summary').click();await paid.locator('[data-menu-key="collect-payment-advance"]').click();
  let dialog=page.locator('dialog.quick-collect-dialog');await dialog.locator('[data-collection-invoice]').waitFor({state:'attached'});
  assert.equal(await dialog.locator('[data-collection-invoice]').inputValue(),'101','A paid customer keeps an exact existing invoice for advance allocation');
  assert.equal(await dialog.locator('[data-collection-print-invoice]').getAttribute('href'),'/billing/invoices/print?invoice_id=101&customer_id=1');
  assert.equal(await dialog.locator('[data-collection-invoice-month]').inputValue(),'2026-11','Paid starts with the true invoice month');
  assert.equal(await dialog.locator('[data-collection-amount]').inputValue(),'','A paid invoice does not prefill a fabricated amount');
  await dialog.locator('[data-collection-amount]').fill('125');
  assert.equal(await dialog.locator('[data-allocation="applied"]').innerText(),'৳0');
  assert.equal(await dialog.locator('[data-allocation="advance"]').innerText(),'৳125');
  await assertReceiveBrand(dialog,label);
  const note=dialog.locator('.quick-collect-note textarea');
  assert.equal(await note.getAttribute('required'),'','Paid Advance requires a reason');
  await dialog.locator('button[type="submit"]').click();
  assert.ok(await note.evaluate(element=>element===document.activeElement&&!element.validity.valid),'Blank Advance reason is blocked and focused');
  await note.fill('Advance requested by fixture customer');
  assert.equal(await dialog.locator('[data-collection-method]').inputValue(),'cash','Cash is the initial Advance method');
  for(const method of ['cash','bkash','nagad']){
    await dialog.locator('[data-collection-method]').selectOption(method);
    const picked=dialog.locator('[data-collection-method] option:checked');
    assert.equal(await picked.getAttribute('value'),method);
    assert.equal(await picked.textContent(),{cash:'Cash',bkash:'bKash',nagad:'Nagad'}[method]);
    assert.equal(await dialog.locator(`svg[data-brand="${method}"]`).count(),0,'No second visible label for the selected method');
  }
  const advanced=dialog.locator('.quick-collect-extra');
  assert.equal(await advanced.isVisible(),true);
  assert.match(await advanced.innerText(),/Received By/i);
  const receiver=advanced.locator('[data-collection-receiver]');
  assert.equal(await receiver.inputValue(),'19','Received By defaults to the authenticated staff');
  await receiver.selectOption('20');
  assert.equal(await receiver.inputValue(),'20','Already scoped staff can be selected');
  assert.equal(await dialog.locator('input[aria-label="Discount"]').count(),0,'Advance-only cannot apply discount');
  assert.match(await dialog.innerText(),/VAT is not tracked/);
  assert.equal(await advanced.isVisible(),true);
  const method=dialog.locator('[data-collection-method]');
  assert.equal(await method.inputValue(),'nagad','Unrelated receiver changes preserve the selected method');
  await method.selectOption('cash');
  assert.equal(await method.inputValue(),'cash');
  assert.equal(await method.locator('option').first().getAttribute('value'),'cash');
  assert.ok((await method.boundingBox()).height>=44);
  await page.screenshot({path:path.join(output,label+'-paid-advance.png'),fullPage:false});
  await dialog.locator('.quick-collect-close').click();await page.keyboard.press('Escape');
  const noInvoice=rows.nth(3).locator('.billing-status-button.no-invoice');
  assert.equal(await noInvoice.isEnabled(),true,'No invoice can open the authorized customer collection workflow');
  await noInvoice.click();dialog=page.locator('dialog.quick-collect-dialog');
  await dialog.locator('[data-menu-key="create-customer-bill"]').waitFor();
  assert.equal(await dialog.locator('form').count(),0,'A customer without any invoice cannot submit a fabricated invoice payment');
  assert.equal(await dialog.locator('[data-menu-key="create-customer-bill"]').getAttribute('href'),'/billing?customer_id=4');
  await page.screenshot({path:path.join(output,label+'-no-invoice.png'),fullPage:false});await dialog.locator('.quick-collect-close').click();
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url==='/api/payments').length),0,'Opening Paid and No invoice workflows does not submit a payment');
  if(name==='billing'){
    const url=new URL(page.url());url.searchParams.set('entry','other-month');await page.goto(url.href);
    await page.locator('table.client-roster-table tbody>tr').nth(3).locator('.billing-status-button.no-invoice').click();
    dialog=page.locator('dialog.quick-collect-dialog');
    await dialog.getByText('No eligible invoice for the selected month. Choose another month.',{exact:true}).waitFor();
    assert.equal(await dialog.locator('[data-collection-invoice-month]').inputValue(),'2026-11');
    assert.equal(await dialog.locator('form').count(),0,'No invoice from another month leaks into the selected month');
    const requestsBefore=await page.evaluate(()=>window.__fixtureRequests.length),collectionPageUrl=page.url();
    await dialog.locator('[data-collection-invoice-month]').fill('2026-10');
    await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='204');
    const requestReview=await page.evaluate(start=>{
      const boundary=new Set(['/billing/collections','/api/payments','/api/pay','/api/invoices','/billing/invoices/print']);
      const scopedIds=new Set((window.__fixtureSavedState?.rows||[]).map(row=>Number(row.id)));
      const interval=window.__fixtureRequests.slice(start);
      return {
        collection:interval.filter(request=>boundary.has(new URL(request.url,location.origin).pathname)).map(({url,method})=>({url,method})),
        unexpected:interval.filter(request=>{
          const target=new URL(request.url,location.origin);
          if(boundary.has(target.pathname))return false;
          if(request.method==='POST'&&['/api/session-heartbeat','/api/hrm/erp-page-view'].includes(target.pathname))return false;
          // Scrolling to this customer can hydrate another visible row's
          // authorized switch. It must remain a scoped, read-only request.
          if(request.method==='GET'&&target.pathname==='/api/customer-connection-control'&&window.__fixtureSavedState?.canReadNetwork&&scopedIds.has(Number(target.searchParams.get('customer_id'))))return false;
          return true;
        }).map(({url,method})=>({url,method}))
      };
    },requestsBefore);
    assert.deepEqual(requestReview.collection,[
      {url:'/billing/collections?customer_id=4&billing_period=2026-10&collection_request=1',method:'LOADER'}
    ],'Changing the month reads exactly the selected customer and period without submitting a payment');
    assert.deepEqual(requestReview.unexpected,[],'Month selection triggers no unexpected write or unscoped/denied read');
    assert.equal(page.url(),collectionPageUrl,'Changing the collection month stays on the current roster page');
    assert.equal(await dialog.locator('[data-collection-amount]').inputValue(),'400.00');
    assert.equal(await dialog.locator('[data-allocation="due"]').innerText(),'৳0');
    assert.equal(await dialog.locator('select[data-collection-invoice]').count(),0);await dialog.locator('.quick-collect-close').click();
  }
}
async function paletteMetrics(page) {
  return page.evaluate(()=>{const shell=document.querySelector('.j-shell'),active=document.querySelector('.j-sidebar a[aria-current="page"]');return{reference:shell.dataset.listReference||null,header:getComputedStyle(document.querySelector('.j-topbar')).backgroundColor,canvas:getComputedStyle(document.querySelector('.j-content')).backgroundColor,action:getComputedStyle(shell).getPropertyValue('--jos-action').trim(),active:active?{text:active.textContent,color:getComputedStyle(active).color,background:getComputedStyle(active).backgroundImage==='none'?getComputedStyle(active).backgroundColor:getComputedStyle(active).backgroundImage}:null};});
}
const updateCounts=page=>page.evaluate(()=>({updates:window.__fixtureUpdates.length,revalidations:window.__revalidations,invoiceReads:window.__fixtureRequests.filter(request=>request.method==='GET'&&new URL(request.url,location.origin).pathname==='/api/invoices'&&new URL(request.url,location.origin).searchParams.get('view')==='profile'&&new URL(request.url,location.origin).searchParams.get('customer_id')==='1'&&/^\d{4}-\d{2}$/.test(new URL(request.url,location.origin).searchParams.get('period')||'')).length}));
async function settleUpdates(page){await page.waitForFunction(()=>window.__fixtureRevalidationState==='idle');await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,120)));}
async function assertSingleUpdate(page,before,change){
  await page.waitForFunction(start=>window.__fixtureUpdates.length>start,before.updates);await settleUpdates(page);
  const after=await updateCounts(page);assert.equal(after.updates,before.updates+1,'One successful save publishes one deduplicated customer event');
  assert.equal(after.revalidations,before.revalidations+1,'The real shell performs one loader refresh without a loading/idle loop');
  const event=await page.evaluate(()=>window.__fixtureUpdates.at(-1));assert.equal(event.customerId,1);assert.equal(event.change,change);
  return after;
}
async function openProfileBills(page){
  const menu=page.locator('table.client-roster-table tbody>tr').first().locator('.list-row-actions');
  if(await menu.getAttribute('open')===null)await menu.locator('summary').click();
  await menu.locator('[data-roster-action="profile"]').click();
  const profile=page.locator('dialog[data-roster-dialog="profile"]');
  await profile.locator('[data-menu-key="profile-generated-bills-tab"]').click();
  const panel=profile.locator('[data-menu-key="customer-generated-bills"]');await panel.locator('tr[data-invoice-id="101"]').waitFor();
  return {profile,panel};
}
async function checkBillingSettingsWorkflow(page,label){
  const menu=page.locator('table.client-roster-table tbody>tr').first().locator('.list-row-actions');
  await menu.locator('summary').click();await menu.locator('[data-roster-action="extend-date"]').click();
  const dialog=page.locator('dialog.cbs-dialog');await dialog.locator('[data-billing-setting="expiry"]').waitFor();
  assert.equal(await dialog.locator('input[aria-label="Client code"]').inputValue(),'JBD-1001');
  assert.equal(await dialog.locator('input[aria-label="PPPoE username"]').inputValue(),'rafiq1081');
  assert.equal(await dialog.locator('[data-billing-setting="expiry"]').inputValue(),'2026-11-28');
  assert.equal(await dialog.locator('[data-billing-setting="vip"]').isChecked(),false);
  await dialog.locator('[data-billing-setting="remarks"]').fill('Fixture requested extension and VIP protection.');
  await dialog.locator('[data-billing-setting="expiry"]').fill('2026-12-05');
  await dialog.locator('[data-billing-setting="grace"]').fill('2026-12-07');
  await dialog.locator('[data-billing-setting="vip"]').check();
  assert.match(await dialog.innerText(),/Bills, dues and collections continue/);
  await assertMenuBounds(page,dialog,'Expiry/Grace/VIP editor');
  if(label.endsWith('dark'))assert.notEqual(await dialog.evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(255, 255, 255)');
  await page.screenshot({path:path.join(output,label+'-settings.png'),fullPage:false});
  const successfulPostsBefore=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length);
  let before=await updateCounts(page);await dialog.locator('[data-menu-key="save-billing-settings"]').click();
  await dialog.waitFor({state:'hidden'});await assertSingleUpdate(page,before,'billing-settings');
  assert.equal(await page.locator('dialog[open].cbs-dialog').count(),0,'A verified expiry/grace/VIP save closes its form automatically');
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length),successfulPostsBefore+1,'Successful settings save performs exactly one POST');
  // Closing the native modal must restore focus to the now-closed Action summary.
  await page.waitForFunction(element=>{
    const target=element.querySelector('summary');
    return !element.open&&!!target&&target===document.activeElement&&target.getBoundingClientRect().width>0&&target.getBoundingClientRect().height>0;
  },await menu.elementHandle(),{timeout:3000}).catch(error=>{
    throw new Error('Automatic close did not restore focus to the closed Action summary',{cause:error});
  });
  const saved=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).at(-1));
  assert.deepEqual(saved.body,{customer_id:1,version:'1'.padStart(64,'0'),changes:{expiry:'2026-12-05',graceUntil:'2026-12-07',isVip:true,remarks:'Fixture requested extension and VIP protection.'}});
  if(await menu.getAttribute('open')===null)await menu.locator('summary').click();
  await menu.locator('[data-roster-action="extend-date"]').click();await dialog.locator('[data-billing-setting="expiry"]').waitFor();
  assert.equal(await dialog.locator('[data-billing-setting="expiry"]').inputValue(),'2026-12-05');
  assert.equal(await dialog.locator('[data-billing-setting="grace"]').inputValue(),'2026-12-07');
  assert.equal(await dialog.locator('[data-billing-setting="vip"]').isChecked(),true);
  assert.equal(await dialog.locator('[data-billing-setting="remarks"]').inputValue(),'Fixture requested extension and VIP protection.');
  assert.equal(await dialog.locator('[data-menu-key="save-billing-settings"]').isDisabled(),true,'Reopening persisted, unchanged settings cannot post them twice');
  for(const outcome of ['conflict','unknown','missing']){
    await dialog.locator('[data-billing-setting="remarks"]').fill('Fixture '+outcome+' outcome');
    await page.evaluate(value=>window.__fixtureSettingsOutcome=value,outcome);before=await updateCounts(page);
    const count=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length);
    await dialog.locator('[data-menu-key="save-billing-settings"]').click();await dialog.locator('[data-menu-key="reload-billing-settings"]').waitFor();
    assert.equal(await dialog.isVisible(),true,'A '+outcome+' outcome keeps the settings form open for review');
    await assertMenuBounds(page,dialog,'Billing settings validation error');
    assert.equal(await dialog.locator('[data-menu-key="save-billing-settings"]').isDisabled(),true,'A '+outcome+' outcome requires an explicit reload');
    await settleUpdates(page);
    assert.equal((await updateCounts(page)).updates,before.updates,'Unverified settings do not publish a success');
    assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length),count+1,'No automatic settings retry');
    await dialog.locator('[data-menu-key="reload-billing-settings"]').click();await dialog.locator('[data-billing-setting="expiry"]').waitFor();
  }
  await dialog.locator('[data-menu-key="close-billing-settings"]').click();await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(element=>!element.open&&element.querySelector('summary')===document.activeElement,await menu.elementHandle(),{timeout:3000});
  await page.keyboard.press('Escape');
}
async function checkGeneratedBillsWorkflow(page,label){
  const {profile,panel}=await openProfileBills(page);
  await panel.locator('[data-menu-key="profile-generate-bill"]').click();
  let editor=page.locator('dialog[data-roster-dialog="bill-editor"]');await editor.waitFor({state:'visible'});
  await editor.locator('[data-menu-key="profile-bill-month"]').fill('2027-01');
  await editor.locator('[data-menu-key="profile-bill-due-date"]').fill('2027-01-28');
  await editor.locator('[data-menu-key="profile-bill-package"]').selectOption('2');
  await editor.locator('[data-menu-key="profile-bill-amount"]').fill('650');
  await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture January bill.');
  assert.equal(await editor.locator('[data-menu-key="profile-bill-update-service"]').count(),0,'Generating one invoice does not change the current package');
  await assertMenuBounds(page,editor,'Generated bill editor');await page.screenshot({path:path.join(output,label+'-generate-bill.png'),fullPage:false});
  let before=await updateCounts(page);await editor.locator('button[type="submit"]').click();
  const row=panel.locator('tr[data-invoice-id="1001"]');await row.waitFor();let after=await assertSingleUpdate(page,before,'invoice');
  assert.equal(after.invoiceReads,before.invoiceReads+1,'The matching invoice panel reloads once after generation');
  const created=await page.evaluate(()=>window.__fixtureRequests.find(request=>request.method==='POST'&&request.url==='/api/invoices'));
  assert.deepEqual(created.body,{customer_id:1,package_id:2,amount:650,notes:'Fixture January bill.',billing_period:'2027-01',due_date:'2027-01-28',notify:false});
  assert.equal(await panel.locator('input[type=month]').inputValue(),'2027-01','Viewing switches to the saved billing month');
  assert.equal(await panel.locator('tr[data-invoice-id="101"]').count(),0,'The other month is not loaded into the active view');
  assert.match(await row.innerText(),/2027-01/);assert.match(await row.innerText(),/Premium 50 Mbps/);assert.match(await row.innerText(),/650/);
  assert.match(await page.locator('table.client-roster-table tbody>tr').first().locator('.billing-status-button.partial').textContent(),/650/,'The authorized customer roster projection refreshes its new outstanding balance');
  await row.locator('[data-menu-key="profile-edit-generated-bill"]').click();editor=page.locator('dialog[data-roster-dialog="bill-editor"]');
  assert.equal(await editor.locator('[data-menu-key="profile-bill-month"]').isDisabled(),true,'An issued invoice keeps its original billing month');
  const current=editor.locator('[data-menu-key="profile-bill-update-service"]');assert.equal(await current.isChecked(),false,'Changing an invoice never silently changes current service');
  await editor.locator('[data-menu-key="profile-bill-amount"]').fill('725');await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture approved invoice revision.');
  await assertMenuBounds(page,editor,'Issued bill editor');await page.screenshot({path:path.join(output,label+'-edit-bill.png'),fullPage:false});
  before=await updateCounts(page);await editor.locator('button[type="submit"]').click();await editor.waitFor({state:'hidden'});await assertSingleUpdate(page,before,'invoice');
  let patch=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').at(-1));
  assert.deepEqual(patch.body,{customer_id:1,invoice_id:1001,package_id:2,amount:725,notes:'Fixture approved invoice revision.',expected_snapshot:'fixture-invoice-1001-1',update_current_package:false,expected_customer_snapshot:'fixture-customer-1-1'});
  assert.match(await row.innerText(),/725/);assert.match(await row.innerText(),/Fixture approved invoice revision/);
  await row.locator('[data-menu-key="profile-edit-generated-bill"]').click();editor=page.locator('dialog[data-roster-dialog="bill-editor"]');
  await editor.locator('[data-menu-key="profile-bill-update-service"]').check();await editor.locator('[data-menu-key="profile-bill-amount"]').fill('775');
  await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture explicitly changes future service.');
  assert.match(await editor.innerText(),/Future monthly charge: ৳900/);assert.match(await editor.innerText(),/Router synchronization runs separately/);
  before=await updateCounts(page);await editor.locator('button[type="submit"]').click();await editor.waitFor({state:'hidden'});await assertSingleUpdate(page,before,'package');
  patch=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').at(-1));
  assert.equal(patch.body.update_current_package,true);assert.equal(patch.body.expected_snapshot,'fixture-invoice-1001-1-next');assert.equal(patch.body.expected_customer_snapshot,'fixture-customer-1-1');
  assert.match(await panel.innerText(),/Current package updated; check the router sync state/);assert.doesNotMatch(await panel.innerText(),/MikroTik Sync Completed/);
  assert.match(await page.locator('table.client-roster-table tbody>tr').first().locator('[data-phone-field="ref-package"]').innerText(),/Premium 50 Mbps/,'The same-tab roster refreshes the explicitly changed current package');
  for(const outcome of ['conflict','unknown']){
    await row.locator('[data-menu-key="profile-edit-generated-bill"]').click();editor=page.locator('dialog[data-roster-dialog="bill-editor"]');
    await editor.locator('[data-menu-key="profile-bill-amount"]').fill(outcome==='conflict'?'800':'825');
    await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture '+outcome+' invoice response');
    await page.evaluate(value=>window.__fixtureInvoiceOutcome=value,outcome);before=await updateCounts(page);
    const count=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').length);
    await editor.locator('button[type="submit"]').click();await editor.locator('[role="alert"]').waitFor();
    await assertMenuBounds(page,editor,'Invoice conflict or unknown outcome');
    assert.equal(await editor.locator('button[type="submit"]').isDisabled(),true,'A '+outcome+' invoice outcome requires a fresh read');
    await settleUpdates(page);assert.equal((await updateCounts(page)).updates,before.updates,'An unverified invoice write never publishes success');
    assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').length),count+1,'No automatic invoice retry');
    await editor.locator('header button').click();await editor.waitFor({state:'hidden'});
    await panel.getByRole('button',{name:'Refresh List',exact:true}).click();
    await page.waitForFunction(start=>window.__fixtureRequests.filter(request=>request.method==='GET'&&new URL(request.url,location.origin).pathname==='/api/invoices'&&new URL(request.url,location.origin).searchParams.get('view')==='profile'&&new URL(request.url,location.origin).searchParams.get('customer_id')==='1'&&/^\d{4}-\d{2}$/.test(new URL(request.url,location.origin).searchParams.get('period')||'')).length>start,before.invoiceReads);await settleLayout(page);
  }
  assert.match(await row.innerText(),/825/,'An explicit read resolves an unknown save without repeating the write');
  await assertMenuBounds(page,profile,'Profile with generated bills');await page.screenshot({path:path.join(output,label+'-generated-bills.png'),fullPage:false});
  await profile.locator('header button').first().click();await profile.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&['/api/payments','/api/customer-connection-control','/api/sms-send'].includes(new URL(request.url,location.origin).pathname)).length),0,'Bill/settings edits do not create a payment, send a message or claim router completion');
}
async function checkUpdateChannels(page,peer){
  await Promise.all([page.waitForFunction(()=>window.__fixtureCustomerUpdates&&document.querySelector('table.client-roster-table')),peer.waitForFunction(()=>window.__fixtureCustomerUpdates&&document.querySelector('table.client-roster-table'))]);
  await Promise.all([settleLayout(page),settleLayout(peer)]);
  const before=await updateCounts(page),peerBefore=await updateCounts(peer);
  await page.evaluate(()=>window.__fixtureCustomerUpdates.publishCustomerUpdate(1,'invoice'));
  await page.waitForFunction(start=>window.__fixtureUpdates.length>start,before.updates);await peer.waitForFunction(start=>window.__fixtureUpdates.length>start,peerBefore.updates);
  await page.bringToFront();await peer.bringToFront();await Promise.all([settleUpdates(page),settleUpdates(peer)]);
  const local=await updateCounts(page),remote=await updateCounts(peer);
  assert.equal(local.updates,before.updates+1);assert.equal(remote.updates,peerBefore.updates+1,'BroadcastChannel and storage deliver one deduplicated cross-tab update');
  assert.equal(local.revalidations,before.revalidations+1);assert.equal(remote.revalidations,peerBefore.revalidations+1,'A cross-tab update refreshes the other route once');
  await page.evaluate(()=>{
    const update=window.__fixtureUpdates.at(-1),channel=new BroadcastChannel('jupiter-customer-updates');
    window.dispatchEvent(new CustomEvent('jupiter:customer-updated',{detail:update}));channel.postMessage(update);channel.close();
    localStorage.setItem('jupiter-customer-updates',JSON.stringify(update));localStorage.removeItem('jupiter-customer-updates');
    for(const invalid of [{...update,nonce:'stale',at:0},{...update,nonce:'wrong-customer',customerId:-1},{...update,nonce:'wrong-kind',change:'secret'}])window.dispatchEvent(new CustomEvent('jupiter:customer-updated',{detail:invalid}));
  });
  await Promise.all([settleUpdates(page),settleUpdates(peer)]);
  assert.deepEqual(await updateCounts(page),local,'Duplicate and invalid events do not cause a same-tab revalidation loop');
  assert.deepEqual(await updateCounts(peer),remote,'The duplicate cross-tab delivery does not refresh again');
}

/* #826: render both real form components with synthetic loader data. Only
 * server operations, router hooks and translations are mocked. Browser checks
 * use the production form CSS; no customer or network request is submitted. */
async function verifyClientFormParity(browser) {
  const vm=require('node:vm'),ts=require('typescript'),React=require('react');
  const {renderToStaticMarkup}=require('react-dom/server');
  let loaderData;
  const modules=new Map();
  const router={
    useLoaderData:()=>loaderData,useActionData:()=>undefined,
    useFetcher:()=>({state:'idle',data:undefined,submit(){throw Error('Unexpected submission');}}),
    useRevalidator:()=>({state:'idle',revalidate(){throw Error('Unexpected revalidation');}}),
    useNavigate:()=>()=>{throw Error('Unexpected navigation in read-only client form fixture');},
    Link:({to,children,...props})=>React.createElement('a',{href:to,...props},children),
    Form:({children,...props})=>React.createElement('form',props,children),
  };
  function load(relative){
    const absolute=path.resolve(repo,relative);
    if(modules.has(absolute))return modules.get(absolute);
    const exports={};modules.set(absolute,exports);
    const code=ts.transpileModule(fs.readFileSync(absolute,'utf8'),{
      fileName:absolute,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}
    }).outputText;
    vm.runInNewContext(code,{exports,console,Date,URL,Response,crypto:globalThis.crypto,require(specifier){
      if(specifier==='react'||specifier==='react/jsx-runtime'||specifier==='react-dom')return require(specifier);
      if(specifier==='react-router')return router;
      if(specifier.endsWith('/use-ui-language'))return {useUiLanguage:()=>({language:'en',t:value=>value})};
      if(specifier.endsWith('.css'))return {};
      // Server-only imports are unused in this render. A submit is impossible.
      if(specifier.includes('.server')||specifier.endsWith('/db')||specifier.endsWith('/customer-entry-storage')||specifier.endsWith('/customers.new'))return {};
      if(!specifier.startsWith('.'))throw Error('Unexpected form render import: '+specifier);
      const base=path.resolve(path.dirname(absolute),specifier);
      const file=[base,base+'.ts',base+'.tsx'].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
      if(!file)throw Error('Missing form render dependency: '+specifier);
      return load(file);
    }},{filename:absolute});
    return exports;
  }
  const entry=load('app/lib/customer-entry.ts');
  const add=load('app/routes/customers.new.tsx').default;
  const edit=load('app/routes/customers.$customerId.edit.tsx').default;
  const custom={id:'custom_11111111-1111-4111-8111-111111111111',label:'Fixture installation note',section:'identity',kind:'text',hidden:false,rule:'optional',source:'',equals:''};
  const layout={revision:4,sections:entry.initialSections,fields:[...entry.initialFields.map(f=>f.id==='special_note'?{...f,hidden:true}:f),custom]};
  const packages=[{id:1,name:'Fixture 20 Mbps',speed_mbps:20,price:1000,profile_name:'fixture',server_name:'Fixture router'}];
  const zones=[{id:10,name:'Fixture zone'}],subZones=[{id:20,parent_id:10,name:'Fixture sub-zone'}],boxes=[{id:30,parent_id:20,sub_zone_id:20,zone_id:10,name:'Fixture box'}];
  const publishedSections=[{key:'fixture',label:{en:'Fixture details',bn:'Fixture details'},visible:true,fields:[{key:'fixture_note',label:{en:'Fixture note',bn:'Fixture note'},source:'custom',type:'text',visible:true,required:false,width:1}]}];
  const shared={layout,used:[],canManageFields:true,canManageLocations:true,packages,zones,subZones,boxes,configOptions:[],publishedSections};
  loaderData={...shared,billingMonth:'2026-11',canEditMonthlyBill:true,staff:['Fixture employee']};
  const addHtml=renderToStaticMarkup(React.createElement(add));
  const visibleLayout={...layout,fields:layout.fields.map(f=>f.id==='special_note'?{...f,hidden:false}:f)};
  const addData=loaderData;
  loaderData={...addData,layout:visibleLayout};
  const visibleAddHtml=renderToStaticMarkup(React.createElement(add));
  loaderData={...shared,entryLayout:layout,publishedValues:{fixture_note:'Existing note'},publishedRevision:'fixture',
    customer:{id:1,name:'Fixture Customer',phone:'01700000000',mobile_number:'01700000001',client_code:'FIXTURE-1',username:'fixture-1',protocol_type:'pppoe',package_id:1,monthly_bill:850,box_id:30,billing_status:'active',client_type:'Regular',status:'active',client_profile:'Home',connection_date:'2026-11-01',date_of_birth:'2000-05-24',expire_date:'2026-12-01',billing_start_month:'2026-11',billing_day:1,assigned_to:'Fixture employee',latitude:23.81,longitude:90.41,custom_form_data:JSON.stringify({[custom.id]:'Existing cabinet'})},
    selectedZoneId:10,selectedSubZoneId:20,staff:[{id:1,name:'Fixture employee'}],routerOptions:[],hasPppoeSecret:true,canViewSensitiveDocuments:false,canViewKyc:false,kycDocuments:[],onboardingConsents:[],nidBackAvailable:false,nidBackUnavailable:false,canToggle:false,canInternet:false};
  const editHtml=renderToStaticMarkup(React.createElement(edit));
  loaderData={...loaderData,entryLayout:visibleLayout,customer:{...loaderData.customer,registration_form_no:'FIXTURE-REG',special_note:'Existing fixture remarks'}};
  const visibleEditHtml=renderToStaticMarkup(React.createElement(edit));
  const css=['ui-customizer.css','jupiter-reference-ui.css','jupiter-brand.css','erp-responsive.css','client-list-shell.css'].map(name=>fs.readFileSync(path.join(repo,'app/styles',name),'utf8')).join('\n');
  for(const width of [1440,390,360])for(const theme of ['light','dark']){
    const snapshots={};
    for(const [mode,html] of [['add',addHtml],['edit',editHtml]]){
      const page=await browser.newPage({viewport:{width,height:width>1000?960:844},deviceScaleFactor:1});
      try{
        await page.route('**/*',route=>route.abort());
        await page.setContent('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;max-width:100%;box-sizing:border-box}*,*:before,*:after{box-sizing:border-box}'+css+'</style></head><body><div class="j-shell" data-theme="'+theme+'">'+html+'</div></body></html>');
        await settleLayout(page);
        const dob=page.locator('input[name="date_of_birth"]');
        const ageLabel=dob.locator('..').locator('[aria-live="polite"]');
        if(mode==='edit'){
          assert.equal(await dob.inputValue(),'2000-05-24');
          assert.match(await ageLabel.textContent(),/^Age: \d+ years?, \d+ months?, \d+ days?$/);
        }else{
          assert.equal(await dob.inputValue(),'');
          assert.equal(await ageLabel.count(),0);
        }
        const metric=await page.evaluate(()=>{
          const form=document.querySelector('main.new-customer-page form');
          const cards=[...form.querySelectorAll(':scope>.new-customer-card')];
          const controls=['name','phone','client_code','username','package_id','billing_day'].map(name=>{
            const element=form.querySelector('[name="'+name+'"]'),style=getComputedStyle(element);
            return {name,border:style.borderRadius,font:style.fontSize,background:style.backgroundColor,height:style.minHeight};
          });
          return {sections:cards.map(card=>({tone:card.dataset.tone,title:card.querySelector('header h2').textContent,columns:getComputedStyle(card.querySelector('.registration-grid')).gridTemplateColumns.split(' ').length})),
            controls,documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,
            save:form.querySelector('button[type="submit"]').textContent.trim(),forms:document.querySelectorAll('main.new-customer-page form').length,
            name:form.querySelector('[name="name"]').value,packageId:form.querySelector('[name="package_id"]').value,
            secret:form.querySelector('[name="pppoe_secret"]').value,hiddenNote:!!form.querySelector('[name="special_note"]'),
            custom:form.querySelector('[name="custom_11111111-1111-4111-8111-111111111111"]').value,
            published:form.querySelector('[name="ui_field.fixture_note"]').value};
        });
        snapshots[mode]=metric;
        await page.screenshot({path:path.join(output,'client-form-'+mode+'-'+width+'-'+theme+'.png'),fullPage:true});
        assert.equal(metric.forms,1,'One multipart form per route');
        assert.equal(metric.hiddenNote,false,'Both forms honor hidden fields');
        assert.equal(metric.secret,'','Existing secret must never be prefilled in plaintext');
        assert.equal(metric.save,'Save & Exit');
        assert.ok(metric.documentWidth<=width+1&&metric.bodyWidth<=width+1,mode+' form must fit viewport at '+width+' '+theme);
      }finally{await page.close();}
    }
    assert.deepEqual(snapshots.edit.sections,snapshots.add.sections,'Configured section order and responsive columns match');
    assert.deepEqual(snapshots.edit.controls,snapshots.add.controls,'Common form controls have the same visual CSS');
    assert.equal(snapshots.edit.name,'Fixture Customer');
    assert.equal(snapshots.edit.packageId,'1');
    assert.equal(snapshots.edit.custom,'Existing cabinet');
    assert.equal(snapshots.edit.published,'Existing note');
    console.log('PASS actual Add/Edit form parity '+width+' '+theme);
  }
  // Exercise the actual existing forms and stylesheet, not a hand-drawn preview.
  for(const width of [1440,800,390])for(const theme of ['light','dark']){
    const page=await browser.newPage({viewport:{width,height:900},deviceScaleFactor:1});
    try{
      await page.route('**/*',route=>route.abort());
      for(const [mode,html] of [['add',visibleAddHtml],['edit',visibleEditHtml]]){
        await page.setContent('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;max-width:100%;box-sizing:border-box}*,*:before,*:after{box-sizing:border-box}'+css+'</style></head><body><div class="j-shell" data-theme="'+theme+'">'+html+'</div></body></html>');
        await settleLayout(page);
        const metric=await page.evaluate(()=>{
          const form=document.querySelector('main.new-customer-page form');
          const reg=form.querySelector('[name="registration_form_no"]').closest('.client-form-field');
          const note=form.querySelector('[name="special_note"]').closest('.client-note');
          const kyc=form.querySelector('.client-identity-check'),uploads=form.querySelector('[data-tone="identity"] .client-upload-row');
          const rect=el=>{const b=el.getBoundingClientRect();return {x:b.x,y:b.y,right:b.right,bottom:b.bottom,width:b.width}};
          return {adjacent:reg.nextElementSibling===note,reg:rect(reg),note:rect(note),kyc:rect(kyc),uploads:rect(uploads),columns:getComputedStyle(reg.parentElement).gridTemplateColumns.split(' ').length,kycCount:form.querySelectorAll('.client-identity-check').length,notes:form.querySelectorAll('[name="special_note"]').length,value:note.querySelector('textarea').value,regValue:reg.querySelector('input').value,documentWidth:document.documentElement.scrollWidth};
        });
        const label=mode+' '+width+' '+theme;
        assert.equal(metric.adjacent,true,label+' Remarks directly follows registration');
        assert.equal(metric.kycCount,1);assert.equal(metric.notes,1);
        assert.ok(metric.kyc.y>=metric.uploads.bottom-1,label+' intact KYC block stays after upload row');
        assert.ok(metric.documentWidth<=width+1,label+' no page overflow');
        if(metric.columns>1){
          assert.ok(Math.abs(metric.note.y-metric.reg.y)<=1,label+' Remarks shares registration row');
          assert.ok(metric.note.x>=metric.reg.right-1,label+' Remarks sits beside registration');
          assert.ok(metric.note.width>=metric.reg.width-1,label+' fills available field width');
        }else assert.ok(metric.note.y>=metric.reg.bottom-1,label+' narrow form stacks naturally');
        assert.equal(metric.value,mode==='edit'?'Existing fixture remarks':'');
        assert.equal(metric.regValue,mode==='edit'?'FIXTURE-REG':'');
        await page.screenshot({path:path.join(output,'client-remarks-'+mode+'-'+width+'-'+theme+'.png'),fullPage:true});
        console.log('PASS registration and Remarks placement '+label+' '+JSON.stringify(metric));
      }
    }finally{await page.close();}
  }
}

async function main() {
  const built = await buildPreview(output);
  const { server, origin } = await serve();
  const all = [], failures = [];
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    // Exact-phone density/scroll test uses 13 synthetic clients and includes both localized long names.
    for(const width of [360,390,853,980])for(const theme of ['light','dark'])for(const name of ['customers','billing','monitoring']){
      const page=await browser.newPage({viewport:{width,height:844},hasTouch:true});
      try{
        await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
        await page.goto(`${origin}/?page=${name}&theme=${theme}&scenario=phone-density`);
        await page.locator('.roster-phone-table tbody>tr').first().waitFor();await settleLayout(page);
        const view=await page.locator('.roster-phone-table').evaluate(el=>{
          const table=el.querySelector('table'),rows=[...table.querySelectorAll('tbody>tr')];
          window.scrollBy(0,el.getBoundingClientRect().top-78);
          const visible=rows.filter(row=>{const b=row.getBoundingClientRect();return b.top>=60&&b.bottom<=innerHeight;}).length;
          return {rows:rows.length,visible,fit:document.documentElement.scrollWidth<=innerWidth+1,
            table:getComputedStyle(table).display,scroll:el.scrollWidth>el.clientWidth,
            documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,viewport:innerWidth,
            wrapperWidth:el.clientWidth,wrapperScrollWidth:el.scrollWidth,tableWidth:table.getBoundingClientRect().width,overflowX:getComputedStyle(el).overflowX,
            offenders:[...document.querySelectorAll('.j-content > main > *, .j-topbar > *')].filter(node=>{const r=node.getBoundingClientRect();return r.right>innerWidth+1||r.left<-1}).slice(0,8).map(node=>({tag:node.tagName,cls:node.className,left:node.getBoundingClientRect().left,right:node.getBoundingClientRect().right})),
            switches:rows.map(row=>row.querySelectorAll('button[role="switch"]').length),
            touches:rows.flatMap(row=>[...row.querySelectorAll('button[role="switch"],.billing-status-button,.list-row-actions>summary')].map(el=>el.getBoundingClientRect().height))};
        });
        assert.equal(view.rows,13);assert.ok(view.visible>=10,JSON.stringify(view));
        assert.equal(view.table,'table');
        assert.ok(view.fit&&view.bodyWidth<=width+1,'No page-wide overflow: '+JSON.stringify(view));
        assert.ok(['auto','scroll'].includes(view.overflowX),'Table overflow remains locally scrollable: '+JSON.stringify(view));
        // Narrow phones must scroll. On wider viewports, a fully fitting table
        // needs no horizontal scrollbar, but every column must remain reachable.
        if(width<=600||view.tableWidth>view.wrapperWidth+1)assert.ok(view.scroll,'All table columns remain reachable: '+JSON.stringify(view));
        assert.ok(view.switches.every(count=>count===1)&&view.touches.every(height=>height>=44));
        const toolbar=page.locator('[data-roster-sync-toolbar]');
        if(await toolbar.count()){
          assert.equal(await toolbar.locator('[data-menu-key="sync-all-clients"]').count(),1);
          assert.equal(await toolbar.locator('[data-menu-key="sync-selected-clients"]').count(),1);
          assert.equal(await toolbar.locator('[data-menu-key="sync-selected-clients"]').isDisabled(),true,'Selection sync starts disabled without selected clients');
          assert.ok(await toolbar.locator('[data-menu-key="sync-all-clients"]').isVisible(),'Sync All is not hidden in the action menu');
        }
        await page.screenshot({path:path.join(output,`phone-grid-${name}-${width}-${theme}.png`)});
        console.log('PASS phone table',name,width,theme);
      }finally{await page.close();}
    }
    // Use an entirely synthetic image served by the isolated browser fixture.
    // Opening a photo must never navigate or trigger the row's action/checkbox.
    for(const width of [390,1908])for(const name of ['customers','billing','monitoring'])for(const theme of ['light','dark']){
      const page=await browser.newPage({viewport:{width,height:844},hasTouch:width===390});
      try{
        await page.route('**/*',route=>{
          const url=new URL(route.request().url());
          if(url.origin!==origin)return route.abort();
          if(/^\/api\/customer-documents\/\d+\/photo$/.test(url.pathname))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="500" height="400"><rect width="500" height="400" fill="#dde5f0"/><circle cx="250" cy="200" r="100" fill="#264b7c"/></svg>'});
          if(['/customers','/billing/list','/network/online-clients'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Native GET fixture</title>'});
          return route.continue();
        });
        await page.goto(origin+'/?page='+name+'&theme='+theme+'&scenario=phone-density&photos=demo');
        const photo=page.locator('button.roster-photo-trigger').first();
        await photo.waitFor({state:'visible'});
        await photo.locator('img').evaluate(image=>image.decode());
        const presence=photo.locator('..').locator('.roster-phone-presence-dot');
        await presence.waitFor({state:'visible'});
        const presenceGeometry=await presence.evaluate(dot=>{
          const p=dot.closest('.roster-phone-avatar-tools').querySelector('.bl-code-avatar').getBoundingClientRect();
          const d=dot.getBoundingClientRect();
          return {w:d.width,h:d.height,y:d.top,photoBottom:p.bottom,tone:dot.dataset.tone,label:dot.getAttribute('aria-label')};
        });
        assert.ok(presenceGeometry.w>=10&&presenceGeometry.h>=10&&presenceGeometry.y>=presenceGeometry.photoBottom-1,
          name+' status dot must be visible below the photo: '+JSON.stringify(presenceGeometry));
        assert.ok(['online','offline','unknown'].includes(presenceGeometry.tone)&&presenceGeometry.label,'Presence has a real state and accessible label');
        const crop=await photo.evaluate(button=>{const img=button.querySelector('img'),a=button.getBoundingClientRect(),b=img.getBoundingClientRect();return {w:a.width,h:a.height,iw:b.width,ih:b.height,dx:b.left-a.left,dy:b.top-a.top,fit:getComputedStyle(img).objectFit,radius:getComputedStyle(button).borderTopLeftRadius};});
        assert.ok(Math.abs(crop.w-crop.h)<1,'In-row photo trigger stays square');
        if(width>1100){
          assert.equal(crop.w,40,'Desktop photo is larger but remains round');
          const sizing=await page.locator('table.client-roster-table').first().evaluate(table=>{
            const size=el=>el?Number.parseFloat(getComputedStyle(el).fontSize):0;
            return {header:size(table.querySelector('th[data-phone-field="ref-contact"]')),name:size(table.querySelector('.roster-name')),
              text:size(table.querySelector('.roster-phone-ref-line')),weight:Number(getComputedStyle(table.querySelector('.roster-phone-ref-line')).fontWeight),status:size(table.querySelector('button[data-presence-in-switch]>.bl-switch-presence'))};
          });
          assert.ok(sizing.header>=13&&sizing.name>=15&&sizing.text>=13&&sizing.weight>=600&&sizing.status>=12,name+' desktop readability: '+JSON.stringify(sizing));
          await page.screenshot({path:path.join(output,`desktop-readable-${name}-${theme}.png`)});
        }else assert.ok(crop.w>=18&&crop.w<=32,'Phone photo remains compact');
        assert.ok(Math.abs(crop.iw-crop.w)<1&&Math.abs(crop.ih-crop.h)<1&&Math.abs(crop.dx)<1&&Math.abs(crop.dy)<1,'The image is anchored to its own avatar, not the entire identity cell');
        assert.equal(crop.radius,'50%');assert.equal(crop.fit,'cover');
        const locationBefore=page.url();
        const pageCount=page.context().pages().length;
        await photo.click();
        const dialog=page.locator('dialog.roster-photo-dialog[open]');
        await dialog.waitFor({state:'visible'});
        const full=dialog.locator('img.roster-photo-full');
        await full.evaluate(image=>image.decode());
        assert.ok((await full.boundingBox()).width>(await photo.boundingBox()).width*3,'Photo preview is substantially larger than thumbnail');
        assert.equal(page.url(),locationBefore);assert.equal(page.context().pages().length,pageCount,'No page or tab opens');
        assert.equal(await dialog.evaluate(node=>{const css=getComputedStyle(node);return css.backgroundColor==='rgba(0, 0, 0, 0)'&&css.borderTopWidth==='0px';}),true,'The photo overlay is frameless');
        const stage=dialog.locator('.roster-photo-stage');
        await stage.focus();
        await page.keyboard.press('+');
        assert.equal(await full.evaluate(image=>image.style.transform),'scale(1.25)','The photo can be zoomed from the keyboard');
        await page.keyboard.press('Escape');
        await dialog.waitFor({state:'detached'});
        assert.equal(page.url(),locationBefore);
        assert.equal(await photo.evaluate(element=>document.activeElement===element),true,'Focus returns to the thumbnail');
        const searchForm=page.locator('form.roster-table-search');
        const search=searchForm.locator('input[type="search"]');
        await search.fill('Fixture client');
        const routePath=name==='customers'?'/customers':name==='billing'?'/billing/list':'/network/online-clients';
        await searchForm.locator('button[type="submit"]').click();
        const global=page.locator('dialog.j-global-search[open]');
        await global.waitFor({state:'visible'});
        assert.equal(await global.locator('input[type="search"]').inputValue(),'Fixture client');
        await global.locator('.j-global-results a[href="/customers/1"]').waitFor({state:'visible'});
        const requests=await page.evaluate(()=>window.__fixtureRequests);
        const searches=requests.filter(request=>request.url==='/api/erp-search');
        assert.equal(searches.length,1,'The roster launches one read-only Global Search request');
        assert.equal(searches[0].method,'POST');
        assert.equal(searches[0].body.q,'Fixture client');
        assert.equal(page.url(),locationBefore,'Global Search opens in-page without leaving the table');
        const local=global.locator('.j-global-local');
        const requestPromise=page.waitForRequest(request=>new URL(request.url()).pathname===routePath&&request.isNavigationRequest());
        await local.click();
        const request=await requestPromise;
        assert.equal(request.method(),'GET');assert.equal(new URL(request.url()).searchParams.get('q'),'Fixture client');
        assert.equal(new URL(request.url()).searchParams.has('page'),false,'Local search begins from the first page');
        console.log('PASS same-page photo, Global Search and explicit local GET',name,width,theme);
      }finally{await page.close();}
    }
    // The actual new router settings and compact control-panel routes, using
    // the same isolated fixture renderer. Never connect to a production router.
    for(const width of [1536,390,980])for(const theme of ['light','dark']){
      // 980px portrait touch viewport also covers a phone requesting desktop layout.
      const page=await browser.newPage({viewport:{width,height:width===980?1440:width>1000?900:844},hasTouch:width!==1536,deviceScaleFactor:1});
      const label='network-reference-'+width+'-'+theme,errors=[],external=[];
      page.setDefaultTimeout(10000);
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>{
        if(new URL(route.request().url()).origin===origin)return route.continue();
        // Existing ERP typography requests a static Google Fonts stylesheet.
        // Keep it blocked in the offline fixture, just like every external
        // request; only this exact stylesheet is an expected attempt.
        const request=route.request();
        if(!(request.method()==='GET'&&request.resourceType()==='stylesheet'&&request.url()==='https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Hind+Siliguri:wght@400;500;600;700&display=swap'))external.push(request.url());
        return route.abort();
      });
      try{
        await page.goto(origin+'/?page=router-settings&theme='+theme);
        if(width===980){
          const sidebar=page.locator('.j-sidebar');
          const toggle=page.locator('.j-menu-toggle');
          await sidebar.waitFor({state:'hidden'});
          assert.equal(await toggle.getAttribute('aria-expanded'),'false','Closed tablet drawer must not cover page controls');
          await toggle.click();
          await sidebar.waitFor({state:'visible'});
          assert.equal(await toggle.getAttribute('aria-expanded'),'true');
          await page.locator('.j-sidebar-backdrop').click({position:{x:width-20,y:100}});
          await sidebar.waitFor({state:'hidden'});
          assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        }
        const inventory=page.locator('.nm-router-inventory .nm-router-table');
        await inventory.waitFor({state:'visible'});
        await settleLayout(page);
        const routerLayout=await inventory.evaluate(table=>{
          const row=table.querySelector('tbody tr'),first=row.querySelector('td'),action=row.querySelector('td:last-child button');
          const wrap=table.parentElement,cardMode=matchMedia('(max-width:760px), (hover:none) and (pointer:coarse) and (orientation:portrait)').matches;
          return {cardMode,display:getComputedStyle(row).display,font:parseFloat(getComputedStyle(first).fontSize),actionHeight:action?.getBoundingClientRect().height??0,tableWidth:table.getBoundingClientRect().width,wrapWidth:wrap.clientWidth,wrapScrollWidth:wrap.scrollWidth,labels:[...row.cells].map(cell=>cell.dataset.label),docWidth:document.documentElement.scrollWidth,viewport:innerWidth};
        });
        assert.equal(routerLayout.labels.length,7,'All original inventory columns retained');
        assert.ok(routerLayout.labels.every(Boolean),'Every router card field has a label');
        assert.ok(routerLayout.font>=14,'Inventory text stays readable');
        if(routerLayout.cardMode){
          assert.equal(routerLayout.display,'grid','Touch/phone inventory uses individual cards');
          assert.ok(routerLayout.tableWidth<=routerLayout.wrapWidth+1,'Router cards fit their container');
          assert.ok(routerLayout.actionHeight>=44,'Phone actions have touch-friendly height');
        }else{
          assert.equal(routerLayout.display,'table-row','Desktop keeps the inventory table');
          assert.ok(routerLayout.wrapScrollWidth>=routerLayout.wrapWidth,'Wide table has a local scrolling container');
        }
        assert.ok(routerLayout.docWidth<=routerLayout.viewport+1,'Router inventory does not widen the page');
        await page.screenshot({path:path.join(output,label+'-router-inventory.png')});
        await page.locator('button[name="mikrotik-open-connection"]').click();
        const dialog=page.locator('dialog.nm-router-dialog');
        await dialog.waitFor({state:'visible'});
        await settleLayout(page);
        assert.equal(await dialog.locator('input[name="port"]').inputValue(),'8729');
        const picker=dialog.locator('.nm-transport-picker');
        assert.equal(await picker.count(),1,'Exactly one transport picker is present');
        assert.equal(await picker.locator('button[data-connection-mode]').count(),3,'API, API-SSL and HTTPS Agent are all visible choices');
        for(const mode of ['api','api-ssl','https-agent'])assert.equal(await picker.locator('[data-connection-mode="'+mode+'"]').isVisible(),true);
        await dialog.locator('input[name="name"]').fill('New fixture router');
        await picker.locator('[data-connection-mode="api"]').click();
        assert.equal(await dialog.locator('[data-connection-mode="api"]').getAttribute('aria-pressed'),'true');
        assert.equal(await dialog.locator('#nm-direct-router-form').count(),0,'Plain API does not submit through direct TLS form');
        assert.equal(await dialog.locator('input[name="name"]').inputValue(),'New fixture router');
        assert.equal(await dialog.locator('input[name="name"]').getAttribute('form'),'nm-oracle-router-form');
        assert.equal(await dialog.locator('#nm-oracle-router-form select[name="router_id"]').count(),0,'New API registration never selects a saved router');
        await dialog.locator('[data-connection-mode="https-agent"]').click();
        assert.equal(await dialog.locator('[data-connection-mode="https-agent"]').getAttribute('aria-pressed'),'true');
        assert.equal(await dialog.locator('input[name="name"]').inputValue(),'New fixture router');
        assert.equal(await dialog.locator('input[name="name"]').getAttribute('form'),'nm-https-router-form');
        await dialog.locator('[data-connection-mode="api-ssl"]').click();
        assert.equal(await dialog.locator('[data-connection-mode="api-ssl"]').getAttribute('aria-pressed'),'true');
        assert.equal(await dialog.locator('input[name="port"]').inputValue(),'8729','Selecting API-SSL exposes its original custom-port input');

        const box=await dialog.boundingBox(),footer=await dialog.locator('.nm-dialog-footer').boundingBox();
        assert.ok(box&&footer&&box.x>=-1&&box.x+box.width<=width+1&&footer.y+footer.height<=page.viewportSize().height+1,'Modal and footer stay inside viewport');
        if(width!==1536){
          assert.ok(box.width>=width-2&&box.height>=page.viewportSize().height-2,'Phone settings use the full available screen');
          const font=await dialog.locator('input[name="port"]').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
          assert.ok(font>=16,'Readable phone input text');
        }
        const advanced=dialog.locator('[data-section-key="mikrotik-advanced-router-settings"]');
        assert.equal(await advanced.evaluate(el=>el.open),false,'Advanced options start collapsed');
        await advanced.locator(':scope > summary').click();
        const preset=dialog.locator('select[name="collection_on"]');
        assert.equal(await preset.inputValue(),'off');
        await preset.selectOption('on');
        assert.equal(await page.locator('#nm-direct-router-form').evaluate(el=>new FormData(el).get('collection_on')),'on','Discovery preset still submits with the original form');
        await preset.selectOption('off');
        await dialog.locator('.nm-dialog-body').evaluate(el=>el.scrollTop=el.scrollHeight);
        await dialog.locator('.nm-dialog-x').click();
        await dialog.waitFor({state:'hidden'});
        await page.locator('button[name="mikrotik-open-connection"]').click();
        await dialog.waitFor({state:'visible'});
        await settleLayout(page);
        assert.equal(await dialog.locator('.nm-dialog-body').evaluate(el=>el.scrollTop),0,'Reopened settings start at the first fields');
        await dialog.locator('input[name="port"]').fill('2207');
        assert.equal(await dialog.locator('input[name="port"]').inputValue(),'2207');
        await page.screenshot({path:path.join(output,label+'-add-router.png')});
        await dialog.locator('.nm-dialog-x').click();
        await dialog.waitFor({state:'hidden'});
        await page.locator('.nm-router-inventory tbody tr').first().getByRole('button',{name:'Edit',exact:true}).click();
        await dialog.waitFor({state:'visible'});
        assert.equal(await advanced.evaluate(el=>el.open),false,'Edit opens the compact form without expanding advanced settings');
        assert.equal(await dialog.locator('.nm-failover-settings').count(),0);
        assert.equal(await dialog.locator('.router-collection-grid').count(),0);
        await page.screenshot({path:path.join(output,label+'-edit-router-compact.png')});
        await advanced.locator(':scope > summary').click();
        await dialog.locator('[data-section-key="mikrotik-saved-router-settings"] button[aria-expanded]').click();
        await dialog.locator('[data-section-key="mikrotik-connection-settings"] fieldset').first().waitFor();
        await dialog.locator('[data-section-key="mikrotik-discovery-settings"] button[aria-expanded]').click();
        await dialog.locator('.router-collection-grid input[role="switch"]').first().waitFor({state:'attached'});
        const settingsFonts=await dialog.evaluate(el=>{
          const measure=selector=>{const node=el.querySelector(selector);return node?parseFloat(getComputedStyle(node).fontSize):0;};
          const mobile=matchMedia('(max-width:760px), (hover:none) and (pointer:coarse) and (orientation:portrait)').matches;
          return {mobile,heading:measure('.nm-dialog-header h2'),mode:measure('.nm-failover-settings fieldset legend'),credentials:measure('.nm-failover-settings fieldset details summary'),collection:measure('.router-collection-grid label strong'),description:measure('.router-collection-grid label small'),save:measure('.router-collection-panel button')};
        });
        assert.ok(settingsFonts.heading>=(settingsFonts.mobile?17:23),'Connection settings heading is readable');
        assert.ok(settingsFonts.mode>=(settingsFonts.mobile?14:16),'Mode section heading is readable');
        assert.ok(settingsFonts.credentials>=(settingsFonts.mobile?12:14),'Credential disclosure has readable text');
        assert.ok(settingsFonts.collection>=(settingsFonts.mobile?13:15),'Collection switches have readable labels');
        assert.ok(settingsFonts.description>=(settingsFonts.mobile?12:13),'Collection descriptions have readable text');
        assert.ok(settingsFonts.save>=(settingsFonts.mobile?12:14),'Settings action text is readable');
        if(settingsFonts.mobile){
          assert.ok(settingsFonts.heading<=20&&settingsFonts.mode<=16&&settingsFonts.collection<=14&&settingsFonts.description<=13&&settingsFonts.save<=14,'Compact phone fonts must not scale beyond the requested bounds');
          const header=await dialog.locator('.nm-dialog-header').boundingBox(), close=await dialog.locator('.nm-dialog-x').boundingBox(), body=await dialog.locator('.nm-dialog-body').boundingBox(), actions=await dialog.locator('.nm-dialog-footer').boundingBox();
          assert.ok(header&&close&&body&&actions&&header.height<=100&&close.x>=header.x+header.width/2,'Phone title and close button use a compact single header grid');
          assert.ok(actions.height<=145&&body.height>=page.viewportSize().height*.55,'Phone keeps most of its screen available for form content');
        }
        const settingsWeights=await dialog.evaluate(el=>{
          const weight=selector=>{const node=el.querySelector(selector);return node?Number(getComputedStyle(node).fontWeight):0;};
          return {heading:weight('.nm-dialog-header h2'),mode:weight('.nm-failover-settings fieldset legend'),collection:weight('.router-collection-grid label strong'),description:weight('.router-collection-grid label small'),button:weight('.router-collection-panel button')};
        });
        assert.ok(settingsWeights.heading>=800&&settingsWeights.mode>=800,'Strong heading hierarchy');
        assert.ok(settingsWeights.collection>=700&&settingsWeights.description>=500&&settingsWeights.button>=700,'Clear bold monitoring labels and actions');


        assert.equal(await dialog.locator('input[name="port"]').inputValue(),'2207','Edit retains the saved custom port');
        await settleLayout(page);
        await page.screenshot({path:path.join(output,label+'-edit-router.png')});
        await dialog.locator('[data-section-key="mikrotik-saved-router-settings"]').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(output,label+'-failover.png')});
        await dialog.locator('[data-section-key="mikrotik-discovery-settings"]').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(output,label+'-discovery.png')});
        // The central Oracle setup card polls an authenticated, read-only status
        // operation using POST. Allow only that exact operation and body shape;
        // never allow staging, installer creation, key changes, or router tests.
        const requests=await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.method==='POST'&&/\/api\/(?:mikrotik\/|network-ingest\/|nms(?:\?|$))/.test(r.url)));
        const isGlobalOracleStatus=r=>r.method==='POST'&&r.url==='/api/nms'&&r.body!==null&&typeof r.body==='object'&&!Array.isArray(r.body)&&Object.keys(r.body).length===1&&r.body.operation==='oracle_sync_status';
        assert.ok(requests.some(isGlobalOracleStatus),'The central Oracle setup card requests read-only host status');
        assert.deepEqual(requests.filter(r=>!isGlobalOracleStatus(r)),[],'Opening the Add/Edit settings performs no router writes or connection tests');
        for(const operation of ['oracle_sync_installer','oracle_sync_create_key','oracle_sync_replace_key','oracle_router_stage','oracle_router_status','update_device_inventory'])assert.equal(isGlobalOracleStatus({method:'POST',url:'/api/nms',body:{operation}}),false,'No implicit permission for '+operation);
        assert.equal(isGlobalOracleStatus({method:'POST',url:'/api/nms',body:{operation:'oracle_sync_status',device_id:1}}),false,'Device-level status is not global status');
        await page.goto(origin+'/?page=network-control&theme='+theme);
        await page.locator('.ocm-compact-scroll tbody tr').first().waitFor();
        assert.equal(await page.locator('.ocm-compact-scroll tbody tr').count(),5);
        assert.equal(await page.locator('.ocm-reference-panel input[type="search"][name="q"]').count(),1);
        await page.locator('.ocm-reference-panel .ocm-column-menu summary').click();
        const menu=page.locator('.ocm-reference-panel .ocm-column-menu');
        await menu.getByLabel('Switch Port',{exact:true}).uncheck();
        assert.equal(await page.locator('.ocm-compact-scroll th').filter({hasText:'Switch Port'}).count(),0);
        await menu.getByLabel('Switch Port',{exact:true}).check();
        assert.equal(await page.locator('.ocm-compact-scroll th').filter({hasText:'Switch Port'}).count(),1);
        await settleLayout(page);
        await page.screenshot({path:path.join(output,label+'-client-columns.png')});
        await menu.locator('summary').click();
        await page.screenshot({path:path.join(output,label+'-client-panel.png')});
        const diagnostics=page.locator('.ocm-compact-scroll button[data-menu-key="client-network-diagnostics"]');
        assert.equal(await diagnostics.count(),5,'One combined scoped network diagnostic per client');
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url.startsWith('/api/nms')).length),0,'Closed diagnostics do not poll individual customers');
        await diagnostics.first().click();
        const diagnosticDialog=page.locator('dialog[data-roster-dialog="network-diagnostics"]');
        await diagnosticDialog.waitFor({state:'visible'});
        await diagnosticDialog.getByText('Fixture OLT',{exact:true}).waitFor();
        assert.match(await diagnosticDialog.innerText(),/Measured subscriber bandwidth/);
        assert.match(await diagnosticDialog.innerText(),/Optical & Hardware Health/);
        assert.match(await diagnosticDialog.innerText(),/-18\.4 dBm/);
        const diagRequests=await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url.startsWith('/api/nms')));
        assert.ok(diagRequests.length===1&&diagRequests[0].method==='GET','Combined dialog uses one existing read-only subscriber request');
        await page.screenshot({path:path.join(output,label+'-client-diagnostics.png')});
        await diagnosticDialog.getByRole('button',{name:'Close',exact:true}).last().click();
        await diagnosticDialog.waitFor({state:'hidden'});

        assert.deepEqual(errors,[],'Reference UI renders without application errors');
        assert.deepEqual(external,[],'No unexpected external requests in network preview; all external requests remain blocked');
        console.log('PASS '+label);
      }catch(error){
        failures.push(label+': '+error.message+' '+errors.join('; '));
        await page.screenshot({path:path.join(output,label+'-failure.png')}).catch(()=>{});
        console.error('FAIL '+failures.at(-1));
      }finally{await page.close();}
    }
    await verifyClientFormParity(browser);
    for (const name of ['customers', 'billing', 'monitoring']) for (const width of [1536, 1440, 390, 360]) for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: width > 1000 ? 960 : 844 }, deviceScaleFactor: 1 });
      page.setDefaultTimeout(10_000);
      const errors = [], externalRequests = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const request = route.request();
        if (new URL(request.url()).origin === origin) return route.continue();
        externalRequests.push(request.url()); return route.abort();
      });
      const label = `${name}-${width}-${theme}`;
      try {
        await page.goto(`${origin}/?page=${name}&theme=${theme}`);
        await page.locator('table.client-roster-table tbody > tr').first().waitFor();
        await page.locator('.j-shell[data-theme="' + theme + '"]').waitFor();
        await page.waitForTimeout(250);
        const measured = await metrics(page);
        all.push({ name, width, theme, ...measured, errors, externalRequests });
        await page.screenshot({ path: path.join(output, label + '.png'), fullPage: true });
        assert.deepEqual(errors, [], 'Actual application render must not throw');
        assert.equal(measured.theme, theme);
        assert.equal(measured.searches, 1, 'Exactly one visible directory search');
        assert.equal(await page.locator('form.roster-table-search input[type="search"]').count(),1);
        assert.equal(await page.locator('form.roster-table-search button[type="submit"]').count(),1);
        assert.ok(await page.locator('form.roster-table-search').evaluate(el=>Boolean(el.nextElementSibling?.querySelector('table.client-roster-table'))),'Search sits immediately above its roster table');
        assert.equal(measured.tableCount, 1, 'One responsive roster');
        assert.deepEqual(await readGroups(page.locator('table.client-roster-table')),canonicalGroups,'Default lists use the same seven columns and order at every screen width');
        assert.equal(measured.rowCount, 5);
        assert.equal(measured.controlCount, 5, 'Exactly one connection control per customer');
        assert.equal(measured.billingStatusCount,5,'Five payment statuses, each serving as the existing collection/receipt action');
        assert.equal(measured.legacyReceiveCount,0,'No duplicate legacy Receive Bill buttons');
        assert.equal(measured.duplicateMobileLists, 0, 'No second hidden mobile control tree');
        assert.ok(measured.documentWidth <= width + 1, `Page overflows: ${measured.documentWidth}px at ${width}px`);
        assert.ok(measured.bodyWidth <= width + 1, `Body overflows: ${measured.bodyWidth}px at ${width}px`);
        assert.deepEqual(measured.controlOverflows, [], 'Connection and payment buttons fit their own cells without clipped labels');
        assert.deepEqual(measured.wrappedSwitchLabels, [], 'ON and OFF labels remain on one line');
        assert.deepEqual(measured.monitoringLinkProblems,[],'Visible Monitoring labels stay on one line inside their diagnostic panel and viewport');
        for(const button of measured.paymentInk)for(const color of button.colors)assert.equal(color,'rgb(255, 255, 255)',`${button.status} keeps readable white default text in both themes`);
        if (width < 500) {
          assert.deepEqual(measured.groupOverflows, [], 'Grouped fields remain within the locally scrolling table');
          assert.ok(measured.mobileHeader.height<=66,'Phone header stays on one compact row');
          assert.ok(measured.mobileHeader.brandVisible&&measured.mobileHeader.brand==='JupiterBD');
          assert.ok(measured.mobileHeader.brandScrollWidth<=measured.mobileHeader.brandWidth+1,'Company brand is not truncated to Jup…');
        }
        if (width > 1000) assert.ok(Math.max(...measured.rowHeights) <= (width > 1100 ? 120 : 95), 'Readable roster rows remain bounded: '+JSON.stringify(measured.rowHeights));
        const palette=await paletteMetrics(page);
        if(theme==='light'){
          assert.equal(palette.reference,'true');assert.equal(palette.header,width<=600?'rgb(30, 41, 59)':paletteRgb(shippedLight.header));assert.equal(palette.canvas,paletteRgb(shippedLight.background));
          assert.ok(palette.active,'Fixture NavLink must mark the actual current sidebar destination');
          assert.equal(palette.active.color,paletteRgb(shippedLight.buttonText));assert.equal(palette.active.background,paletteRgb(shippedLight.button));
        }
        if(width===1440||width===390){
          await checkRemoteIpLinks(page);
          await checkMenus(page,name,label);
          if(name==='monitoring')await checkMonitoringDetails(page);
          else await checkVisibility(page,name);
        }
        if ((name === 'billing'||name==='monitoring') && width === 1440 && theme === 'light') {
          assert.equal(await page.evaluate(() => window.__fixtureRequests.filter(request => request.url.startsWith('/api/nms')).length), 0,
            'Closed optical/traffic disclosures make no row requests');
          if(name==='monitoring'){
            await page.locator('button[data-menu-key="client-optical-details"]').first().click();
            const network = page.locator('.client-network-popover');
            await network.getByText('Fixture OLT', { exact: true }).waitFor();
            assert.match(await network.innerText(), /-18\.4 dBm/);
            await page.screenshot({ path: path.join(output, label + '-optical.png'), fullPage: false });
            await network.getByRole('button', { name: 'Close', exact: true }).click();
          }else{
            assert.equal(await page.locator('button[data-menu-key="client-optical-details"]').count(),0,'Billing uses the compact optical summary on both screen sizes');
            assert.equal(await page.locator('.list-row-actions [data-roster-action="laser"]').count(),5,'Each authorized Billing row preserves its explicit scoped laser check');
            // checkActionDialogs below verifies the actual power result and scoped read.
          }
        }
        if(width===1440&&theme==='light')await checkDirectConnectionToggle(page,label);
        if(width===1440)await checkActionDialogs(page,name,label);
        if (width === 390 || width === 360) {
          await page.locator('.billing-status-button.unpaid').first().click();
          const dialog = page.locator('dialog.quick-collect-dialog'); await dialog.waitFor({ state: 'visible' });
          await dialog.locator('form').waitFor();
          assert.match(await dialog.locator('.quick-collect-options').innerText(), /Set Next Billing Date.*Preview only.*does not save or change a billing date.*Send SMS.*Preview only.*No SMS will be queued or sent/s);
          const options=dialog.locator('.quick-collect-options input[type="checkbox"]');
          assert.equal(await options.count(),2);
          for(const checkbox of await options.all()){
            assert.equal(await checkbox.isEnabled(),true);
            assert.equal(await checkbox.isChecked(),false);
            assert.equal(await checkbox.getAttribute('name'),null);
          }
          assert.match(await dialog.locator('[data-collection-client-code]').innerText(),/^JBD-1002$/);
          const note=dialog.locator('.quick-collect-note textarea');
          assert.equal(await note.isVisible(),true,'Remarks is visible without expanding Collection details');
          assert.equal(await dialog.locator('[data-collection-method]').inputValue(),'cash','Cash starts visibly selected');
          assert.equal(await dialog.locator('input[aria-label="Discount"]').isVisible(),true,'Authorized discount is visible');
          assert.equal(await note.getAttribute('required'),null,'Remarks remains optional');
          await note.focus();await page.keyboard.type('Fixture keyboard note');
          assert.equal(await note.inputValue(),'Fixture keyboard note');
          await page.keyboard.press('Tab');
          assert.ok(await dialog.evaluate(element=>element.contains(document.activeElement)),'Keyboard focus stays in the modal after Remarks');
          const action=await dialog.locator('button[type="submit"]').boundingBox();
          assert.ok(action&&action.height>=43&&action.y>=0&&action.y+action.height<=page.viewportSize().height,'Sticky submission remains reachable at '+width+'px');
          await page.screenshot({ path: path.join(output, label + '-quick-collect.png'), fullPage: false });
          await dialog.locator('button[type="submit"]').click();
          await dialog.getByRole('status').waitFor();
          assert.match(await dialog.innerText(), /Submitted for approval/);
          assert.equal(await dialog.locator('form').count(), 0);
          const postCount = await page.evaluate(() => window.__fixtureRequests.filter(request => request.url === '/api/payments' && request.method === 'POST').length);
          assert.equal(postCount, 1);
          assert.equal(await page.evaluate(()=>window.__fixtureRequests.find(request=>request.url==='/api/payments'&&request.method==='POST')?.body?.notes),'Fixture keyboard note');
          await page.screenshot({ path: path.join(output, label + '-pending.png'), fullPage: false });
        }
        assert.deepEqual(errors, [], 'Application interactions must not throw');
        console.log('PASS ' + label + ' ' + JSON.stringify(measured));
      } catch (error) {
        failures.push(label + ': ' + error.message);
        await page.screenshot({ path: path.join(output, label + '-failure.png'), fullPage: true }).catch(() => {});
        console.error('FAIL ' + failures.at(-1));
      } finally { await page.close(); }
    }
    const savedCases=[];
    // Billing's second recording used an already-stamped V4/custom payload.
    // It must not pass only because the older, marker-free fixtures migrate.
    for(const test of [
      {width:1912,theme:'light',denied:false},
      {width:1912,theme:'dark',denied:false},
      {width:390,theme:'light',denied:false},
      {width:1912,theme:'light',denied:true},
    ]){
      const {width,theme,denied}=test,label=`billing-${width}-${theme}-stamped${denied?'-denied':''}`;
      const page=await browser.newPage({viewport:{width,height:width>1000?910:844}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=billing&theme=${theme}&layout=billing-stamped${denied?'&permissions=fields-denied':''}`);
        const table=page.locator('table.client-roster-table'),first=table.locator('tbody>tr').first();
        await first.waitFor();await settleLayout(page);
        const measured=await metrics(page),state=await page.evaluate(()=>{
          const state=window.__fixtureSavedState;
          return {raw:state.raw,view:state.view,network:state.canReadNetwork,finance:state.canReadFinance,queries:state.queries.map(query=>query.sql),language:document.documentElement.lang,nav:document.querySelector('.j-shell').dataset.navMode,sidebarRight:document.querySelector('.j-sidebar').getBoundingClientRect().right};
        });
        const composition=await first.evaluate((row,identity)=>({
          identityOrder:[...row.querySelectorAll(identity)].map(field=>field.dataset.listCol),
          paymentHeight:row.querySelector('[data-phone-field="ref-billing"] .roster-phone-ref-content')?.getBoundingClientRect().height??null,
        }),canonicalIdentity);
        all.push({name:'billing',layout:'billing-stamped',...test,...measured,state,composition,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.equal(state.language,'en');assert.equal(state.nav,'collapsible');assert.ok(state.sidebarRight<=1,'The second video uses the collapsed published desktop sidebar');
        assert.equal(state.raw.rosterVersion,4);assert.equal(state.raw.rosterOrder,'custom');assert.equal(state.raw.rosterActionsVersion,1);assert.equal(state.raw.billingRosterVersion,undefined,'The fixture represents a pre-repair stamped Billing payload');
        const rawFields=state.raw.items.filter(item=>item.place==='column').map(item=>item.id);
        assert.ok(rawFields.indexOf('c8')<rawFields.indexOf('c3'),'The raw saved Billing layout really places Package before Contact');
        assert.equal(state.raw.items.find(item=>item.id==='profile').enabled,false);assert.equal(state.raw.items.find(item=>item.id==='status-scheduler'),undefined);
        for(const id of ['kyc','monitor','devices','usage','invoices','billing','status','grace-date','changelog','statuslog'])assert.equal(state.raw.items.find(item=>item.id===id).enabled,true,'The raw payload includes the legacy '+id+' action');
        assert.equal(state.view.revision,7);assert.equal(state.view.billingRosterVersion,1);assert.equal(state.view.rosterOrder,'reference');assert.equal(state.view.rosterActionsVersion,1);
        assert.ok(state.queries.some(sql=>sql.includes('FROM settings WHERE key='))&&state.queries.some(sql=>sql.includes('erp_ui_publication'))&&state.queries.some(sql=>sql.includes('erp_ui_capabilities')),'The fixture uses the real saved-layout/publication/staff projection');
        assert.equal(measured.rowCount,13);assert.equal(measured.searches,1);assert.equal(measured.legacyReceiveCount,0);assert.deepEqual(composition.identityOrder,['c0','c1','c2']);
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'Stamped Billing settings do not overflow the page');
        assert.deepEqual(measured.controlOverflows,[]);assert.deepEqual(measured.wrappedSwitchLabels,[]);
        if(width<500)assert.deepEqual(measured.groupOverflows,[]);
        assert.ok(Math.max(...measured.rowHeights)<=(width>1100?120:95),'Billing row height stays bounded on desktop and compact on mobile: '+JSON.stringify(measured.rowHeights));
        if(composition.paymentHeight!==null)assert.ok(composition.paymentHeight<=72,'Billing details remain compact');
        const groups=await readGroups(table);
        if(denied)assert.deepEqual(groups,canonicalGroups.filter(g=>!['ref-optical','ref-control','ref-status'].includes(g)),'Denied Billing fields are omitted from the shared header');
        else assert.deepEqual(groups,canonicalGroups,'Billing Contact precedes Package in the restored header at every screen width');
        assert.match(await first.locator('[data-phone-field="code-pppoe"] .roster-phone-id-ppp').innerText(),/demo1001/);
        assert.match(await first.locator('[data-phone-field="code-pppoe"] .roster-phone-id-code').innerText(),/DEMO-1001/);
        const menu=first.locator('.list-row-actions');
        if(denied){
          assert.equal(state.network,false);assert.equal(state.finance,false);assert.equal(measured.controlCount,0);assert.equal(measured.billingStatusCount,0);
          assert.equal(await table.locator('[data-menu-key="client-optical-details"],a[data-menu-key="client-remote-ip"]').count(),0);
          assert.equal(state.view.items.find(item=>item.id==='profile'),undefined,'Saved explicit profile permission survives presentation repair');
          assert.equal(state.view.items.find(item=>item.id==='message'),undefined,'Saved message resource permission survives presentation repair');
          await menu.locator('summary').click();
          assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),['edit'],'Restoring the menu does not restore denied actions');
          await assertMenuBounds(page,menu.locator(':scope>.roster-menu-panel'),'Restricted Billing Action menu');
          await page.screenshot({path:path.join(output,label+'-action-menu.png'),fullPage:false});await page.keyboard.press('Escape');
        }else{
          assert.equal(measured.controlCount,13);assert.equal(measured.billingStatusCount,13);assert.deepEqual(measured.rowActionIds,referenceActions);
          assert.equal(await table.locator('.billing-status-button.paid').count(),0);assert.equal(await table.locator('.billing-status-button.unpaid').count(),1);assert.equal(await table.locator('.billing-status-button.no-invoice').count(),12,'Missing monthly invoices remain truthful after layout repair');
          assert.match(await first.locator('[data-phone-field="ref-billing"] [data-list-col="c14"]').innerText(),/No Invoice/);
          assert.match(await first.locator('[data-list-col="phone_plan-fee"]').innerText(),/Monthly Bill:\s*৳300/);
          assert.match(await first.locator('[data-phone-field="code-pppoe"] .bl-no-traffic').textContent(),/no fresh sample/);
          await checkMenus(page,'billing',label);
        }
        const forbidden=await page.evaluate(restricted=>window.__fixtureRequests.filter(request=>{
          const target=new URL(request.url,location.origin),shellWrite=request.method==='POST'&&['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(target.pathname);
          return !['GET','HEAD','LOADER'].includes(request.method)&&!shellWrite||['/api/nms','/api/payments','/api/pay','/billing/collections'].includes(target.pathname)||target.searchParams.get('view')==='approved-receipt'||restricted&&target.pathname==='/api/customer-connection-control';
        }),denied);
        assert.deepEqual(forbidden,[],'Billing layout and menu review never performs a payment, receipt, network-details read or unauthorized write');
        assert.deepEqual(errors,[]);console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    for(const name of ['customers','billing']){
      for(const width of [1910,390])for(const theme of ['light','dark'])savedCases.push({name,width,theme,layout:'legacy',denied:false});
      for(const layout of ['legacy-disabled','legacy-published','legacy-local'])savedCases.push({name,width:1910,theme:'light',layout,denied:false});
      for(const width of [1910,390])savedCases.push({name,width,theme:'light',layout:'legacy',denied:true});
    }
    for(const test of savedCases){
      const {name,width,theme,layout,denied}=test,label=`${name}-${width}-${theme}-${layout}${denied?'-denied':''}`;
      const page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),errors=[];page.setDefaultTimeout(10_000);
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=${name}&theme=${theme}&layout=${layout}${denied?'&permissions=fields-denied':''}`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
        const measured=await metrics(page),projected=await page.evaluate(()=>{
          const state=window.__fixtureSavedState,list=state.table.key;
          return {revision:state.view.revision,version:state.view.rosterVersion,order:state.view.rosterOrder,raw:state.raw,columns:state.view.items.filter(item=>item.place==='column'),queries:state.queries.map(query=>query.sql),oldHidden:JSON.parse(localStorage.getItem(state.legacyKey)),expectedOldHidden:state.legacyHidden,newHidden:localStorage.getItem(`jupiter-list-columns:v4:${list}:7`),network:state.canReadNetwork,finance:state.canReadFinance};
        });
        all.push({...test,...measured,projected,errors});await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.equal(projected.revision,7,'An old saved revision is preserved');
        assert.equal(projected.version,4);assert.equal(projected.order,'reference','Restored source order reaches the actual route');
        assert.ok(projected.queries.some(sql=>sql.includes('FROM settings WHERE key='))&&projected.queries.some(sql=>sql.includes('erp_ui_publication'))&&projected.queries.some(sql=>sql.includes('erp_ui_capabilities')),'Fixtures use the real saved-layout, publication and capability projection');
        assert.deepEqual(projected.oldHidden,projected.expectedOldHidden,'Legacy local visibility remains intact instead of being destructively rewritten');
        assert.equal(projected.newHidden,null,'V4 presentation starts independently of the old hidden list');
        assert.deepEqual(projected.columns.slice(0,3).map(item=>item.id),['c2','c1','c0']);
        assert.equal(projected.columns.find(item=>item.id==='c1').label,'Subscriber ID','Custom saved labels survive the upgrade');
        assert.equal(projected.columns.find(item=>item.id==='c1').text,'#174b85');
        assert.equal(projected.columns.find(item=>item.id==='c1').background,'#e4efff');
        assert.equal(measured.rowCount,5);assert.equal(measured.searches,1);assert.equal(measured.legacyReceiveCount,0);
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'Saved settings do not overflow the page');
        assert.deepEqual(measured.controlOverflows,[]);assert.deepEqual(measured.wrappedSwitchLabels,[]);
        if(width<500)assert.deepEqual(measured.groupOverflows,[]);
        const table=page.locator('table.client-roster-table'),list=name==='customers'?'clients':'billing';
        assert.deepEqual(await table.locator('tbody>tr').first().locator(canonicalIdentity).evaluateAll(fields=>fields.map(field=>field.dataset.listCol)),['c0','c1','c2'],'Code, PPPoE and name keep the same order on desktop and phone');
        assert.equal(await page.locator(`[data-menu-key="${list}-profile"]:visible`).count(),0,'Legacy standalone profile buttons are consolidated in Action');
        assert.equal(await page.locator(`[data-menu-key="${list}-refresh"]:visible`).count(),0,'Legacy Refresh stays in the compact overflow menu');
        assert.equal(await page.locator(`[data-menu-key="${list}-export"]:visible`).count(),1,'Saved revisions retain the compact Export toolbar');
        if(denied){
          assert.equal(projected.network,false);assert.equal(projected.finance,false);
          assert.equal(measured.controlCount,0,'Restoration does not restore denied source controls');
          assert.equal(measured.billingStatusCount,0,'Restoration does not bypass denied billing fields');
          assert.equal(await table.locator('[data-phone-field="ref-optical"] [data-list-col="'+(name==='billing'?'c17':'c18')+'"]').count(),0);
          assert.equal(await table.locator('a[data-menu-key="client-remote-ip"]').count(),0);
          assert.equal(await table.locator('[data-menu-key="client-optical-details"]').count(),0);
          assert.doesNotMatch(await table.innerText(),/JOS-R5|100\.64\.1\.|2001:db8/);
          const requests=await page.evaluate(()=>window.__fixtureRequests.filter(request=>/\/api\/(?:nms|customer-connection-control|payments)(?:\?|$)|\/billing\/collections/.test(request.url)));
          assert.deepEqual(requests,[],'Denied saved fields make no network, payment or receipt request');
        }else{
          assert.equal(projected.network,true);assert.equal(projected.finance,true);
          assert.equal(measured.controlCount,5,'All five permitted controls are restored despite legacy hiding');
          assert.equal(measured.billingStatusCount,5);assert.equal(await table.locator('tbody [data-phone-field="ref-optical"]:visible').count(),5);
          await checkRemoteIpLinks(page);
          if(layout==='legacy'){
            await checkMenus(page,name,label);
            const first=table.locator('tbody>tr').first().locator('.list-row-actions');await first.locator('summary').click();
            for(const title of ['View Profile','Extend Expire Date','Money Receipt','Edit Client'])assert.equal(await first.getByText(title,{exact:true}).isVisible(),true);
            await page.keyboard.press('Escape');
            if(width===390){await checkSavedCollection(page,name,label);await checkVisibility(page,name);}
          }
        }
        assert.deepEqual(errors,[]);console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    for(const width of [390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}}),label='daily-'+width;
      const fixtureErrors=[];page.on('pageerror',error=>fixtureErrors.push(error.message));
      page.setDefaultTimeout(10_000);
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(origin+'/?page=daily&theme=light');
        const ledger=page.locator('.collection'),trigger=ledger.locator('.receive-cta');
        await trigger.waitFor();
        assert.match(await ledger.innerText(),/To invoice:.*500.*Advance:.*100/);
        assert.deepEqual(await ledger.locator('.collection-row-action button').allTextContents(),['Approve','Reject']);
        assert.equal(await ledger.locator('.collection-row-action a').getAttribute('href'),'/billing/payment-receipt?payment_id=90');
        assert.equal(await ledger.locator('.collection-row-action .bill-receive-button,[data-collection-row-receive]').count(),0);
        const current=page.url();
        await page.screenshot({path:path.join(output,label+'-ledger.png'),fullPage:false});
        for(const [name,required] of [['Approve',false],['Reject',true]]){
          await ledger.getByRole('button',{name:name+' payment 91'}).click();
          const prompt=ledger.getByRole('dialog');
          assert.equal(await prompt.locator('textarea').evaluate(el=>el.required),required);
          await prompt.getByRole('button',{name:'Cancel',exact:true}).click();
        }
        await openDailyReceive(page);
        const modal=page.locator('dialog[open].quick-collect-dialog');
        await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='102');
        assert.equal(await modal.locator('select[data-collection-invoice]').count(),0);
        assert.equal(await modal.locator('[data-collection-method]').inputValue(),'cash');
        assert.equal(await modal.locator('.quick-collect-extra').isVisible(),true);
        await page.screenshot({path:path.join(output,label+'-receive.png'),fullPage:false});
        await modal.locator('.quick-collect-close').click();
        await page.waitForFunction(()=>document.querySelector('.collection .receive-cta')===document.activeElement);
        assert.equal(page.url(),current);
        assert.deepEqual(fixtureErrors,[]);
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&['/api/payments','/api/payment-approvals','/api/pay','/billing/collections'].includes(new URL(r.url,location.origin).pathname))),false);
        all.push({name:'daily',width,theme:'light',errors:fixtureErrors,requests:await page.evaluate(()=>window.__fixtureRequests)});
        console.log('PASS '+label+' exact same-page shared receive modal from standalone picker; inline decisions and approved receipt remain separate');
      }catch(error){failures.push(label+': '+error.message+' '+fixtureErrors.join('; '));console.error('FAIL '+failures.at(-1));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:false}).catch(()=>{});}
      finally{await page.close();}
    }
    for(const {width,mobile} of [{width:390,mobile:true},{width:980,mobile:false},{width:1280,mobile:false}])for(const theme of ['light','dark']){
      const pair={}, label='bill-receive-entry-parity-'+width+'-'+theme;
      try{
        for(const entry of (width===390?['billing','daily','customers','monitoring']:['billing','daily'])){
          const page=await browser.newPage({viewport:{width,height:900},isMobile:mobile,hasTouch:true,deviceScaleFactor:1});
          try{
            await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
            await page.goto(origin+'/?page='+entry+'&theme='+theme+'&references=enabled&collection-parity=1');
            const trigger=entry==='daily'
              ? page.locator('.collection .receive-cta')
              : page.locator('table.client-roster-table tbody>tr').nth(1).locator('.billing-status-button');
            const insideUrl=page.url();
            if(entry==='daily')await openDailyReceive(page);else await trigger.click();
            const dialog=page.locator('dialog[open].quick-collect-dialog');
            await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==="102");
            assert.equal(await dialog.evaluate(node=>node.parentElement.matches('.j-shell')),true,'Native modal stays in the themed shell, outside all route and parent-table styles');
            // The trigger position varies by list; compare the same idle visual state.
            await page.mouse.move(0,0);await settleLayout(page);
            assert.equal(await dialog.locator('button[type="submit"]').evaluate(button=>button.matches(':hover')),false);
            const measure=await dialog.evaluate(el=>{
              const v=el.ownerDocument.defaultView, style=n=>v.getComputedStyle(n);
              const props=(n,keys)=>Object.fromEntries(keys.map(p=>[p,style(n)[p]]));
              const method=el.querySelector('[data-collection-method]'), table=el.querySelector('.quick-collect-amount-table table');
              const head=table.querySelector('th'), td=table.querySelector('td'), submit=el.querySelector('button[type=submit]');
              const width=n=>Math.round(n.getBoundingClientRect().width);
              return { viewport:v.innerWidth,invoice:el.querySelector('[data-collection-invoice]').value,
                amount:el.querySelector('[data-collection-amount]').value,dialogWidth:width(el),
                dialogFont:props(el.querySelector('header h2'),['fontSize','fontWeight','margin','color']),
                methodWidth:width(method), method:props(method,['fontSize','borderColor','padding','backgroundColor','minHeight']),
                tableWidth:width(table),table:props(table,['minWidth','fontSize','tableLayout']),
                head:props(head,['color','backgroundColor','padding','fontSize','whiteSpace']),
                cell:props(td,['padding','fontSize','whiteSpace']),
                submitWidth:width(submit),submit:props(submit,['minHeight','marginTop','backgroundColor','borderRadius','fontSize']),
                fits:table.scrollWidth<=width(el), submitDisabled:submit.disabled };
            });
            assert.equal(measure.fits,true,'amount table cannot overrun the modal');
            assert.ok(measure.methodWidth>150);
            if(entry==='daily'){
              assert.ok(await page.locator('.collection .collection-ledger .tablewrap').evaluate((el, width)=>el.clientWidth<=width&&(width>980||el.scrollWidth>el.clientWidth),width),'Adaptive ledger contains horizontal scrolling on phone and tablet');
            }
            pair[entry]=measure;
            await dialog.screenshot({path:path.join(output,label+'-'+entry+'.png')});
            const options=dialog.locator('.quick-collect-options input[type="checkbox"]');
            assert.equal(await options.count(),2);
            for(const item of await options.all()){
              assert.equal(await item.isEnabled(),true);assert.equal(await item.isChecked(),false);assert.equal(await item.getAttribute('name'),null);
              await item.check();assert.equal(await item.isChecked(),true);
              await item.uncheck();assert.equal(await item.isChecked(),false);
              await item.check();
            }
            const date=dialog.locator('[data-collection-preview-date]');
            assert.equal(await date.isVisible(),true);
            assert.equal(await date.getAttribute('name'),null);
            assert.equal(await date.evaluate(node=>node.form),null,'Preview date does not participate in payment validation');
            await date.fill('2026-12-15');
            assert.equal(await date.inputValue(),'2026-12-15');
            assert.equal(await dialog.locator('button[type="submit"]').isDisabled(),measure.submitDisabled);
            if(width===390&&(entry==='daily'||entry==='billing'))await dialog.locator('.quick-collect-options').screenshot({path:path.join(output,label+'-'+entry+'-options.png')});
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'hidden'});
            await page.waitForFunction(()=>document.activeElement?.matches('.receive-cta,.billing-status-button'));
            assert.equal(await trigger.evaluate(el=>el===document.activeElement),true,'Escape restores exact original trigger focus');
            if(entry==='daily')await openDailyReceive(page);else await trigger.click();
            await options.first().waitFor();
            for(const item of await options.all())assert.equal(await item.isChecked(),false,'Preview selections do not persist across form opens');
            assert.equal(await date.count(),0);
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'hidden'});
            assert.equal(page.url(),insideUrl);
            assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&r.url==='/api/payments')),false);
          }finally{await page.close();}
        }
        for(const [entry,metrics] of Object.entries(pair))assert.deepEqual(metrics,pair.billing,entry+': same role, theme, amount and exact invoice render identically across entry paths');
        fs.writeFileSync(path.join(output,label+'.json'),JSON.stringify(pair,null,2));
      }catch(error){failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
    }
    for(const theme of ['light','dark']){
      const label='bill-receive-method-month-bn-'+theme,page=await browser.newPage({viewport:{width:390,height:900}});
      try {
        await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
        await page.goto(origin+'/?page=billing&theme='+theme+'&language=bn&references=enabled');
        await page.locator('table.client-roster-table tbody>tr').nth(1).locator('.billing-status-button').click();
        const dialog=page.locator('dialog[open].quick-collect-dialog');
        const method=dialog.locator('[data-collection-method]');
        const invoice=dialog.locator('[data-collection-invoice]'), cash=dialog.locator('[data-collection-amount]');
        await method.waitFor();
        assert.deepEqual(await method.locator('option').evaluateAll(elements=>elements.filter(x=>['cash','nagad'].includes(x.value)).map(x=>[x.value,x.text])),[['cash','ক্যাশ (Cash)'],['nagad','নগদ (Nagad)']]);
        assert.equal(await method.inputValue(),'cash');
        assert.ok((await method.boundingBox()).height>=44);
        await page.screenshot({path:path.join(output,label+'-method.png'),fullPage:false});
        await method.selectOption('nagad');
        await page.screenshot({path:path.join(output,label+'-nagad.png'),fullPage:false});
        assert.equal(await dialog.locator('[data-collection-reference]').count(),1);
        await method.selectOption('cash');
        assert.equal(await dialog.locator('[data-collection-reference]').count(),0);
        const invoiceBefore=await invoice.inputValue(), cashBefore=await cash.inputValue();
        const requestsBefore=await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.method==='LOADER').length);
        assert.equal(await dialog.locator('[data-collection-invoice-month]').isVisible(),false);
        await dialog.locator('.quick-collect-reference-picker summary').click();
        await dialog.locator('[data-collection-reference-month="2026-08"]').check();
        await dialog.locator('[data-collection-reference-month="2026-11"]').check();
        assert.equal(await dialog.locator('.quick-collect-month-references ul li').count(),2);
        assert.equal(await invoice.inputValue(),invoiceBefore);
        assert.equal(await cash.inputValue(),cashBefore);
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.method==='LOADER').length),requestsBefore);
        await page.screenshot({path:path.join(output,label+'-checkbox-list.png'),fullPage:false});
        await dialog.locator('.quick-collect-reference-picker summary').click();
        await page.screenshot({path:path.join(output,label+'-chips.png'),fullPage:false});
        await dialog.locator('.quick-collect-month-references ul li button').first().click();
        assert.equal(await dialog.locator('.quick-collect-month-references ul li').count(),1);
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&r.url==='/api/payments')),false);
      }catch(error){failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    {
      const label='invoice-paper-owner-settings',page=await browser.newPage({viewport:{width:1024,height:768}});
      try{
        execFileSync(process.execPath,[path.join(repo,'scripts/test-invoice-paper-settings.cjs')],{
          cwd:repo,env:{...process.env,INVOICE_PRINT_FIXTURE_DIR:output},stdio:'inherit'
        });
        await page.route('**/*',route=>route.abort());
        await page.setContent(fs.readFileSync(path.join(output,'settings.html'),'utf8'));
        const paper=page.locator('select[name="paperMode"]');
        assert.deepEqual(await paper.locator('option').evaluateAll(options=>options.map(option=>option.value)),['auto','a4']);
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
      }catch(error){failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    for(const [id,state] of [[101,'Paid'],[102,'Due']]){
      const label='invoice-print-'+state.toLowerCase(),page=await browser.newPage({viewport:{width:1280,height:960}});
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(origin+'/?page=print&invoice_id='+id);
        const sheet=page.locator('.jos-invoice'), paper=page.locator('.invoice-print-head select');
        await sheet.waitFor();
        assert.equal(await sheet.count(),1);
        assert.equal(await sheet.locator('.ji-number h2').innerText(),'JBD-2026-'+(id-100));
        assert.equal(await sheet.locator('.ji-status').innerText(),state);
        assert.equal(await paper.inputValue(),'a4','Old settings without a stored default retain A4');
        await page.locator('.invoice-print-head').screenshot({path:path.join(output,label+'-controls.png')});
        for(const [mode,width,height] of [['auto',612,792],['a4',595,842]]){
          await paper.selectOption(mode);
          await page.waitForFunction(mode=>Array.from(document.querySelectorAll('.invoice-print > style')).some(node=>node.textContent.includes(mode==='a4'?'size:A4':'size:auto')),mode);
          await page.emulateMedia({media:'print'});
          const pdf=await page.pdf({format:'Letter',preferCSSPageSize:true,printBackground:true,path:path.join(output,label+'-'+mode+'.pdf')});
          const box=/\/MediaBox\s*\[0 0 ([0-9.]+) ([0-9.]+)\]/.exec(pdf.toString('latin1'));
          assert.ok(box&&Math.abs(Number(box[1])-width)<3&&Math.abs(Number(box[2])-height)<3,mode+' actual PDF size: '+JSON.stringify(box?.slice(1)));
          assert.equal(await page.locator('.j-topbar').isVisible(),false);
          assert.equal(await page.locator('.j-sidebar').isVisible(),false);
          assert.equal(await paper.isVisible(),false);
          await sheet.screenshot({path:path.join(output,label+'-'+mode+'-paper.png')});
          await page.emulateMedia({media:'screen'});
        }
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        all.push({name:'invoice-print',width:1280,theme:'light',invoiceId:id,status:state});
        console.log('PASS '+label);
      }catch(error){failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    for(const name of ['customers','billing']){
      const label=name+'-1910-custom-v4',page=await browser.newPage({viewport:{width:1910,height:960}}),errors=[];page.setDefaultTimeout(10_000);
      page.on('pageerror',error=>errors.push(error.message));await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=${name}&theme=light&layout=custom-v4`);await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
        const measured=await metrics(page),view=await page.evaluate(()=>window.__fixtureSavedState.view);all.push({name,width:1910,theme:'light',layout:'custom-v4',...measured,errors});
        assert.equal(view.revision,8);assert.equal(view.rosterOrder,'custom');assert.equal(view.rosterActionsVersion,1);if(name==='billing')assert.equal(view.billingRosterVersion,1,'Only a post-repair Billing customization opts out of legacy repair');
        assert.deepEqual(await page.locator('table.client-roster-table tbody>tr').first().locator(canonicalIdentity).evaluateAll(fields=>fields.map(field=>field.dataset.listCol)),['c0','c1','c2'],'An explicit V4 custom order is preserved');
        const menu=page.locator('table.client-roster-table tbody>tr').first().locator('.list-row-actions');await menu.locator('summary').click();
        assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),referenceActions.filter(id=>id!=='laser'),'An explicit V4 hidden action is not restored as a legacy default');
        assert.equal(await menu.locator('[data-roster-action="profile"]').innerText(),'Open subscriber');
        assert.equal(await menu.locator('[data-roster-action="profile"]').evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(23, 75, 133)');
        await assertMenuBounds(page,menu.locator(':scope>.roster-menu-panel'),'Custom Action menu');await page.screenshot({path:path.join(output,label+'.png'),fullPage:false});
        assert.deepEqual(errors,[]);assert.ok(measured.documentWidth<=1911);console.log('PASS '+label);
      }catch(error){failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    // The user's recording is Bengali, with a collapsed published sidebar,
    // 100 entries selected and 13 rows whose older invoices are outside the
    // selected billing month. Keep this distinct from the five-row reference.
    for(const name of ['customers','billing','monitoring'])for(const theme of ['light','dark']){
      const width=1402,label=`${name}-${width}-video-bn-${theme}`,page=await browser.newPage({viewport:{width,height:912}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=${name}&theme=${theme}&scenario=video`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
        const measured=await metrics(page),table=page.locator('table.client-roster-table');
        const state=await page.evaluate(()=>({language:document.documentElement.lang,nav:document.querySelector('.j-shell').dataset.navMode,sidebarRight:document.querySelector('.j-sidebar').getBoundingClientRect().right,revision:window.__fixtureSavedState.view.revision,oldActions:window.__fixtureSavedState.raw.items.filter(item=>item.enabled&&['row','row-button'].includes(item.place)&&item.id!=='receive').map(item=>item.id)}));
        all.push({name,width,theme,scenario:'video',...measured,...state,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.equal(state.language,'bn');assert.equal(state.nav,'collapsible');assert.ok(state.sidebarRight<=1,'The video fixture uses the actual closed desktop sidebar');
        assert.equal(state.revision,7);assert.deepEqual(state.oldActions.sort(),['edit','grace-date','monitor','profile']);
        assert.equal(measured.rowCount,13);assert.equal(measured.controlCount,13);assert.equal(measured.billingStatusCount,13);assert.equal(measured.searches,1);assert.equal(measured.legacyReceiveCount,0);
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1);
        assert.deepEqual(measured.controlOverflows,[]);assert.deepEqual(measured.wrappedSwitchLabels,[]);
        assert.ok(Math.max(...measured.rowHeights)<=(width>1100?120:95),'Bengali saved-layout row height stays bounded: '+JSON.stringify(measured.rowHeights));
        assert.equal(await table.locator('details[open]').count(),0,'Row diagnostics are closed initially, matching the video');
        assert.equal(await table.locator('tbody input[type="checkbox"]').count(),13,'All three list pages retain one selection control per customer');
        assert.deepEqual(await readGroups(table),canonicalGroups,'Both screen sizes use the same seven groups');
        const controls=table.locator('tbody>tr').first().locator('[role="switch"],.billing-status-button,.list-row-actions>summary');
        assert.ok((await controls.evaluateAll(items=>items.map(e=>e.getBoundingClientRect().height))).every(height=>height>=44));
        assert.equal(await table.locator('.billing-status-button.paid').count(),name==='billing'?0:4,'Billing selected-month status stays separate from older approved aggregate payments');
        assert.equal(await table.locator('.billing-status-button.unpaid').count(),1);
        assert.equal(await table.locator('.billing-status-button.no-invoice').count(),name==='billing'?12:8);
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.url.startsWith('/api/nms')).length),0,'Stale rows do not start per-row optical or traffic reads while closed');
        await checkMenus(page,name,label);
        assert.deepEqual(errors,[]);console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    for(const published of ['default','custom']){
      const page=await browser.newPage({viewport:{width:1440,height:960}}),label='customers-1440-published-'+published;
      const errors=[];page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=customers&theme=light&published=${published}`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();
        await page.locator('.j-menu-toggle').click();await page.locator('.j-sidebar.j-sidebar-open').waitFor();await settleLayout(page);
        const palette=await paletteMetrics(page);all.push({name:'customers',width:1440,theme:'light',published,palette,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);
        if(published==='default'){assert.equal(palette.reference,'true');assert.equal(palette.header,paletteRgb(shippedLight.header));assert.equal(palette.canvas,paletteRgb(shippedLight.background));assert.equal(palette.active.background,paletteRgb(shippedLight.button));assert.equal(palette.active.color,paletteRgb(shippedLight.buttonText));}
        else{assert.equal(palette.reference,null);assert.equal(palette.header,'rgb(40, 66, 57)');assert.equal(palette.canvas,'rgb(237, 245, 239)');assert.equal(palette.action.toLowerCase(),shippedLight.button.toLowerCase(),'A primary-only custom palette preserves the separately configured button color');assert.equal(palette.active.background,'rgb(39, 103, 73)');assert.equal(palette.active.color,paletteRgb(shippedLight.buttonText));}
      }catch(error){failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));all.push({name:'customers',width:1440,theme:'light',published,errors});await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});}
      finally{await page.close();}
    }
    for(const permission of ['read-only','billing-hidden'])for(const width of [1440,390]){
      const page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),label=`monitoring-${width}-${permission}`;
      const errors=[];page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=monitoring&theme=light&permissions=${permission}`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();
        await settleLayout(page);
        const measured=await metrics(page);
        const requests=await page.evaluate(()=>window.__fixtureRequests);
        all.push({name:'monitoring',width,theme:'light',permission,...measured,requests,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);
        assert.equal(measured.rowCount,5,'Read-only monitoring retains the scoped customer roster');
        assert.equal(measured.controlCount,permission==='read-only'?0:5,'Router controls follow their independent write permission');
        assert.equal(measured.billingStatusCount,0,'Hidden billing permission removes every collection and receipt control');
        assert.equal(measured.legacyReceiveCount,0);
        assert.equal(await page.locator('.client-roster-table .ocm-status').count(),5,'Connection observations remain independent of payment access');
        assert.doesNotMatch(await page.locator('table.client-roster-table').innerText(),/\b(?:Paid|Due|Partial)\b|৳/,'The rendered roster does not disclose hidden financial fields');
        assert.equal(await page.locator('button[data-menu-key="client-optical-details"]').count(),permission==='read-only'?0:5);
        assert.equal(await page.locator('button[data-menu-key="client-bandwidth-details"]').count(),permission==='read-only'?0:5,'Traffic graph follows network permission at all screen widths');
        assert.equal(await page.locator('button[data-menu-key="client-bandwidth-details"]:visible').count(),0,'The authorized graph stays inside the closed Details panel until requested');
        assert.equal(await page.locator('td [data-ocm-phone-col="bandwidth"] .ocm-rate').count(),permission==='read-only'?0:5,'Inline rates follow independent network permission at every width');
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'Permission changes do not overflow the layout');
        assert.deepEqual(measured.controlOverflows,[]);
        // The actual authenticated shell audits page views and renews its
        // session. Those two known POSTs are distinct from row operations.
        const forbidden=requests.filter(request=>{
          const url=new URL(request.url,origin),method=request.method.toUpperCase();
          const allowedShellWrite=method==='POST'&&['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(url.pathname);
          const unexpectedWrite=!['GET','HEAD','LOADER'].includes(method)&&!allowedShellWrite;
          return unexpectedWrite||['/api/nms','/api/payments','/api/pay','/billing/collections'].includes(url.pathname)||url.searchParams.get('view')==='approved-receipt'||permission==='read-only'&&url.pathname==='/api/customer-connection-control';
        });
        assert.deepEqual(forbidden,[],'Opening a restricted monitoring page triggers no payment/receipt lookup, network-details read or unauthorized row write');
        if(permission==='read-only'&&width===390)await checkActionDialogs(page,'monitoring',label,true);
        console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){failures.push(label+': '+error.message);await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    for(const width of [1440,390])for(const theme of ['light','dark']){
      const label=`customer-workflows-${width}-${theme}`,page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=customers&theme=${theme}`);await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
        await checkBillingSettingsWorkflow(page,label);await checkGeneratedBillsWorkflow(page,label);assert.deepEqual(errors,[]);
        all.push({name:'customer-workflows',width,theme,errors,updates:await page.evaluate(()=>window.__fixtureUpdates),revalidations:await page.evaluate(()=>window.__revalidations),requests:await page.evaluate(()=>window.__fixtureRequests)});
        console.log('PASS '+label);
      }catch(error){failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    {
      const context=await browser.newContext({viewport:{width:1440,height:960}}),page=await context.newPage(),peer=await context.newPage(),errors=[];
      for(const tab of [page,peer]){tab.setDefaultTimeout(10_000);tab.on('pageerror',error=>errors.push(error.message));await tab.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());}
      try{
        await Promise.all([page.goto(`${origin}/?page=customers&theme=light`),peer.goto(`${origin}/?page=billing&theme=light`)]);
        await checkUpdateChannels(page,peer);assert.deepEqual(errors,[]);
        all.push({name:'customer-update-channels',width:1440,theme:'light',local:await updateCounts(page),crossTab:await updateCounts(peer),errors});console.log('PASS customer-update-channels');
      }catch(error){failures.push('customer-update-channels: '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await context.close();}
    }
    for(const kind of ['package','status'])for(const width of [1440,390]){
      const from=kind==='package'?'billing':'monitoring',label=`scheduler-${kind}-${width}-light`,page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=scheduler&kind=${kind}&from=${from}&theme=light`);
        const scheduler=page.locator('.customer-scheduler');await scheduler.locator('.scheduler-form').waitFor();
        assert.match(await scheduler.locator('.customer-scheduler-identity').innerText(),/Rafiqul Islam/);
        assert.equal(await scheduler.locator(':scope>a').first().getAttribute('href'),from==='billing'?'/billing/list':'/network/online-clients');
        assert.equal(await scheduler.locator('input[name="customer_id"]').first().inputValue(),'1');
        assert.equal(await scheduler.locator('input[name="kind"]').first().inputValue(),kind);
        assert.match(await scheduler.innerText(),/Time zone: Bangladesh \(Asia\/Dhaka\)/);
        if(kind==='package'){
          await scheduler.locator('[data-menu-key="schedule-target-package"]').selectOption('2');
          assert.match(await scheduler.locator('.scheduler-preview').innerText(),/Premium 50 Mbps.*900\.00/);
          assert.match(await scheduler.locator('.scheduler-preview').innerText(),/Internet remains ON/);
        }else{
          // Playwright's isDisabled() follows the enclosing label to its select;
          // inspect each native option so this gate checks the no-op option itself.
          assert.equal(await scheduler.locator('[data-menu-key="schedule-internet-state"] option[value="on"]').evaluate(option=>option.disabled),true,'The current ON setting cannot be scheduled as a no-op');
          assert.equal(await scheduler.locator('[data-menu-key="schedule-internet-state"] option[value="off"]').evaluate(option=>option.disabled),false,'The different OFF setting remains selectable');
          await scheduler.locator('[data-menu-key="schedule-internet-state"]').selectOption('off');
          assert.match(await scheduler.locator('.scheduler-preview').innerText(),/Scheduled setting: OFF/);
        }
        await scheduler.locator('[data-menu-key="schedule-date-time"]').fill(new Date(Date.now()+7*3_600_000).toISOString().slice(0,16));
        await scheduler.locator('[data-menu-key="schedule-notes"]').fill('Visual preview only; no schedule is submitted.');
        assert.equal(await scheduler.locator('[data-menu-key="schedule-confirm"]').isChecked(),false,'The preview never confirms a scheduled mutation');
        await settleLayout(page);
        const measured=await page.evaluate(()=>({documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,controlOverflows:[...document.querySelectorAll('.scheduler-form select,.scheduler-form input:not([type="hidden"]),.scheduler-form textarea,.scheduler-form button')].filter(element=>{const box=element.getBoundingClientRect();return box.left<0||box.right>innerWidth+1||element.scrollWidth>element.clientWidth+1}).map(element=>element.getAttribute('data-menu-key')||element.tagName)}));
        const requests=await page.evaluate(()=>window.__fixtureRequests);
        all.push({name:'scheduler',kind,width,theme:'light',...measured,errors,requests});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'The actual scheduler form remains inside the page');assert.deepEqual(measured.controlOverflows,[],'Scheduler inputs and review controls are not clipped');
        assert.deepEqual(requests.filter(request=>!['GET','HEAD','LOADER'].includes(request.method)&&!['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(new URL(request.url,origin).pathname)),[],'Selecting a target/date never submits a schedule or another mutation');
        console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
  } finally {
    fs.writeFileSync(path.join(output, 'metrics.json'), JSON.stringify({ built, captures: all, failures }, null, 2));
    await browser?.close(); await new Promise(resolve => server.close(resolve));
  }
  assert.deepEqual(failures, [], 'Browser visual regressions; inspect artifacts/client-roster');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
