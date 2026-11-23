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
    await row.locator('button[data-menu-key="billing-status-paid"]').click();
    const collect=page.locator('dialog[open].quick-collect-dialog');
    const cust=await row.innerText();
    await collect.waitFor({state:'visible'});
    const headingId=await collect.getAttribute('aria-labelledby');
    assert.match(headingId,/^quick-collect-title-\d+$/,'Open dialog references its actual row-scoped heading');
    const heading=collect.locator('h2[id="'+headingId+'"]');
    await heading.waitFor({state:'visible'});
    // The shell injects a global Help button inside eligible headings.
    const headingText=await heading.evaluate(element=>{
      const copy=element.cloneNode(true);
      copy.querySelectorAll('[data-page-help]').forEach(help=>help.remove());
      return copy.textContent.trim();
    });
    assert.equal(headingText,'Receive Bill');
    assert.ok(cust.includes(await collect.locator('.quick-collect-customer > div:first-child > strong').innerText()),'Paid opens the selected customer form');
    const invoice=collect.locator('select[required]');
    await invoice.waitFor();
    await page.waitForFunction(expected=>document.querySelector('dialog[open].quick-collect-dialog select[required]')?.value===expected,String(101+index));
    assert.equal(await invoice.inputValue(),String(101+index),'The exact clicked fixture customer supplies the selected invoice');
    const month=collect.locator('input[type="month"]');
    const paymentDate=collect.locator('input[type="date"]');
    assert.equal(await month.inputValue(),'2026-11','Default month matches rendered invoice or Billing List period');
    const originalPaymentDate=await paymentDate.inputValue();
    assert.match(originalPaymentDate,/^\d{4}-\d{2}-\d{2}$/);
    assert.match(await collect.locator('.quick-collect-options').innerText(),/Auto-unblock MikroTik PPPoE and SMS receipts are unavailable/);
    assert.equal(await collect.locator('input[type="checkbox"]').count(),0,'Unsupported settings cannot be submitted');
    if(index===0){
      const formWidth=await collect.evaluate(element=>Math.round(element.getBoundingClientRect().width));
      assert.ok(formWidth<=Math.min(501,page.viewportSize().width-10),'Compact modal fits the current viewport');
      const primary=collect.locator('button[type="submit"]');
      const box=await primary.boundingBox();
      assert.ok(box&&box.height>=43&&box.y>=0&&box.y+box.height<=page.viewportSize().height,'Primary action is reachable without scrolling the background');
    }
    await collect.getByText('This collection will be submitted as an advance for approval.',{exact:true}).waitFor();
    await collect.getByText('Receipt and payment history',{exact:true}).click();
    if(name!=='billing')await collect.getByRole('button',{name:'Find approved receipt'}).click();
    await collect.locator('a[href*="payment-receipt"]').waitFor();
    if(index===4)await page.screenshot({path:path.join(output,label+'-paid-collect.png'),fullPage:false});
    if(index===0){
      await page.screenshot({path:path.join(output,label+'-paid-month-preview.png'),fullPage:false});
      const requestsBefore=await page.evaluate(()=>window.__fixtureRequests.length);
      await month.fill('2026-10');
      await page.waitForFunction(()=>document.querySelector('dialog[open].quick-collect-dialog select[required]')?.value==='201');
      assert.equal(await paymentDate.inputValue(),originalPaymentDate,'Bill Month and Payment Date are independent');
      assert.equal(await collect.locator('input[type="number"]').first().inputValue(),'275.00');
      assert.equal(await collect.getByText('This collection will be submitted as an advance for approval.',{exact:true}).count(),0,'A historical due invoice is not treated as an advance');
      assert.equal(await collect.locator('a[href*="payment-receipt"]').count(),0,'Changing the month clears the previously approved receipt');
      await month.fill('2026-09');
      await collect.getByText('No eligible invoice for the selected month.',{exact:true}).waitFor();
      assert.equal(await collect.locator('form').count(),0);
      const observed=await page.evaluate(start=>window.__fixtureRequests.slice(start).filter(request=>request.url!=='/api/session-heartbeat'),requestsBefore);
      assert.deepEqual(observed,[
        {url:'/billing/collections?customer_id=1&billing_period=2026-10&collection_request=1',method:'LOADER'},
        {url:'/billing/collections?customer_id=1&billing_period=2026-09&collection_request=2',method:'LOADER'},
      ],'Month changes only issue scoped collection reads; the independent shell heartbeat is excluded');
    }
    await page.keyboard.press('Escape');
    await collect.waitFor({state:'hidden'});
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
  await page.reload();await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
  assert.equal(await page.locator('table.client-roster-table [data-roster-group="network"]:visible').count(),0,'Saved visibility survives a reload');
  await page.locator('.list-columns>summary').click();await page.locator('.list-columns').getByLabel('Server',{exact:true}).check();
  await page.locator('.list-columns>summary').click();await settleLayout(page);
  assert.equal(await page.locator('table.client-roster-table tbody [data-roster-group="network"]:visible').count(),5,'Restoring a source field restores every group');
  assert.equal(await page.locator('button[data-menu-key="client-optical-details"]:visible').count(),5);
  if((await page.viewportSize()).width>1200)assert.equal(await page.locator('table.client-roster-table thead [data-roster-group="network"]:visible').count(),1);
}
async function paletteMetrics(page) {
  return page.evaluate(()=>{const shell=document.querySelector('.j-shell'),active=document.querySelector('.j-sidebar a[aria-current="page"]');return{reference:shell.dataset.listReference||null,header:getComputedStyle(document.querySelector('.j-topbar')).backgroundColor,canvas:getComputedStyle(document.querySelector('.j-content')).backgroundColor,action:getComputedStyle(shell).getPropertyValue('--jos-action').trim(),active:active?{text:active.textContent,color:getComputedStyle(active).color,background:getComputedStyle(active).backgroundImage==='none'?getComputedStyle(active).backgroundColor:getComputedStyle(active).backgroundImage}:null};});
}
async function main() {
  const built = buildPreview(output);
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
        if (width === 390) {
          await page.locator('.billing-status-button.unpaid').first().click();
          const dialog = page.locator('dialog.quick-collect-dialog'); await dialog.waitFor({ state: 'visible' });
          await dialog.locator('form').waitFor();
          assert.match(await dialog.locator('.quick-collect-options').innerText(), /unavailable in this form/);
          assert.equal(await dialog.locator('input[type="checkbox"]:checked').count(), 0);
          await page.screenshot({ path: path.join(output, label + '-quick-collect.png'), fullPage: false });
          await dialog.locator('button[type="submit"]').click();
          await dialog.getByRole('status').waitFor();
          assert.match(await dialog.innerText(), /Submitted for approval/);
          assert.equal(await dialog.locator('form').count(), 0);
          const postCount = await page.evaluate(() => window.__fixtureRequests.filter(request => request.url === '/api/payments' && request.method === 'POST').length);
          assert.equal(postCount, 1);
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
