// Run the real component and formatter with deterministic React effect, clock
// and viewport boundaries. No DOM package or real browser is needed by CI.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function compile(path) {
 const result = ts.transpileModule(fs.readFileSync(path, "utf8"), { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true });
 assert.equal(result.diagnostics?.length || 0, 0, path + " compiles");
 return result.outputText;
}
const component = compile("app/components/connection-duration.tsx");
const formatter = compile("app/lib/connection-duration.ts");
function fixture({ intersection = true, server = false } = {}) {
 let now = Date.parse("2026-11-23T00:10:00Z"), rendering, timerId = 0;
 const timers = new Map(), listeners = new Map(), observers = [], rows = new Set();
 class Clock extends Date { static now() { return now; } }
 const document = { visibilityState: "visible", addEventListener(event, fn) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event).add(fn); }, removeEventListener(event, fn) { listeners.get(event)?.delete(fn); if (!listeners.get(event)?.size) listeners.delete(event); } };
 const window = { setInterval(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId; }, clearInterval(id) { timers.delete(id); } };
 class Viewport {
  constructor(callback) { this.callback = callback; this.elements = new Set(); this.disconnected = false; observers.push(this); }
  observe(element) { this.elements.add(element); }
  unobserve(element) { this.elements.delete(element); }
  disconnect() { this.elements.clear(); this.disconnected = true; }
 }
 const react = {
  useState(initial) {
   const row = rendering, index = row.cursor++;
   if (!(index in row.hooks)) row.hooks[index] = typeof initial === "function" ? initial() : initial;
   return [row.hooks[index], value => { const next = typeof value === "function" ? value(row.hooks[index]) : value; if (!Object.is(next, row.hooks[index])) { row.hooks[index] = next; row.dirty = true; } }];
  },
  useRef(initial) { const row = rendering, index = row.cursor++; return row.hooks[index] ||= { current: initial }; },
  useEffect(callback, dependencies) {
   const row = rendering, index = row.cursor++, previous = row.effects.get(index);
   if (!previous || dependencies.some((value, i) => !Object.is(value, previous.dependencies[i]))) row.nextEffects.push({ index, callback, dependencies });
  },
 };
 const jsx = (type, props) => ({ type, props });
 const formatExports = {};
 vm.runInNewContext(formatter, { exports: formatExports, Date: Clock, console });
 const imports = { react, "react/jsx-runtime": { jsx, jsxs: jsx }, "../lib/connection-duration": formatExports };
 const exports = {};
 const context = { exports, require: name => { assert.ok(imports[name], "unexpected import " + name); return imports[name]; }, Date: Clock, console };
 if (!server) Object.assign(context, { window, document, ...(intersection ? { IntersectionObserver: Viewport } : {}) });
 vm.runInNewContext(component, context);
 function render(row) {
  row.cursor = 0; row.nextEffects = []; row.dirty = false; row.renders++;
  rendering = row; row.output = exports.ConnectionDuration(row.props); rendering = null;
  if (row.output?.props.ref) row.output.props.ref.current = row.node;
  else for (const hook of row.hooks) if (hook && typeof hook === "object" && "current" in hook) hook.current = null;
  if (!server) for (const effect of row.nextEffects) {
   row.effects.get(effect.index)?.cleanup?.();
   row.effects.set(effect.index, { ...effect, cleanup: effect.callback() });
  }
 }
 function flush() { for (let pass = 0; [...rows].some(row => row.dirty); pass++) { assert.ok(pass < 10, "state updates settle"); for (const row of rows) if (row.dirty) render(row); } }
 function mount(props) { const row = { props, hooks: [], effects: new Map(), node: {}, renders: 0 }; rows.add(row); render(row); flush(); return row; }
 function update(row, props) { row.props = props; render(row); flush(); }
 function unmount(row) { for (const effect of row.effects.values()) effect.cleanup?.(); rows.delete(row); }
 return { timers, listeners, observers, mount, update, unmount,
  advance(ms) { now += ms; for (const { fn, ms: interval } of [...timers.values()]) { assert.equal(interval, 1000, "display retains second precision"); fn(); } flush(); },
  visibility(state) { document.visibilityState = state; for (const fn of listeners.get("visibilitychange") || []) fn(); flush(); },
  viewport(selected, visible) { for (const observer of observers) { const entries = selected.filter(row => observer.elements.has(row.node)).map(row => ({ target: row.node, isIntersecting: visible })); if (entries.length) observer.callback(entries); } flush(); },
  now: () => now,
 };
}

const valid = { status: "online", since: "2026-11-23 00:00:00" };
let f = fixture();
for (const props of [{ ...valid, status: "unknown" }, { ...valid, status: null }, { status: "online" }, { ...valid, since: "" }, { ...valid, since: "bad date" }, { ...valid, since: "2027-01-01" }]) {
 const row = f.mount(props); assert.equal(row.output, null); f.unmount(row);
}
assert.equal(f.timers.size, 0, "unknown or invalid transitions never start a timer");
assert.equal(f.observers.length, 0, "non-rendered rows never create viewport observers");
assert.equal(f.listeners.size, 0, "non-rendered rows add no document listeners");

const rows = Array.from({ length: 100 }, () => f.mount(valid));
assert.equal(f.observers.length, 1, "all rows share one viewport observer");
assert.equal(f.timers.size, 0, "offscreen rows do not start clocks before viewport observation");
assert.equal(rows[0].output.props.children, "0d.00.10.00");
f.viewport(rows.slice(0, 10), true);
assert.equal(f.timers.size, 1, "one clock serves all visible rows");
const untouched = rows[50].renders;
f.advance(5_000);
assert.equal(rows[0].output.props.children, "0d.00.10.05", "elapsed time uses wall time rather than counting timer callbacks");
assert.equal(rows[50].renders, untouched, "offscreen rows do not re-render every second");
f.visibility("hidden");
assert.equal(f.timers.size, 0, "background tabs stop the shared timer");
const hiddenRenders = rows[0].renders;
f.advance(60_000);
assert.equal(rows[0].renders, hiddenRenders, "hidden tabs do not update row state");
f.visibility("visible");
assert.equal(f.timers.size, 1);
assert.equal(rows[0].output.props.children, "0d.00.11.05", "foreground resumes with the current duration immediately");
f.viewport(rows.slice(0, 10), false);
assert.equal(f.timers.size, 0, "scrolling all rows out of view stops the timer");
f.advance(30_000);
f.viewport([rows[50]], true);
assert.equal(rows[50].output.props.children, "0d.00.11.35", "newly visible rows catch up immediately");
f.update(rows[50], { ...valid, status: "unknown" });
assert.equal(rows[50].output, null);
assert.equal(f.timers.size, 0, "transition to unknown unsubscribes the visible row");
f.advance(20_000);
f.update(rows[50], { status: "offline", since: new Date(f.now() - 2_000).toISOString() });
assert.equal(rows[50].output.props.children, "0d.00.00.02", "new props use current time after the row clock was paused");
f.viewport([rows[50]], true);
assert.equal(f.timers.size, 1);
const oldObserver = f.observers[0];
for (const row of rows) f.unmount(row);
assert.equal(f.timers.size, 0);
assert.equal(f.listeners.size, 0);
assert.equal(oldObserver.disconnected, true);
oldObserver.callback([{ target: rows[0].node, isIntersecting: true }]);
assert.equal(f.timers.size, 0, "late observer callbacks cannot resurrect an unmounted clock");
const replacement = f.mount(valid);
oldObserver.callback([{ target: replacement.node, isIntersecting: true }]);
assert.equal(f.timers.size, 0, "callbacks from a disposed observer cannot update a new route");
f.viewport([replacement], true); assert.equal(f.timers.size, 1); f.unmount(replacement);

f = fixture({ intersection: false });
const fallback = Array.from({ length: 100 }, () => f.mount(valid));
assert.equal(f.timers.size, 1, "browsers without IntersectionObserver still use only one timer");
f.advance(1_000); assert.equal(fallback[99].output.props.children, "0d.00.10.01");
f.visibility("hidden"); assert.equal(f.timers.size, 0);
f.advance(10_000); f.visibility("visible");
assert.equal(fallback[99].output.props.children, "0d.00.10.11");
for (const row of fallback) f.unmount(row);
assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0);

f = fixture({ server: true });
const firstRequest = f.mount(valid); assert.equal(firstRequest.output.props.children, "0d.00.10.00");
f.advance(30_000);
const secondRequest = f.mount(valid); assert.equal(secondRequest.output.props.children, "0d.00.10.30");
assert.equal(f.timers.size, 0, "server rendering does not access browser globals or retain a request clock");
console.log("PASS connection duration clock: 100 rows share one timer/observer; invalid, hidden and offscreen rows stay idle; foreground/viewport catch up; route cleanup and SSR remain isolated.");
