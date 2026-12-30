import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.js';
import { createBambuddy } from '../server/bambuddy.js';
import { loads, lastRun, normalizePrinter, normalizeQueue, jobName } from '../server/normalize.js';

const KEY = 'test-key';
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));

/** A stand-in Bambuddy plus the app in front of it. */
async function setup(t, { statusTtl = 0, printers = 2 } = {}) {
  const b = { patches: [], run: { id: 7, archive_id: 3, printer_id: 1, status: 'completed', print_name: 'a.3mf' }, connected: true, posts: [], calls: [], fail: {}, waiting: { 1: true, 2: false }, delay: 0 };
  const fake = http.createServer(async (req, res) => {
    const p = req.url.replace('/api/v1', '');
    b.calls.push(`${req.method} ${p}`);
    const out = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers['x-api-key'] !== KEY) return out(401, {});
    for (const [k, code] of Object.entries(b.fail)) if (`${req.method} ${p}`.startsWith(k)) return out(code, { detail: 'secret internals' });
    if (p === '/printers/') return out(200, Array.from({ length: printers }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, model: 'P1P', is_active: true, ip_address: '10.0.0.9', serial_number: 'SERIAL' })));
    let m = /^\/printers\/(\d+)\/status$/.exec(p);
    if (m) {
      const body = { connected: b.connected, state: 'FINISH', awaiting_plate_clear: b.waiting[m[1]] };
      await new Promise((r) => setTimeout(r, b.delay));
      return out(200, body);
    }
    m = /^\/printers\/(\d+)\/clear-plate$/.exec(p);
    if (m && req.method === 'POST') { b.posts.push(Number(m[1])); b.waiting[m[1]] = false; return out(200, {}); }
    if (p.startsWith('/print-log/')) return out(200, { items: p.includes('printer_id=1&') ? [b.run] : [] });
    if (req.method === 'PATCH') {
      let raw = '';
      for await (const c of req) raw += c;
      b.patches.push([p, JSON.parse(raw)]);
      return out(200, {});
    }
    if (p === '/queue/todo') return out(200, { groups: [{ printer_id: 1, entries: [{ kind: 'load_filament', jobs: [{ name: 'Pot.3mf' }], filaments: [{ type: 'PETG', color: '#2E9E5B', color_name: 'Green' }] }] }] });
    if (p.startsWith('/queue/')) return out(200, [{ status: 'pending', position: 1, printer_id: 1, library_file_name: 'a.3mf' }]);
    if (p.endsWith('/camera/snapshot')) { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end('jpg'); }
    return out(404, {});
  });
  const app = createApp(createBambuddy({ url: await listen(fake), apiKey: KEY, statusTtl, timeout: 1500 }));
  const base = await listen(app);
  const close = (s) => { s.closeAllConnections(); s.close(); };
  t.after(() => { close(app); close(fake); });
  b.kill = () => close(fake);
  b.base = base;
  b.read = async () => (await fetch(`${base}/api/printers`)).json();
  b.clear = (id, headers = { 'content-type': 'application/json', origin: base }) => fetch(`${base}/api/clear-plate/${id}`, { method: 'POST', headers, body: '{}' });
  b.rate = (id, body) => fetch(`${base}/api/rate/${id}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  return b;
}
const st = (s) => normalizePrinter({ id: 1, name: 'x' }, { connected: true, ...s });

test('states and who needs attention', () => {
  assert.equal(st({ state: 'RUNNING', progress: 5, remaining_time: 33 }).minutesLeft, 33);
  assert.deepEqual([st({ state: 'PAUSE' }).state, st({ state: 'PAUSE' }).attention], ['paused', true]);
  assert.equal(st({ state: 'FINISH', awaiting_plate_clear: true }).state, 'clear-plate');
  assert.equal(st({ state: 'FINISH' }).state, 'finished');
  const failed = st({ state: 'FAILED', awaiting_plate_clear: true });
  assert.deepEqual([failed.state, failed.awaitingClear], ['failed', true]);
  const off = normalizePrinter({ id: 1, name: 'x' }, { connected: false, awaiting_plate_clear: true });
  assert.deepEqual([off.state, off.awaitingClear], ['offline', true]); // switched off, plate still to clear
  assert.equal(normalizePrinter({ id: 1 }, null).state, 'offline');
});

test('notices are not problems', () => {
  const e = (o) => st({ state: 'RUNNING', hms_errors: [o] }).problems.length;
  assert.equal(e({ severity: 3, full_code: '0123456789abcdef', description: 'Top cover open' }), 0);
  assert.equal(e({ severity: 2, full_code: '03008004', description: 'Ran out' }), 1);
  assert.equal(e({ severity: 1, full_code: '1', description: null }), 0);
});

test('queue order, names and odd input', () => {
  const q = normalizeQueue([{ status: 'pending', position: 2, archive_name: 'b.gcode.3mf' }, { status: 'pending', position: 1, library_file_name: 'a.3mf', printer_id: 4 }, { status: 'printing' }, null]);
  assert.deepEqual(q.map((x) => [x.name, x.printerId]), [['a', 4], ['b', null]]);
  assert.deepEqual(normalizeQueue({}), []);
  assert.equal(jobName('Dragon.gcode.3mf'), 'Dragon');
});

test('clearing a plate sends one command and the next read shows it', async (t) => {
  const b = await setup(t, { statusTtl: 60000 });
  assert.equal((await b.read()).printers[0].awaitingClear, true);
  assert.equal((await b.clear(1)).status, 200);
  assert.deepEqual(b.posts, [1]);
  assert.equal((await b.read()).printers[0].awaitingClear, false);
});

test('a read already under way does not bring the old state back', async (t) => {
  const b = await setup(t, { statusTtl: 60000 });
  await b.read();
  assert.equal((await b.clear(1)).status, 200); // empties the cache
  b.waiting[1] = true; b.delay = 250;
  const old = b.read();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal((await b.clear(1)).status, 200);
  await old;
  assert.equal((await b.read()).printers[0].awaitingClear, false);
});

test('refuses a printer that is not waiting, unknown, or cleared twice at once', async (t) => {
  const b = await setup(t);
  const r = await b.clear(2);
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /not waiting/);
  assert.equal((await b.clear(99)).status, 404);
  b.delay = 100;
  const codes = (await Promise.all([b.clear(1), b.clear(1), b.clear(1)])).map((x) => x.status).sort();
  assert.deepEqual(codes, [200, 502, 502]);
  assert.deepEqual(b.posts, [1]);
});

test('refuses other sites and every other command', async (t) => {
  const b = await setup(t);
  assert.equal((await b.clear(1, { 'content-type': 'text/plain', origin: b.base })).status, 403);
  assert.equal((await b.clear(1, { 'content-type': 'application/json', origin: 'http://evil.example' })).status, 403);
  assert.equal((await b.clear(1, { 'content-type': 'application/json' })).status, 403);
  for (const [m, p] of [['POST', '/api/stop/1'], ['DELETE', '/api/clear-plate/1'], ['GET', '/api/clear-plate/1']]) assert.ok((await fetch(b.base + p, { method: m })).status >= 400);
  assert.deepEqual(b.posts, []);
});

test('a key without Control Printer gets a clear message', async (t) => {
  const b = await setup(t);
  b.fail['POST /printers/1/clear-plate'] = 403;
  const body = await (await b.clear(1)).json();
  assert.match(body.error, /Control Printer/);
});

test('nothing private reaches the browser', async (t) => {
  const b = await setup(t);
  b.fail['GET /queue/'] = 500;
  const text = JSON.stringify(await b.read());
  for (const s of [KEY, '10.0.0.9', 'SERIAL', 'secret internals']) assert.ok(!text.includes(s), s);
  assert.equal(JSON.parse(text).printers.length, 2); // a failing queue doesn't hide the printers
  assert.equal(JSON.parse(text).queueKnown, false);
});

test('keeps the last reading, marked, when Bambuddy goes away', async (t) => {
  const b = await setup(t);
  await b.read();
  b.kill();
  const d = await b.read();
  assert.equal(d.printers.length, 2);
  assert.match(d.problem, /No answer/);
  assert.equal((await b.clear(1)).status, 502);
});

test('camera, files and traversal', async (t) => {
  const b = await setup(t);
  const pic = await fetch(`${b.base}/api/camera/1`);
  assert.deepEqual([pic.status, pic.headers.get('content-type'), await pic.text()], [200, 'image/jpeg', 'jpg']);
  assert.equal((await fetch(`${b.base}/api/camera/99`)).status, 404);
  assert.equal((await fetch(b.base)).status, 200);
  for (const p of ['/..%2fserver%2findex.js', '/%2e%2e/package.json', '/%', '/%00.js']) assert.ok((await fetch(b.base + p)).status >= 400, p);
});

test('a printer that is switched off can still have its plate cleared', async (t) => {
  const b = await setup(t);
  b.connected = false;
  const p = (await b.read()).printers[0];
  assert.deepEqual([p.state, p.awaitingClear, p.attention], ['offline', true, true]);
  assert.equal((await b.clear(1)).status, 200);
});

test('rating goes to the exact print that was shown', async (t) => {
  const b = await setup(t);
  assert.deepEqual((await b.read()).printers[0].rate, { runId: 7, name: 'a', verdict: null });
  assert.equal((await b.rate(1, { runId: 7, verdict: 'reject' })).status, 200);
  assert.deepEqual(b.patches, [['/archives/3', { run_id: 7, user_verdict: 'reject', user_verdict_source: 'api' }]]);
  b.run = { ...b.run, id: 8 }; // another print has finished since
  const late = await b.rate(1, { runId: 7, verdict: 'good' });
  assert.match((await late.json()).error, /no longer the latest/);
  for (const bad of [{ runId: 8, verdict: 'great' }, { runId: '8', verdict: 'good' }, null]) assert.equal((await b.rate(1, bad)).status, 400);
  assert.equal((await b.rate(99, { runId: 8, verdict: 'good' })).status, 404);
  assert.equal(b.patches.length, 1);
  b.fail['PATCH /archives/3'] = 403;
  assert.match((await (await b.rate(1, { runId: 8, verdict: 'good' })).json()).error, /Manage Archives/);
});

test('only finished prints with an archive can be rated', () => {
  const run = { id: 1, archive_id: 2, printer_id: 1, status: 'completed', print_name: 'x' };
  assert.ok(lastRun({ items: [run] }, 1));
  for (const o of [{ status: 'failed' }, { archive_id: null }, { printer_id: 2 }]) assert.equal(lastRun({ items: [{ ...run, ...o }] }, 1), null);
  assert.equal(lastRun({ items: [run], deleted_archive_ids: [2] }, 1), null);
  assert.equal(lastRun(null, 1), null);
  assert.equal(normalizePrinter({ id: 1 }, { connected: true, state: 'RUNNING' }, { items: [run] }).rate, null);
});

test('filament to load, for this printer or any of its model', async (t) => {
  const e = (extra) => ({ kind: 'load_filament', jobs: [{ name: 'Pot.3mf' }], filaments: [{ type: 'PETG', color: '#2E9E5B', color_name: 'Green', required_grams: 142 }], ...extra });
  assert.equal(loads({ groups: [{ printer_id: 2, entries: [e()] }] }, 1).length, 0);
  assert.equal(loads({ groups: [{ printer_id: 1, entries: [{ kind: 'plate_clear' }, e()] }] }, 1)[0].job, 'Pot');
  assert.equal(loads({ groups: [{ printer_id: null, entries: [e({ printers: [{ id: 1 }] })] }] }, 1).length, 1);
  assert.deepEqual(loads(null, 1), []);
  const b = await setup(t);
  assert.equal((await b.read()).printers[0].load[0].colorName, 'Green');
  b.fail['GET /queue/todo'] = 404; // an older Bambuddy
  assert.deepEqual((await b.read()).printers[0].load, []);
});
