# Bote: Spezifikation

Stand: 2026-11-25. Dieses Dokument hält fest, was in der Planungssession entschieden wurde. Es ist die Grundlage für alle späteren Sessions. Wer davon abweichen will, ändert zuerst dieses Dokument.

Hausregel für alle Texte in diesem Projekt: keine Gedankenstriche.

Die Fachbegriffe (Notice, Advisory, Release Signal, Affected Package, Finding, Source, Adapter) sind in `CONTEXT.md` definiert und gelten für Code, Doku und Gespräche.

Status: Repo und Server sind von Anfang an öffentlich, als Beta. Das Format darf sich bis zu einer 1.0 ändern. Öffentliche Doku ist Englisch.

## 1. Zweck

Bote sammelt Sicherheitslücken für PHP- und Node-Webstacks direkt bei den Herstellern und aus OSV, führt sie zu einem Bestand zusammen und liefert ihn über einen eigenen Server aus. Neue Lücken werden per Push zugestellt. Der Abgleich mit einem Projekt passiert immer lokal beim Nutzer.

- Repo: `knecht-works/bote`
- npm-Paket: `@knecht-works/bote`
- Erster Consumer: Knecht (`../knecht-cloud`, Nuxt 4, Nitro, SQLite, npm, TypeScript, zod 4)

### Warum es Bote gibt (gemessen am 2026-11-24)

OSV.dev, die globale GitHub Advisory Database, Packagist und `npm audit` hängen an derselben Pipeline, deren Engpass die Prüfwarteschlange von GitHub ist.

- Von 328 Repo-Advisories seit 2025-01 (Craft, Statamic, Kirby, Laravel, Filament, Livewire) fehlen 138 in allen diesen Quellen, fast alle ohne CVE.
- Verzögerung Vendor-Repo bis globale Datenbank bei JS: `vercel/next.js` Median 117 h, `nuxt/nuxt` Median 227 h und 3 nie, `nitrojs/nitro` 4 von 6 fehlen, `vuejs/core` 861 h.
- Craft nennt Sicherheitsfixes im Changelog im Schnitt rund 33 Tage, bevor das Advisory erscheint.

### Ziel

1. Vollständig: Bote liefert alles, was Knecht für seine unterstützten Stacks braucht. Der Client fragt keine zweite Quelle ab.
2. Schnell: Erkennung beim Vendor innerhalb von 5 Minuten, Zustellung an Consumer sofort.
3. Ehrlich: Kein Fehler und kein unlesbarer Datensatz wird still verworfen.

## 2. Abgedeckte Stacks

| Stack | Vendor-Quellen | Breite |
|---|---|---|
| Craft CMS | Repo-Advisories `craftcms/{cms,commerce,feed-me,ckeditor}`, Plugin-Repos, `CHANGELOG.md`, `feeds.craftcms.com/critical.atom` | OSV Packagist, npm |
| Laravel | Repo-Advisories `laravel/{framework,reverb}`, `livewire/livewire`, `filamentphp/filament` | OSV Packagist, npm |
| Statamic | Repo-Advisories `statamic/cms`, `CHANGELOG.md` | OSV Packagist |
| Kirby | `https://getkirby.com/security.json`, Repo-Advisories `getkirby/kirby` | OSV Packagist |
| Drupal 10 und 11 | `https://packages.drupal.org/8/security-advisories?updatedSince=` | OSV (`DRUPAL-`) |
| TYPO3 | Packagist-Advisories-API, TYPO3-Bulletins (Quelle noch zu prüfen) | OSV Packagist |
| Plain PHP mit Vite | Repo-Advisories `vitejs/vite` | OSV Packagist, npm |
| JS-Frameworks | Repo-Advisories `vercel/next.js`, `nuxt/nuxt`, `nitrojs/nitro`, `unjs/h3`, `vitejs/vite`, `vuejs/core`, `facebook/react` | OSV npm |

### Ausdrücklich nicht abgedeckt

- **WordPress:** Kein Lockfile für Core, Plugins und Themes, und die Daten liegen bei kommerziellen Anbietern (Wordfence, WPScan, Patchstack) mit ungeprüften Bedingungen. Wird als "noch nicht abgedeckt" gekennzeichnet.
- **Shopware:** Nicht in der Knecht-Doku, Sonderfälle durch das Security-Plugin. Erst auf ausdrücklichen Wunsch.
- **npm-Malware (`MAL-`):** 224.896 Einträge, das Vierzehnfache des Rests. Falls später, dann als eigene Datei.
- **Magento, Backdrop, abgelaufene Laufzeitversionen (End of Life).**
- **Aikido Intel als Quelle:** AGPL plus Lizenzvorbehalt.
- **`api.craftcms.com` und Statamic-Marketplace:** undokumentierte Schnittstellen, Bedingungen unbekannt.

## 3. Architektur

```
Vendors, OSV ──(Abruf)──▶ ┌──────────────────────────┐
                          │ bote-server (1 Prozess)  │
                          │  Adapter → Pipeline      │──▶ Sentry (Fehler, Cron, Uptime)
                          │  SQLite (1 Datei)        │
                          └───────────┬──────────────┘
              Bestandsdateien, since   │   SSE-Stream
                                       ▼
                 Knecht, CLI, Dritte (Abgleich lokal)
```

Ein Prozess sammelt, speichert und liefert aus. Es gibt kein Git-Daten-Repo, keine GitHub Pages und keine geplanten GitHub Actions.

### Tech-Stack

| Teil | Wahl |
|---|---|
| Sprache | TypeScript, Node 24, ESM, npm |
| HTTP | `h3` |
| Zeitpläne | `croner` |
| Datenbank | `better-sqlite3`, ohne ORM |
| Validierung | `zod` 4 |
| npm-Versionen | `semver` |
| Tests | vitest |
| Lint | oxlint |
| Build | `tsc` |
| Fehler | Sentry (EU-Region) |
| Proxy | Caddy |
| GitHub Actions | nur Tests, Lint, npm-Publish |

Bewusst nicht: octokit (`fetch` reicht), Bun, Hono, ein CDN, ein ORM.

### Repo-Struktur

```
src/        Bibliothek, wird als @knecht-works/bote veröffentlicht
  version/    composer.ts, npm.ts
  range/      parse.ts
  lockfile/   composer.ts, npm.ts
  match/      match.ts
  client/     load.ts, subscribe.ts
  types.ts
  index.ts
server/     wird nicht veröffentlicht, nur als Docker-Image gebaut
  adapters/   github-advisories.ts, changelog.ts, kirby-security.ts, osv-dump.ts, ...
  sources.ts
  pipeline.ts
  db.ts
  http.ts
  rss.ts
test/fixtures/
```

Der Server nutzt `version/` und `range/` aus der Bibliothek. Diese Logik existiert nur einmal.

## 4. Adapter

Ein Adapter holt Daten und bildet Felder ab. Er parst keine Versionen, vergibt keine IDs und kennt kein Ausgabeformat.

```ts
type Adapter<C> = {
  type: string
  // http: ETag, User-Agent, Backoff bei 429. cursor: der zuletzt gespeicherte Stand dieser Quelle.
  // null bedeutet "unverändert". Der neue cursor wird erst nach einem erfolgreichen Lauf gespeichert.
  fetch(config: C, context: { http: Http; cursor: string | null }): Promise<{ payload: unknown; cursor?: string } | null>
  parse(payload: unknown, config: C): SourceAdvisory[] // zod prüft das Payload, Abweichung ist ein Fehler
}

type SourceAdvisory = {
  sourceId: string                  // stabil innerhalb der Quelle
  kind: 'advisory' | 'release_signal'
  packages: { ecosystem: string; name: string; affected: string | null; patched: string | null }[]
  severity: string | null           // Originalwert der Quelle
  ids: string[]                     // CVE, GHSA
  cwes: string[]
  title: string | null
  url: string
  publishedAt: string | null        // null, wenn die Quelle kein Datum nennt (Kirby). Dann gilt der Zeitpunkt der ersten Sichtung.
  updatedAt: string | null
  withdrawnAt: string | null
}
```

- `sources.ts` ist eine Liste aus `defineSource(adapter, config, { id, vendor, license, snapshot, minIntervalMinutes })`. Eine neue Quelle bedeutet eine Datei plus eine Zeile.
- `vendor` entscheidet über den Vorrang beim Zusammenführen. `snapshot: true` heißt, die Quelle liefert jedes Mal ihre vollständige Liste: Was fehlt, gilt als zurückgezogen. OSV ist kein Snapshot, dort zählt nur das Feld `withdrawn`.
- Jede Quelle ist einzeln abschaltbar, zusätzlich über `BOTE_DISABLE_SOURCES`.
- Das Interface wird erst eingefroren, wenn drei verschieden geformte Quellen darauf laufen: GitHub-Advisories (JSON), `CHANGELOG.md` (Markdown), Kirby `security.json` (Constraints).
- Eine Notice entsteht pro Lücke, nie pro Repo, und nennt alle betroffenen Pakete. Nuxt-Advisories nennen Unterpakete (`@nuxt/nitro-server`, `@nuxt/vite-builder`, `@nuxt/schema`, `@nuxt/devtools`), Nitro betrifft `nitropack`.

### Takt

| Quelle | Intervall |
|---|---|
| Repo-Advisories auf GitHub | 5 Minuten |
| OSV-Änderungsliste | 5 bis 15 Minuten |
| Changelogs, Kirby, Drupal, Packagist, TYPO3 | stündlich |

Bei sehr vielen Repos gibt es Stufen: wichtige alle 5 Minuten, der lange Rest stündlich.

### Adapter im Einzelnen

**GitHub-Advisories:** `GET /repos/{owner}/{repo}/security-advisories`. Bedingte Requests, 304 zählt nicht gegen das Limit von 5.000 pro Stunde. Token ohne Berechtigungen.

**Changelog:** liest `CHANGELOG.md` aus dem Repo, nicht die Releases-API.
- Pro Quelle konfiguriert: Repo, Branch, Pfad. Craft pflegt pro Major einen eigenen Branch.
- Pro Quelle ein eigenes, getestetes Muster für die Formulierung dieses Vendors. Kein Release Signal ohne ausdrückliche Kennzeichnung durch den Vendor. Keine allgemeine Stichwortliste.
- Nur Abschnitte mit Version und Datum zählen. "Unreleased" wird ignoriert.
- Überschriften-Formate: Craft-Stil (`## 5.11.2 - 2026-09-17 [CRITICAL]`) und Keep-a-Changelog (`## [1.2.3] - Datum`).
- Eine Notice pro Paket und Release, nicht pro Zeile, weil Zeilen nachträglich editiert werden.
- Die Stufe steht im Text ("low-severity", "high-severity"). Bei mehreren Fixes gilt die höchste. `[CRITICAL]` in der Überschrift setzt `critical`.
- GHSA-IDs in den Zeilen (kommen teils vor, teils nicht) wandern in `related`.
- Die Releases-API ist nur Fallback für Repos ohne Changelog.

**Craft-Feeds:** `https://feeds.craftcms.com/critical.atom` listet Releases mit `[CRITICAL]`-Markierung für Craft und alle Plugins, auch solche ohne öffentliches Repo. Ergibt Release-Signale mit `critical`.
- Enthält nur die letzten 20 Einträge, also stündlich oder öfter abrufen, damit nichts durchrutscht.
- Der Titel trägt den Anzeigenamen ("SEOmatic 5.1.23"), nicht den Composer-Namen. Der Link zeigt auf `plugins.craftcms.com/<handle>`. Die Zuordnung Handle → Composer-Paket kommt aus Packagist: `packages/list.json?type=craft-plugin` nennt alle Plugin-Pakete, `extra.handle` in den Paket-Metadaten das Handle. Die Zuordnung liegt im Cursor der Source, nachgeschlagen werden nur neue Pakete (erster Lauf rund 9 Sekunden, danach unter einer Sekunde).
- Forks tragen das Handle des Originals. Es zählt deshalb nur ein Paket, das die gemeldete Version tatsächlich veröffentlicht hat. Bleibt kein oder mehr als ein Paket übrig, entsteht keine Notice, sondern der Fehler `no_affected_package`.
- Der `sourceId` ist `paket@version` wie beim Changelog, damit beide Quellen für Craft selbst eine einzige Notice ergeben.
- Kein ETag in der Antwort (geprüft am 2026-11-25).
- Der Inhalt ist Changelog-Text des Vendors und wird nicht übernommen.
- `releases.atom`, `new.atom` und `cms.atom` existieren ebenfalls. `releases.atom` könnte Changelog-Signale für alle Plugins mit einem einzigen Abruf liefern. In Inkrement 1 prüfen.

**OSV-Dump:** liest die Änderungsliste `https://osv-vulnerabilities.storage.googleapis.com/{Packagist,npm}/modified_id.csv` (Zeilen `<Zeitpunkt>,<ID>`, neueste zuerst, mit ETag) und holt jeden seit dem letzten Stand geänderten Eintrag einzeln als `<ID>.json`. Der Erstabzug läuft über denselben Weg und dauert einige Minuten (gemessen: 6.638 Packagist-Einträge in 95 Sekunden). `all.zip` wird nicht benutzt, das spart eine Zip-Abhängigkeit. Übernommen werden vorerst nur `GHSA-`-Einträge (CC-BY 4.0). `MAL-` bleibt draußen, `DRUPAL-` kommt mit Inkrement 6, sobald die Lizenz gelesen ist. Beschreibungstexte werden nicht übernommen.

**Kirby:** `security.json`, enthält Vorfälle mit betroffenen und behobenen Constraints.

**Drupal:** Severity steht nur im Titel und hat eine eigene Skala.

## 5. Pipeline

`SourceAdvisory` → Ranges parsen → Severity abbilden → ID bestimmen → mit vorhandenen Notices zusammenführen → Hash vergleichen → bei Änderung speichern, `seq` hochzählen, an den Stream ausgeben, Bestandsdateien und RSS neu schreiben.

Dieser Code existiert genau einmal für alle Quellen.

### 5.1 Ranges

Gemessen: 1068 Einträge aus 10 Repos, rund 70 Schreibweisen.

- Ein Tokenizer plus Intervall-Regeln, keine Regex-Sammlung pro Vendor.
- `||` trennt Intervalle.
- Das Komma ist mehrdeutig. Ein neues Intervall beginnt, wenn auf eine Obergrenze eine Untergrenze oder eine weitere Obergrenze folgt. Beispiele: `>=8.0.0, <8.75.0, >=7.0.0, <7.30.6, <6.20.42` (Laravel), `<14.2.32, <15.4.7` (Next).
- Bei nackten Obergrenzen pro Zweig wird die Untergrenze aus dem Zweig der Obergrenze abgeleitet und als `rangeConfidence: 'derived'` markiert. Unterscheiden sich zwei Grenzen erst im Minor (`<5.3.6, <5.4.6`), beginnt der Zweig beim Minor. Abgeleitet wird nur, wenn die Angabe ausschließlich aus nackten Obergrenzen besteht. Steht daneben ein vollständiges Intervall oder eine einzelne Version, bleibt die Obergrenze wörtlich bei 0 beginnend, weil eine Ableitung dort betroffene Versionen verstecken könnte.
- Kirby-Bindestrich: `5.0.0-5.5.3` ist eine inklusive Range, `15.0.0-canary.0` eine einzelne Version. Die rechte Seite ist nur dann eine Grenze, wenn sie selbst eine vollständige Version ist.
- `patched` kommt als `5.74.5, 6.35.1`, `>=v13.40.0`, `> 4.4.5` und ähnlich.
- Unparsbar (beobachtet): `16.3.?`, `10.x`, `10.0.0 <= 12.0.10`, leere und fehlende Patched-Felder.

Regeln für unparsbare Einträge:

1. Die Notice wird trotzdem veröffentlicht, ohne Ranges, mit Rohtext.
2. Sie landet in der `issues`-Tabelle und in Sentry.
3. Der Matcher liefert dafür ein Finding mit `status: 'unknown'`, sobald das Paket installiert ist.

Bote verändert Angaben eines Vendors nie. Es gibt keine Handkorrekturen. Eine unlesbare Range bleibt `unknown`, bis der Vendor sie selbst korrigiert oder OSV eine lesbare liefert.

Der Rohtext von `affected` und `patched` bleibt immer an der Notice erhalten, auch bei geparsten Ranges.

### 5.2 Versionsvergleich

- **Composer:** eigene Portierung der Composer-Normalisierung, kein PHP zur Laufzeit. `v` abschneiden, auf 4 Segmente auffüllen, Stabilitätsordnung `dev < alpha < beta < RC < stable < patch` (`-p5`, `pl`).
- **npm:** das `semver`-Paket.
- `dev-main` und `5.x-dev` aus dem Lockfile sind nicht vergleichbar. Sie landen in `skipped`, nie stillschweigend als "nicht betroffen".
- Die Wahrheitstabelle wird einmalig mit echtem PHP (`composer/semver`, in ddev) erzeugt und als JSON eingecheckt.

### 5.3 Identität

- `id` ist der kanonische Schlüssel: GHSA-ID, sonst CVE, sonst die ID der Quelle (etwa `DRUPAL-…`), sonst `BOTE-REL-<8 Hex von sha256(paket@version)>` für Release-Signale.
- `ids` enthält alle bekannten IDs.
- IDs sind deterministisch, es gibt keinen Zähler.
- Zwei Quellen mit einer gemeinsamen ID ergeben eine Notice. Bei Abweichung gelten die Angaben des Vendors. OSV gilt nur, wo es keine Vendor-Quelle gibt oder deren Range unbrauchbar ist. Unbrauchbar heißt: unlesbar, oder eine der eigenen Fix-Versionen liegt in der Range (`patched_in_range`, etwa `<= 5.11.0` mit Fix `5.11.0`). Jeder solche Wechsel und jede Abweichung zwischen beiden landet in `issues`.
- Über den Rückzug entscheidet der Vendor. OSV entscheidet nur, wo kein Vendor berichtet.
- `withdrawn` nur, wenn die Quelle zurückzieht oder ein Release-Abschnitt seine Sicherheitszeilen verliert.
- Release-Signale werden nie durch Advisories ersetzt. Ein Release kann mehrere Fixes enthalten, von denen nur einer später ein Advisory bekommt. Erscheint ein Advisory mit derselben Fix-Version, kommt seine ID in `related` des Signals.

Für einen späteren OSV-Export (siehe 11) bekäme jede Notice die ID `BOTE-<id>`. Vorbilder für eingebettete Fremd-IDs: `CURL-CVE-…`, `UBUNTU-CVE-…`. Nicht live geprüft.

### 5.4 Severity

Fünf Werte: `critical`, `high`, `moderate`, `low`, `unknown`. Der Originalwert bleibt in `sourceSeverity`.

| Quelle | Abbildung |
|---|---|
| GitHub | direkt |
| Drupal | Highly critical → critical, Critical → high, Moderately critical → moderate, Less und Not critical → low |
| Craft-Changelog | Stufe aus dem Text, `[CRITICAL]` → critical |
| Kein Wert (etwa Packagist `null`) | `unknown`, nie raten |

### 5.5 Titel

- Titel werden auf Englisch selbst erzeugt: Schwachstellentyp aus der CWE, Paket, Stufe, Fix-Version. Muster: `SQL Injection in craftcms/cms (high), fixed in 5.11.5`.
- Ausnahme: Notices aus der GitHub Advisory Database (über OSV) dürfen den Originaltitel tragen, weil er unter CC-BY 4.0 steht. `titleSource` ist dann `'source'`.
- Die Vorlage liegt an einer Stelle.
- Lange Beschreibungstexte werden nie übernommen, kein LLM.

## 6. Datenmodell

```ts
type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'unknown'

type Notice = {
  id: string
  ids: string[]
  related: string[]
  kind: 'advisory' | 'release_signal'
  affected: AffectedPackage[]
  severity: Severity
  sourceSeverity: string | null
  title: string
  titleSource: 'generated' | 'source'
  url: string
  sources: string[]           // etwa ["github-advisories:craftcms/cms", "osv"]
  license: string             // Lizenz der Herkunft, etwa "CC-BY-4.0"
  publishedAt: string
  modifiedAt: string
  withdrawn: boolean
  seq: number
}

type AffectedPackage = {
  ecosystem: 'Packagist' | 'npm'
  name: string
  ranges: { introduced: string; fixed?: string; lastAffected?: string }[]
  rangeConfidence: 'parsed' | 'derived' | 'unparsed'
  affectedRaw: string | null
  patchedRaw: string | null
  affectedText: string        // lesbar: ">= 5.0.0, < 5.7.0"
  patched: string[]
}

type InstalledPackage = { ecosystem: 'Packagist' | 'npm'; name: string; version: string; dev: boolean }

type Finding = {
  id: string
  ids: string[]
  kind: 'advisory' | 'release_signal'
  ecosystem: 'Packagist' | 'npm'
  package: string
  installedVersion: string
  dev: boolean
  status: 'affected' | 'ignored' | 'unknown'
  statusReason?: string
  severity: Severity
  sourceSeverity: string | null
  fixedVersion: string | null   // kleinste Fix-Version über der installierten, gleicher Zweig bevorzugt
  patched: string[]
  title: string
  url: string
  publishedAt: string
}
```

Eine Notice beschreibt genau eine Lücke oder ein Sicherheitsrelease und hat ein oder mehrere Affected Packages. `id` ist eindeutig. `seq`, Stream-Ereignisse und Rückzug gelten pro Notice. Ein Finding verbindet eine Notice mit einem Installed Package.

Dev-Abhängigkeiten zählen beim Abgleich mit. Installed Package und Finding tragen `dev`, damit Consumer filtern oder anders gewichten können.

## 7. Server

### Tabellen

| Tabelle | Inhalt |
|---|---|
| `notices` | `id`, Notice als JSON, Hash, `seq` |
| `contributions` | pro Quelle und Quell-ID das zuletzt gelesene `SourceAdvisory`, dazu der Zeitpunkt der ersten Sichtung |
| `source_state` | pro Quelle: Cursor, Anzahl, letzter Versuch, letzter Erfolg, letzter Fehler |
| `http_cache` | ETag pro URL |
| `issues` | Quelle, ID, Code, Rohtext für unparsbare und auffällige Notices |
| `meta` | Generationskennung, letzte `seq` |

Nach jedem Lauf, der etwas abgeholt hat, werden alle Notices aus `contributions` neu gebaut (gemessen: 0,4 Sekunden für 15.000 Einträge) und per Hash mit `notices` verglichen. Nur echte Änderungen bekommen eine neue `seq`. Eine Notice, die nicht mehr entsteht, bleibt als `withdrawn` stehen. Eine eigene Tabelle `notice_packages` gibt es nicht, die Bestandsdateien werden direkt aus `notices` gefiltert.

`seq` ist eine fortlaufende Nummer pro Änderung. Erstabgleich, Nachholen und Live-Betrieb sind derselbe Mechanismus: alles nach Nummer X, danach der Stream.

Die Datenbank ist komplett aus den Quellen neu aufbaubar. Nach einem Neuaufbau beginnt `seq` neu und die Generationskennung ändert sich. Clients laden dann einmal alles.

### Routen (alle nur lesend)

| Route | Inhalt |
|---|---|
| `GET /v1/notices/packagist.json`, `GET /v1/notices/npm.json` | Bestand pro Ökosystem, mit ETag. Eine Notice mit Paketen aus beiden Ökosystemen steht in beiden Dateien. |
| `GET /v1/notices?since=<seq>` | Änderungen seit einer Nummer, mit Generationskennung |
| `GET /v1/stream` | neue und geänderte Notices als SSE, `seq` als Ereignis-ID, Heartbeat alle 30 Sekunden mit Zeitpunkt des letzten erfolgreichen Laufs |
| `GET /v1/feed.xml` | RSS für Menschen |
| `GET /health` | Stand pro Quelle |

- Die Bestandsdateien werden bei jeder Änderung neu auf Platte geschrieben und von Caddy direkt ausgeliefert.
- Stream-Ereignisse tragen die ganze Notice. Der Stream beginnt mit einem `hello`-Ereignis (Generationskennung, aktuelle `seq`), danach folgen `notice` und `heartbeat`. Ohne `Last-Event-ID` oder `?since=` beginnt er beim aktuellen Stand.
- `/health` antwortet mit 503, solange eine aktive Quelle länger als das Dreifache ihres Intervalls keinen Erfolg hatte.
- Der Server liefert die Bestandsdateien auch selbst aus (mit ETag), damit er ohne Caddy lauffähig ist.
- Alle Routen außer `/health` liegen unter `/v1`.
- Es gibt keine Route, die Eingaben annimmt. Kein `POST`.

### RSS

`/v1/feed.xml` ist die Schnittstelle für Menschen und für Benachrichtigungen. Bote selbst postet nirgendwohin. Ein Discord-Kanal wird über einen beliebigen RSS-Bot angebunden, der den Feed liest.

- Enthält die letzten 100 Einträge: neue Advisories und Release-Signale ab `high`.
- Pro Eintrag: erzeugter Titel, Paket, betroffene und behobene Versionen, Stufe, Link.
- Korrekturen an einem bestehenden Eintrag erscheinen nicht als neuer Eintrag. Wer Änderungen braucht, nutzt den Stream.
- Wird wie die Bestandsdateien bei jeder Änderung neu geschrieben und von Caddy ausgeliefert.

## 8. Fehlerbehandlung

Grundsatz: kein `catch` ohne Meldung, keine Default-Werte für fehlende Pflichtfelder.

| Fehlerart | Verhalten |
|---|---|
| Quelle fällt aus oder Payload hat sich geändert | Andere Quellen laufen weiter, alte Notices der Quelle bleiben, Exception an Sentry mit Quelle als Tag |
| Leere Antwort statt bisher N Einträge | Fehler, kein "alles zurückgezogen" |
| Unparsbare Range, fehlende Fix-Version | Notice erscheint markiert, Eintrag in `issues`, Sentry-Meldung gruppiert nach Quelle und Code, nur für neu aufgetretene Fälle. Nicht an Sentry gehen: Abweichungen Vendor gegen OSV, Pakete fremder Ökosysteme und fehlende Fix-Versionen in OSV (dort der Normalfall). `/health` zählt alle. |
| Collector läuft nicht | Sentry Cron-Monitor, jeder Lauf meldet sich an und ab |
| Server nicht erreichbar | Sentry Uptime-Monitor auf `/health` |
| Bestand veraltet | Clients erkennen es am Heartbeat und an `/health` |

Sentry-Konfiguration: keine Nutzerdaten, Cookies, Header oder Bodies (`dataCollection` im SDK 11, früher `sendDefaultPii: false`), keine Request-Integration für die öffentlichen Routen, nur Fehler aus Collector und Pipeline.

## 9. Client-Bibliothek

```ts
parseLockfile(filename: string, content: string): InstalledPackage[]   // setzt dev aus packages-dev beziehungsweise dem dev-Merkmal im Lockfile
parseComposerIgnores(composerJson: string): string[]
loadNotices(opts?: { baseUrl?: string; ecosystems?: ('Packagist' | 'npm')[]; cacheDir?: string }): Promise<Notice[]>
subscribe(opts: {
  baseUrl?: string
  since?: number
  onNotice(n: Notice): void
  onError(e: Error): void
}): { close(): void }
match(packages: InstalledPackage[], notices: Notice[], opts?: {
  ignoreIds?: string[]
  signals?: 'high' | 'all' | 'none'   // Standard 'high'
}): MatchResult
compareVersions(ecosystem: 'Packagist' | 'npm', a: string, b: string): number

type MatchResult = {
  findings: Finding[]
  skipped: { package: string; version: string; reason: string }[]
  suppressedSignals: number
}
```

- `match()` ist rein und synchron.
- Der öffentliche Server ist `https://bote.knecht.works`. `loadNotices`, `subscribe` und das CLI nutzen ihn als Standard, überschreibbar mit `baseUrl` oder der Umgebungsvariable `BOTE_URL`.
- `subscribe` nimmt zusätzlich `generation` (die zuletzt gesehene Kennung) und `onState` (liefert Kennung und `seq` bei jedem Verbindungsaufbau), damit ein Consumer seinen Sync-Stand speichern kann.
- `subscribe` verbindet sich nach Abbruch selbst neu und holt über `Last-Event-ID` nach. Erkennt es einen Neuaufbau des Servers (andere Generationskennung oder kleinere `seq`), meldet es das über `onError` und liefert alle Notices erneut.
- `parseComposerIgnores` liest `config.policy.advisories.ignore-id` (Composer 2.10) und als Fallback `config.audit.ignore`. Der Abgleich läuft gegen alle IDs einer Notice. Das genaue Format des neuen Schlüssels ist noch per Fixture zu prüfen.
- Lockfiles: zuerst `composer.lock` und `package-lock.json`. pnpm, yarn und bun erst bei Bedarf.

### Release-Signale im Abgleich

- `introduced` ist beim Signal aus dem Major-Anfang abgeleitet. Das erzeugt bei niedrigen Stufen viele Fehlalarme.
- Standard `signals: 'high'` schließt `critical`, `high` und `unknown` ein.
- Ausgefilterte Signale werden in `suppressedSignals` gezählt.
- Ein Signal wird ausgeblendet, wenn für dasselbe Paket ein Advisory mit einer ID aus `related` oder mit derselben Fix-Version matcht.

## 10. Consumer

### Knecht

Knecht spiegelt den Bestand nicht in Tabellen. Es speichert Findings und hält eine Cache-Datei.

| Tabelle | Inhalt |
|---|---|
| `project_packages` | Projekt, Ökosystem, Paket, Version |
| `findings` | Projekt, Advisory-ID, Status, zuerst gesehen, behoben am, Kopie der angezeigten Felder |
| Sync-Stand | letzte `seq`, Generationskennung |

| Auslöser | Verhalten |
|---|---|
| Lockfile ändert sich | Pakete neu einlesen, gegen den Cache abgleichen, Findings anlegen oder schließen |
| Stream-Ereignis | Nutzt ein Projekt das Paket, abgleichen und Finding anlegen oder aktualisieren, sonst nur Cache aktualisieren |
| Verbindung war weg | `since=<seq>` holt die verpassten Änderungen |
| Neue Generationskennung | Bestand neu laden, alle Projekte neu prüfen |

Knecht zeigt Release-Signale als eigene Kategorie ("Sicherheitsrelease verfügbar"), nicht als bestätigte Lücke.

### CLI und CI

`npx @knecht-works/bote check` liest die Lockfiles, lädt die Bestandsdateien einmal pro Lauf, gleicht lokal ab und endet mit Fehlercode ab einer einstellbaren Stufe (`--fail-on high`). Ausgabe als Text und JSON.

Eine Pipeline läuft nur bei einem Push. Für laufende Überwachung dienen ein geplanter CI-Lauf, RSS (auch für Discord über einen RSS-Bot) oder Knecht. Diese Abgrenzung ist gewollt: Das CLI prüft zum Zeitpunkt des Builds, Knecht überwacht dauerhaft.

## 11. Recht und Datenschutz

Ziel: Betrieb ohne Verträge mit Nutzern. Dies ist eine technische Festlegung, keine Rechtsberatung.

### Datenschutz

- Der Server erfährt nichts über die Projekte der Nutzer. Keine Route nimmt Paketnamen oder Versionen entgegen.
- Keine Konten, keine API-Keys, keine Cookies, keine Statistik.
- IP-Adressen fallen wie bei jedem Server an. Sie werden nicht protokolliert (Caddy-Zugriffsprotokoll aus). Das Verbindungslimit pro IP lebt nur im Arbeitsspeicher.
- Kein CDN und kein Dienst, der die IP ebenfalls sähe.
- Datenschutzhinweis und Impressum auf der Website.
- Vertrag zur Auftragsverarbeitung mit dem Hoster im Kundenkonto abschließen.

### Fremde Daten

- Nur Fakten: Paket, Versionen, Severity, IDs, Link.
- Titel selbst erzeugt, Ausnahme siehe 5.5.
- `license` und `sources` an jeder Notice, dazu eine Seite mit allen Quellen und ihren Lizenzen.
- Nur dokumentierte, öffentliche Schnittstellen.
- Vor jeder neuen Quelle wird ihre Lizenz gelesen.
- Kontaktadresse für Vendors, die einen Eintrag korrigiert oder entfernt haben wollen.

### Lizenzen und Haftung

- Code: MIT.
- Daten: Lizenz pro Notice nach Herkunft. Eigene Vendor-Notices sind frei, übernommene tragen die Lizenz ihrer Quelle.
- Hinweis "ohne Gewähr, kein Ersatz für eigene Prüfung". Bote bleibt kostenlos und ohne Zusagen zur Verfügbarkeit.

### Nicht bauen

- Abfrage-Route mit Paketnamen.
- Webhooks an fremde URLs mit Registrierung.

## 12. Betrieb

- Eigener Bare-Metal-Server mit Proxmox bei Hetzner in der EU.
- Eigene VM oder eigener LXC-Container nur für Bote, in einem eigenen Netzsegment.
- Darin ein Docker-Container mit Volume für die SQLite, davor Caddy für TLS.
- Nur Port 443 nach außen.
- Bedarf: 1 vCPU, 1 GB RAM, 5 GB Platte.
- Secrets: GitHub-Token ohne Berechtigungen, Sentry-DSN.
- Backup nur für Konfiguration und Secrets.

### Speicherbedarf (OSV-Dumps gemessen am 2026-11-25)

| Quelle | Records | Rohgröße mit Beschreibungen |
|---|---|---|
| OSV Packagist | 7.488 | 27 MB |
| OSV npm ohne Malware | 8.188 | 26 MB |
| OSV npm Malware | 224.896 | 368 MB |

Ohne Beschreibungen geschätzt 20 bis 35 MB für den Bestand, der Server insgesamt unter 100 MB.

### Skalierung, erst bei Bedarf

1. Repo-Liste automatisch aus den Registries erzeugen (meistgeladene Pakete), mit Stufen beim Takt.
2. Bestandsdateien über ein EU-CDN. Der Datenschutzhinweis braucht dann einen Satz mehr.
3. Zweiter Server als Reserve.

Die eigentliche Grenze ist Handarbeit: Changelog-Formate und unparsbare Ranges. Changelog-Signale bleiben deshalb auf die Knecht-Stacks beschränkt.

## 13. Inkremente

| # | Inhalt | Erfolgskriterium |
|---|---|---|
| 0 | Adapter-Interface, GitHub-Advisories-Adapter, Range-Parser, Composer-Vergleich, Datenqualitätsbericht. Läuft lokal ohne Server. | Bericht über alle Repos aus Abschnitt 2. Mindestens 97 % der Ranges geparst, der Rest namentlich gelistet, kein stiller Verlust. Keine Patched-Version liegt in ihrer eigenen Range. Vergleich zu 100 % gleich mit der PHP-Wahrheitstabelle. Alle Versionen aus den Fixture-Lockfiles normalisieren oder sind als Dev-Branch klassifiziert. |
| 1 | Adapter für `CHANGELOG.md`, Kirby und OSV-Dumps, Zusammenführen, Lizenzfeld | Alle laufen ohne Sonderlogik durch dieselbe Pipeline. Jede Notice hat Quelle und Lizenz. Keine ID doppelt. |
| 2 | Server: SQLite, Zeitpläne, lesende Routen, Sentry | Zweiter Lauf ohne Änderung erhöht `seq` nicht. Ein kaputtes Fixture pro Fehlerart erzeugt genau einen gruppierten Sentry-Eintrag. Ein ausgelassener Lauf löst den Cron-Monitor aus. Kein Protokoll enthält eine IP. |
| 3 | Stream, `subscribe()`, RSS | Testadvisory erreicht einen verbundenen Client in unter 5 Sekunden. Ein getrennter Client holt es über `since` nach. Testadvisory erscheint in `/v1/feed.xml`, der Feed ist gültiges RSS. |
| 4 | Lockfile-Parser, Matcher | Auf den Fixture-Projekten ist das Ergebnis eine Obermenge von `composer audit` und `npm audit`. Ein Lockfile mit `nitropack` und `@nuxt/vite-builder` in betroffenen Versionen liefert Findings. |
| 5 | Knecht-Integration (in knecht-cloud), CLI | Projektübersicht zeigt Findings und eine Warnung bei veraltetem Bestand. `npx @knecht-works/bote check` läuft gegen ein Fixture-Projekt. |
| 6 | Drupal, TYPO3, Craft-Plugin-Discovery über die `repository`-Angabe im Plugin Store | Je Quelle Lizenz gelesen, Fixture-Tests, Notices im Bestand. |

Später und optional: nächtlicher Export im OSV-Format in ein Git-Repo, als Grundlage für eine Bewerbung als OSV.dev-Datenquelle.

### Stand der Umsetzung (2026-11-25)

Gebaut und getestet: Inkremente 0 bis 4 sowie das CLI aus 5. Gemessen im Live-Lauf: 16.128 Notices aus 25 Quellen ohne die vier `github-discovered`-Quellen, 99,93 % der Ranges lesbar (11 unlesbar), 1064 Vendor-Einträge zu 98,2 % lesbar.

Offen:

- Knecht-Integration (in knecht-cloud).
- Der Critical-Feed läuft (am 2026-11-25 alle 20 Einträge einem Paket zugeordnet). `[CRITICAL]` heißt bei Craft allerdings "kritische Lücke oder anderer gefährlicher Fehler", ein Signal daraus ist also nicht immer ein Sicherheitsrelease.
- Drupal läuft über `packages.drupal.org/8/security-advisories` (860 Advisories, 10 Ranges unlesbar). Die Stufe kommt aus dem Titel, die Fix-Version aus der Obergrenze des Bereichs.
- Die Packagist-Advisories-API läuft mit den Zeilen aus FriendsOfPHP (Symfony, Twig, Contao, TYPO3 samt Extensions). Für TYPO3 gibt es damit keine eigene Quelle.
- Plugin-Repos werden nicht mehr von Hand gepflegt: `github-discovered:*` leitet sie aus Packagist (`craft-plugin`, `statamic-addon`, `kirby-plugin`) und der Nuxt-Modulliste ab und fragt je Lauf bis zu 1000 Repos ab. Läuft nur mit `GITHUB_TOKEN`, weil nur dann eine unveränderte Antwort nichts kostet (gemessen). Ein Advisory zählt nur für Pakete, die in dem Repo liegen.
- Statamic: Release-Signale aus dem `security`-Kennzeichen der Marketplace-API für `statamic/cms`.
- Offen aus der Quellenrecherche (`reports/`): Malware-Einträge aus OSV (rund 225.000 für npm, braucht eine eigene Datei statt `npm.json`), WordPress über Wordfence (braucht einen Key und einen Vermerk je Eintrag), Magento (Adobe veröffentlicht nur HTML).
- `CHANGELOG.md` von Statamic: trägt keine einheitliche Sicherheitskennzeichnung (geprüft am 2026-11-25), deshalb gibt es dafür kein Muster und kein Release Signal.
- Releases-API als Fallback und die Seite mit allen Quellen und Lizenzen.
- Vergleich mit `composer audit` und `npm audit` als automatischer Test (bisher nur der Bericht `npm run report -- <Projektordner>`).
- Betrieb: VM, DNS-Eintrag für `bote.knecht.works`, Sentry-Projekt mit Cron- und Uptime-Monitor, GitHub-Token.
- npm-Veröffentlichung der Bibliothek.

## 14. Tests und Fixtures

- Echte Advisory-Payloads als Fixtures, reduziert auf die genutzten Felder, ohne Beschreibungstexte.
- Golden-Tabelle für Ranges: Rohtext → erwartete Intervalle oder ausdrücklich "unparsbar". Sie deckt jede beobachtete Schreibweise ab.
- Wahrheitstabelle für den Composer-Vergleich aus echtem PHP.
- Matcher-Tests gegen Kopien der Lockfiles aus `../test-craftcms`, `../test-craftcms6`, `../test-laravel`, `../test-kirby`, `../test-drupal10`, `../test-drupal11`, `../test-typo3`.

Die in der Planung heruntergeladenen Payloads lagen in einem temporären Verzeichnis und sind nicht Teil des Repos. Inkrement 0 lädt sie neu:

```
gh api "repos/<owner>/<repo>/security-advisories?per_page=100"
```

## 15. Verworfene Alternativen

| Alternative | Warum verworfen |
|---|---|
| Statischer Feed auf GitHub Pages mit Abfrage im Takt | Kein Push. Ziel ist sofortige Zustellung. |
| Collector in GitHub Actions | Läufe starten 5 bis 30 Minuten verspätet und fallen aus. Der Server läuft für den Push ohnehin. |
| Git-Repo als Datenspeicher | Bringt neben dem Server nichts mehr und braucht einen Deploy-Key. Als Export später möglich. |
| Webhooks an Consumer | Knecht-Instanzen sind oft nicht von außen erreichbar. Braucht Registrierung und gespeicherte Nutzerdaten. |
| Collectors in jeder Knecht-Instanz | Jede Instanz würde die Vendors abfragen. Zwei Betriebsarten. |
| OSV-Abfrage durch den Client | Schickt die Paketliste an Google. Bote soll vollständig sein. |
| Abfrage-Route mit Paketnamen | Der Server würde etwas über Nutzerprojekte erfahren. |
| Abgleich auf dem Server | Wie oben, zusätzlich mit Versionen. |
| RSS als einzige Schnittstelle | Keine Felder für Ranges und Fix-Versionen, Änderungen gehen verloren, ist Polling. |
| Vendor-Titel und Beschreibungen übernehmen | Lizenz unklar. |
| LLM für Changelogs oder Titel | Kosten, erfundene Treffer. Die gewählten Vendors benennen ihre Fixes ausdrücklich. |
| Bun, Hono | Kein messbarer Gewinn bei dieser Last. Die Bibliothek muss wegen Knecht auf Node laufen. |
| Cloudflare als Proxy | Zusätzlicher Anbieter außerhalb der EU, der IPs sieht. |
| Discord-Webhook im Server (für Advisories oder Fehler) | Für Advisories reicht ein RSS-Bot auf `/v1/feed.xml`. Für Fehler gruppiert Sentry und überwacht zusätzlich Zeitpläne und Erreichbarkeit. |

## 16. Ungeprüfte Annahmen

Diese Punkte wurden in der Planung angenommen und müssen beim Bau geprüft werden:

1. Dass 304-Antworten der GitHub-API nicht gegen das Limit zählen, auch bei mehreren tausend Anfragen pro Stunde.
2. Das Format von `config.policy.advisories.ignore-id` in Composer 2.10.
3. Dass `CHANGELOG.md` bei Craft-Plugins und Statamic dieselben Sicherheitszeilen wie bei `craftcms/cms` trägt. Belegt ist nur ein Release (5.12.3) über die Releases-API.
4. Die Lizenzen der Drupal- und TYPO3-Daten sowie der einzelnen OSV-Quellen.
5. Der Aktualisierungstakt der OSV-Änderungsliste. Das Format ist geprüft (siehe Abschnitt 4).
6. Die Größenschätzung von 20 bis 35 MB für den Bestand ohne Beschreibungen.
7. Die Zulässigkeit eingebetteter Fremd-IDs bei einer späteren OSV.dev-Bewerbung.
8. Ob `feeds.craftcms.com` eine offiziell dokumentierte Schnittstelle ist, und ob `[CRITICAL]` dort immer ein Sicherheitsrelease bedeutet.
9. Ob der Haftungshinweis genügt, sobald Knecht-Kunden für die Sicherheitsprüfung bezahlen. Das ist eine Frage zu den Knecht-Bedingungen.
