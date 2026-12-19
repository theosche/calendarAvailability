import ICAL from 'ical.js';
import { DateTime, IANAZone } from 'luxon';
import { log } from './logger.js';

/** The ONLY shape that ever leaves the server. */
export interface BusyInterval {
  start: string;
  end: string;
  allDay: boolean;
}

interface Raw {
  allDay: boolean;
  startMs: number;
  endMs: number;
  /** YYYY-MM-DD, all-day only (end exclusive). */
  startDate?: string;
  endDate?: string;
}

type Comp = InstanceType<typeof ICAL.Component>;
type Time = InstanceType<typeof ICAL.Time>;

const MAX_OCCURRENCES_SCANNED = 50_000;

function isIana(tzid: string | undefined): tzid is string {
  return !!tzid && IANAZone.isValidZone(tzid);
}

function tzidOf(comp: Comp, prop: 'dtstart' | 'dtend' | 'recurrence-id'): string | undefined {
  const p = comp.getFirstProperty(prop);
  const v = p?.getParameter('tzid');
  return typeof v === 'string' ? v.replace(/^\/+/, '') : undefined;
}

/**
 * Wall-clock time → epoch ms.
 * Priority: UTC → IANA TZID (luxon, accurate DST rules) → custom VTIMEZONE (ical.js) → display timezone (floating).
 */
function timeToMs(t: Time, tzid: string | undefined, fallbackZone: string): number {
  if (t.isDate) {
    return DateTime.fromObject({ year: t.year, month: t.month, day: t.day }, { zone: fallbackZone }).toMillis();
  }
  if (t.zone === ICAL.Timezone.utcTimezone || t.zone?.tzid === 'UTC') return t.toUnixTime() * 1000;
  const wall = { year: t.year, month: t.month, day: t.day, hour: t.hour, minute: t.minute, second: t.second };
  if (isIana(tzid)) return DateTime.fromObject(wall, { zone: tzid }).toMillis();
  if (t.zone && t.zone !== ICAL.Timezone.localTimezone && t.zone.tzid !== 'floating') return t.toUnixTime() * 1000;
  return DateTime.fromObject(wall, { zone: fallbackZone }).toMillis();
}

function dateStr(t: Time): string {
  return `${String(t.year).padStart(4, '0')}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
}

function isIgnored(comp: Comp): boolean {
  const status = String(comp.getFirstPropertyValue('status') ?? '').toUpperCase();
  const transp = String(comp.getFirstPropertyValue('transp') ?? '').toUpperCase();
  return status === 'CANCELLED' || transp === 'TRANSPARENT';
}

/** Builds an interval from a start time (+ explicit end or duration). Returns null for empty/invalid ones. */
function makeRaw(
  start: Time,
  end: Time,
  startTzid: string | undefined,
  endTzid: string | undefined,
  zone: string,
): Raw | null {
  if (start.isDate) {
    // All-day: end is exclusive. A DATE-TIME end on a DATE start is coerced to a date.
    let endT = end;
    if (!endT.isDate) {
      endT = end.clone();
      endT.isDate = true;
    }
    const startDate = dateStr(start);
    let endDate = dateStr(endT);
    if (endDate <= startDate) {
      const e = start.clone();
      e.adjust(1, 0, 0, 0);
      endDate = dateStr(e);
    }
    const startMs = DateTime.fromISO(startDate, { zone }).toMillis();
    const endMs = DateTime.fromISO(endDate, { zone }).toMillis();
    return { allDay: true, startMs, endMs, startDate, endDate };
  }
  const startMs = timeToMs(start, startTzid, zone);
  const endMs = timeToMs(end, endTzid ?? startTzid, zone);
  if (!(endMs > startMs)) return null; // zero/negative duration → ignored
  return { allDay: false, startMs, endMs };
}

/** End of an event: DTEND, else DTSTART + DURATION, else +1 day (all-day) / same instant (timed). */
function endOf(comp: Comp, start: Time): Time {
  const dtend = comp.getFirstPropertyValue('dtend') as Time | null;
  if (dtend) return dtend;
  const dur = comp.getFirstPropertyValue('duration') as InstanceType<typeof ICAL.Duration> | null;
  const e = start.clone();
  if (dur) e.addDuration(dur);
  else if (start.isDate) e.adjust(1, 0, 0, 0);
  return e;
}

function recurrenceKey(comp: Comp, zone: string): string | null {
  const rid = comp.getFirstPropertyValue('recurrence-id') as Time | null;
  if (!rid) return null;
  return rid.isDate ? `d:${dateStr(rid)}` : `t:${timeToMs(rid, tzidOf(comp, 'recurrence-id'), zone)}`;
}

function expandEvent(master: Comp | undefined, exceptions: Comp[], rangeStartMs: number, rangeEndMs: number, zone: string, out: Raw[]): void {
  const overlaps = (r: Raw | null): r is Raw => !!r && r.startMs < rangeEndMs && r.endMs > rangeStartMs;
  const overridden = new Set<string>();

  // Exceptions (modified or cancelled occurrences) stand on their own, wherever they were moved to.
  for (const ex of exceptions) {
    const key = recurrenceKey(ex, zone);
    if (key) overridden.add(key);
    if (isIgnored(ex)) continue;
    const start = ex.getFirstPropertyValue('dtstart') as Time | null;
    if (!start) continue;
    const r = makeRaw(start, endOf(ex, start), tzidOf(ex, 'dtstart'), tzidOf(ex, 'dtend'), zone);
    if (overlaps(r)) out.push(r);
  }

  if (!master || isIgnored(master)) return;
  const dtstart = master.getFirstPropertyValue('dtstart') as Time | null;
  if (!dtstart) return;
  const startTzid = tzidOf(master, 'dtstart');
  const endTzid = tzidOf(master, 'dtend');
  const event = new ICAL.Event(master);
  const firstEnd = endOf(master, dtstart);
  const duration = firstEnd.subtractDate(dtstart);

  if (!event.isRecurring()) {
    const r = makeRaw(dtstart, firstEnd, startTzid, endTzid, zone);
    if (overlaps(r)) out.push(r);
    return;
  }

  // Local expansion (RRULE + RDATE − EXDATE); we do not rely on server-side <expand>.
  const it = event.iterator();
  for (let i = 0, next = it.next(); next && i < MAX_OCCURRENCES_SCANNED; i++, next = it.next()) {
    const occStartMs = timeToMs(next, startTzid, zone);
    if (occStartMs >= rangeEndMs) break;
    const key = next.isDate ? `d:${dateStr(next)}` : `t:${occStartMs}`;
    if (overridden.has(key)) continue;
    const occEnd = next.clone();
    occEnd.addDuration(duration);
    const r = makeRaw(next, occEnd, startTzid, endTzid, zone);
    if (overlaps(r)) out.push(r);
  }
}

function registerCustomTimezones(root: Comp): void {
  for (const vtz of root.getAllSubcomponents('vtimezone')) {
    const tzid = vtz.getFirstPropertyValue('tzid');
    // IANA zones are handled by luxon; only register custom ones (e.g. Outlook names).
    if (typeof tzid === 'string' && !isIana(tzid) && !ICAL.TimezoneService.has(tzid)) {
      ICAL.TimezoneService.register(vtz);
    }
  }
}

function mergeTimed(items: Raw[]): Raw[] {
  const sorted = [...items].sort((a, b) => a.startMs - b.startMs);
  const res: Raw[] = [];
  for (const r of sorted) {
    const last = res[res.length - 1];
    if (last && r.startMs <= last.endMs) last.endMs = Math.max(last.endMs, r.endMs);
    else res.push({ ...r });
  }
  return res;
}

function mergeAllDay(items: Raw[]): Raw[] {
  const sorted = [...items].sort((a, b) => a.startDate!.localeCompare(b.startDate!));
  const res: Raw[] = [];
  for (const r of sorted) {
    const last = res[res.length - 1];
    if (last && r.startDate! <= last.endDate!) {
      if (r.endDate! > last.endDate!) {
        last.endDate = r.endDate;
        last.endMs = r.endMs;
      }
    } else res.push({ ...r });
  }
  return res;
}

/** Merges overlapping or touching intervals (all-day and timed separately). */
export function mergeIntervals(intervals: BusyInterval[], zone: string): BusyInterval[] {
  const raws: Raw[] = intervals.map((i) =>
    i.allDay
      ? { allDay: true, startDate: i.start, endDate: i.end, startMs: 0, endMs: 0 }
      : { allDay: false, startMs: DateTime.fromISO(i.start).toMillis(), endMs: DateTime.fromISO(i.end).toMillis() },
  );
  return toOutput([...mergeAllDay(raws.filter((r) => r.allDay)), ...mergeTimed(raws.filter((r) => !r.allDay))], zone);
}

function toOutput(raws: Raw[], zone: string): BusyInterval[] {
  const fmt = (ms: number) => DateTime.fromMillis(ms, { zone }).toISO({ suppressMilliseconds: true })!;
  return raws
    .map((r) =>
      // Strict whitelist: only these three keys, built explicitly.
      r.allDay
        ? { start: r.startDate!, end: r.endDate!, allDay: true }
        : { start: fmt(r.startMs), end: fmt(r.endMs), allDay: false },
    )
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/**
 * Turns raw iCalendar objects into anonymous, merged busy intervals overlapping [start, end).
 */
export function computeBusy(icsObjects: string[], range: { start: Date; end: Date }, zone: string): BusyInterval[] {
  const rangeStartMs = range.start.getTime();
  const rangeEndMs = range.end.getTime();
  const groups = new Map<string, { master?: Comp; exceptions: Comp[] }>();
  let anon = 0;
  let failed = 0;

  for (const ics of icsObjects) {
    let root: Comp;
    try {
      root = new ICAL.Component(ICAL.parse(ics));
    } catch {
      failed++;
      continue;
    }
    registerCustomTimezones(root);
    // VTODO / VJOURNAL are ignored by only reading VEVENTs.
    for (const ev of root.getAllSubcomponents('vevent')) {
      const uid = String(ev.getFirstPropertyValue('uid') ?? `__anon_${anon++}`);
      const g = groups.get(uid) ?? { exceptions: [] };
      if (ev.hasProperty('recurrence-id')) g.exceptions.push(ev);
      else g.master = ev;
      groups.set(uid, g);
    }
  }
  if (failed) log.warn('objets iCalendar illisibles ignorés', { count: failed });

  const raws: Raw[] = [];
  for (const g of groups.values()) {
    try {
      expandEvent(g.master, g.exceptions, rangeStartMs, rangeEndMs, zone, raws);
    } catch {
      log.warn('événement illisible ignoré');
    }
  }

  return toOutput([...mergeAllDay(raws.filter((r) => r.allDay)), ...mergeTimed(raws.filter((r) => !r.allDay))], zone);
}
