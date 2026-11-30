const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

const modalClasses = [
  'quick-collect-dialog', 'cbs-dialog', 'roster-action-dialog',
  'client-profile-drawer', 'bl-mac-dialog',
];
const css = [
  'erp-responsive', 'client-roster', 'billing-status-action', 'customer-billing-settings',
].map(name => fs.readFileSync(`app/styles/${name}.css`, 'utf8')).join('\n');

const groups = {
  clients: [['c8','Fibre plan'],['phone_speed','25 Mbps'],['c11','Exp: 2026-12-22 (69)'],
    ['phone_vip','No'],['c6','PPPoE'],['c9','Profile: 25 Mbps'],['c21','69 days']],
  billing: [['c8','Fibre plan'],['c9','Profile: basic'],['c6','Home'],['c10','2026-12-22 (19)'],['phone_vip','Yes']],
};
const row = ([kind, fields]) => `<main data-fixture="${kind}">
  <div class="roster-phone-table" style="overflow:auto;width:100%">
    <table class="client-roster-table" style="min-width:900px">
      <tbody><tr><td>Identity</td><td data-phone-field="ref-package" data-roster-list="${kind}">
         <div class="roster-phone-ref-content">${fields.map(([id,value]) =>
            `<div class="roster-phone-ref-line" data-list-col="${id}">${value}</div>`).join('')}</div>
      </td><td>Last column</td></tr></tbody>
    </table>
  </div>
</main>`;

(async () => {
  const binary = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    ...(binary ? { executablePath: binary } : {}),
    headless:true,args:['--no-sandbox','--disable-dev-shm-usage'],
  });
  try {
    for (const width of [320,390,740]) {
      for (const theme of ['light','dark']) {
        const page = await browser.newPage({viewport:{width,height:620},hasTouch:true});
        try {
          await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>${css}</style><div class="j-shell" data-theme="${theme}">
            <main class="j-main"><div class="j-content"><button id="open">Action</button>
            ${Object.entries(groups).map(row).join('')}
            <div id="fixture-dialogs" style="transform:translateX(-300px);overflow:hidden;width:200px">
              ${modalClasses.map(name =>
                `<dialog class="${name}" aria-label="${name}" style="width:980px">
                  <div>Choose a customer billing action</div><div style="height:860px"></div><button>Close</button>
                </dialog>`).join('')}
            </div><details class="list-row-actions"><summary>Actions</summary><div class="roster-menu-panel">Menu</div></details>
            </div></main></div>`);
          for (const set of Object.keys(groups)) {
            const measured = await page.locator(`[data-fixture="${set}"] .roster-phone-ref-content`).evaluate(grid => {
              const lines = [...grid.children].map(node => {
                const rect = node.getBoundingClientRect();
                return {top:rect.top,bottom:rect.bottom,text:node.textContent,wrap:getComputedStyle(node).whiteSpace};
              });
              return {lines, gap:parseFloat(getComputedStyle(grid).rowGap)};
            });
            assert.deepEqual(measured.lines.map(line => line.text),groups[set].map(([,value])=>value));
            assert.ok(measured.gap >= 1);
            for (const [i,line] of measured.lines.entries()) {
              assert.equal(line.wrap,'nowrap');
              if (i) assert.ok(line.top >= measured.lines[i-1].bottom + .5, `${set} fields collided at ${width}px`);
            }
          }
          await page.locator('.roster-phone-table').first().evaluate(wrap => {wrap.scrollLeft = 550;});
          for (const name of modalClasses) {
            const dialog = page.locator(`dialog.${name}`);
            const measured = await dialog.evaluate(element => {
              element.showModal();
              const {x,y,width,height,right,bottom} = element.getBoundingClientRect();
              return {x,y,width,height,right,bottom,sx:innerWidth,sy:innerHeight,
                overflow:element.scrollHeight > element.clientHeight,position:getComputedStyle(element).position};
            });
            assert.equal(measured.position,'fixed');
            assert.ok(measured.x >= 0 && measured.right <= width+1 && measured.width <= width*.92+1, `${name} width or clipping at ${width}px`);
            assert.ok(Math.abs(measured.x+measured.width/2-measured.sx/2) < 1, `${name} horizontal center`);
            assert.ok(Math.abs(measured.y+measured.height/2-measured.sy/2) < 1, `${name} vertical center`);
            assert.ok(measured.y >= 0 && measured.bottom <= measured.sy+1 && measured.overflow, `${name} keeps long content inside viewport`);
            await dialog.evaluate(element => {element.querySelector('button').scrollIntoView({block:'nearest'});});
            const close = await dialog.getByRole('button',{name:'Close'}).boundingBox();
            assert.ok(close && close.y >= 0 && close.y+close.height <= measured.sy+1, 'Close stays reachable after scrolling');
            await dialog.evaluate(element => element.close());
          }
          const actionMenu=page.locator('details.list-row-actions');
          assert.equal(await actionMenu.evaluate(details => details.open),false);
          await actionMenu.locator('summary').click();
          assert.equal(await actionMenu.evaluate(details => details.open),true);
          assert.equal(await actionMenu.locator('.roster-menu-panel').getAttribute('aria-modal'),null);
          assert.equal(await page.locator('dialog[open]').count(),0);
        } finally { await page.close(); }
      }
    }
  } finally {await browser.close();}
  console.log('PASS: mobile customer/billing rows do not overlap; native roster dialogs remain centered, bounded and scrollable at 320/390/740px in both themes.');
})().catch(error => {console.error(error);process.exitCode=1;});
