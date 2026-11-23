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
    return {
      viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
      searches: [...document.querySelectorAll('input[type="search"],input[name="q"]')].filter(visible).length,
      tableCount: document.querySelectorAll('table.client-roster-table').length,
      rowCount: rows.length, controlCount: table.querySelectorAll('button[role="switch"]').length,
      rowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
      rowWidths: rows.map(row => Math.round(row.getBoundingClientRect().width)),
      groupOverflows: mobileGroups.filter(element => element.getBoundingClientRect().right > innerWidth + 1).map(element => element.dataset.rosterGroup),
      controlBounds, controlOverflows: controlBounds.filter(control => control.overflow), wrappedSwitchLabels,
      duplicateMobileLists: document.querySelectorAll('.customer-mobile-list,.bl-mobile-list').length,
      theme: document.querySelector('.j-shell')?.dataset.theme,
    };
  });
}
async function main() {
  const built = buildPreview(output);
  const { server, origin } = await serve();
  const all = [], failures = [];
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    for (const name of ['customers', 'billing']) for (const width of [1536, 1440, 390, 360]) for (const theme of ['light', 'dark']) {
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
        assert.equal(measured.duplicateMobileLists, 0, 'No second hidden mobile control tree');
        assert.ok(measured.documentWidth <= width + 1, `Page overflows: ${measured.documentWidth}px at ${width}px`);
        assert.ok(measured.bodyWidth <= width + 1, `Body overflows: ${measured.bodyWidth}px at ${width}px`);
        assert.deepEqual(measured.controlOverflows, [], 'Connection and payment buttons fit their own cells without clipped labels');
        assert.deepEqual(measured.wrappedSwitchLabels, [], 'ON and OFF labels remain on one line');
        if (width < 500) assert.deepEqual(measured.groupOverflows, [], 'Card fields and controls remain inside mobile viewport');
        if (width > 1000) assert.ok(Math.max(...measured.rowHeights) <= 155, 'Collapsed rows must not be inflated by full router diagnostics');
        if (name === 'billing' && width === 1440 && theme === 'light') {
          assert.equal(await page.evaluate(() => window.__fixtureRequests.filter(request => request.url.startsWith('/api/nms')).length), 0,
            'Closed optical/traffic disclosures make no row requests');
          await page.locator('button[data-menu-key="client-optical-details"]').first().click();
          const network = page.locator('.client-network-popover');
          await network.getByText('Fixture OLT', { exact: true }).waitFor();
          assert.match(await network.innerText(), /-18\.4 dBm/);
          await page.screenshot({ path: path.join(output, label + '-optical.png'), fullPage: false });
          await network.getByRole('button', { name: 'Close', exact: true }).click();
        }
        if (name === 'billing' && width === 390) {
          await page.locator('.billing-status-button.unpaid').first().click();
          const dialog = page.locator('dialog.quick-collect-dialog'); await dialog.waitFor({ state: 'visible' });
          await dialog.locator('form').waitFor();
          assert.equal(await dialog.locator('input[type="checkbox"]:disabled').count(), 2, 'Unsupported receipt/restore options cannot pretend to execute');
          assert.equal(await dialog.locator('input[type="checkbox"]:checked').count(), 0);
          await page.screenshot({ path: path.join(output, label + '-quick-collect.png'), fullPage: false });
          await dialog.locator('button[type="submit"]').click();
          await dialog.getByRole('status').waitFor();
          assert.match(await dialog.innerText(), /Approval pending/);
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
  } finally {
    fs.writeFileSync(path.join(output, 'metrics.json'), JSON.stringify({ built, captures: all, failures }, null, 2));
    await browser?.close(); await new Promise(resolve => server.close(resolve));
  }
  assert.deepEqual(failures, [], 'Browser visual regressions; inspect artifacts/client-roster');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
