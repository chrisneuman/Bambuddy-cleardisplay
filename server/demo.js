/* Two made-up printers, run through the same code as real ones. DEMO=paused shows a problem, DEMO=nocamera no pictures. */
import { Problem } from './bambuddy.js';
import { normalizePrinter, normalizeQueue } from './normalize.js';

const tray = (id, tray_type, tray_color) => ({ id, tray_type, tray_color, exists: !!tray_type });
const printers = [{ id: 1, name: 'P2S', model: 'P2S' }, { id: 2, name: 'P1P', model: 'P1P' }];

export function createDemo(mode) {
  const started = Date.now();
  let clearedAt = 0, verdict = null;
  const waiting = [
    { status: 'pending', position: 1, printer_id: 1, library_file_name: 'Plant pot.3mf', print_time_seconds: 13200 },
    { status: 'pending', position: 2, printer_id: 1, library_file_name: 'Drawer divider.3mf', print_time_seconds: 5400 },
    { status: 'pending', position: 3, printer_id: 2, library_file_name: 'Phone stand.3mf', print_time_seconds: 4100 },
  ];
  const running = () => clearedAt && Date.now() - clearedAt > 10000; // as if the spool was loaded 10 s after clearing
  const todo = () => ({ groups: running() ? [] : [{ printer_id: 1, entries: [{ kind: 'load_filament', jobs: [{ id: 9, name: 'Plant pot.3mf' }],
    filaments: [{ type: 'PETG', color: '#2E9E5B', color_name: 'Green', no_stock: false, short: false, required_grams: 142 }] }] }] });
  const log = (id) => (id === 1 ? { items: [{ id: 50, archive_id: 40, printer_id: 1, status: 'completed', print_name: 'Cable clips x12.3mf', user_verdict: verdict }] } : null);

  function status(id) {
    if (id === 1) {
      const ams = [{ id: 0, tray: [tray(0, 'PLA', 'FFC53DFF'), tray(1, 'PLA', 'FFFFFFFF'), tray(2, 'PLA', 'C0392BFF'), running() ? tray(3, 'PETG', '2E9E5BFF') : tray(3, '', '')] }];
      if (running()) {
        return { connected: true, state: 'PREPARE', stg_cur_name: 'Heating the bed', subtask_name: 'Plant pot.3mf', progress: 0, remaining_time: 220, layer_num: 0, total_layers: 412,
          temperatures: { nozzle: 128, nozzle_target: 245, bed: 47, bed_target: 70, chamber: 27 }, ams };
      }
      return { connected: true, state: 'FINISH', subtask_name: 'Cable clips x12.3mf', awaiting_plate_clear: !clearedAt,
        temperatures: { nozzle: 41, nozzle_target: 0, bed: 33, bed_target: 0, chamber: 27 }, ams };
    }
    const progress = Math.min(99, 62 + (Date.now() - started) / 60000);
    return { connected: true, state: mode === 'paused' ? 'PAUSE' : 'RUNNING', subtask_name: 'Desk organizer - large tray.gcode.3mf', progress,
      remaining_time: Math.round((100 - progress) * 2.4), layer_num: Math.round(progress * 3.1), total_layers: 310,
      hms_errors: mode === 'paused' ? [{ severity: 2, full_code: '03008004', actions: [], description: 'Filament ran out. Please load new filament.' }] : [],
      temperatures: { nozzle: 219.6, nozzle_target: 220, bed: 60.1, bed_target: 60 }, vt_tray: [tray(254, 'PLA', '1F6FEBFF')] };
  }
  const picture = (id) => {
    const h = id === 1 ? (running() ? 0 : clearedAt ? 0 : 34) : 150;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#23272f"/><rect x="40" y="24" width="560" height="290" rx="10" fill="#2e343f"/><rect x="40" y="${236 - h}" width="560" height="10" fill="#8b94a6"/><rect x="292" y="${224 - h}" width="56" height="40" rx="6" fill="#c9d0dc"/>${h ? `<rect x="${id === 1 ? 180 : 230}" y="${272 - h}" width="${id === 1 ? 280 : 180}" height="${h}" rx="6" fill="${id === 1 ? '#ffc53d' : '#1f6feb'}"/>` : ''}<rect x="120" y="272" width="400" height="14" rx="4" fill="#59606e"/><text x="60" y="58" fill="#8b94a6" font-family="sans-serif" font-size="18">Sample picture</text></svg>`;
  };
  const has = (id) => printers.some((p) => p.id === id);
  return {
    snapshot: async () => ({ printers: printers.map((p) => normalizePrinter(p, status(p.id), log(p.id), todo())),
      queue: normalizeQueue(running() ? waiting.slice(1) : waiting), queueKnown: true, updatedAt: Date.now(), problem: null }),
    clearPlate: async (id) => {
      if (!has(id)) return false;
      if (id !== 1 || clearedAt) throw new Problem('This printer is not waiting for its plate to be cleared');
      clearedAt = Date.now();
      return true;
    },
    rate: async (id, runId, v) => {
      if (!has(id)) return false;
      if (id !== 1 || runId !== 50 || running()) throw new Problem('That is no longer the latest print here');
      verdict = v;
      return true;
    },
    camera: async (id) => (has(id) && mode !== 'nocamera' ? { type: 'image/svg+xml', body: Buffer.from(picture(id)) } : null),
  };
}
