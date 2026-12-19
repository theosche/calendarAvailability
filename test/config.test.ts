import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const base = {
  CALDAV_SERVER_URL: 'https://sync.infomaniak.com',
  CALDAV_USERNAME: 'AB12345',
  CALDAV_PASSWORD: 'pw',
  ROOMS: 'grande-salle=Grande salle;petite-salle=Petite salle',
};

describe('loadConfig', () => {
  it('valeurs par défaut', () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({
      timezone: 'Europe/Zurich',
      locale: 'fr',
      busyLabel: 'Occupé',
      showTimes: true,
      cacheTtlSeconds: 300,
      maxPastDays: 31,
      maxFutureDays: 400,
      frameAncestors: ['*'],
      port: 3000,
    });
    expect(c.rooms).toEqual([
      { slug: 'grande-salle', calendar: 'Grande salle', title: 'Grande salle' },
      { slug: 'petite-salle', calendar: 'Petite salle', title: 'Petite salle' },
    ]);
  });

  it('ROOM_TITLES, FRAME_ANCESTORS multiples, URL directe', () => {
    const c = loadConfig({
      ...base,
      ROOMS: 'grande-salle=https://sync.infomaniak.com/calendars/AB12345/abc/?x=1',
      ROOM_TITLES: 'grande-salle=Grande salle (100 places)',
      FRAME_ANCESTORS: 'https://a.ch, https://b.ch',
      SHOW_TIMES: 'false',
    });
    expect(c.rooms[0]).toEqual({
      slug: 'grande-salle',
      calendar: 'https://sync.infomaniak.com/calendars/AB12345/abc/?x=1',
      title: 'Grande salle (100 places)',
    });
    expect(c.frameAncestors).toEqual(['https://a.ch', 'https://b.ch']);
    expect(c.showTimes).toBe(false);
  });

  it('CALDAV_PASSWORD_FILE', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
    writeFileSync(join(dir, 'pw'), 'from-file\n');
    const { CALDAV_PASSWORD: _, ...rest } = base;
    expect(loadConfig({ ...rest, CALDAV_PASSWORD_FILE: join(dir, 'pw') }).caldav.password).toBe('from-file');
  });

  it.each([
    [{ CALDAV_PASSWORD: '' }],
    [{ CALDAV_SERVER_URL: 'pas-une-url' }],
    [{ ROOMS: 'Grande_Salle=X' }],
    [{ ROOMS: 'api=X' }],
    [{ ROOMS: 'a=X;a=Y' }],
    [{ ROOMS: 'sans-egal' }],
    [{ ROOM_TITLES: 'inconnue=X' }],
    [{ TIMEZONE: 'Mars/Olympus' }],
    [{ CACHE_TTL_SECONDS: 'abc' }],
    [{ SHOW_TIMES: 'peut-être' }],
    [{ FRAME_ANCESTORS: "https://a.ch; script-src 'unsafe-inline'" }],
  ])('rejette %o', (override) => {
    expect(() => loadConfig({ ...base, ...override })).toThrow(ConfigError);
  });

  it('le message d’erreur ne contient pas le mot de passe', () => {
    try {
      loadConfig({ ...base, CALDAV_SERVER_URL: 'nope', CALDAV_PASSWORD: 'tres-secret' });
    } catch (e) {
      expect(String(e)).not.toContain('tres-secret');
    }
  });
});
