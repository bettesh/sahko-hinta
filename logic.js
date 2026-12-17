// Shared price logic: used by the web page (browser) and by update.mjs (GitHub Action).
// Slots: [{t: epoch ms (start), p: c/kWh}], sorted, 15-minute steps.
export const SLOT = 15 * 60 * 1000;
export const TZ = 'Europe/Helsinki';

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** Helsinki local date/time parts of an epoch ms. */
export function hk(ms) {
  const o = {};
  for (const x of fmt.formatToParts(new Date(ms))) o[x.type] = x.value;
  return { date: `${o.year}-${o.month}-${o.day}`, h: +o.hour, m: +o.minute };
}
export const hhmm = ms => { const x = hk(ms); return `${String(x.h).padStart(2, '0')}:${String(x.m).padStart(2, '0')}`; };

/** Turn raw data.json into slots with the margin added. */
export function toSlots(data, margin = 0) {
  return data.prices
    .map(x => ({ t: Date.parse(x.t), p: x.p + margin }))
    .filter(x => Number.isFinite(x.t) && Number.isFinite(x.p))
    .sort((a, b) => a.t - b.t);
}

export const slotStart = now => Math.floor(now / SLOT) * SLOT;

/** Every run window of n contiguous slots that starts at or after `from`. */
export function windows(slots, n, from = -Infinity) {
  const out = [];
  for (let i = 0; i + n <= slots.length; i++) {
    const s = slots[i].t;
    if (s < from || slots[i + n - 1].t - s !== (n - 1) * SLOT) continue;
    let sum = 0;
    for (let j = i; j < i + n; j++) sum += slots[j].p;
    out.push({ start: s, end: s + n * SLOT, avg: sum / n });
  }
  return out;
}

const cheapest = ws => ws.reduce((b, w) => (!b || w.avg < b.avg - 1e-9 ? w : b), null);

/** Night rule: a window that starts at/after NIGHT_START:00 and finishes by 07:00 (Helsinki time). */
export const NIGHT_START = 22;
export function isNight(w) {
  const a = hk(w.start), b = hk(w.end);
  const hs = a.h + a.m / 60, he = b.h + b.m / 60;
  return (hs >= NIGHT_START && (he <= 7 || he > hs)) || (hs < 7 && he <= 7 && he > hs);
}
/** Which evening a night belongs to (date of the evening that starts it). */
export const nightKey = ms => hk(ms - 12 * 3600e3).date;

/**
 * Best night window per night, from now on.
 * complete=false means the night's prices are not all published yet.
 */
export function nightPlans(slots, n, now) {
  const by = new Map();
  for (const w of windows(slots, n, slotStart(now)).filter(isNight)) {
    const k = nightKey(w.start), b = by.get(k);
    if (!b || w.avg < b.avg - 1e-9) by.set(k, w);
  }
  return [...by].map(([key, best]) => ({
    key, best,
    complete: slots.some(s => { const x = hk(s.t); return x.h === 6 && x.m === 45 && nightKey(s.t) === key; }),
  }));
}

/** Cheapest n-slot window anywhere from now on. */
export const bestAnytime = (slots, n, now) => cheapest(windows(slots, n, slotStart(now)));

/** The k cheapest windows that do not overlap. */
export function topWindows(slots, n, now, k = 3, keep = () => true) {
  const ws = windows(slots, n, slotStart(now)).filter(keep).sort((a, b) => a.avg - b.avg || a.start - b.start);
  const picked = [];
  for (const w of ws) {
    if (picked.every(p => w.end <= p.start || w.start >= p.end)) picked.push(w);
    if (picked.length === k) break;
  }
  return picked.sort((a, b) => a.start - b.start);
}

/** Runs of slots at or below `limit`, from now on. */
export function cheapPeriods(slots, limit, now) {
  const from = slotStart(now), out = [];
  for (const s of slots) {
    if (s.t < from || s.p > limit) continue;
    const last = out[out.length - 1];
    if (last && last.end === s.t) { last.end = s.t + SLOT; last.min = Math.min(last.min, s.p); }
    else out.push({ start: s.t, end: s.t + SLOT, min: s.p });
  }
  return out;
}

/** Day label relative to now: Today / Tomorrow / weekday. */
export function dayLabel(ms, now) {
  const d = hk(ms).date, t = hk(now).date, tm = hk(now + 86400e3).date;
  if (d === t) return 'Today';
  if (d === tm) return 'Tomorrow';
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms));
}

/** Delay-timer advice: latest moment to press start with a whole-hour delay. */
export function delayAdvice(start, now) {
  const diff = start - now;
  if (diff <= 0) return { now: true };
  const hours = Math.floor(diff / 3600e3);
  return { hours, pressAt: start - hours * 3600e3, exactMin: Math.round(diff / 60e3) };
}

/** Cheapest n-slot window starting at/after tonight's `hour`:00 (and not before now), with no end limit. */
export function bestAfter(slots, n, now, hour = 20) {
  const date = hk(now - 7 * 3600e3).date; // "tonight": same rule as the page's Tonight label
  const a = slots.find(s => { const x = hk(s.t); return x.date === date && x.h === hour && x.m === 0; });
  const from = Math.max(slotStart(now), a ? a.t : slotStart(now));
  return cheapest(windows(slots, n, from));
}

/** Window starts at/after `from`:00 and ends by `to`:00 on the same local day. */
export function within(w, from, to) {
  const a = hk(w.start), b = hk(w.end - 1);
  return a.date === b.date && a.h >= from && (b.h < to);
}

/**
 * Cheap block inside one part of a local day (fromH:00–toH:00), using only hours that have not
 * ended before `after` (ms): start at the cheapest hour (hourly average) and add neighbouring
 * hours while their average is within max(tol c, rel × cheapest) of it.
 * Returns {start, end, avg, best: {t, avg}} or null when no such hours have prices.
 */
export function periodBlock(slots, day, fromH, toH, tol = 1, rel = 0.1, after = 0) {
  const hrs = [];
  for (const s of slots) {
    const x = hk(s.t);
    if (x.date !== day || x.h < fromH || x.h >= toH) continue;
    const last = hrs[hrs.length - 1];
    if (last && last.h === x.h) { last.sum += s.p; last.n++; } else hrs.push({ h: x.h, t: s.t - x.m * 60e3, sum: s.p, n: 1 });
  }
  hrs.forEach(r => { r.avg = r.sum / r.n; });
  const left = hrs.filter(r => r.t + 3600e3 > after);
  hrs.length = 0; hrs.push(...left);
  if (!hrs.length) return null;
  let b = 0;
  hrs.forEach((r, i) => { if (r.avg < hrs[b].avg) b = i; });
  const lim = hrs[b].avg + Math.max(tol, rel * Math.abs(hrs[b].avg));
  let i = b, j = b;
  while (i > 0 && hrs[i - 1].h === hrs[i].h - 1 && hrs[i - 1].avg <= lim) i--;
  while (j < hrs.length - 1 && hrs[j + 1].h === hrs[j].h + 1 && hrs[j + 1].avg <= lim) j++;
  const part = hrs.slice(i, j + 1);
  return { start: hrs[i].t, end: hrs[j].t + 3600e3, avg: part.reduce((a, r) => a + r.avg, 0) / part.length, best: { t: hrs[b].t, avg: hrs[b].avg } };
}
