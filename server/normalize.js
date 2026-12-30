/* Turns Bambuddy's answers into the few fields the screen needs. */

const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** "Dragon.gcode.3mf" -> "Dragon" */
export const jobName = (v) => text(v).replace(/(\.gcode\.3mf|\.3mf|\.gcode)$/i, '');

/**
 * Whether a printer message is a real problem: the same rule Bambuddy's own card uses.
 * The list also holds notices ("the top cover is open") and codes with no published text.
 */
export function isProblem(e) {
  const severity = Number.isInteger(e?.severity) ? e.severity : 1;
  if (severity < 1) return false;
  if (Array.isArray(e.actions) && e.actions.length) return true;
  return !!text(e.description) && !(severity === 3 && text(e.full_code).length === 16);
}

function color(v) {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text(v));
  return m && m[2] !== '00' ? `#${m[1].toLowerCase()}` : null;
}

function slots(s) {
  const out = [];
  const units = Array.isArray(s.ams) ? s.ams : [];
  for (const unit of units) {
    for (const t of Array.isArray(unit?.tray) ? unit.tray : []) {
      // AMS HT units are numbered from 128 and hold one spool.
      const label = unit.id >= 128 ? `HT ${unit.id - 127}` : `${String.fromCharCode(65 + (unit.id || 0))}${(t.id || 0) + 1}`;
      out.push({ label, type: text(t.tray_type), color: color(t.tray_color), empty: t.exists === false || !text(t.tray_type) });
    }
  }
  for (const t of Array.isArray(s.vt_tray) ? s.vt_tray : []) {
    if (text(t?.tray_type)) out.push({ label: 'Ext', type: text(t.tray_type), color: color(t.tray_color), empty: false });
  }
  return out;
}

/** The printer's newest finished print, if it can be rated. Failed prints already say what they are. */
export function lastRun(log, printerId) {
  const r = Array.isArray(log?.items) ? log.items[0] : null;
  if (!r || r.printer_id !== printerId || r.status !== 'completed') return null;
  if (!Number.isInteger(r.id) || !Number.isInteger(r.archive_id)) return null;
  if (Array.isArray(log.deleted_archive_ids) && log.deleted_archive_ids.includes(r.archive_id)) return null;
  return { runId: r.id, archiveId: r.archive_id, name: jobName(r.print_name) || 'the last print', verdict: ['good', 'reject'].includes(r.user_verdict) ? r.user_verdict : null };
}

/** Filament to put on this printer, from Bambuddy's to-do list, soonest job first. */
export function loads(todo, printerId) {
  const out = [];
  for (const g of Array.isArray(todo?.groups) ? todo.groups : []) {
    for (const e of Array.isArray(g?.entries) ? g.entries : []) {
      if (e?.kind !== 'load_filament') continue;
      const here = g.printer_id === printerId || (g.printer_id == null && Array.isArray(e.printers) && e.printers.some((p) => p?.id === printerId));
      if (!here) continue;
      for (const f of Array.isArray(e.filaments) ? e.filaments : []) {
        out.push({ job: jobName(e.jobs?.[0]?.name) || 'the next job', type: text(f.type) || 'filament', color: color(f.color), colorName: text(f.color_name),
          noStock: f.no_stock === true, short: f.short === true, grams: num(f.required_grams, 0, 1e5) });
      }
    }
  }
  return out;
}

/** One word for what the printer is doing, and whether someone should go and look. */
function condition(s, problems) {
  if (!s.connected) return ['offline', false];
  switch (text(s.state).toUpperCase()) {
    case 'PAUSE': return ['paused', true];
    case 'RUNNING': return ['printing', problems.length > 0];
    case 'PREPARE': case 'SLICING': return ['preparing', problems.length > 0];
    case 'FAILED': return ['failed', true];
    default:
  }
  if (problems.length) return ['error', true];
  if (s.awaiting_plate_clear) return ['clear-plate', true];
  return [text(s.state).toUpperCase() === 'FINISH' ? 'finished' : 'idle', false];
}

export function normalizePrinter(printer, status, log = null, todo = null) {
  const s = status || {};
  const problems = (Array.isArray(s.hms_errors) ? s.hms_errors : []).filter(isProblem)
    .map((e) => text(e.description) || text(e.full_code));
  const [state, attention] = condition(s, problems);
  // Bambuddy keeps this itself, so a printer that has switched off can still be waiting.
  const awaitingClear = s.awaiting_plate_clear === true;
  const active = ['printing', 'paused', 'preparing'].includes(state);
  const run = active || state === 'failed' ? null : lastRun(log, printer.id);
  const t = s.temperatures || {};
  const temp = (k) => ({ now: num(t[k], -100, 1000), target: num(t[`${k}_target`], 0, 1000) });
  return {
    id: printer.id,
    name: text(printer.name) || `Printer ${printer.id}`,
    model: text(printer.model),
    state,
    attention: attention || awaitingClear,
    awaitingClear,
    problems,
    rate: run && { runId: run.runId, name: run.name, verdict: run.verdict },
    load: loads(todo, printer.id),
    stage: active ? text(s.stg_cur_name) : '',
    job: state === 'offline' ? '' : jobName(s.subtask_name) || jobName(s.current_print),
    progress: active ? num(s.progress, 0, 100) ?? 0 : null,
    minutesLeft: active ? num(s.remaining_time, 0, 100000) : null, // Bambuddy sends minutes
    layer: active ? num(s.layer_num, 0, 1e6) : null,
    layers: active ? num(s.total_layers, 0, 1e6) : null,
    temps: state === 'offline' ? {} : { nozzle: temp('nozzle'), bed: temp('bed'), chamber: temp('chamber') },
    slots: state === 'offline' ? [] : slots(s),
  };
}

/** Waiting jobs in print order. printerId is null for a job any printer of a model may take. */
export function normalizeQueue(items) {
  if (!Array.isArray(items)) return [];
  return items.filter((i) => i?.status === 'pending')
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((i) => ({
      printerId: i.printer_id ?? null,
      name: jobName(i.library_file_name) || jobName(i.archive_name) || 'Untitled job',
      minutes: typeof i.print_time_seconds === 'number' ? Math.round(i.print_time_seconds / 60) : null,
      waiting: text(i.waiting_reason) || (i.filament_short ? 'Not enough filament loaded' : ''),
    }));
}
