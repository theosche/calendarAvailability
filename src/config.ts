import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { z } from 'zod';

export interface RoomConfig {
  slug: string;
  /** Calendar display name as shown in the kSuite, or a direct collection URL. */
  calendar: string;
  title: string;
}

export interface Config {
  caldav: { serverUrl: string; username: string; password: string };
  rooms: RoomConfig[];
  timezone: string;
  locale: string;
  busyLabel: string;
  showTimes: boolean;
  cacheTtlSeconds: number;
  maxPastDays: number;
  maxFutureDays: number;
  frameAncestors: string[];
  port: number;
  trustProxy: boolean;
  rateLimitPerMinute: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export class ConfigError extends Error {}

const SLUG_RE = /^[a-z0-9-]+$/;

/** Parses `a=b;c=d` lists. Only the first `=` separates key and value (URLs may contain `=`). */
export function parsePairs(raw: string, varName: string): Array<[string, string]> {
  return raw
    .split(/[;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const i = entry.indexOf('=');
      if (i <= 0 || i === entry.length - 1) {
        throw new ConfigError(`${varName} : entrée invalide « ${entry} » (format attendu slug=valeur)`);
      }
      return [entry.slice(0, i).trim(), entry.slice(i + 1).trim()] as [string, string];
    });
}

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v === '') return def;
      if (/^(1|true|yes|oui|on)$/i.test(v)) return true;
      if (/^(0|false|no|non|off)$/i.test(v)) return false;
      ctx.addIssue({ code: 'custom', message: 'booléen attendu (true/false)' });
      return z.NEVER;
    });

const int = (def: number, min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === '') return def;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) {
        ctx.addIssue({ code: 'custom', message: `entier entre ${min} et ${max} attendu` });
        return z.NEVER;
      }
      return n;
    });

const nonEmpty = (name: string) => z.string({ error: `${name} est obligatoire` }).trim().min(1, `${name} est obligatoire`);

function readPassword(env: NodeJS.ProcessEnv): string | undefined {
  if (env.CALDAV_PASSWORD_FILE) {
    try {
      return readFileSync(env.CALDAV_PASSWORD_FILE, 'utf8').trim();
    } catch {
      throw new ConfigError(`CALDAV_PASSWORD_FILE : impossible de lire le fichier ${env.CALDAV_PASSWORD_FILE}`);
    }
  }
  return env.CALDAV_PASSWORD;
}

function formatZodError(err: z.ZodError): string {
  return err.issues.map((i) => `  - ${i.path.join('.') || '(racine)'} : ${i.message}`).join('\n');
}

/** CalDAV connection settings only (used by `check-caldav`). */
export function loadCaldavConfig(env: NodeJS.ProcessEnv = process.env): Config['caldav'] {
  const schema = z.object({
    CALDAV_SERVER_URL: nonEmpty('CALDAV_SERVER_URL').pipe(z.url({ protocol: /^https?$/, error: 'CALDAV_SERVER_URL doit être une URL http(s)' })),
    CALDAV_USERNAME: nonEmpty('CALDAV_USERNAME'),
    CALDAV_PASSWORD: nonEmpty('CALDAV_PASSWORD (ou CALDAV_PASSWORD_FILE)'),
  });
  const r = schema.safeParse({ ...env, CALDAV_PASSWORD: readPassword(env) });
  if (!r.success) throw new ConfigError(`Configuration invalide :\n${formatZodError(r.error)}`);
  return {
    serverUrl: r.data.CALDAV_SERVER_URL,
    username: r.data.CALDAV_USERNAME,
    password: r.data.CALDAV_PASSWORD,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const caldav = loadCaldavConfig(env);

  const schema = z.object({
    ROOMS: nonEmpty('ROOMS'),
    ROOM_TITLES: z.string().optional(),
    TIMEZONE: z
      .string()
      .optional()
      .transform((v) => v || 'Europe/Zurich')
      .refine((tz) => DateTime.now().setZone(tz).isValid, 'fuseau horaire IANA inconnu'),
    LOCALE: z
      .string()
      .optional()
      .transform((v) => v || 'fr')
      .refine((v) => /^[a-z]{2}(-[a-z]{2})?$/i.test(v), 'code de langue invalide (ex. fr, de, en)'),
    BUSY_LABEL: z
      .string()
      .optional()
      .transform((v) => v?.trim() || 'Occupé')
      .refine((v) => v.length <= 60, '60 caractères maximum'),
    SHOW_TIMES: bool(true),
    CACHE_TTL_SECONDS: int(300, 0, 86400),
    MAX_PAST_DAYS: int(31, 0, 3660),
    MAX_FUTURE_DAYS: int(400, 1, 3660),
    FRAME_ANCESTORS: z.string().optional(),
    PORT: int(3000, 1, 65535),
    TRUST_PROXY: bool(false),
    RATE_LIMIT_PER_MINUTE: int(60, 1, 100000),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional().default('info'),
  });

  const r = schema.safeParse(env);
  if (!r.success) throw new ConfigError(`Configuration invalide :\n${formatZodError(r.error)}`);
  const d = r.data;

  const titles = new Map(d.ROOM_TITLES ? parsePairs(d.ROOM_TITLES, 'ROOM_TITLES') : []);
  const seen = new Set<string>();
  const rooms: RoomConfig[] = parsePairs(d.ROOMS, 'ROOMS').map(([slug, calendar]) => {
    if (!SLUG_RE.test(slug)) throw new ConfigError(`ROOMS : slug invalide « ${slug} » (autorisé : a-z, 0-9, -)`);
    if (slug === 'api' || slug === 'healthz' || slug === 'assets') {
      throw new ConfigError(`ROOMS : le slug « ${slug} » est réservé`);
    }
    if (seen.has(slug)) throw new ConfigError(`ROOMS : slug en double « ${slug} »`);
    seen.add(slug);
    const isUrl = /^https?:\/\//i.test(calendar);
    return { slug, calendar, title: titles.get(slug) ?? (isUrl ? slug : calendar) };
  });
  for (const slug of titles.keys()) {
    if (!seen.has(slug)) throw new ConfigError(`ROOM_TITLES : slug « ${slug} » absent de ROOMS`);
  }

  const frameAncestors = (d.FRAME_ANCESTORS ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const fa of frameAncestors) {
    // Prevent CSP injection: only plain sources are accepted.
    if (fa !== "'self'" && fa !== "'none'" && /[;'"]/.test(fa)) throw new ConfigError(`FRAME_ANCESTORS : source invalide « ${fa} »`);
  }

  return {
    caldav,
    rooms,
    timezone: d.TIMEZONE,
    locale: d.LOCALE.toLowerCase(),
    busyLabel: d.BUSY_LABEL,
    showTimes: d.SHOW_TIMES,
    cacheTtlSeconds: d.CACHE_TTL_SECONDS,
    maxPastDays: d.MAX_PAST_DAYS,
    maxFutureDays: d.MAX_FUTURE_DAYS,
    frameAncestors: frameAncestors.length ? frameAncestors : ['*'],
    port: d.PORT,
    trustProxy: d.TRUST_PROXY,
    rateLimitPerMinute: d.RATE_LIMIT_PER_MINUTE,
    logLevel: d.LOG_LEVEL,
  };
}
