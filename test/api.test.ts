import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { RoomResolver } from '../src/caldav.js';
import { fixture, MockSource, publicDirStub, testConfig } from './helpers.js';

const GRANDE = 'https://sync.example.test/calendars/u/grande/';
const NOW = Date.parse('2027-01-10T12:00:00+01:00');
const JAN = 'start=2026-12-28T00:00:00%2B01:00&end=2027-02-08T00:00:00%2B01:00';
const publicDir = publicDirStub();

function setup(env: Record<string, string> = {}) {
  const source = new MockSource();
  source.objects.set(GRANDE, ['simple', 'weekly-exdate', 'recurrence-id', 'overlap', 'ignored', 'allday'].map(fixture));
  let now = NOW;
  const config = testConfig(env);
  const resolver = new RoomResolver(source, config.rooms);
  const { app } = createApp({ config, source, resolver, publicDir, now: () => now, clientIp: () => '1.2.3.4' });
  return { app, source, advance: (ms: number) => (now += ms) };
}

describe('GET /api/:slug/busy', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('renvoie les créneaux anonymes', async () => {
    const res = await ctx.app.request(`/api/grande-salle/busy?${JAN}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('x-data-updated')).toBeTruthy();
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toContainEqual({ start: '2027-01-12T10:00:00+01:00', end: '2027-01-12T12:00:00+01:00', allDay: false });
    expect(body).toContainEqual({ start: '2027-01-15', end: '2027-01-16', allDay: true });
    for (const i of body) expect(Object.keys(i).sort()).toEqual(['allDay', 'end', 'start']);
  });

  it('aucune information d’événement dans la réponse brute', async () => {
    const text = await (await ctx.app.request(`/api/grande-salle/busy?${JAN}`)).text();
    for (const needle of ['SECRET', '@test', 'example', 'mailto', 'PRIVATE']) expect(text).not.toContain(needle);
  });

  it('filtre sur la plage demandée', async () => {
    const res = await ctx.app.request('/api/grande-salle/busy?start=2027-01-12&end=2027-01-13');
    expect(await res.json()).toEqual([
      { start: '2027-01-12T10:00:00+01:00', end: '2027-01-12T12:00:00+01:00', allDay: false },
    ]);
  });

  it('normalise au mois : une seule lecture CalDAV par mois grâce au cache', async () => {
    await ctx.app.request(`/api/grande-salle/busy?${JAN}`); // Dec, Jan, Feb
    expect(ctx.source.fetchCount).toBe(3);
    await ctx.app.request('/api/grande-salle/busy?start=2027-01-05&end=2027-01-20');
    expect(ctx.source.fetchCount).toBe(3);
    ctx.advance(301_000);
    await ctx.app.request('/api/grande-salle/busy?start=2027-01-05&end=2027-01-20');
    expect(ctx.source.fetchCount).toBe(4);
  });

  it.each([
    ['', 'paramètres manquants'],
    ['start=foo&end=bar', 'dates invalides'],
    ['start=2027-01-20&end=2027-01-10', 'start >= end'],
    ['start=2027-01-01&end=2027-04-01', 'plus de 62 jours'],
    ['start=2026-10-01&end=2026-11-01', 'trop loin dans le passé'],
    ['start=2029-01-01&end=2029-02-01', 'trop loin dans le futur'],
  ])('400 si %s (%s)', async (qs) => {
    const res = await ctx.app.request(`/api/grande-salle/busy?${qs}`);
    expect(res.status).toBe(400);
  });

  it('404 pour un slug inconnu', async () => {
    const res = await ctx.app.request(`/api/inconnue/busy?${JAN}`);
    expect(res.status).toBe(404);
  });

  it('503 sans détail technique si CalDAV indisponible et pas de cache', async () => {
    ctx.source.fail = true;
    const res = await ctx.app.request(`/api/petite-salle/busy?${JAN}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
  });

  it('sert la dernière valeur connue si CalDAV tombe (stale-while-error)', async () => {
    const first = await (await ctx.app.request(`/api/grande-salle/busy?${JAN}`)).json();
    ctx.source.fail = true;
    ctx.advance(3600_000);
    const res = await ctx.app.request(`/api/grande-salle/busy?${JAN}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(first);
  });

  it('503 si le calendrier configuré est introuvable', async () => {
    const { app } = setup({ ROOMS: 'grande-salle=Grande salle;autre=Calendrier inexistant' });
    expect((await app.request(`/api/autre/busy?${JAN}`)).status).toBe(503);
    expect((await app.request(`/api/grande-salle/busy?${JAN}`)).status).toBe(200);
  });

  it('accepte une URL de collection directe dans ROOMS', async () => {
    const { app, source } = setup({ ROOMS: `grande-salle=${GRANDE}`, ROOM_TITLES: '' });
    const res = await app.request('/api/grande-salle/busy?start=2027-01-12&end=2027-01-13');
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
    expect(source.listCount).toBe(0);
  });

  it('limite le débit à 60 requêtes/min/IP', async () => {
    for (let i = 0; i < 60; i++) {
      expect((await ctx.app.request('/api/grande-salle/busy?start=2027-01-12&end=2027-01-13')).status).toBe(200);
    }
    expect((await ctx.app.request('/api/grande-salle/busy?start=2027-01-12&end=2027-01-13')).status).toBe(429);
    ctx.advance(61_000);
    expect((await ctx.app.request('/api/grande-salle/busy?start=2027-01-12&end=2027-01-13')).status).toBe(200);
  });
});

describe('pages', () => {
  const { app } = setup();

  it('GET /:slug renvoie la page avec la config embarquée', async () => {
    const res = await app.request('/grande-salle?view=week&title=0&height=auto');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Grande salle (100 places)</title>');
    const cfg = JSON.parse(html.match(/<script type="application\/json" id="room-config">(.*?)<\/script>/)![1]);
    expect(cfg).toMatchObject({
      slug: 'grande-salle',
      view: 'timeGridWeek',
      showTitle: false,
      heightAuto: true,
      timezone: 'Europe/Zurich',
      locale: 'fr',
      busyLabel: 'Occupé',
      showTimes: true,
      validRange: { start: '2026-12-10', end: '2028-02-15' },
    });
    expect(html).not.toContain('super-secret-password');
    expect(html).not.toContain('AB12345');
  });

  it('ignore une vue inconnue', async () => {
    const html = await (await app.request('/grande-salle?view=<script>')).text();
    expect(html).toContain('"view":null');
    expect(html).not.toContain('<script>"');
  });

  it('404 sans lister les salles', async () => {
    for (const path of ['/inconnue', '/']) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      const html = await res.text();
      expect(html).not.toContain('grande-salle');
      expect(html).not.toContain('petite-salle');
    }
  });

  it('GET /healthz', async () => {
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('en-têtes de sécurité', async () => {
    const res = await app.request('/grande-salle');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain('frame-ancestors https://www.mon-site.ch');
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sert les assets locaux', async () => {
    const res = await app.request('/assets/room.css');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/css');
    expect((await app.request('/assets/../../etc/passwd')).status).toBe(404);
  });
});
