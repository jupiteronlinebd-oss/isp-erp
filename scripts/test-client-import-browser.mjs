import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const xlsx = createRequire(import.meta.url)("xlsx");
const assets = path.resolve("build/client/assets");
const entry = fs
  .readdirSync(assets)
  .find((f) => /^client-import-files\.client-.*\.js$/.test(f));
assert.ok(entry, "Run npm run build before the browser tests.");
const browser = [
  process.env.BROWSER_BIN,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find((f) => f && fs.existsSync(f));
assert.ok(browser, "Set BROWSER_BIN to an installed Chromium browser.");

// A real two-page PDF with independent, positioned text fragments on each page.
// The scanned fixture has a one-pixel inline image and no text operators.
function pdf(scanned) {
  const objects = [];
  function object(value) {
    objects.push(value);
    return objects.length;
  }
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>");
  object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < 2; i++) {
    const content = 1 + objects.length + 1;
    object(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents " +
        content +
        " 0 R >>",
    );
    const line = (text, x, y) =>
      "BT /F1 12 Tf 1 0 0 1 " + x + " " + y + " Tm (" + text + ") Tj ET\n";
    const data = scanned
      ? "q 10 0 0 10 10 10 cm BI /W 1 /H 1 /CS /G /BPC 8 ID X EI Q\n"
      : line("C.Code", 40, 740) +
        line("Client Name", 175, 740) +
        line("Mobile", 385, 740) +
        line("000" + (i + 1), 40, 700) +
        line(i ? "Ali Two" : "Ali One", 175, 700) +
        line("01712345678", 385, 700);
    object(
      "<< /Length " +
        Buffer.byteLength(data) +
        " >>\nstream\n" +
        data +
        "endstream",
    );
  }
  let text = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((s, i) => {
    offsets.push(text.length);
    text += i + 1 + " 0 obj\n" + s + "\nendobj\n";
  });
  const xref = text.length;
  text +=
    "xref\n0 " +
    offsets.length +
    "\n0000000000 65535 f \n" +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join("") +
    "trailer\n<< /Size " +
    offsets.length +
    " /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF";
  return Buffer.from(text);
}
const sheet = xlsx.utils.aoa_to_sheet([
  ["C.Code", "Client Name", "Mobile"],
  [1, "Ali One", "01712345678"],
]);
sheet.A2.z = "0000";
const book = xlsx.utils.book_new();
xlsx.utils.book_append_sheet(book, sheet, "Clients");
const fixtures = new Map([
  [
    "clients.csv",
    Buffer.from("C.Code,Client Name,Mobile\r\n0001,Ali One,01712345678"),
  ],
  ["clients.pdf", pdf(false)],
  ["scanned.pdf", pdf(true)],
]);
for (const type of ["xls", "xlsx"])
  fixtures.set(
    "clients." + type,
    xlsx.write(book, { bookType: type, type: "buffer" }),
  );

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/") {
    res.setHeader("Content-Type", "text/html");
    return res.end("<!doctype html><title>Import fixture</title>");
  }
  const name = path.basename(url.pathname);
  if (
    url.pathname.startsWith("/assets/") &&
    /^[\w.-]+$/.test(name) &&
    fs.existsSync(path.join(assets, name))
  ) {
    res.setHeader("Content-Type", "text/javascript");
    return fs.createReadStream(path.join(assets, name)).pipe(res);
  }
  if (fixtures.has(name)) return res.end(fixtures.get(name));
  res.statusCode = 404;
  res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const profile = fs.mkdtempSync(
  path.join(os.tmpdir(), "client-import-browser-"),
);
const proc = spawn(
  browser,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--disable-extensions",
    "--disable-background-networking",
    "--remote-debugging-pipe",
    "--user-data-dir=" + profile,
    ...(process.env.CI || process.platform === "win32" ? ["--no-sandbox"] : []),
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true },
);
const pending = new Map();
let last = 0,
  buffer = "",
  session;
proc.stdio[4].on("data", (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf("\0")) >= 0) {
    const msg = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    pending.get(msg.id)?.(msg);
  }
});
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++last;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error("Browser timeout: " + method));
    }, 15000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      pending.delete(id);
      msg.error ? reject(Error(msg.error.message)) : resolve(msg.result);
    });
    proc.stdio[3].write(
      JSON.stringify({ id, method, params, sessionId: session }) + "\0",
    );
  });
}
async function evaluate(expression) {
  const response = await call("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails)
    throw Error(
      response.exceptionDetails.exception?.description ||
        response.exceptionDetails.text,
    );
  return response.result.value;
}
try {
  const url = "http://127.0.0.1:" + server.address().port;
  const { targetId } = await call("Target.createTarget", {
    url: "about:blank",
  });
  session = (await call("Target.attachToTarget", { targetId, flatten: true }))
    .sessionId;
  await call("Page.navigate", { url });
  const run = (file, enabled = true) =>
    evaluate(
      "(async()=>{const {readImportFile}=await import(" +
        JSON.stringify(url + "/assets/" + entry) +
        ");const blob=await (await fetch(" +
        JSON.stringify(url + "/" + file) +
        ")).blob();return readImportFile(new File([blob]," +
        JSON.stringify(file) +
        "),5000," +
        enabled +
        ",false)})()",
    );
  for (const ext of ["csv", "xls", "xlsx", "pdf"]) {
    const { headers, rows } = await run("clients." + ext);
    assert.deepEqual(headers, ["C.Code", "Client Name", "Mobile"]);
    assert.deepEqual(rows[0], ["0001", "Ali One", "01712345678"]);
    if (ext === "pdf")
      assert.deepEqual(rows, [rows[0], ["0002", "Ali Two", "01712345678"]]);
  }
  await assert.rejects(
    run("scanned.pdf"),
    /This PDF has no selectable text\. Please upload a text-based PDF, CSV, or Excel file\./,
  );
  await assert.rejects(run("clients.pdf", false), /supported file formats/);
  console.log(
    "PASS — browser read CSV, BIFF XLS, XLSX, two-page text PDF and image-only PDF using the production bundle.",
  );
} finally {
  proc.kill();
  server.closeAllConnections();
  server.close();
  await new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) resolve();
    else proc.once("exit", resolve);
  });
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    /* Browser may still be releasing its profile. */
  }
}
