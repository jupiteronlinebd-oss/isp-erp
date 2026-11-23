// Run in a supported browser environment (CI installs pinned Playwright/Chromium).
// Uses synthetic fixtures, serves repository assets locally and blocks all external requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const { buildPreview } = require('./client-roster-preview.cjs');
const repo = path.resolve(__dirname, '..');
const output = path.join(repo, 'artifacts/client-roster');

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
    const rows = [...table.querySelectorAll('tbody > tr')];
    const tallestRow=rows.reduce((tallest,row)=>!tallest||row.getBoundingClientRect().height>tallest.getBoundingClientRect().height?row:tallest,null);
    const mobileGroups = [...table.querySelectorAll('tbody [data-roster-group]')].filter(visible);
    const controls = [...table.querySelectorAll('button[role="switch"],.billing-status-button')].filter(visible);
    const controlBounds = controls.map(element => {
      const box = element.getBoundingClientRect(), cell = element.closest('td').getBoundingClientRect();
      return { kind: element.getAttribute('role') === 'switch' ? 'connection' : 'billing', label: element.textContent.trim(),
        left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width),
        cellLeft: Math.round(cell.left), cellRight: Math.round(cell.right),
        overflow: box.left < cell.left - 1 || box.right > cell.right + 1 || box.left < -1 || box.right > innerWidth + 1 || element.scrollWidth > element.clientWidth + 1 };
    });
    const wrappedSwitchLabels = [...table.querySelectorAll('button[role="switch"] > span')].filter(visible).filter(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      return range.getClientRects().length > 1;
    }).map(element => element.textContent);
    const paymentInk=[...table.querySelectorAll('.billing-status-button.paid,.billing-status-button.unpaid')].filter(visible).map(element=>({status:element.classList.contains('paid')?'paid':'unpaid',colors:[element,...element.querySelectorAll('span')].filter(visible).map(node=>getComputedStyle(node).color)}));
    const monitoringLinkProblems=[...table.querySelectorAll('.ocm-monitor-link')].filter(visible).flatMap(element=>{
      const text=[...element.childNodes].find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim()),range=document.createRange();
      if(text)range.selectNodeContents(text);
      const box=element.getBoundingClientRect(),cell=element.closest('td').getBoundingClientRect(),lines=text?range.getClientRects().length:0;
      return lines!==1||box.left<cell.left-1||box.right>cell.right+1||element.scrollWidth>element.clientWidth+1?[{text:element.textContent.trim(),lines,left:box.left,right:box.right,cellLeft:cell.left,cellRight:cell.right}]:[];
    });
    return {
      viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
      searches: [...document.querySelectorAll('input[type="search"],input[name="q"]')].filter(visible).length,
      tableCount: document.querySelectorAll('table.client-roster-table').length,
      rowCount: rows.length, controlCount: table.querySelectorAll('button[role="switch"]').length,
      rowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
      tallestRowCells:tallestRow?[...tallestRow.children].map(cell=>({group:cell.dataset.rosterGroup||'select',width:Math.round(cell.getBoundingClientRect().width),contentHeight:Math.round(cell.firstElementChild?.getBoundingClientRect().height||0)})):[],
      rowWidths: rows.map(row => Math.round(row.getBoundingClientRect().width)),
      groupOverflows: mobileGroups.filter(element => element.getBoundingClientRect().right > innerWidth + 1).map(element => element.dataset.rosterGroup),
      controlBounds, controlOverflows: controlBounds.filter(control => control.overflow), wrappedSwitchLabels,paymentInk,monitoringLinkProblems,
      billingStatusCount: table.querySelectorAll('.billing-status-button').length,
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
  for(const index of [0,4]){
    const row=table.locator('tbody>tr').nth(index);
    if(name!=='monitoring'){
      const menu=row.locator('.list-row-actions');
      // Scrolling an off-screen customer into view legitimately hydrates its
      // lazy ON/OFF state. Settle that read before measuring the menu itself.
      await menu.locator('summary').scrollIntoViewIfNeeded();
      await row.locator('button[role="switch"]:not([disabled])').waitFor({state:'visible'});
      await settleLayout(page);
      const before=await row.evaluate(element=>element.getBoundingClientRect().height);
      await menu.locator('summary').click();
      await assertMenuBounds(page,menu.locator(':scope > .roster-menu-panel'),'Action menu');
      const after=await row.evaluate(element=>element.getBoundingClientRect().height);
      assert.ok(Math.abs(after-before)<2,`Opening an Action menu does not change row height: ${before.toFixed(2)}px to ${after.toFixed(2)}px`);
      if(index===4)await page.screenshot({path:path.join(output,label+'-action-menu.png'),fullPage:false});
      await page.keyboard.press('Escape');
      assert.equal(await menu.getAttribute('open'),null,'Escape closes the native Action disclosure');
    }
    const paid=row.locator('.billing-status-menu');
    await paid.locator('summary').click();
    await paid.locator('a[href*="payment-receipt"]').waitFor();
    await assertMenuBounds(page,paid.locator(':scope > .roster-menu-panel'),'Paid receipt menu');
    if(index===4)await page.screenshot({path:path.join(output,label+'-paid-menu.png'),fullPage:false});
    await page.keyboard.press('Escape');
    assert.equal(await paid.getAttribute('open'),null,'Escape closes Paid and restores its trigger focus');
  }
  if(name!=='billing')assert.ok(await page.evaluate(()=>window.__fixtureRequests.some(request=>request.url.includes('view=approved-receipt'))),'An aggregate payment status resolves its approved receipt when opened');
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
  const bounds=await details.evaluate(element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,viewport:innerWidth,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth};});
  assert.ok(bounds.left>=0&&bounds.right<=bounds.viewport+1&&bounds.scrollWidth<=bounds.clientWidth+1,'Monitoring details retain the diagnostic fields without horizontal clipping');
  await details.locator('summary').click();
  assert.equal(await details.getAttribute('open'),null);
}
async function checkVisibility(page, name) {
  const columns=page.locator('.list-columns');
  await columns.locator('summary').click();
  const server=columns.getByLabel('Server',{exact:true});
  await server.uncheck();await settleLayout(page);
  const groups=page.locator('table.client-roster-table [data-roster-group="network"]');
  assert.equal(await groups.count(),6,'The same permitted header and five field groups remain mounted');
  assert.equal(await page.locator('table.client-roster-table [data-roster-group="network"]:visible').count(),0,'Hiding the last visible field hides its entire group and heading');
  assert.equal(await page.locator('button[data-menu-key="client-optical-details"]:visible').count(),0,'Nested optical source markers honor Server visibility');
  assert.equal(await page.locator('.client-traffic-sparkline:visible').count(),0,'Nested traffic source markers honor Server visibility');
  assert.equal(await page.locator('a[data-menu-key="client-remote-ip"]:visible').count(),0,'Hiding the network source also hides derived remote-IP links');
  assert.equal(await page.locator('.client-remote-fallback:visible').first().innerText(),'rafiq1081','The PPPoE username remains readable when its network source is hidden');
  await page.reload();await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
  assert.equal(await page.locator('table.client-roster-table [data-roster-group="network"]:visible').count(),0,'Saved visibility survives a reload');
  await page.locator('.list-columns>summary').click();await page.locator('.list-columns').getByLabel('Server',{exact:true}).check();
  await page.locator('.list-columns>summary').click();await settleLayout(page);
  assert.equal(await page.locator('table.client-roster-table tbody [data-roster-group="network"]:visible').count(),5,'Restoring a source field restores every group');
  assert.equal(await page.locator('button[data-menu-key="client-optical-details"]:visible').count(),5);
  assert.equal(await page.locator('a[data-menu-key="client-remote-ip"]:visible').count(),3,'Only three fresh session IPs regain username links');
  if((await page.viewportSize()).width>1200)assert.equal(await page.locator('table.client-roster-table thead [data-roster-group="network"]:visible').count(),1);
}
async function checkRemoteIpLinks(page) {
  const rows=page.locator('table.client-roster-table tbody>tr');
  for(const [index,text,href] of [[0,'rafiq1081','http://100.64.1.11/'],[2,'fatema3001','http://[2001:db8::13]/']]){
    const link=rows.nth(index).locator('a[data-menu-key="client-remote-ip"]:visible');
    assert.equal(await link.innerText(),text,'The username itself is the live-IP link');
    assert.equal(await link.getAttribute('href'),href);
    assert.equal(await link.getAttribute('target'),'_blank');
    assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  }
  for(const index of [1,4])assert.equal(await rows.nth(index).locator('a[data-menu-key="client-remote-ip"]').count(),0,'Offline or stale observations never create a remote link');
  assert.equal(await rows.locator('a[data-menu-key="client-remote-ip"]:visible').count(),3);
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
  assert.equal(await button.locator('span').nth(1).evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(100, 116, 139)','A queued OFF request stays gray until the router acknowledges it');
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
async function checkSavedCollection(page,name,label){
  const rows=page.locator('table.client-roster-table tbody>tr'),paid=rows.first().locator('.billing-status-menu');
  await paid.locator('summary').click();await paid.locator('[data-menu-key="collect-payment-advance"]').click();
  let dialog=page.locator('dialog.quick-collect-dialog');await dialog.locator('[data-collection-invoice]').waitFor({state:'attached'});
  assert.equal(await dialog.locator('[data-collection-invoice]').inputValue(),'101','A paid customer keeps an exact existing invoice for advance allocation');
  assert.equal(await dialog.locator('[data-collection-print-invoice]').getAttribute('href'),'/billing/invoices/print?invoice_id=101&customer_id=1');
  assert.equal(await dialog.locator('input[type="month"]').inputValue(),'2026-11','Paid starts with the true invoice month');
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
  for(const method of ['cash','bkash','nagad']){
    await dialog.locator('[data-collection-method]').selectOption(method);
    assert.equal(await dialog.locator(`svg[data-brand="${method}"]`).count(),1,'The chosen payment method uses its real local symbol');
  }
  const advanced=dialog.locator('.quick-collect-extra');
  assert.equal(await advanced.isVisible(),true);
  assert.match(await advanced.innerText(),/Received By/);
  const receiver=advanced.locator('[data-collection-receiver]');
  assert.equal(await receiver.inputValue(),'19','Received By defaults to the authenticated staff');
  await receiver.selectOption('20');
  assert.equal(await receiver.inputValue(),'20','Already scoped staff can be selected');
  assert.equal(await dialog.locator('input[aria-label="Discount"]').count(),0,'Advance-only cannot apply discount');
  assert.match(await dialog.innerText(),/VAT is not tracked/);
  assert.equal(await advanced.isVisible(),true);
  const cash=dialog.locator('[data-collection-cash]');
  await cash.click();
  assert.equal(await cash.getAttribute('aria-pressed'),'true');
  assert.equal(await dialog.locator('[data-collection-method]').inputValue(),'cash');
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
    assert.equal(await dialog.locator('input[type="month"]').inputValue(),'2026-11');
    assert.equal(await dialog.locator('form').count(),0,'No invoice from another month leaks into the selected month');
    const requestsBefore=await page.evaluate(()=>window.__fixtureRequests.length);
    await dialog.locator('input[type="month"]').fill('2026-10');
    await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='204');
    assert.deepEqual(await page.evaluate(start=>window.__fixtureRequests.slice(start).filter(request=>request.url!=='/api/session-heartbeat').map(({url,method})=>({url,method})),requestsBefore),[
      {url:'/billing/collections?customer_id=4&billing_period=2026-10&collection_request=1',method:'LOADER'}
    ]);
    assert.equal(await dialog.locator('[data-collection-amount]').inputValue(),'400.00');
    assert.equal(await dialog.locator('[data-allocation="due"]').innerText(),'৳0');
    assert.equal(await dialog.locator('select[data-collection-invoice]').count(),0);await dialog.locator('.quick-collect-close').click();
  }
}
async function paletteMetrics(page) {
  return page.evaluate(()=>{const shell=document.querySelector('.j-shell'),active=document.querySelector('.j-sidebar a[aria-current="page"]');return{reference:shell.dataset.listReference||null,header:getComputedStyle(document.querySelector('.j-topbar')).backgroundColor,canvas:getComputedStyle(document.querySelector('.j-content')).backgroundColor,action:getComputedStyle(shell).getPropertyValue('--jos-action').trim(),active:active?{text:active.textContent,color:getComputedStyle(active).color,background:getComputedStyle(active).backgroundImage==='none'?getComputedStyle(active).backgroundColor:getComputedStyle(active).backgroundImage}:null};});
}
async function main() {
  const built = await buildPreview(output);
  const { server, origin } = await serve();
  const all = [], failures = [];
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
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
        assert.equal(measured.tableCount, 1, 'One responsive roster');
        assert.equal(measured.rowCount, 5);
        assert.equal(measured.controlCount, 5, 'Exactly one connection control per customer');
        assert.equal(measured.billingStatusCount,5,'Five payment statuses, each serving as the existing collection/receipt action');
        assert.equal(measured.legacyReceiveCount,0,'No duplicate legacy Receive Bill buttons');
        assert.equal(measured.duplicateMobileLists, 0, 'No second hidden mobile control tree');
        assert.ok(measured.documentWidth <= width + 1, `Page overflows: ${measured.documentWidth}px at ${width}px`);
        assert.ok(measured.bodyWidth <= width + 1, `Body overflows: ${measured.bodyWidth}px at ${width}px`);
        assert.deepEqual(measured.controlOverflows, [], 'Connection and payment buttons fit their own cells without clipped labels');
        assert.deepEqual(measured.wrappedSwitchLabels, [], 'ON and OFF labels remain on one line');
        assert.deepEqual(measured.monitoringLinkProblems,[],'Monitoring labels stay on one line and inside their action cell');
        for(const button of measured.paymentInk)for(const color of button.colors)assert.equal(color,'rgb(255, 255, 255)',`${button.status} keeps readable white default text in both themes`);
        if (width < 500) {
          assert.deepEqual(measured.groupOverflows, [], 'Card fields and controls remain inside mobile viewport');
          assert.ok(measured.mobileHeader.height<=66,'Phone header stays on one compact row');
          assert.ok(measured.mobileHeader.brandVisible&&measured.mobileHeader.brand==='JupiterBD');
          assert.ok(measured.mobileHeader.brandScrollWidth<=measured.mobileHeader.brandWidth+1,'Company brand is not truncated to Jup…');
        }
        if (width > 1000) assert.ok(Math.max(...measured.rowHeights) <= 95, 'Default desktop rows remain compact at95px or less');
        const palette=await paletteMetrics(page);
        if(theme==='light'){
          assert.equal(palette.reference,'true');assert.equal(palette.header,'rgb(11, 70, 160)');assert.equal(palette.canvas,'rgb(244, 247, 254)');
          assert.ok(palette.active,'Fixture NavLink must mark the actual current sidebar destination');
          assert.equal(palette.active.color,'rgb(255, 255, 255)');assert.match(palette.active.background,/18, 102, 237/);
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
          await page.locator('button[data-menu-key="client-optical-details"]').first().click();
          const network = page.locator('.client-network-popover');
          await network.getByText('Fixture OLT', { exact: true }).waitFor();
          assert.match(await network.innerText(), /-18\.4 dBm/);
          await page.screenshot({ path: path.join(output, label + '-optical.png'), fullPage: false });
          await network.getByRole('button', { name: 'Close', exact: true }).click();
        }
        if(width===1440&&theme==='light')await checkDirectConnectionToggle(page,label);
        if (width === 390 || width === 360) {
          await page.locator('.billing-status-button.unpaid').first().click();
          const dialog = page.locator('dialog.quick-collect-dialog'); await dialog.waitFor({ state: 'visible' });
          await dialog.locator('form').waitFor();
          assert.match(await dialog.locator('.quick-collect-options').innerText(), /Set Next Billing Date.*Unavailable.*Send SMS.*Unavailable/s);
          assert.equal(await dialog.locator('input[type="checkbox"]:checked').count(), 0);
          assert.match(await dialog.locator('[data-collection-client-code]').innerText(),/^JBD-1002$/);
          const note=dialog.locator('.quick-collect-note textarea');
          assert.equal(await note.isVisible(),true,'Remarks is visible without expanding Collection details');
          assert.equal(await dialog.locator('[data-collection-cash]').getAttribute('aria-pressed'),'true','Cash starts visibly selected');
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
        assert.deepEqual(await table.locator('tbody>tr').first().locator('[data-roster-group="identity"] .roster-group-content > .roster-field').evaluateAll(fields=>fields.map(field=>field.dataset.listCol)),['c2','c1','c0'],'A saved Code-first layout is rendered name-first');
        assert.equal(await page.locator(`[data-menu-key="${list}-profile"]:visible`).count(),0,'Legacy standalone profile buttons are consolidated in Action');
        assert.equal(await page.locator(`[data-menu-key="${list}-refresh"]:visible`).count(),0,'Legacy Refresh stays in the compact overflow menu');
        assert.equal(await page.locator(`[data-menu-key="${list}-export"]:visible`).count(),1,'Saved revisions retain the compact Export toolbar');
        if(denied){
          assert.equal(projected.network,false);assert.equal(projected.finance,false);
          assert.equal(measured.controlCount,0,'Restoration does not restore denied source controls');
          assert.equal(measured.billingStatusCount,0,'Restoration does not bypass denied billing fields');
          assert.equal(await table.locator('[data-roster-group="network"]').count(),0);
          assert.equal(await table.locator('a[data-menu-key="client-remote-ip"]').count(),0);
          assert.equal(await table.locator('[data-menu-key="client-optical-details"]').count(),0);
          assert.doesNotMatch(await table.innerText(),/JOS-R5|100\.64\.1\.|2001:db8/);
          const requests=await page.evaluate(()=>window.__fixtureRequests.filter(request=>/\/api\/(?:nms|customer-connection-control|payments)(?:\?|$)|\/billing\/collections/.test(request.url)));
          assert.deepEqual(requests,[],'Denied saved fields make no network, payment or receipt request');
        }else{
          assert.equal(projected.network,true);assert.equal(projected.finance,true);
          assert.equal(measured.controlCount,5,'All five permitted controls are restored despite legacy hiding');
          assert.equal(measured.billingStatusCount,5);assert.equal(await table.locator('tbody [data-roster-group="network"]:visible').count(),5);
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
        const ledger=page.locator('.collection'),trigger=ledger.locator('[data-collection-row-receive]');
        await trigger.waitFor();
        assert.match(await ledger.innerText(),/To invoice:.*500.*Advance:.*100/);
        const current=page.url();
        await page.screenshot({path:path.join(output,label+'-ledger.png'),fullPage:false});
        await trigger.click();
        const modal=page.locator('dialog[open].quick-collect-dialog');
        await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='101');
        assert.equal(await modal.locator('select[data-collection-invoice]').count(),0);
        assert.equal(await modal.locator('[data-collection-cash]').getAttribute('aria-pressed'),'true');
        assert.equal(await modal.locator('.quick-collect-extra').isVisible(),true);
        await modal.locator('[data-collection-amount]').fill('125');
        assert.equal(await modal.locator('[data-allocation="advance"]').innerText(),'৳125');
        await page.screenshot({path:path.join(output,label+'-receive.png'),fullPage:false});
        await modal.locator('.quick-collect-close').click();
        assert.equal(page.url(),current);
        await ledger.locator('.receive-cta').click();
        await ledger.locator('.customer-modal input').fill('Mamun');
        await ledger.locator('[data-collection-customer-result]').first().click();
        await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='102');
        assert.equal(page.url(),current);
        await modal.locator('.quick-collect-close').click();
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&r.url==='/api/payments')),false);
        console.log('PASS '+label+' exact same-page shared receive modal from ledger row and standalone picker');
      }catch(error){failures.push(label+': '+error.message+' '+fixtureErrors.join('; '));console.error('FAIL '+failures.at(-1));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:false}).catch(()=>{});}
      finally{await page.close();}
    }
    for(const [id,state] of [[101,'Paid'],[102,'Due']]){
      const page=await browser.newPage({viewport:{width:920,height:960}}),label='invoice-print-'+state.toLowerCase();
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(origin+'/?page=print&invoice_id='+id);
        const sheet=page.locator('.jos-invoice');
        await sheet.waitFor();
        assert.equal(await sheet.count(),1);
        assert.equal(await sheet.locator('.ji-number h2').innerText(),'JBD-2026-'+(id-100));
        assert.equal(await sheet.locator('.ji-status').innerText(),state);
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
      }catch(error){failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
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
        if(published==='default'){assert.equal(palette.reference,'true');assert.equal(palette.header,'rgb(11, 70, 160)');assert.equal(palette.canvas,'rgb(244, 247, 254)');assert.match(palette.active.background,/18, 102, 237/);}
        else{assert.equal(palette.reference,null);assert.equal(palette.header,'rgb(40, 66, 57)');assert.equal(palette.canvas,'rgb(237, 245, 239)');assert.equal(palette.action,'#276749');assert.equal(palette.active.background,'rgb(39, 103, 73)');}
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
        assert.equal(await page.locator('button[data-menu-key="client-bandwidth-details"]').count(),permission==='read-only'?0:5);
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
        console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){failures.push(label+': '+error.message);await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
  } finally {
    fs.writeFileSync(path.join(output, 'metrics.json'), JSON.stringify({ built, captures: all, failures }, null, 2));
    await browser?.close(); await new Promise(resolve => server.close(resolve));
  }
  assert.deepEqual(failures, [], 'Browser visual regressions; inspect artifacts/client-roster');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
