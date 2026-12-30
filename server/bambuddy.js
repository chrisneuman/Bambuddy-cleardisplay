import { lastRun, normalizePrinter, normalizeQueue } from './normalize.js';

/** An error whose message is safe and useful to show on the wall. */
export class Problem extends Error {}

const MAX_IMAGE = 8 * 1024 * 1024;

/** Runs fn at most once per ttl; callers in between share the last result, or the one under way. */
function cached(ttl, fn) {
  let at = -Infinity, value, pending;
  const run = () => {
    if (pending) return pending;
    if (Date.now() - at < ttl) return Promise.resolve(value);
    const mine = fn().then((v) => { if (pending === mine) { value = v; at = Date.now(); } return v; })
      .finally(() => { if (pending === mine) pending = undefined; });
    pending = mine;
    return mine;
  };
  /** Forget the result, and one under way: it may have been read before a change. */
  run.reset = () => { at = -Infinity; pending = undefined; };
  return run;
}

export function createBambuddy({ url, apiKey, timeout = 8000, cameraTimeout = 20000, statusTtl = 4000, cameraTtl = 4000 }) {
  const base = `${url.replace(/\/+$/, '')}/api/v1`;
  let last = null; // the last good answer, shown while Bambuddy is away
  let known = new Set();
  const cameras = new Map();

  async function get(path, ms = timeout, method = 'GET', body) {
    let res;
    try {
      // Redirects are refused so the key can't be carried to another address.
      res = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { 'X-API-Key': apiKey, ...(body && { 'content-type': 'application/json' }) }, redirect: 'error', signal: AbortSignal.timeout(ms) });
    } catch (err) {
      console.error(`[bambuddy] ${path}: ${err.cause?.code || err.name}`);
      throw new Problem('No answer from Bambuddy');
    }
    if (res.ok) return res;
    await res.body?.cancel();
    console.error(`[bambuddy] ${path}: HTTP ${res.status}`);
    if (res.status === 401) throw new Problem('Bambuddy refused the API key');
    if (res.status === 403) throw new Problem(`The API key needs the ${{ POST: 'Control Printer', PATCH: 'Manage Archives' }[method] || 'Read Status'} permission`);
    throw new Problem(`Bambuddy answered with an error (${res.status})`);
  }
  const json = async (path) => {
    const res = await get(path);
    try { return await res.json(); } catch { throw new Problem('Bambuddy sent an unreadable answer'); }
  };

  const logPath = (id) => `/print-log/?printer_id=${id}&limit=1`;

  async function read() {
    const list = await json('/printers/');
    if (!Array.isArray(list)) throw new Problem('Bambuddy sent an unreadable answer');
    const active = list.filter((p) => Number.isInteger(p?.id) && p.is_active !== false);
    // The queue, to-do list and print log are extras: never hide the printers for them.
    const logs = Promise.all(active.map((p) => json(logPath(p.id)).catch(() => null)));
    const [queue, todo, ...statuses] = await Promise.all([
      json('/queue/?status=pending').catch(() => null),
      json('/queue/todo').catch(() => null),
      ...active.map((p) => json(`/printers/${p.id}/status`).catch(() => null)),
    ]);
    if (active.length && statuses.every((s) => !s)) throw new Problem('Bambuddy is not reporting any printer status');
    known = new Set(active.map((p) => p.id));
    const log = await logs;
    return {
      printers: active.map((p, i) => normalizePrinter(p, statuses[i], log[i], todo)),
      queue: normalizeQueue(queue),
      queueKnown: Array.isArray(queue),
      updatedAt: Date.now(),
    };
  }

  const fresh = cached(statusTtl, async () => {
    try {
      last = await read();
      return { ...last, problem: null };
    } catch (err) {
      const problem = err instanceof Problem ? err.message : 'Something went wrong reading Bambuddy';
      if (!(err instanceof Problem)) console.error(err);
      return { ...(last || { printers: [], queue: [], queueKnown: false, updatedAt: null }), problem };
    }
  });

  const clearing = new Set();

  return {
    snapshot: fresh,
    /** Asks the printer first, so a stale screen can't release a plate. */
    async clearPlate(id) {
      if (!known.size) await fresh();
      if (!known.has(id)) return false;
      if (clearing.has(id)) throw new Problem('Already marking this plate clear');
      clearing.add(id);
      try {
        const s = await json(`/printers/${id}/status`);
        if (s.awaiting_plate_clear !== true) throw new Problem('This printer is not waiting for its plate to be cleared');
        const res = await get(`/printers/${id}/clear-plate`, timeout, 'POST');
        await res.body?.cancel();
        console.log(`[bambuddy] plate marked clear on printer ${id}`);
        return true;
      } finally {
        clearing.delete(id);
        fresh.reset();
      }
    },
    /** Rates the print the screen showed, and only while it is still the printer's latest. */
    async rate(id, runId, verdict) {
      if (!known.size) await fresh();
      if (!known.has(id)) return false;
      try {
        const run = lastRun(await json(logPath(id)), id);
        if (!run || run.runId !== runId) throw new Problem('That is no longer the latest print here');
        const res = await get(`/archives/${run.archiveId}`, timeout, 'PATCH', { run_id: runId, user_verdict: verdict, user_verdict_source: 'api' });
        await res.body?.cancel();
        return true;
      } finally {
        fresh.reset();
      }
    },
    /** One still picture, or null for a printer that isn't on the board. */
    async camera(id) {
      if (!known.size) await fresh();
      if (!known.has(id)) return null;
      if (!cameras.has(id)) {
        cameras.set(id, cached(cameraTtl, async () => {
          const res = await get(`/printers/${id}/camera/snapshot`, cameraTimeout);
          const type = (res.headers.get('content-type') || '').split(';')[0];
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(type) || Number(res.headers.get('content-length')) > MAX_IMAGE) {
            await res.body?.cancel();
            throw new Problem('No picture from this camera');
          }
          return { type, body: Buffer.from(await res.arrayBuffer()) };
        }));
      }
      return cameras.get(id)();
    },
  };
}
