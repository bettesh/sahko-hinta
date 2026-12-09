// Runs in GitHub Actions: fetch prices -> data.json, schedule ntfy notifications.
import { readFile, writeFile } from 'node:fs/promises';
import { toSlots, nightPlans, bestAnytime, hhmm, dayLabel, delayAdvice } from './logic.js';

const MARGIN = parseFloat(process.env.MARGIN ?? '0.60');
const TOPIC = process.env.NTFY_TOPIC || '';
const PAGE_URL = process.env.PAGE_URL || '';
const ECO_SLOTS = 16; // 4 h

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'sahko-hinta (GitHub Actions)' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
const sources = [
  ['spot-hinta.fi', async () => (await getJson('https://api.spot-hinta.fi/TodayAndDayForward'))
    .map(x => ({ t: new Date(x.DateTime).toISOString(), p: +(x.PriceWithTax * 100).toFixed(3) }))],
  ['porssisahko.net', async () => (await getJson('https://api.porssisahko.net/v2/latest-prices.json')).prices
    .map(x => ({ t: new Date(x.startDate).toISOString(), p: +x.price.toFixed(3) }))],
];

const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };
const old = await readJson('data.json', { prices: [] });

let data = null;
for (const [name, fn] of sources) {
  try {
    const prices = (await fn()).sort((a, b) => a.t.localeCompare(b.t));
    if (prices.length < 24) throw new Error(`only ${prices.length} prices`);
    data = { source: name, note: 'p = spot price c/kWh incl. VAT 25.5 %, 15-min slots starting at t', prices };
    break;
  } catch (e) { console.warn(`Source ${name} failed: ${e.message}`); }
}
if (!data) { console.error('All sources failed; keeping old data.json'); data = old; }
else if (JSON.stringify(old.prices) !== JSON.stringify(data.prices)) {
  data.updated = new Date().toISOString();
  await writeFile('data.json', JSON.stringify(data, null, 0).replace(/\},\{/g, '},\n{') + '\n');
  console.log(`data.json updated from ${data.source}: ${data.prices.length} slots, ${data.prices[0].t} .. ${data.prices.at(-1).t}`);
} else console.log('Prices unchanged');

// ---- Notifications: once per night, when the whole night's prices are known ----
const now = Date.now();
const slots = toSlots(data, MARGIN);
const state = await readJson('state.json', { notified: {} });
const c = v => v.toFixed(2).replace('.', ',');

async function ntfy(body) {
  if (!TOPIC) { console.log('[dry run, NTFY_TOPIC not set]', JSON.stringify(body)); return; }
  const r = await fetch('https://ntfy.sh/', { method: 'POST', body: JSON.stringify({ topic: TOPIC, click: PAGE_URL || undefined, ...body }) });
  if (!r.ok) throw new Error(`ntfy HTTP ${r.status}: ${await r.text()}`);
}

for (const n of nightPlans(slots, ECO_SLOTS, now)) {
  if (!n.complete || state.notified[n.key]) continue;
  if (!TOPIC) { console.log(`Night ${n.key}: NTFY_TOPIC secret not set, no notifications sent`); continue; }
  const w = n.best, any = bestAnytime(slots, ECO_SLOTS, now);
  const d = delayAdvice(w.start, now);
  let msg = `Best Eco run tonight: ${hhmm(w.start)}–${hhmm(w.end)}, avg ${c(w.avg)} c/kWh.`;
  if (d.hours) msg += `\nDelay timer: press start at ${hhmm(d.pressAt)} with ${d.hours} h delay.`;
  if (any && any.avg < w.avg - 0.05)
    msg += `\nCheapest 4 h overall: ${dayLabel(any.start, now)} ${hhmm(any.start)}–${hhmm(any.end)}, avg ${c(any.avg)} c.`;
  await ntfy({ title: 'Dishwasher plan for tonight', message: msg, tags: ['zap'] });
  const startMsg = { title: 'Start the dishwasher now', message: `Eco 4 h: ${hhmm(w.start)}–${hhmm(w.end)}, avg ${c(w.avg)} c/kWh`, tags: ['droplet'], priority: 4 };
  if (w.start - now > 60e3) startMsg.delay = String(Math.floor(w.start / 1000));
  await ntfy(startMsg);
  state.notified[n.key] = new Date(w.start).toISOString();
  console.log(`Notifications for night ${n.key}: start ${hhmm(w.start)}`);
}
// keep the last 10 nights only
state.notified = Object.fromEntries(Object.entries(state.notified).sort().slice(-10));
await writeFile('state.json', JSON.stringify(state, null, 2) + '\n');
