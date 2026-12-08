#!/usr/bin/env node
// Actual import route inside the existing ERP shell fixture. Only CSV parsing
// is needed here; format decoders have their own browser test. No commit or
// production request is permitted by this local-only preview server.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.env.CLIENT_IMPORT_PREVIEW_DIR || path.join(repo, "artifacts/client-import"));
const { buildPreview } = require("./client-roster-preview.cjs");
await buildPreview(output);
let entry = fs.readFileSync(path.join(output, "entry.jsx"), "utf8");
const additions = [];
for (const file of ["app/routes/customers.bulk-import.tsx", "app/lib/client-import.ts"]) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(repo, file), "utf8"), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const code = compiled.replace(/require\("([^"\n]+)"\)/g, (_all, specifier) => {
    if (!specifier.startsWith(".")) return `__r(${JSON.stringify(specifier)})`;
    if (specifier.includes(".server")) return "serverBoundary";
    const base = path.resolve(repo, path.dirname(file), specifier);
    const target = [base, base + ".ts", base + ".tsx"].find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    assert.ok(target, "Resolve import preview dependency " + specifier);
    return `__r(${JSON.stringify(path.relative(repo, target).split(path.sep).join("/"))})`;
  });
  additions.push(`modules[${JSON.stringify(file)}]=(module,exports)=>{${code}};`);
}
additions.push('modules["app/routes/customers.bulk-import.css"]=(module)=>{module.exports={}};');
additions.push('modules["app/lib/client-import-files.client.ts"]=(module)=>{module.exports={readImportFile:async(file,limit)=>{if(!file.name.endsWith(".csv"))throw Error("CSV-only visual fixture");return __r("app/lib/client-import.ts").csvTable(await file.text(),limit)}}};');
const css = fs.readFileSync(path.join(repo, "app/routes/customers.bulk-import.css"), "utf8");
assert.match(entry, /const Route=/);
assert.match(entry, /const routePath=/);
assert.match(entry, /ReactDOMClient\.createRoot\(document\)/);
entry = "const importNativeFetch=window.fetch.bind(window);\n" + entry
  .replace("const styleText=", "const styleText=" + JSON.stringify(css) + "+")
  .replace("const Route=", "const ExistingRoute=")
  .replace("const routePath=", 'const routePath="/customers/bulk-import";const inheritedFixtureRoutePath=');
entry = entry.replace("ReactDOMClient.createRoot(document)", `${additions.join("\n")}
routeLocation.pathname="/customers/bulk-import";
const inheritedFixtureFetch=window.fetch;
window.fetch=(url,options)=>String(url)==="/api/customers-bulk-preview"?importNativeFetch(url,options):inheritedFixtureFetch(url,options);
const ImportRoute=__r("app/routes/customers.bulk-import.tsx").default;
const importFixture={settings:{pdf_enabled:0,max_bulk_import_rows:5000,duplicate_mode:"skip",revision:1},admin:true,wizard:true,canCommit:true,routers:[]};
const Route=()=>React.createElement(DataContext.Provider,{value:importFixture},React.createElement(ImportRoute));
ReactDOMClient.createRoot(document)`);
fs.writeFileSync(path.join(output, "entry.jsx"), entry);
buildSync({ entryPoints: [path.join(output, "entry.jsx")], bundle: true, outfile: path.join(output, "app.js"), platform: "browser", format: "iife",
  target: "chrome120", nodePaths: [path.join(repo, "node_modules")], define: { "process.env.NODE_ENV": "\"development\"" }, logLevel: "error" });

const csv = "PPPoE ID,Client Name,Customer Code,Old Customer ID\n" +
  "example-first,Synthetic first,CURRENT-1,00007190\n" +
  "example-second,Synthetic second,CURRENT-2,NBQP312\n" +
  "example-repeat,Synthetic repeated,CURRENT-3,00007190\n";
const requests = [], serverErrors = [];
const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/api/customers-bulk-preview") {
      assert.equal(request.method, "POST");
      let raw = "";
      for await (const chunk of request) { raw += chunk; assert.ok(raw.length <= 262144); }
      const body = JSON.parse(raw);
      assert.equal(body.operation, "preview", "Visual test never commits an import");
      assert.equal(body.rows[0].legacy_client_code, "00007190");
      assert.equal(body.rows[1].legacy_client_code, "NBQP312");
      requests.push(body);
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ mode: "preview_only", rows: body.rows.map(() => ({ decision: "create", issues: [] })) }));
      return;
    }
    const root = ["/", "/index.html", "/app.js"].includes(url.pathname) ? output : path.join(repo, "public");
    const file = path.resolve(root, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404); response.end("No fixture asset"); return;
    }
    response.writeHead(200, { "Content-Type": file.endsWith(".js") ? "application/javascript" : file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(response);
  } catch (error) { serverErrors.push(error); response.writeHead(500); response.end("Fixture assertion failed"); }
});
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  let playwright;
  try { playwright = require("playwright"); }
  catch { playwright = require(path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES, "playwright")); }
  browser = await playwright.chromium.launch({ headless: true, ...(process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {}) });
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => new URL(route.request().url()).origin === origin || route.request().url().startsWith("data:") ? route.continue() : route.abort());
  for (const width of [360, 390, 412, 1280, 1440, 1536]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(origin + "/?theme=" + theme, { waitUntil: "networkidle" });
    const template = await page.getByRole("link", { name: "Download CSV template" }).getAttribute("href");
    assert.ok(decodeURIComponent(template).includes(",Legacy Client Code,"));
    await page.getByLabel("Source file", { exact: true }).setInputFiles({ name: "legacy-customers-synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    assert.equal(await page.getByLabel("Map Old Customer ID", { exact: true }).inputValue(), "legacy_client_code");
    await page.getByRole("button", { name: "Check duplicates and preview", exact: true }).click();
    await page.getByRole("heading", { name: "Import preview", exact: true }).waitFor();
    await page.getByText("2 ready · 1 skipped · 0 need review", { exact: true }).waitFor();
    await page.getByText("Edit a source row", { exact: true }).click();
    assert.equal(await page.getByLabel("Legacy Client Code", { exact: true }).inputValue(), "00007190");
    const header = page.getByRole("columnheader", { name: "Legacy Client Code", exact: true });
    await header.scrollIntoViewIfNeeded();
    const geometry = await page.locator(".bulk-client").evaluate(element => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, document: document.documentElement.scrollWidth, viewport: innerWidth,
        controls: [...element.querySelectorAll("input,select,button")].filter(control => control.getClientRects().length && !control.closest(".bulk-scroll")).map(control => {
          const rect = control.getBoundingClientRect(); return { label: control.getAttribute("aria-label") || control.type, left: rect.left, right: rect.right };
        }),
        scrollers: [...element.querySelectorAll(".bulk-scroll")].map(scroller => { const rect = scroller.getBoundingClientRect(); return { left: rect.left, right: rect.right }; }) };
    });
    assert.ok(geometry.left >= -1 && geometry.right <= width + 1 && geometry.document <= width + 1, JSON.stringify({ width, theme, geometry }));
    assert.ok(geometry.controls.every(control => control.left >= -1 && control.right <= width + 1), JSON.stringify({ width, theme, controls: geometry.controls }));
    assert.ok(geometry.scrollers.every(scroller => scroller.left >= -1 && scroller.right <= width + 1));
    const headerBox = await header.boundingBox();
    assert.ok(headerBox.x >= -1 && headerBox.x + headerBox.width <= width + 1, "Old-code header is readable after table scroll");
    assert.equal(await header.evaluate(element => getComputedStyle(element).whiteSpace), "nowrap");
    assert.equal(await page.locator(".bulk-identifier").first().evaluate(element => getComputedStyle(element).whiteSpace), "nowrap");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(output, `import-${width}-${theme}.png`), fullPage: true });
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(serverErrors, []);
  assert.equal(requests.length, 12);
  console.log("PASS import UI: actual route + existing ERP shell at six phone/desktop widths in Normal/Dark, CSV template/auto-mapping, literal leading zeros, duplicate preview, editable old code and contained scrolling; 12 local previews only.");
  console.log("Screenshots: " + output);
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
