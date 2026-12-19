# Disponibilités des salles (CalDAV Infomaniak)

Mini web-app qui affiche, dans un iframe, la vue mensuelle des disponibilités d'une ou plusieurs salles dont les calendriers sont gérés dans la kSuite Infomaniak.

- Une URL par salle : `https://<app>/grande-salle`, `https://<app>/petite-salle`…
- Chaque réservation apparaît uniquement comme **« Occupé »** avec sa plage horaire. Aucun titre, description, lieu, participant ni identifiant ne quitte le serveur. Les créneaux qui se chevauchent ou se touchent sont fusionnés.
- Les calendriers sont lus côté serveur en CalDAV. Les identifiants ne sont jamais envoyés au navigateur.
- Pas de base de données, pas d'interface d'administration : tout se configure par variables d'environnement.

## 1. Préparer le compte Infomaniak (recommandé)

1. **Créez un utilisateur dédié** dans l'organisation Infomaniak (ex. `planning-salles@mon-domaine.ch`) plutôt que d'utiliser un compte personnel.
2. **Partagez chaque calendrier de salle avec cet utilisateur en « Peut consulter »** (lecture seule), depuis l'agenda kSuite du propriétaire.
3. Connecté en tant que cet utilisateur, **générez un mot de passe d'application** (Gérer mon compte → Sécurité → Mots de passe d'application). C'est obligatoire si la 2FA est active. N'utilisez jamais le mot de passe principal.
4. Récupérez le **nom d'utilisateur de synchronisation** (ex. `AB12345`) sur <https://config.infomaniak.com> (section Agenda / CalDAV).

> **En cas de fuite** : révoquez le mot de passe d'application dans le compte Infomaniak. L'impact est limité à la lecture des calendriers partagés avec l'utilisateur dédié.

Les secrets ne sont stockés que dans l'environnement du serveur (ou dans un fichier secret). Ils ne sont jamais dans le dépôt, jamais écrits dans les logs, jamais envoyés au client.

## 2. Configuration

```bash
cp .env.example .env   # puis éditez .env
```

| Variable | Obligatoire | Exemple | Rôle |
| --- | --- | --- | --- |
| `CALDAV_SERVER_URL` | oui | `https://sync.infomaniak.com` | URL du serveur CalDAV |
| `CALDAV_USERNAME` | oui | `AB12345` | Utilisateur de synchronisation |
| `CALDAV_PASSWORD` | oui* | — | Mot de passe d'application |
| `CALDAV_PASSWORD_FILE` | oui* | `/run/secrets/caldav_password` | Alternative : lire le mot de passe depuis un fichier |
| `ROOMS` | oui | `grande-salle=Grande salle;petite-salle=Petite salle` | `slug=nom du calendrier` (ou `slug=URL de collection`). Le slug devient l'URL publique (`a-z`, `0-9`, `-`) |
| `ROOM_TITLES` | non | `grande-salle=Grande salle (100 places)` | Titre affiché (défaut : nom du calendrier) |
| `TIMEZONE` | non | `Europe/Zurich` | Fuseau d'affichage |
| `LOCALE` | non | `fr` | Langue (fr, de, it, en…) |
| `BUSY_LABEL` | non | `Occupé` | Libellé des créneaux |
| `SHOW_TIMES` | non | `true` | Afficher les heures des créneaux |
| `CACHE_TTL_SECONDS` | non | `300` | Durée du cache mémoire |
| `MAX_PAST_DAYS` / `MAX_FUTURE_DAYS` | non | `31` / `400` | Fenêtre de navigation autorisée |
| `FRAME_ANCESTORS` | non | `https://www.mon-site.ch` | Sites autorisés à intégrer l'iframe (séparés par espace ou virgule). Défaut `*` (avertissement au démarrage) |
| `PORT` | non | `3000` | Port HTTP |
| `TRUST_PROXY` | non | `false` | `true` derrière un reverse proxy de confiance (limitation de débit par `X-Forwarded-For`) |
| `RATE_LIMIT_PER_MINUTE` | non | `60` | Requêtes API max. par minute et par IP |
| `LOG_LEVEL` | non | `info` | `debug`, `info`, `warn`, `error` |

\* `CALDAV_PASSWORD` ou `CALDAV_PASSWORD_FILE`.

La configuration est validée au démarrage. Si elle est invalide, le processus s'arrête avec un message explicite.

### Vérifier la connexion et les noms de calendriers

```bash
npm ci && npm run build
npm run check-caldav
```

Le script liste les calendriers visibles par l'utilisateur (nom et URL) et indique, pour chaque salle de `ROOMS`, si le calendrier a été trouvé.

Le nom d'un calendrier **partagé** peut différer du nom côté propriétaire (suffixe, nom du propriétaire…). Dans ce cas :

- reprenez le nom exact affiché par `check-caldav` (la casse et les espaces de bord sont ignorés) ;
- ou indiquez directement l'URL de collection : `ROOMS=grande-salle=https://sync.infomaniak.com/calendars/AB12345/xxxxxxxx/`.

Si un calendrier configuré est introuvable, le serveur l'indique dans les logs (avec la liste des noms disponibles) et l'API de cette salle répond `503`. La découverte est refaite toutes les 24 h, et au plus toutes les 5 min pour une salle non résolue.

## 3. Lancer

### Docker (recommandé)

```bash
docker compose up -d --build
# → http://localhost:3000/grande-salle
```

L'image est basée sur `node:22-slim` et tourne avec un utilisateur non-root, un système de fichiers en lecture seule et un healthcheck sur `/healthz`. Pour utiliser un Docker secret plutôt que `CALDAV_PASSWORD`, suivez les commentaires de `docker-compose.yml`.

Vérification de la connexion depuis le conteneur :

```bash
docker compose run --rm dispo-salles node dist/scripts/check-caldav.js
```

### Node.js directement (ex. hébergement Node.js Infomaniak)

Node.js ≥ 20.12 :

```bash
npm ci
npm run build
npm prune --omit=dev   # optionnel
node dist/server.js    # lit .env s'il existe dans le dossier courant
```

Mettez l'app derrière HTTPS (reverse proxy de l'hébergeur), et passez `TRUST_PROXY=true` si le proxy transmet `X-Forwarded-For`.

### Démo locale sans Infomaniak

```bash
npm run demo   # → http://localhost:3000/grande-salle, données de test
```

## 4. Intégration sur le site

```html
<iframe src="https://dispo.mon-site.ch/grande-salle"
        style="width:100%;height:700px;border:0" loading="lazy"
        title="Disponibilités de la grande salle"></iframe>
```

N'oubliez pas de déclarer le site dans `FRAME_ANCESTORS` (ex. `FRAME_ANCESTORS=https://www.mon-site.ch`). Les autres sites ne pourront pas intégrer l'iframe.

Paramètres d'URL optionnels :

| Paramètre | Effet |
| --- | --- |
| `?view=month` / `week` / `list` | Vue initiale (défaut : mois ; sous 360 px de large, bascule automatique en liste) |
| `?title=0` | Masque le titre de la salle |
| `?height=auto` | Hauteur selon le contenu au lieu de remplir l'iframe |

Exemple : `https://dispo.mon-site.ch/petite-salle?view=week&title=0`.

## 5. API

- `GET /:slug` : page HTML (FullCalendar servi par l'app, sans CDN).
- `GET /api/:slug/busy?start=…&end=…` : `[{ "start": "...", "end": "...", "allDay": false }]`.
  - `start` et `end` sont en ISO 8601, avec `start < end`, une plage de 62 jours maximum, dans la fenêtre autorisée. Sinon : `400`.
  - Cache mémoire par salle et par mois (`CACHE_TTL_SECONDS`). Si Infomaniak est injoignable, la dernière valeur connue est servie. Sans cache disponible : `503 {"error":"unavailable"}`.
  - En-têtes : `Cache-Control: public, max-age=60` et `X-Data-Updated` (date de dernière lecture CalDAV, affichée sous le calendrier).
  - Limitation de débit : 60 requêtes/min/IP.
- `GET /healthz` : `{"status":"ok"}`.
- `GET /` et slugs inconnus : `404`, sans lister les salles.

## 6. Règles de transformation

1. Requête CalDAV `calendar-query` (VEVENT + time-range, élargie de ±1 jour).
2. Récurrences développées localement avec `ical.js` (RRULE, RDATE, EXDATE, exceptions `RECURRENCE-ID` déplacées ou annulées).
3. Sont ignorés : `STATUS:CANCELLED`, `TRANSP:TRANSPARENT`, événements de durée nulle, VTODO et VJOURNAL.
4. Fuseaux : TZID IANA (règles à jour via `luxon`), VTIMEZONE personnalisés, heures flottantes interprétées dans `TIMEZONE`.
5. Journées entières : `allDay: true`, dates `AAAA-MM-JJ`, fin exclusive.
6. Fusion des intervalles qui se chevauchent ou se touchent.
7. Sortie en liste blanche stricte : `start`, `end`, `allDay`.

## 7. Développement

```bash
npm run dev        # serveur avec rechargement (tsx)
npm test           # Vitest
npm run typecheck
```

Structure :

```
src/
  config.ts     validation de la configuration (zod)
  caldav.ts     CalendarSource (tsdav) + résolution nom → URL de collection
  busy.ts       iCalendar → intervalles occupés anonymes (cœur métier)
  cache.ts      cache mémoire TTL, stale-while-error
  app.ts        routes HTTP, en-têtes de sécurité, limitation de débit
  server.ts     point d'entrée Node
  client/room.ts  front (FullCalendar), bundlé par esbuild
  scripts/check-caldav.ts
public/         room.html, room.css
test/           tests Vitest + fixtures .ics
```

## 8. Sécurité : récapitulatif

- Identifiants uniquement côté serveur (variables d'environnement ou fichier secret), jamais loggés (les erreurs sont tronquées et les URL masquées).
- Lecture seule : utilisateur dédié, calendriers partagés en « Peut consulter », mot de passe d'application révocable.
- CSP stricte (`default-src 'self'`, `frame-ancestors` configurable, pas de `X-Frame-Options`), `nosniff`, `Referrer-Policy: no-referrer`.
- Aucune donnée d'événement autre que les dates dans le HTML, le JSON ou les logs (vérifié par les tests).
