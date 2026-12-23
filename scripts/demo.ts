/**
 * Démo locale sans serveur CalDAV : sert les fixtures de test décalées sur le mois courant.
 * Usage : npm run demo   → http://localhost:3000/grande-salle
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { DateTime } from 'luxon';
import { createApp } from '../src/app.js';
import type { CalendarSource } from '../src/caldav.js';
import { loadConfig } from '../src/config.js';

const dir = join(import.meta.dirname, '../test/fixtures');
// Shift fixture dates (January 2027) onto the current month.
const shiftMonths = Math.round(DateTime.now().startOf('month').diff(DateTime.fromISO('2027-01-01'), 'months').months);
const shift = (ics: string) =>
  ics.replace(/(?<=[:,])(\d{8})(T\d{6}Z?)?(?=\r?$|,)/gm, (_m, d: string, t = '') =>
    DateTime.fromFormat(d, 'yyyyMMdd').plus({ months: shiftMonths }).toFormat('yyyyMMdd') + t,
  );
const objects = readdirSync(dir)
  .filter((f) => f.endsWith('.ics') && !f.startsWith('dst'))
  .map((f) => shift(readFileSync(join(dir, f), 'utf8')));

const source: CalendarSource = {
  listCalendars: async () => [{ displayName: 'Grande salle', url: 'demo://grande' }],
  fetchObjects: async () => objects,
};
const config = loadConfig({
  CALDAV_SERVER_URL: 'https://demo.invalid',
  CALDAV_USERNAME: 'demo',
  CALDAV_PASSWORD: 'demo',
  ROOMS: 'grande-salle=Grande salle',
  ROOM_TITLES: 'grande-salle=Grande salle (démo)',
  FRAME_ANCESTORS: "'self'",
  PORT: process.env.PORT ?? '3000',
});
const { app } = createApp({ config, source, publicDir: join(import.meta.dirname, '../dist/public') });
serve({ fetch: app.fetch, port: config.port }, (i) => console.log(`démo : http://localhost:${i.port}/grande-salle`));
