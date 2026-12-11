// Actual traffic rendering and SQLite regression; no production, HTTP or router access.
// Run: node scripts/test-traffic-graph-gaps.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const fixedNow = Date.parse('2026-11-23T12:00:00Z');
class FixtureDate extends Date {
  constructor(...args) { super(...(args.length ? args : [fixedNow])); }
  static now() { return fixedNow; }
}
const unexpected = () => { throw new Error('Graph rendering must not access server, HTTP or router state'); };
const unusedServerDependency = new Proxy({}, { get: () => unexpected });
const modules = new Map();
function loadTypescript(relative, extra = '') {
  const absolute = path.resolve(relative);
  if (modules.has(absolute)) return modules.get(absolute);
  const values = {};
  modules.set(absolute, values);
  const javascript = ts.transpileModule(fs.readFileSync(absolute, 'utf8') + extra, {
    fileName: absolute,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(javascript, {
    exports: values, module: { exports: values }, Date: FixtureDate,
    console, URL, Request, Response, fetch: unexpected,
    require(specifier) {
      if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
      if (specifier === 'react-router') return unusedServerDependency;
      if (specifier.endsWith('.css')) return {};
      const isRoute = absolute.includes(path.sep + 'routes' + path.sep);
      if (isRoute && !['../lib/use-ui-language', '../lib/traffic-graph'].includes(specifier)) {
        assert.ok(specifier.startsWith('../lib/') || specifier.startsWith('../components/'),
          'Unexpected route dependency: ' + specifier);
        return unusedServerDependency;
      }
      assert.ok(specifier.startsWith('.'), 'Unexpected production graph import: ' + specifier);
      const base = path.resolve(path.dirname(absolute), specifier);
      const filename = [base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find(file => fs.existsSync(file));
      assert.ok(filename, 'Referenced module must exist: ' + specifier);
      return loadTypescript(filename);
    },
  }, { filename: absolute, timeout: 3000 });
  return values;
}
const { buildTrafficSeries, parseTrafficTimestamp, trafficPointX } = loadTypescript('app/lib/traffic-graph.ts');
const options = { timestamp: p => p.at, rx: p => p.rx, tx: p => p.tx, identity: p => p.session, maxGapMs: 180000 };
const at = seconds => new Date(fixedNow + seconds * 1000).toISOString();
const row = (seconds, rx = 1, tx = 2, session = 'router-1/session-a') => ({ at: at(seconds), rx, tx, session });
const sampleSeries = rows => buildTrafficSeries(rows, options);
assert.equal(parseTrafficTimestamp('2026-11-23 12:00:00'), fixedNow, 'SQLite timestamps are UTC');
assert.equal(parseTrafficTimestamp('2026-11-23T18:00:00+06:00'), fixedNow);
assert.ok(Number.isNaN(parseTrafficTimestamp('invalid')));
assert.ok(Number.isNaN(parseTrafficTimestamp(null)));

const spaced = sampleSeries([row(3600), row(0), row(60)]);
assert.deepEqual(Array.from(spaced.points, p => p.time), [fixedNow, fixedNow + 60000, fixedNow + 3600000]);
assert.equal(trafficPointX(spaced.points[1].time, spaced.startTime, spaced.endTime, 600), 10,
  'One minute must occupy 1/60 of a one-hour axis, not half its width');
assert.deepEqual(Array.from(spaced.points, p => p.segmentStart), [true, false, true], 'Long raw outage splits the path');
const reset = sampleSeries([row(0), row(60, null, null), row(120)]);
assert.equal(reset.observations.length, 3, 'Null measurements must retain their time and break marker');
assert.equal(reset.points.length, 2);
assert.deepEqual(Array.from(reset.points, p => p.segmentStart), [true, true]);
assert.equal(sampleSeries([row(0), row(180)]).points[1].segmentStart, false);
assert.equal(sampleSeries([row(0), row(181)]).points[1].segmentStart, true);
assert.equal(sampleSeries([row(0), row(60, 1, 2, 'router-1/session-b')]).points[1].segmentStart, true,
  'Reconnects must break the line even within raw cadence');
assert.equal(sampleSeries([row(0), row(60, 1, 2, 'router-2/session-a')]).points[1].segmentStart, true,
  'Router changes must not join unrelated cumulative counters');
const zero = sampleSeries([row(0, 0, 0)]);
assert.equal(zero.points.length, 1, 'Measured idle traffic remains a real sample');
assert.equal(zero.points[0].rx, 0);
assert.equal(trafficPointX(zero.points[0].time, zero.startTime, zero.endTime, 600, 20), 300,
  'A single sample has a finite centered position');
const tail = sampleSeries([row(0), row(60, -1, 2), row(120, Infinity, 2), row(180, null, null)]);
assert.equal(tail.points.length, 1);
assert.equal(tail.endTime, fixedNow + 180000, 'Invalid-rate observations still reserve their actual time');
assert.equal(sampleSeries([]).points.length, 0);
console.log('PASS traffic series: actual time spacing, unknown/reset gaps, cadence, session/router boundaries and measured zero.');

const { UiLanguageContext } = loadTypescript('app/lib/ui-language-context.ts');
const { translateText } = loadTypescript('app/locales/index.ts');
const network = loadTypescript('app/routes/network-traffic-graphs.tsx', '\nexport { Graph as GraphForTest };');
const customer = loadTypescript('app/routes/customers.$customerId.tsx', '\nexport { CustomerTrafficGraph as GraphForTest };');
function render(Component, props, language = 'en') {
  return renderToStaticMarkup(React.createElement(UiLanguageContext.Provider, { value: language }, React.createElement(Component, props)));
}
const svgPaths = html => Array.from(html.matchAll(/<path\b[^>]*\bd="([^"]*)"/g), match => match[1]);
const vertices = svgPath => Array.from(svgPath.matchAll(/([ML])\s*(-?[\d.]+)[, ]+(-?[\d.]+)/g), match => ({ move: match[1], x: Number(match[2]), y: Number(match[3]) }));
const netRow = (seconds, extra = {}) => ({ id: seconds + 1, source_timestamp: at(seconds), rx_bps: 1000000, tx_bps: 2000000, ...extra });
function networkHtml(points, mode = 'raw', language = 'en') { return render(network.GraphForTest, { points, mode, unit: 'Mbps' }, language); }
const networkGap = networkHtml([netRow(0), netRow(60), netRow(3600)]);
const networkVertices = vertices(svgPaths(networkGap)[0]);
assert.equal(networkVertices.length, 3);
assert.deepEqual(networkVertices.map(p => p.move), ['M', 'L', 'M']);
assert.ok(Math.abs((networkVertices[1].x - networkVertices[0].x) / (networkVertices[2].x - networkVertices[0].x) - 1 / 60) < 0.001);
assert.equal(svgPaths(networkHtml([netRow(0), netRow(60, { rx_bps: null }), netRow(120)]))[0].match(/M/g).length, 2);
assert.ok(networkHtml([netRow(0, { rx_bps: 0, tx_bps: 0 })]).includes('<circle'), 'One zero sample must be visible');
assert.ok(!networkHtml([]).includes('<svg'), 'No samples must not fabricate a traffic graph');
for (const language of ['en', 'bn']) {
  assert.ok(networkHtml([netRow(0)], 'raw', language).includes(translateText('Recorded RX and TX graph', language)),
    'Network graph uses the real language context');
}
function assertBucketPath(mode, unit, buckets, seconds, expected) {
  const points = buckets.map((bucket, index) => netRow(seconds[index], { bucket, bucket_unit: unit }));
  assert.deepEqual(vertices(svgPaths(networkHtml(points, mode))[0]).map(p => p.move), expected, `${mode}/${unit} actual bucket continuity`);
}
assertBucketPath('hourly_avg', 'hour', ['2026-11-23T12:00:00', '2026-11-23T13:00:00', '2026-11-23T15:00:00'], [3590, 3605, 10805], ['M', 'L', 'M']);
assertBucketPath('daily_avg', 'day', ['2026-11-23', '2026-11-24', '2026-11-26'], [86390, 86405, 259205], ['M', 'L', 'M']);
assertBucketPath('lifetime_avg', 'minute', ['2026-11-23T18:00:00', '2026-11-23T18:01:00', '2026-11-23T18:03:00'], [0, 60, 180], ['M', 'L', 'M']);
assertBucketPath('lifetime_avg', 'hour', ['2026-11-23T18:00:00', '2026-11-23T19:00:00', '2026-11-23T21:00:00'], [0, 3600, 10800], ['M', 'L', 'M']);
assertBucketPath('lifetime_avg', 'day', ['2026-11-23', '2026-11-24', '2026-11-26'], [0, 86400, 259200], ['M', 'L', 'M']);
assertBucketPath('lifetime_avg', 'month', ['2026-11', '2026-12', '2027-01', '2027-03'], [0, 30 * 86400, 61 * 86400, 120 * 86400], ['M', 'L', 'L', 'M']);
const missingMetadata = [netRow(0, { bucket: '2026-11-23T18:00:00' }), netRow(3600, { bucket: '2026-11-23T19:00:00' })];
assert.deepEqual(vertices(svgPaths(networkHtml(missingMetadata, 'lifetime_avg'))[0]).map(p => p.move), ['M', 'M'],
  'Missing lifetime bucket unit must not invent continuity');
console.log('PASS actual Network Graph SSR: gaps, zero/single markers, real time axis, EN/BN and minute/hour/day/month buckets.');

const customerRow = (seconds, extra = {}) => ({ sampled_at: at(seconds), prev_at: at(seconds - 60), download_bps: 8000000, upload_bps: 4000000, router_id: 10, session_id: 'session-a', ...extra });
const customerState = (status, extra = {}) => ({ connection_status: status, connection_checked_at: at(-10), online_since: at(-600), offline_since: status === 'offline' ? at(-20) : null, ...extra });
const customerHtml = (samples, state, language = 'en') => render(customer.GraphForTest, { samples, customer: state }, language);
function currentRate(html, direction) {
  const element = html.match(new RegExp('<[^>]+data-current-rate="' + direction + '"[^>]*>([\\s\\S]*?)<\\/[^>]+>'));
  assert.ok(element, 'Current rate must have a stable named element');
  return element[1].replace(/<[^>]*>/g, '');
}
for (const status of ['offline', 'unknown']) {
  const html = customerHtml([customerRow(-60), customerRow(-30)], customerState(status));
  assert.ok(html.includes(`data-traffic-state="${status}"`));
  assert.ok(!currentRate(html, 'download').includes('8.00'), 'Historical speed is not a current rate while ' + status);
  assert.ok(!currentRate(html, 'upload').includes('4.00'));
  assert.ok(html.includes('<svg') && html.includes('data-recorded-series="download"'), 'Keep historical samples visible');
}
const online = customerHtml([customerRow(-60), customerRow(-30)], customerState('online'));
assert.ok(currentRate(online, 'download').includes('8.00'));
assert.ok(currentRate(online, 'upload').includes('4.00'));
const latestReset = customerHtml([customerRow(-60), customerRow(-30, { download_bps: null, upload_bps: null })], customerState('online'));
assert.ok(!currentRate(latestReset, 'download').includes('8.00'), 'A newer null/reset sample must suppress an older live-looking rate');
const reconnected = customerHtml([customerRow(-60)], customerState('online', { online_since: at(-20) }));
assert.ok(!currentRate(reconnected, 'download').includes('8.00'), 'Prior-session speed must not become the new online session rate');
const legacyState = customerState('online', { online_since: null, connection_session_id: 'session-b' });
assert.ok(!currentRate(customerHtml([customerRow(-30)], legacyState), 'download').includes('8.00'),
  'A legacy state without online_since must reject the preceding session rate');
assert.ok(currentRate(customerHtml([customerRow(-30, { session_id: 'session-b' })], legacyState), 'download').includes('8.00'),
  'A verified matching session still supports a legacy state without online_since');
assert.ok(!currentRate(customerHtml([customerRow(-30)], { ...legacyState, connection_session_id: null }), 'download').includes('8.00'),
  'No session identity or transition time cannot verify a current-session rate');
const staleState = customerHtml([customerRow(-30)], customerState('online', { connection_checked_at: at(-360) }));
assert.ok(staleState.includes('data-traffic-state="unknown"'));
assert.ok(!currentRate(staleState, 'download').includes('8.00'));
const staleSample = customerHtml([customerRow(-360)], customerState('online'));
assert.ok(!currentRate(staleSample, 'download').includes('8.00'));
const one = customerHtml([customerRow(-30, { download_bps: 0, upload_bps: 0 })], customerState('online'));
assert.ok(one.includes('<circle'), 'One measured customer sample must render a point');
assert.ok(currentRate(one, 'download').includes('0.00'), 'Actual zero remains a live measured rate');
const customerGaps = customerHtml([
  customerRow(-180), customerRow(-120, { download_bps: null, upload_bps: null }),
  customerRow(-60), customerRow(-30, { session_id: 'session-b' }),
], customerState('offline'));
assert.deepEqual(vertices(svgPaths(customerGaps)[0]).map(p => p.move), ['M', 'M', 'M']);
for (const language of ['en', 'bn']) {
  const html = customerHtml([], customerState('offline'), language);
  assert.ok(html.includes(translateText('Offline', language)), 'Offline status uses actual translations');
  assert.ok(!html.includes('<svg'), 'Offline without measurements must not fabricate zero samples');
}
console.log('PASS actual customer Graph SSR: explicit offline/unknown, historical retention, freshness, reset/reconnect, zero and single samples.');

// Execute the actual profile query, not a reimplemented rate formula.
const customerSource = fs.readFileSync('app/routes/customers.$customerId.tsx', 'utf8');
const query = customerSource.match(/const liveTrafficSamples=(?:localHistory\?\.traffic\?\?)?await safeRows\("liveTrafficSamples",db\.prepare\(`([\s\S]*?)`\)\.bind\(id\)\.all\(\)\)/)?.[1];
assert.ok(query, 'The real scoped PPPoE traffic query must remain testable');
const records = [
  [1, 1, 10, 'A', at(-900), 0, 0],
  [2, 1, 10, 'A', at(-840), 60000000, 30000000],
  [3, 1, 10, 'A', at(-780), 60000000, 30000000],
  [4, 1, 10, 'A', at(-720), 1, 1],
  [5, 1, 10, 'A', at(-660), 60000001, 30000001],
  [6, 1, 10, 'A', at(-300), 120000001, 60000001],
  [7, 1, 10, 'B', at(-240), 100, 100],
  [8, 1, 10, 'B', at(-180), 60000100, 30000100],
  [9, 1, 11, 'B', at(-120), 100, 100],
  [10, 1, 11, 'B', at(-60), 60000100, 30000100],
  [11, 2, 10, 'A', at(-30), 999999999, 999999999],
];
const python = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', `
import json, sqlite3, sys
payload=json.load(sys.stdin)
db=sqlite3.connect(':memory:')
db.row_factory=sqlite3.Row
db.execute('CREATE TABLE network_pppoe_usage_samples(id INTEGER PRIMARY KEY, customer_id INTEGER, router_id INTEGER, session_id TEXT, sampled_at TEXT, download_bytes_total INTEGER, upload_bytes_total INTEGER)')
db.executemany('INSERT INTO network_pppoe_usage_samples VALUES(?,?,?,?,?,?,?)',payload['records'])
print(json.dumps([dict(r) for r in db.execute(payload['query'],(1,)).fetchall()]))
`], { input: JSON.stringify({ query, records }), encoding: 'utf8' });
assert.equal(python.status, 0, python.stderr || python.error?.message);
const measured = JSON.parse(python.stdout);
assert.equal(measured.length, 10, 'The query must not include another customer');
const byStamp = new Map(measured.map(p => [p.sampled_at, p]));
for (const seconds of [-900, -720, -300, -240, -120]) {
  assert.equal(byStamp.get(at(seconds)).download_bps, null, 'First/reset/long-gap/router-boundary readings remain unknown');
}
assert.equal(byStamp.get(at(-780)).download_bps, 0);
assert.ok(Math.abs(byStamp.get(at(-840)).download_bps - 8000000) < 10, 'Recorded deltas retain their measured speed');
assert.equal(byStamp.get(at(-180)).session_id, 'B');
assert.equal(byStamp.get(at(-60)).router_id, 11);
assert.equal(byStamp.get(at(-60)).prev_at, at(-120));
const measuredGraph = customerHtml(measured, customerState('offline'));
assert.equal(vertices(svgPaths(measuredGraph)[0]).filter(p => p.move === 'M').length, 4,
  'Real SQL output must reach the renderer as separate recording segments');
console.log('PASS actual profile SQL in isolated SQLite: customer scope, retained session/router identity, null/reset/gap markers and measured zero.');

// Execute the network API's own aggregation function and generated SQL. Metadata
// must describe the real bucket calculation for each existing telemetry source.
const { DatabaseSync } = require('node:sqlite');
const networkApi = loadTypescript('app/routes/api.traffic-graphs.tsx', '\nexport { samples as SamplesForTest };');
async function verifyAggregationMetadata() {
  for (const type of ['mikrotik', 'olt']) {
    for (const [spanDays, expectedUnit] of [[0.5, 'minute'], [2, 'hour'], [46, 'day'], [731, 'month']]) {
      const fixture = createNetworkFixture(spanDays * 86400000);
      try {
        const values = await networkApi.SamplesForTest(fixture.db, type, 17, 'ether1', { range: 'lifetime', group: 'lifetime_avg' });
        assert.equal(values.length, 2, 'Retained samples remain scoped to the requested device/interface');
        assert.ok(values.every(value => value.bucket_unit === expectedUnit), `${type} lifetime metadata must match ${expectedUnit} SQL buckets`);
        assert.equal(values.reduce((sum, value) => sum + value.sample_count, 0), 2);
        assert.equal(values[0].rx_bps, 8000000);
        assert.equal(values[1].rx_bps, 0, 'Recorded zero must survive aggregation');
        assert.ok(values.every(value => typeof value.bucket === 'string' && value.source_timestamp), 'Bucket and source timestamp remain available');
      } finally { fixture.sqlite.close(); }
    }
    for (const [group, expectedUnit, spanMs] of [['hourly_avg', 'hour', 60000], ['daily_avg', 'day', 3600000]]) {
      const fixture = createNetworkFixture(spanMs);
      try {
        const values = await networkApi.SamplesForTest(fixture.db, type, 17, 'ether1', {
          range: 'custom', group, from: '2026-11-23', to: '2026-11-24',
        });
        assert.equal(values.length, 1);
        assert.equal(values[0].bucket_unit, expectedUnit, `${type} ${group} metadata`);
        assert.equal(values[0].sample_count, 2);
        assert.equal(values[0].rx_bps, 4000000, 'Average uses both actual observations');
        assert.equal(values[0].peak_rx_bps, 8000000, 'Peak remains the actual observed maximum');
      } finally { fixture.sqlite.close(); }
    }
  }
  console.log('PASS actual network API aggregation SQL: MikroTik/OLT minute, hour, day, month metadata, scoped readings, averages, peaks and measured zero.');
}
function createNetworkFixture(spanMs) {
  const sqlite = new DatabaseSync(':memory:');
  for (const table of ['network_traffic_samples', 'olt_connector_samples']) {
    sqlite.exec(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, router_id INTEGER, device_id INTEGER, interface_name TEXT, item_key TEXT, sample_type TEXT, rx_bps INTEGER, tx_bps INTEGER, source_timestamp TEXT, received_at TEXT)`);
    const insert = sqlite.prepare(`INSERT INTO ${table} VALUES(?,?,?,?,?,?,?,?,?,?)`);
    insert.run(1, 17, 17, 'ether1', 'ether1', 'interface', 8000000, 4000000, at(0), at(0));
    insert.run(2, 17, 17, 'ether1', 'ether1', 'interface', 0, 0, at(spanMs / 1000), at(spanMs / 1000));
    insert.run(3, 99, 99, 'ether1', 'ether1', 'interface', 999999999, 999999999, at(0), at(0));
    insert.run(4, 17, 17, 'ether2', 'ether2', 'interface', 999999999, 999999999, at(0), at(0));
  }
  return { sqlite, db: {
    prepare(sql) {
      assert.match(sql, /^SELECT /, 'Graph aggregation is read-only');
      return { bind(...parameters) {
        return {
          async first() { return sqlite.prepare(sql).get(...parameters) || null; },
          async all() { return { results: sqlite.prepare(sql).all(...parameters) }; },
        };
      } };
    },
  } };
}
verifyAggregationMetadata().catch(error => { console.error(error); process.exitCode = 1; });
