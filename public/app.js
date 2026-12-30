'use strict';
/* Written for the frame's older browser: no framework, no build step. */
const $ = (id) => document.getElementById(id);
const HOLD_MS = 750, POLL_MS = 5000, CAMERA_MS = 15000;
const LABEL = { offline: 'Offline', paused: 'Paused', printing: 'Printing', preparing: 'Getting ready', failed: 'Print failed', error: 'Needs a look', 'clear-plate': 'Clear the plate', finished: 'Finished', idle: 'Ready' };
const cards = new Map();
let data = null, lost = false, polling = false;

/** Builds an element. Text always goes in as text, never as HTML: job names come from files. */
function el(tag, cls, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== ''));
  return n;
}
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const span = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ''}`.trim());
const deg = (t) => `${Math.round(t.now)}°${t.target ? ` / ${Math.round(t.target)}°` : ''}`;

function toast(text, bad) {
  const t = $('toast');
  t.textContent = text;
  t.className = bad ? 'on bad' : 'on';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ''; }, bad ? 8000 : 4000);
}

/** The word or number to read from across the room. */
const headline = (p) => (p.awaitingClear ? (p.state === 'failed' ? 'Failed' : 'Done') : p.state === 'printing' ? `${Math.floor(p.progress)}%` : LABEL[p.state] || p.state);

function facts(p) {
  const out = [];
  if (p.problems.length) out.push(el('p', 'trouble', p.problems[0] + (p.problems.length > 1 ? ` (+${p.problems.length - 1} more)` : '')));
  if (p.job && !p.rate) out.push(el('p', 'job', p.job));
  if (p.state === 'printing' && p.minutesLeft) out.push(el('p', 'time', `${span(p.minutesLeft)} left, done ${clock(Date.now() + p.minutesLeft * 60000)}`));
  if (p.state === 'preparing' && p.stage) out.push(el('p', 'time', p.stage));
  if (p.state === 'offline') out.push(el('p', 'small', 'Bambuddy can’t reach this printer. It may be switched off.'));
  const line = p.layers ? [p.state === 'paused' ? `${Math.floor(p.progress)}%` : '', `Layer ${p.layer} of ${p.layers}`] : [];
  for (const [n, t] of [['Nozzle', p.temps.nozzle], ['Bed', p.temps.bed]]) if (t && t.now !== null) line.push(`${n} ${deg(t)}`);
  if (line.length) out.push(el('p', 'small', line.filter(Boolean).join(', ')));
  if (p.slots.length) {
    out.push(el('div', 'slots', ...p.slots.map((s) => {
      const dot = el('i', 'dot');
      if (s.color && !s.empty) dot.style.background = s.color;
      return el('span', s.empty ? 'slot none' : 'slot', dot, s.empty ? 'Empty' : s.type);
    })));
  }
  return out;
}

/** What to load, if Bambuddy says a job is waiting for it. */
function loadBox(p) {
  if (!p.load.length) return null;
  const f = p.load[0];
  const dot = el('i', 'dot');
  if (f.color) dot.style.background = f.color;
  const what = [f.colorName, f.type].filter(Boolean).join(' ');
  const more = p.load.length > 1 ? `, and ${p.load.length - 1} more to load` : '';
  return el('div', 'load', dot, el('div', '', el('b', '', f.short ? `Not enough ${what}` : `Load ${what}`),
    el('span', '', `For ${f.job}${f.grams ? `, needs ${Math.round(f.grams)} g` : ''}${more}`), f.noStock ? el('span', 'low', ' None left in your inventory') : null));
}

const nextFor = (p) => data.queue.find((q) => q.printerId === p.id);
function nextJob(p) {
  const q = nextFor(p);
  if (!q) return null;
  const rest = data.queue.filter((x) => x.printerId === p.id).length - 1;
  return el('p', 'next', 'Next: ', el('b', '', q.name), q.minutes ? ` (${span(q.minutes)})` : '', rest ? `, then ${rest} more` : '',
    q.waiting && !p.load.length ? el('span', 'why', ` ${q.waiting}`) : null);
}

function thumb(cls, text) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', 'M2 10h4v11H2zM8 10l5-8c1.700 2.500 2.300 3.200 1.800 5L14.200 9H20a2 2 0 0 1 2 2.400l-1.600 8A2 2 0 0 1 18.400 21H8z');
  svg.append(path);
  const b = el('button', cls, svg, text);
  b.type = 'button';
  return b;
}

function makeCard(id) {
  const c = { id, name: el('span', 'name'), big: el('span', 'big'), cam: el('img', 'cam'), facts: el('div', 'facts'), bar: el('div', 'bar', el('i')), foot: el('div', 'foot'), busy: false, shot: 0, run: null };
  c.cam.alt = '';
  const picture = (on) => { c.cam.hidden = !on; c.root.classList.toggle('nopic', !on); };
  c.cam.hidden = true; // until there is one
  c.cam.onerror = () => picture(false);
  c.cam.onload = () => picture(true);
  c.ask = el('p');
  c.good = thumb('up', 'Good');
  c.bad = thumb('down', 'Bad');
  c.good.onclick = () => rate(c, 'good');
  c.bad.onclick = () => rate(c, 'reject');
  c.rate = el('div', 'rate', c.ask, c.good, c.bad);
  c.label = el('span');
  c.hold = el('button', 'hold', c.label);
  c.hold.type = 'button';
  let timer = null;
  const stop = () => { clearTimeout(timer); timer = null; c.hold.classList.remove('down'); };
  const start = () => {
    if (timer || c.hold.disabled) return;
    c.hold.classList.add('down');
    timer = setTimeout(() => { stop(); clearPlate(c); }, HOLD_MS);
  };
  c.hold.addEventListener('pointerdown', (e) => { if (e.isPrimary && e.button === 0) start(); });
  for (const e of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) c.hold.addEventListener(e, stop);
  c.hold.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) start(); });
  c.hold.addEventListener('keyup', stop);
  c.hold.addEventListener('contextmenu', (e) => e.preventDefault());
  c.stop = stop;
  c.root = el('section', 'card', el('div', 'row', c.name, c.big), c.cam, c.bar, c.facts, c.foot, c.rate, c.hold);
  return c;
}

/** Sends one action, says how it went, and reads the printers again. */
async function act(c, path, body, done) {
  if (c.busy) return;
  c.busy = path;
  draw();
  try {
    const res = await fetch(`/api/${path}/${c.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(answer.error || 'That didn’t work');
    toast(done);
  } catch (err) {
    toast(err.name === 'Error' ? err.message : 'No answer. Check the screen before trying again.', true);
  }
  await poll(true);
  c.busy = false;
  draw();
}
const clearPlate = (c) => act(c, 'clear-plate', {}, `${c.name.textContent}: plate marked clear`);
const rate = (c, verdict) => c.run && act(c, 'rate', { runId: c.run.runId, verdict }, `${c.run.name} rated ${verdict === 'good' ? 'good' : 'bad'}`);

function drawCard(c, p) {
  const off = !!c.busy || lost || !!data.problem;
  if (p.state === 'offline') c.cam.hidden = true;
  c.root.className = `card ${p.state}${c.cam.hidden ? ' nopic' : ''}${p.awaitingClear ? ' clear' : p.attention ? ' look' : ''}${lost || data.problem ? ' stale' : ''}`;
  c.name.textContent = p.name;
  c.big.textContent = headline(p);
  c.facts.replaceChildren(...facts(p));
  c.bar.hidden = p.progress === null;
  c.bar.firstChild.style.width = `${p.progress || 0}%`;
  const foot = [loadBox(p), p.awaitingClear ? null : nextJob(p)].filter(Boolean);
  c.foot.hidden = !foot.length;
  c.foot.replaceChildren(...foot);

  c.run = p.rate;
  c.rate.hidden = !p.rate;
  if (p.rate) {
    c.ask.textContent = p.rate.verdict ? `${p.rate.name}: rated ${p.rate.verdict === 'good' ? 'good' : 'bad'}` : `How did ${p.rate.name} turn out?`;
    c.good.setAttribute('aria-pressed', p.rate.verdict === 'good');
    c.bad.setAttribute('aria-pressed', p.rate.verdict === 'reject');
    c.good.disabled = c.bad.disabled = off;
  }

  c.hold.hidden = !p.awaitingClear;
  c.hold.disabled = off;
  if (c.hold.hidden || off) c.stop();
  const q = nextFor(p);
  c.label.replaceChildren(c.busy === 'clear-plate' ? 'Telling Bambuddy…' : 'Hold when the plate is clear',
    el('small', '', q ? `Next up: ${q.name}${q.minutes ? ` (${span(q.minutes)})` : ''}` : data.queueKnown ? 'Nothing is queued for this printer' : 'A queued job may start'));
  if (p.state !== 'offline' && !document.hidden && night() !== 'dark' && Date.now() - c.shot > CAMERA_MS) { c.shot = Date.now(); c.cam.src = `/api/camera/${p.id}?t=${c.shot}`; }
}
function draw() {
  if (!data) return;
  const list = data.printers;
  const clear = list.filter((p) => p.awaitingClear).length;
  const look = list.filter((p) => p.attention && !p.awaitingClear).length;
  const busy = list.filter((p) => p.state === 'printing' || p.state === 'preparing').length;
  $('headline').textContent = clear ? (clear === 1 ? '1 plate to clear' : `${clear} plates to clear`) : look ? (look === 1 ? '1 printer needs a look' : `${look} printers need a look`) : 'Printers';
  const any = data.queue.filter((q) => q.printerId === null).length;
  $('sub').textContent = [`${busy} printing`, clear && look ? `${look} need${look === 1 ? 's' : ''} a look` : '', data.queueKnown ? `${data.queue.length} waiting in the queue${any ? ` (${any} for any printer)` : ''}` : ''].filter(Boolean).join(', ');
  document.body.className = lost || data.problem ? '' : clear ? 'clear' : look ? 'look' : '';
  $('demo').hidden = !data.demo;
  if (!lost && !data.problem) announce(list);
  drawNight();
  const trouble = lost ? 'Can’t reach the dashboard’s server. Trying again.' : data.problem;
  $('problem').hidden = !trouble;
  $('problem').textContent = trouble ? trouble + (data.updatedAt && list.length ? ` Last update ${clock(data.updatedAt)}.` : '') : '';

  const board = $('board');
  board.style.setProperty('--cols', list.length <= 1 || matchMedia('(orientation:portrait)').matches ? 1 : 2);
  for (const [id, c] of cards) if (!list.some((p) => p.id === id)) { c.stop(); c.root.remove(); cards.delete(id); }
  // Cards keep their places, so a button never moves under a finger.
  list.forEach((p, i) => {
    if (!cards.has(p.id)) cards.set(p.id, makeCard(p.id));
    const c = cards.get(p.id);
    if (board.children[i] !== c.root) board.insertBefore(c.root, board.children[i] || null);
    drawCard(c, p);
  });
  let empty = board.querySelector('.empty');
  if (!list.length && !empty) board.append(el('p', 'empty', trouble ? 'Printers will show here once Bambuddy answers.' : 'No printers in Bambuddy yet.'));
  else if (list.length && empty) empty.remove();
}

async function poll(force) {
  if (polling && !force) return;
  polling = true;
  try {
    const res = await fetch('/api/printers', { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(String(res.status));
    data = await res.json();
    lost = false;
  } catch {
    lost = true;
    if (!data) data = { printers: [], queue: [], queueKnown: false };
  }
  polling = false;
  draw();
}

/* Night mode, from the frame's own clock. */
let awakeUntil = 0;
function night() {
  const n = data && data.night;
  if (!n || Date.now() < awakeUntil) return '';
  const d = new Date(), now = d.getHours() * 60 + d.getMinutes();
  const at = (s) => (toMin(s) - toMin(n.wake) + 1440) % 1440; // minutes after waking up
  const t = (now - toMin(n.wake) + 1440) % 1440;
  return t >= at(n.dark) ? 'dark' : t >= at(n.dim) ? 'dim' : '';
}
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
function drawNight() {
  const mode = night(), n = $('night');
  n.hidden = !mode;
  n.className = mode;
  n.firstElementChild.textContent = clock(Date.now());
  n.lastElementChild.textContent = data && data.printers.some((p) => p.attention) && !lost ? $('headline').textContent : '';
}
document.addEventListener('pointerdown', () => { if (data && data.night) { awakeUntil = Date.now() + 90000; drawNight(); } }, true);

/* Chime: two soft notes when a printer starts needing someone. Quiet at night. */
let audio = null, seen = null, chime = false;
try { chime = localStorage.getItem('chime') === '1'; } catch { /* storage may be off */ }
function play() {
  try {
    audio = audio || new AudioContext();
    audio.resume();
    [[660, 0], [880, 0.22]].forEach(([hz, wait]) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + 0.05 + wait;
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + 0.75);
    });
  } catch { /* no sound on this device */ }
}
function announce(list) {
  const now = new Set(list.filter((p) => p.attention).map((p) => `${p.id} ${p.awaitingClear ? 'clear' : p.state}`));
  if (seen && chime && !night() && [...now].some((k) => !seen.has(k))) play();
  seen = now;
}
/* Dark unless this screen was set to light. */
let light = false;
try { light = localStorage.getItem('light') === '1'; } catch { /* storage may be off */ }
function drawTheme() {
  document.documentElement.className = light ? '' : 'dark';
  $('theme').textContent = light ? 'Dark mode' : 'Light mode';
}
$('theme').onclick = () => {
  light = !light;
  try { localStorage.setItem('light', light ? '1' : '0'); } catch { /* lasts until reload */ }
  drawTheme();
};
drawTheme();

function drawChime() {
  $('chime').textContent = chime ? 'Chime on' : 'Chime off';
  $('chime').setAttribute('aria-pressed', chime);
}
$('chime').onclick = () => {
  chime = !chime;
  try { localStorage.setItem('chime', chime ? '1' : '0'); } catch { /* lasts until reload */ }
  drawChime();
  if (chime) play();
};
drawChime();

const tick = () => { $('clock').textContent = clock(Date.now()); drawNight(); };
tick();
setInterval(tick, 5000);
poll();
setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
window.addEventListener('resize', draw);
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
// A nightly reload keeps a browser that runs for weeks quick, and picks up updates.
const reloadAt = new Date();
reloadAt.setHours(27, 40, 0, 0);
setTimeout(() => location.reload(), reloadAt - Date.now());
