# Specs – Mini web-app de disponibilités des salles (CalDAV Infomaniak)

19 déc. 2026 · @Théophile Schenker

## 1. Objectif

Afficher publiquement, dans un iframe intégré à un site existant, une vue mensuelle des disponibilités d’une ou plusieurs salles réservables dont les calendriers sont gérés dans la kSuite Infomaniak.

- Chaque salle a sa propre URL : `https://<app>/grande-salle`, `https://<app>/petite-salle`, etc.
- Un événement s’affiche **uniquement comme « Occupé »** (avec sa plage horaire). Aucun titre, description, lieu, participant, organisateur ou UID ne quitte le serveur.
- Les données sont lues côté serveur en **CalDAV** avec des identifiants qui ne sont jamais exposés au navigateur.
- Le projet reste minimal : pas de base de données, pas d’interface d’administration, configuration par variables d’environnement.

## 2. Hors périmètre

- Réservation en ligne, formulaire, écriture dans le calendrier.
- Authentification des visiteurs.
- Interface d’administration (la configuration se fait par fichier `.env`).
- Multi-comptes CalDAV (un seul compte suffit).

## 3. Stack technique

- **Runtime** : Node.js ≥ 20, TypeScript.
- **Serveur HTTP** : Hono (ou Fastify) – un seul processus.
- **Client CalDAV** : `tsdav` (découverte des calendriers + `fetchCalendarObjects` avec `timeRange`).
- **Parsing iCalendar / récurrences** : `ical.js` (gestion RRULE, RDATE, EXDATE, RECURRENCE-ID, fuseaux horaires VTIMEZONE).
- **Front** : une page HTML statique + **FullCalendar v6** (`@fullcalendar/core`, `daygrid`, `timegrid`, locale `fr`). Assets **servis par l’app** (bundlés via esbuild ou copiés depuis `node_modules`), pas de CDN tiers.
- **Tests** : Vitest.
- **Déploiement** : Dockerfile multi-stage + `docker-compose.yml` d’exemple. Doit aussi pouvoir tourner en `node dist/server.js` (ex. hébergement Node.js Infomaniak).

## 4. Configuration (variables d’environnement)

| Variable | Obligatoire | Exemple | Rôle |
| --- | --- | --- | --- |
| `CALDAV_SERVER_URL` | oui | `https://sync.infomaniak.com` | URL du serveur CalDAV |
| `CALDAV_USERNAME` | oui | `AB12345` | Nom d’utilisateur de synchronisation (fourni par config.infomaniak.com) |
| `CALDAV_PASSWORD` | oui | — | **Mot de passe d’application** Infomaniak |
| `ROOMS` | oui | `grande-salle=Grande salle;petite-salle=Petite salle` | Liste `slug=nom du calendrier` (nom affiché dans la kSuite). Le slug devient l’URL publique |
| `ROOM_TITLES` | non | `grande-salle=Grande salle (100 places)` | Titre affiché au-dessus du calendrier ; par défaut le nom du calendrier |
| `TIMEZONE` | non | `Europe/Zurich` | Fuseau d’affichage (défaut `Europe/Zurich`) |
| `LOCALE` | non | `fr` | Langue FullCalendar (défaut `fr`) |
| `BUSY_LABEL` | non | `Occupé` | Libellé affiché (défaut `Occupé`) |
| `SHOW_TIMES` | non | `true` | Afficher la plage horaire des créneaux (défaut `true`) |
| `CACHE_TTL_SECONDS` | non | `300` | Durée du cache mémoire (défaut 300) |
| `MAX_PAST_DAYS` / `MAX_FUTURE_DAYS` | non | `31` / `400` | Fenêtre de dates autorisée dans l’API |
| `FRAME_ANCESTORS` | non | `https://www.mon-site.ch` | Domaines autorisés à intégrer l’iframe (CSP). Défaut : `*` avec warning au démarrage |
| `PORT` | non | `3000` | Port HTTP |

Règles :

- Au démarrage, valider la config (zod ou équivalent) et quitter avec un message clair si elle est invalide.
- Slugs : `^[a-z0-9-]+$` uniquement.
- Fournir un `.env.example` sans aucun secret réel ; `.env` dans `.gitignore` et `.dockerignore`.
- Supporter aussi `CALDAV_PASSWORD_FILE` (lecture du secret depuis un fichier, pour Docker secrets).

## 5. Sécurité des identifiants (recommandations à documenter dans le README)

1. Créer un **utilisateur Infomaniak dédié** (ex. `planning-salles@…`) plutôt que d’utiliser un compte personnel.
2. **Partager les calendriers des salles avec cet utilisateur en « Peut consulter »** (lecture seule).
3. Générer un **mot de passe d’application** pour cet utilisateur (obligatoire si la 2FA est active) et ne jamais utiliser le mot de passe principal.
4. Les secrets ne sont stockés que dans l’environnement du serveur (ou un fichier secret), jamais dans le dépôt, jamais logués, jamais envoyés au client.
5. En cas de fuite : révoquer le mot de passe d’application ; l’impact est limité à la lecture de ces calendriers.

## 6. Architecture

```
Navigateur (iframe)                    Serveur Node                       Infomaniak
  GET /grande-salle  ───────────────►  page HTML + FullCalendar
  GET /api/grande-salle/busy?start&end ─►  cache mémoire ──(miss)──► CalDAV REPORT (time-range)
  ◄── [{start,end,allDay}]               parse + expand + anonymise + fusion
```

### Modules

- `config.ts` – lecture/validation des variables d’environnement.
- `caldav.ts` – client `tsdav` ; au démarrage (puis toutes les 24 h), découverte des calendriers et résolution `nom du calendrier → URL de collection`. Correspondance sur `displayName`, insensible à la casse et aux espaces de bord. Si un nom configuré est introuvable : log d’erreur listant les noms disponibles, la salle renvoie 503.
- `busy.ts` – transforme les objets iCalendar en intervalles occupés anonymes (voir §7).
- `cache.ts` – cache mémoire `Map` clé = `slug + plage mensuelle`, TTL configurable, **stale-while-error** (si Infomaniak est indisponible, servir la dernière valeur connue).
- `server.ts` – routes HTTP, en-têtes de sécurité, fichiers statiques.
- `public/` – `room.html`, `room.js`, `room.css`.

## 7. Règles de transformation des événements (cœur métier)

Pour une plage `[start, end)` demandée :

1. Requête CalDAV `calendar-query` avec filtre `VEVENT` + `time-range` (élargir la plage de ±1 jour pour les problèmes de fuseau).
2. Parser chaque objet avec `ical.js`, enregistrer les `VTIMEZONE` présents.
3. **Développer les récurrences localement** (ne pas dépendre de `<expand>` côté serveur) : occurrences de la RRULE, en tenant compte des EXDATE, RDATE et des exceptions `RECURRENCE-ID` (occurrence modifiée ou annulée).
4. **Ignorer** :
   - les événements `STATUS:CANCELLED` ;
   - les événements `TRANSP:TRANSPARENT` (marqués « disponible ») ;
   - les VTODO / VJOURNAL.
5. Événements journée entière (`DTSTART;VALUE=DATE`) → `allDay: true`, `end` exclusif. Événements sans DTEND → utiliser DURATION ou, à défaut, 1 jour (all-day) / 0 durée → ignorer.
6. Convertir en ISO 8601 avec offset dans le fuseau `TIMEZONE`.
7. **Fusionner** les intervalles qui se chevauchent ou se touchent (séparément pour all-day et horaires) afin de ne pas révéler le nombre ni le découpage des réservations.
8. Sortie : **liste blanche stricte** `{ start: string, end: string, allDay: boolean }`. Aucun autre champ, jamais (ni UID, ni titre, ni classe, ni couleur source).

## 8. Routes HTTP

### `GET /:slug`

- Slug inconnu → 404 (page simple, sans lister les salles existantes).
- Renvoie la page HTML avec FullCalendar configuré :
  - `initialView: 'dayGridMonth'`, `locale: 'fr'`, `firstDay: 1` (lundi), `timeZone` = `TIMEZONE` ;
  - boutons : précédent / suivant / aujourd’hui ; titre de la salle en en-tête (désactivable par `?title=0`) ;
  - source d’événements JSON : `/api/:slug/busy` (FullCalendar envoie `start` et `end`) ;
  - chaque événement affiché avec le libellé `BUSY_LABEL`, et la plage horaire si `SHOW_TIMES=true` ;
  - `validRange` aligné sur `MAX_PAST_DAYS` / `MAX_FUTURE_DAYS` ;
  - pas de clic / popup / lien sur les événements.
- Paramètres d’URL optionnels (pour l’intégration) : `?view=month|week|list` (défaut month), `?title=0`, `?height=auto`.
- Petite légende « Les créneaux non indiqués sont libres » + date de dernière mise à jour.
- Design sobre, fond transparent ou blanc, responsive (à 360 px de large la vue mois reste lisible ; sinon basculer automatiquement en vue liste).

### `GET /api/:slug/busy?start=…&end=…`

- Valide `start`/`end` (ISO 8601, `start < end`, durée ≤ 62 jours, dans la fenêtre autorisée) → sinon 400.
- Normalise la plage au mois pour optimiser le cache.
- Réponse `200 application/json` : tableau d’intervalles (§7).
- En-têtes : `Cache-Control: public, max-age=60`.
- Erreur CalDAV sans cache disponible → 503 avec `{ "error": "unavailable" }` (aucun détail technique).

### `GET /healthz`

- `200 { status: "ok" }` si la config est chargée ; ne révèle ni les noms des calendriers ni l’état des identifiants.

### `GET /`

- 404 ou page neutre (ne pas lister les salles).

## 9. En-têtes de sécurité

- `Content-Security-Policy: default-src 'self'; frame-ancestors <FRAME_ANCESTORS>; …` (pas de `X-Frame-Options: DENY`, qui bloquerait l’iframe).
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- Limitation de débit simple en mémoire sur `/api` (ex. 60 req/min/IP).
- Logs : niveau info par défaut, jamais de contenu d’événement ni de secret.

## 10. Tests attendus

- **Transformation** (fixtures `.ics` dans `test/fixtures/`) :
  - événement simple, événement all-day, événement multi-jours ;
  - récurrence hebdomadaire avec EXDATE ;
  - occurrence modifiée via RECURRENCE-ID (déplacée) et occurrence annulée ;
  - événement TRANSPARENT et CANCELLED ignorés ;
  - événement avec TZID `Europe/Zurich` autour du changement d’heure ;
  - fusion de chevauchements.
- **Confidentialité** : test qui vérifie que la réponse JSON ne contient que les clés `start`, `end`, `allDay`, et qu’aucune chaîne de `SUMMARY`/`DESCRIPTION`/`LOCATION` des fixtures n’apparaît dans la réponse.
- **API** : validation des paramètres, 404 slug inconnu, 503 + stale cache.
- Le client CalDAV est mockable (interface `CalendarSource`) pour tester sans réseau.
- Un script `npm run check-caldav` qui se connecte avec la config réelle et liste les calendriers trouvés (noms uniquement) – utile à l’installation.

## 11. Livrables

- Code source TypeScript, `package.json`, `tsconfig.json`.
- `Dockerfile` (image Node slim, utilisateur non-root), `docker-compose.yml`, `.env.example`.
- `README.md` en français : installation, création de l’utilisateur dédié et du mot de passe d’application Infomaniak, configuration, déploiement, snippet d’intégration iframe :

```html
<iframe src="https://dispo.mon-site.ch/grande-salle"
        style="width:100%;height:700px;border:0" loading="lazy"
        title="Disponibilités de la grande salle"></iframe>
```

## 12. Critères d’acceptation

1. Avec un `.env` valide, `docker compose up` sert `/grande-salle` avec la vue mensuelle du mois courant.
2. Un événement créé dans la kSuite apparaît comme « Occupé » au plus tard après `CACHE_TTL_SECONDS`.
3. Aucune information d’événement autre que les dates n’est visible dans le HTML, le JSON ou les logs.
4. Les événements récurrents et leurs exceptions s’affichent correctement.
5. Navigation mois précédent / suivant fonctionnelle, bornée par la fenêtre configurée.
6. L’iframe fonctionne depuis le domaine listé dans `FRAME_ANCESTORS` et est refusée ailleurs.
7. `npm test` passe.

## 13. Points à vérifier pendant l’implémentation

- Le `displayName` exposé par Infomaniak pour les calendriers **partagés** à l’utilisateur dédié (il peut différer du nom côté propriétaire, ou être suffixé). Le script `check-caldav` sert à le vérifier ; prévoir aussi la possibilité de donner directement l’URL de collection : `ROOMS=grande-salle=https://sync.infomaniak.com/calendars/…/`.
- Le comportement du filtre `time-range` sur les événements récurrents côté Infomaniak (normalement l’objet maître est renvoyé s’il a au moins une occurrence dans la plage ; sinon élargir la requête).
