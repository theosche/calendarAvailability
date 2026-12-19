/**
 * Connects with the real configuration and lists the calendars found (names only).
 * Usage: npm run check-caldav
 */
import { existsSync } from 'node:fs';
import { TsdavSource } from '../caldav.js';
import { ConfigError, loadCaldavConfig, parsePairs } from '../config.js';
import { safeError } from '../logger.js';

if (existsSync('.env')) process.loadEnvFile('.env');

try {
  const caldav = loadCaldavConfig();
  console.log(`Connexion à ${caldav.serverUrl} en tant que ${caldav.username}…`);
  const calendars = await new TsdavSource(caldav).listCalendars();
  console.log(`\n${calendars.length} calendrier(s) trouvé(s) :`);
  for (const c of calendars) console.log(`  - « ${c.displayName} »\n      ${c.url}`);

  if (process.env.ROOMS) {
    console.log('\nCorrespondance avec ROOMS :');
    const norm = (s: string) => s.trim().toLocaleLowerCase('fr');
    for (const [slug, cal] of parsePairs(process.env.ROOMS, 'ROOMS')) {
      const ok = /^https?:\/\//i.test(cal)
        ? calendars.some((c) => c.url.replace(/\/$/, '') === cal.replace(/\/$/, ''))
        : calendars.some((c) => norm(c.displayName) === norm(cal));
      console.log(`  ${ok ? '✔' : '✘'} ${slug} → « ${cal} »${ok ? '' : '  (introuvable)'}`);
    }
  }
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : `Échec : ${safeError(err)}`);
  process.exit(1);
}
