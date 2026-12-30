import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Problem } from './bambuddy.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const HEADERS = {
  'content-security-policy': "default-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
};

/*
 * There's no login, so the one command is only taken from this app's own page: a JSON
 * request can't come from another site without a preflight, which is never approved.
 */
function ownPage(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return false;
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}

function readJson(req, limit = 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; if (raw.length > limit) { reject(new BadRequest()); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(raw)); } catch { reject(new BadRequest()); } });
    req.on('error', reject);
  });
}
class BadRequest extends Error {}

/** Reads, plus two actions: marking a plate clear and rating the last print. */
export function createApp(source, { demo = false, night = null } = {}) {
  return http.createServer(async (req, res) => {
    const send = (code, type, body, cache = 'no-store') => {
      res.writeHead(code, { ...HEADERS, 'content-type': type, 'cache-control': cache, 'content-length': Buffer.byteLength(body) });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const json = (code, body) => send(code, 'application/json', JSON.stringify(body));
    try {
      const { pathname } = new URL(req.url, 'http://local');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const act = /^\/api\/(clear-plate|rate)\/(\d{1,9})$/.exec(pathname);
        if (!act || req.method !== 'POST') return json(405, { error: 'not allowed' });
        if (!ownPage(req)) return json(403, { error: 'not allowed' });
        const id = Number(act[2]);
        let done;
        if (act[1] === 'rate') {
          const body = await readJson(req);
          if (!Number.isInteger(body?.runId) || !['good', 'reject'].includes(body.verdict)) throw new BadRequest();
          done = await source.rate(id, body.runId, body.verdict);
        } else done = await source.clearPlate(id);
        return done ? json(200, { ok: true }) : json(404, { error: 'unknown printer' });
      }
      if (pathname === '/healthz') return json(200, { ok: true });
      if (pathname === '/api/printers') return json(200, { demo, night, ...(await source.snapshot()) });
      const cam = /^\/api\/camera\/(\d{1,9})$/.exec(pathname);
      if (cam) {
        const pic = await source.camera(Number(cam[1]));
        return pic ? send(200, pic.type, pic.body) : json(404, { error: 'unknown printer' });
      }
      const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
      if (!file.startsWith(PUBLIC + path.sep) || !TYPES[path.extname(file)]) return json(404, { error: 'not found' });
      let body;
      try { body = await readFile(file); } catch { return json(404, { error: 'not found' }); }
      return send(200, TYPES[path.extname(file)], body, file.endsWith('.woff2') ? 'max-age=604800' : 'no-cache');
    } catch (err) {
      if (err instanceof Problem) return json(502, { error: err.message });
      if (err instanceof BadRequest || err instanceof URIError || err.code === 'ERR_INVALID_URL' || err.code === 'ERR_INVALID_ARG_VALUE') return json(400, { error: 'bad request' });
      console.error(err);
      return json(500, { error: 'something went wrong' });
    }
  });
}
