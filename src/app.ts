import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono, type Context } from 'hono';
import { DateTime } from 'luxon';
import { computeBusy, mergeIntervals, type BusyInterval } from './busy.js';
import { TtlCache } from './cache.js';
import type { CalendarSource } from './caldav.js';
import { RoomResolver } from './caldav.js';
import type { Config } from './config.js';
import { log, safeError } from './logger.js';

export interface AppDeps {
  config: Config;
  source: CalendarSource;
  resolver?: RoomResolver;
  publicDir: string;
  now?: () => number;
  /** Returns the client IP (injected by the Node server). */
  clientIp?: (c: Context) => string;
}

const MAX_RANGE_DAYS = 62;
const WINDOW_SLACK_DAYS = 1;
const VIEWS = { month: 'dayGridMonth', week: 'timeGridWeek', list: 'listMonth' } as const;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** JSON safe to embed in a <script type="application/json"> block. */
const embedJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

const NOT_FOUND_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Page introuvable</title></head><body style="font-family:system-ui,sans-serif;color:#444;padding:2rem">Page introuvable.</body></html>`;

class RateLimiter {
  private hits = new Map<string, { count: number; windowStart: number }>();
  constructor(
    private readonly limit: number,
    private readonly now: () => number,
    private readonly windowMs = 60_000,
  ) {}
  allow(key: string): boolean {
    const t = this.now();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (t - v.windowStart >= this.windowMs) this.hits.delete(k);
    }
    const h = this.hits.get(key);
    if (!h || t - h.windowStart >= this.windowMs) {
      this.hits.set(key, { count: 1, windowStart: t });
      return true;
    }
    h.count++;
    return h.count <= this.limit;
  }
}

export function createApp(deps: AppDeps) {
  const { config, source } = deps;
  const now = deps.now ?? Date.now;
  const zone = config.timezone;
  const resolver = deps.resolver ?? new RoomResolver(source, config.rooms);
  const rooms = new Map(config.rooms.map((r) => [r.slug, r]));
  const cache = new TtlCache<BusyInterval[]>(config.cacheTtlSeconds * 1000, 500, now);
  const limiter = new RateLimiter(config.rateLimitPerMinute, now);

  const template = readFileSync(join(deps.publicDir, 'room.html'), 'utf8');
  const assets = new Map<string, { body: string; type: string }>();
  for (const [name, type] of [
    ['room.js', 'text/javascript; charset=utf-8'],
    ['room.css', 'text/css; charset=utf-8'],
  ] as const) {
    assets.set(name, { body: readFileSync(join(deps.publicDir, name), 'utf8'), type });
  }
  const assetVersion = createHash('sha256')
    .update([...assets.values()].map((a) => a.body).join(''))
    .digest('hex')
    .slice(0, 10);

  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    // FullCalendar v6 injects its stylesheet and positions elements with inline styles.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "font-src 'self' data:", // FullCalendar icon font is inlined as data:
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${config.frameAncestors.join(' ')}`,
  ].join('; ');

  const app = new Hono({ strict: false });

  app.use('*', async (c, next) => {
    await next();
    c.header('Content-Security-Policy', csp);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  });

  app.notFound((c) => c.html(NOT_FOUND_HTML, 404));
  app.onError((err, c) => {
    log.error('erreur interne', { error: safeError(err) });
    return c.json({ error: 'internal' }, 500);
  });

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/', (c) => c.html(NOT_FOUND_HTML, 404));

  app.get('/assets/:file', (c) => {
    const a = assets.get(c.req.param('file'));
    if (!a) return c.notFound();
    c.header('Content-Type', a.type);
    c.header('Cache-Control', c.req.query('v') === assetVersion ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
    return c.body(a.body);
  });

  app.use('/api/*', async (c, next) => {
    const ip = deps.clientIp?.(c) ?? 'unknown';
    if (!limiter.allow(ip)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'too_many_requests' }, 429);
    }
    await next();
  });

  const windowFor = () => {
    const today = DateTime.fromMillis(now(), { zone }).startOf('day');
    return { min: today.minus({ days: config.maxPastDays }), max: today.plus({ days: config.maxFutureDays + 1 }) };
  };

  const parseDate = (s: string | undefined) => {
    if (!s || s.length > 40) return null;
    const d = DateTime.fromISO(s, { zone });
    return d.isValid ? d : null;
  };

  app.get('/api/:slug/busy', async (c) => {
    const slug = c.req.param('slug');
    if (!rooms.has(slug)) return c.json({ error: 'not_found' }, 404);

    const start = parseDate(c.req.query('start'));
    const end = parseDate(c.req.query('end'));
    if (!start || !end) return c.json({ error: 'invalid_range' }, 400);
    if (start >= end || end.diff(start, 'days').days > MAX_RANGE_DAYS) return c.json({ error: 'invalid_range' }, 400);
    const { min, max } = windowFor();
    if (start < min.minus({ days: WINDOW_SLACK_DAYS }) || end > max.plus({ days: WINDOW_SLACK_DAYS })) {
      return c.json({ error: 'out_of_window' }, 400);
    }

    const url = await resolver.resolve(slug);
    if (!url) return c.json({ error: 'unavailable' }, 503);

    // Normalise to whole months (in the display zone) so neighbouring views share cache entries.
    const months: DateTime[] = [];
    for (let m = start.setZone(zone).startOf('month'); m < end; m = m.plus({ months: 1 })) months.push(m);

    let results;
    try {
      results = await Promise.all(
        months.map((m) => {
          const mEnd = m.plus({ months: 1 });
          return cache.get(`${slug}|${m.toFormat('yyyy-MM')}`, async () => {
            // Widen by ±1 day to absorb timezone edge effects on the server side.
            const objs = await source.fetchObjects(url, m.minus({ days: 1 }).toJSDate(), mEnd.plus({ days: 1 }).toJSDate());
            return computeBusy(objs, { start: m.toJSDate(), end: mEnd.toJSDate() }, zone);
          });
        }),
      );
    } catch (err) {
      log.error('lecture CalDAV impossible', { slug, error: safeError(err) });
      return c.json({ error: 'unavailable' }, 503);
    }
    if (results.some((r) => r.stale)) log.warn('données servies depuis le cache (CalDAV indisponible)', { slug });

    const reqStartMs = start.toMillis();
    const reqEndMs = end.toMillis();
    const merged = mergeIntervals(
      results.flatMap((r) => r.value),
      zone,
    ).filter((i) => {
      const s = (i.allDay ? DateTime.fromISO(i.start, { zone }) : DateTime.fromISO(i.start)).toMillis();
      const e = (i.allDay ? DateTime.fromISO(i.end, { zone }) : DateTime.fromISO(i.end)).toMillis();
      return s < reqEndMs && e > reqStartMs;
    });

    const updated = Math.min(...results.map((r) => r.fetchedAt));
    c.header('Cache-Control', 'public, max-age=60');
    c.header('X-Data-Updated', new Date(updated).toISOString());
    return c.json(merged.map(({ start, end, allDay }) => ({ start, end, allDay })));
  });

  app.get('/:slug', (c) => {
    const room = rooms.get(c.req.param('slug'));
    if (!room) return c.notFound();
    const q = (k: string) => c.req.query(k);
    const viewParam = q('view');
    const { min, max } = windowFor();
    const clientConfig = {
      slug: room.slug,
      title: room.title,
      showTitle: q('title') !== '0',
      view: viewParam && viewParam in VIEWS ? VIEWS[viewParam as keyof typeof VIEWS] : null,
      heightAuto: q('height') === 'auto',
      timezone: zone,
      locale: config.locale,
      busyLabel: config.busyLabel,
      showTimes: config.showTimes,
      validRange: { start: min.toISODate(), end: max.toISODate() },
    };
    const html = template
      .replaceAll('{{LANG}}', escapeHtml(config.locale))
      .replaceAll('{{TITLE}}', escapeHtml(room.title))
      .replaceAll('{{ASSET_VERSION}}', assetVersion)
      .replace('{{CONFIG_JSON}}', () => embedJson(clientConfig));
    c.header('Cache-Control', 'no-cache');
    return c.html(html);
  });

  return { app, resolver };
}
