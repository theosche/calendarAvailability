import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createApp } from './app.js';
import { TsdavSource } from './caldav.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { log, setLogLevel } from './logger.js';

if (existsSync('.env')) process.loadEnvFile('.env');

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}
setLogLevel(config.logLevel);

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = [process.env.PUBLIC_DIR, join(here, 'public'), join(here, '../dist/public')].find(
  (d): d is string => !!d && existsSync(join(d, 'room.js')),
);
if (!publicDir) {
  console.error('Fichiers front introuvables : lancez « npm run build » (ou build:client).');
  process.exit(1);
}

if (config.frameAncestors.includes('*')) {
  log.warn("FRAME_ANCESTORS non défini : l'iframe peut être intégrée par n'importe quel site");
}

const { app, resolver } = createApp({
  config,
  source: new TsdavSource(config.caldav),
  publicDir,
  clientIp: (c) => {
    if (config.trustProxy) {
      const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
      if (xff) return xff;
    }
    try {
      return getConnInfo(c).remote.address ?? 'unknown';
    } catch {
      return 'unknown';
    }
  },
});
resolver.start();

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  log.info('serveur démarré', { port: info.port, salles: config.rooms.map((r) => r.slug) });
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    resolver.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
