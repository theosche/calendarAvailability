import { DAVClient } from 'tsdav';
import type { Config, RoomConfig } from './config.js';
import { log, safeError } from './logger.js';

export interface CalendarInfo {
  displayName: string;
  url: string;
}

/** Abstraction over the CalDAV server, mockable in tests. */
export interface CalendarSource {
  listCalendars(): Promise<CalendarInfo[]>;
  /** Raw iCalendar data of objects with at least one VEVENT in [start, end). */
  fetchObjects(calendarUrl: string, start: Date, end: Date): Promise<string[]>;
}

function displayNameOf(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && '_cdata' in raw) return String((raw as { _cdata: unknown })._cdata);
  if (raw && typeof raw === 'object' && '_text' in raw) return String((raw as { _text: unknown })._text);
  return '';
}

export class TsdavSource implements CalendarSource {
  private client: DAVClient | null = null;
  private loggingIn: Promise<DAVClient> | null = null;

  constructor(private readonly cfg: Config['caldav']) {}

  private async getClient(): Promise<DAVClient> {
    if (this.client) return this.client;
    this.loggingIn ??= (async () => {
      const c = new DAVClient({
        serverUrl: this.cfg.serverUrl,
        credentials: { username: this.cfg.username, password: this.cfg.password },
        authMethod: 'Basic',
        defaultAccountType: 'caldav',
      });
      await c.login();
      this.client = c;
      return c;
    })().finally(() => {
      this.loggingIn = null;
    });
    return this.loggingIn;
  }

  async listCalendars(): Promise<CalendarInfo[]> {
    const client = await this.getClient();
    const cals = await client.fetchCalendars();
    return cals
      .filter((c) => !c.components || c.components.includes('VEVENT'))
      .map((c) => ({ displayName: displayNameOf(c.displayName), url: c.url }));
  }

  async fetchObjects(calendarUrl: string, start: Date, end: Date): Promise<string[]> {
    const client = await this.getClient();
    try {
      const objects = await client.fetchCalendarObjects({
        calendar: { url: calendarUrl },
        timeRange: { start: start.toISOString(), end: end.toISOString() },
        expand: false,
      });
      return objects.map((o) => (typeof o.data === 'string' ? o.data : '')).filter(Boolean);
    } catch (err) {
      this.client = null; // force a fresh login next time (expired session, revoked password…)
      throw err;
    }
  }
}

const norm = (s: string) => s.trim().toLocaleLowerCase('fr');

/**
 * Resolves room calendar names to CalDAV collection URLs.
 * Refreshed every 24 h; unresolved rooms are retried at most every 5 min on demand.
 */
export class RoomResolver {
  private urls = new Map<string, string>();
  private lastAttempt = 0;
  private refreshing: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly source: CalendarSource,
    private readonly rooms: RoomConfig[],
    private readonly retryMs = 5 * 60_000,
  ) {
    for (const r of rooms) {
      if (/^https?:\/\//i.test(r.calendar)) this.urls.set(r.slug, r.calendar);
    }
  }

  private needsDiscovery(): boolean {
    return this.rooms.some((r) => !this.urls.has(r.slug));
  }

  start(intervalMs = 24 * 3600_000): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  refresh(): Promise<void> {
    if (!this.rooms.some((r) => !/^https?:\/\//i.test(r.calendar))) return Promise.resolve();
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    this.lastAttempt = Date.now();
    let calendars: CalendarInfo[];
    try {
      calendars = await this.source.listCalendars();
    } catch (err) {
      log.error('découverte des calendriers CalDAV impossible', { error: safeError(err) });
      return;
    }
    const byName = new Map(calendars.map((c) => [norm(c.displayName), c.url]));
    for (const room of this.rooms) {
      if (/^https?:\/\//i.test(room.calendar)) continue;
      const url = byName.get(norm(room.calendar));
      if (url) {
        this.urls.set(room.slug, url);
      } else {
        this.urls.delete(room.slug);
        // Calendar names are admin-configured, not event data: OK to log.
        log.error('calendrier introuvable pour une salle', {
          slug: room.slug,
          cherché: room.calendar,
          disponibles: calendars.map((c) => c.displayName),
        });
      }
    }
    log.info('calendriers résolus', { résolus: this.urls.size, salles: this.rooms.length });
  }

  /** URL of the room's collection, or null if unresolved (→ 503). */
  async resolve(slug: string): Promise<string | null> {
    const url = this.urls.get(slug);
    if (url) return url;
    if (this.refreshing) await this.refreshing;
    else if (this.needsDiscovery() && Date.now() - this.lastAttempt > this.retryMs) await this.refresh();
    return this.urls.get(slug) ?? null;
  }
}
