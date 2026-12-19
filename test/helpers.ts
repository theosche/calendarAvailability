import { mkdtempSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CalendarInfo, CalendarSource } from '../src/caldav.js';
import { loadConfig, type Config } from '../src/config.js';

export const FIXTURES = join(import.meta.dirname, 'fixtures');

export function fixture(name: string): string {
  return readFileSync(join(FIXTURES, `${name}.ics`), 'utf8');
}

export function allFixtures(): string[] {
  return readdirSync(FIXTURES)
    .filter((f) => f.endsWith('.ics'))
    .map((f) => readFileSync(join(FIXTURES, f), 'utf8'));
}

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({
    CALDAV_SERVER_URL: 'https://sync.example.test',
    CALDAV_USERNAME: 'AB12345',
    CALDAV_PASSWORD: 'super-secret-password',
    ROOMS: 'grande-salle=Grande salle;petite-salle=Petite salle',
    ROOM_TITLES: 'grande-salle=Grande salle (100 places)',
    FRAME_ANCESTORS: 'https://www.mon-site.ch',
    ...env,
  });
}

export function publicDirStub(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dispo-public-'));
  copyFileSync(join(import.meta.dirname, '../public/room.html'), join(dir, 'room.html'));
  copyFileSync(join(import.meta.dirname, '../public/room.css'), join(dir, 'room.css'));
  writeFileSync(join(dir, 'room.js'), '/* stub */');
  return dir;
}

export class MockSource implements CalendarSource {
  calendars: CalendarInfo[] = [
    { displayName: ' Grande Salle ', url: 'https://sync.example.test/calendars/u/grande/' },
    { displayName: 'Petite salle', url: 'https://sync.example.test/calendars/u/petite/' },
  ];
  objects = new Map<string, string[]>();
  fail = false;
  fetchCount = 0;
  listCount = 0;

  async listCalendars(): Promise<CalendarInfo[]> {
    this.listCount++;
    if (this.fail) throw new Error('network down');
    return this.calendars;
  }

  async fetchObjects(url: string): Promise<string[]> {
    this.fetchCount++;
    if (this.fail) throw new Error('network down: https://AB12345:secret@sync.example.test');
    return this.objects.get(url) ?? [];
  }
}
