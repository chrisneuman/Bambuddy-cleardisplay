import { createApp } from './app.js';
import { createBambuddy } from './bambuddy.js';
import { createDemo } from './demo.js';

const { BAMBUDDY_URL = '', BAMBUDDY_API_KEY = '', DEMO, NIGHT = '21:00,23:00,06:00', PORT = '8080' } = process.env;
const demo = !!DEMO;
// Dim, nearly black, and back to normal. NIGHT=off keeps the screen bright.
const times = NIGHT.split(',').map((s) => s.trim());
const night = times.length === 3 && times.every((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)) ? { dim: times[0], dark: times[1], wake: times[2] } : null;
if (!night && NIGHT !== 'off') console.error('NIGHT should look like 21:00,23:00,06:00 or be off; keeping the screen bright.');
if (!demo && !(/^https?:\/\//.test(BAMBUDDY_URL) && BAMBUDDY_API_KEY)) {
  console.error('Set BAMBUDDY_URL (http://address:port) and BAMBUDDY_API_KEY, or DEMO=1 for sample printers.');
  process.exit(1);
}
const source = demo ? createDemo(DEMO) : createBambuddy({ url: BAMBUDDY_URL, apiKey: BAMBUDDY_API_KEY.trim() });
const server = createApp(source, { demo, night });
server.listen(Number(PORT), () => console.log(`Printer dashboard on port ${PORT}${demo ? ' (sample printers)' : ''}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
