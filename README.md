# Bote

Security notices for PHP and Node web stacks. Bote collects advisories straight from vendors (GitHub repository advisories of the frameworks and of every Craft, Statamic, Kirby and Nuxt plugin, Drupal's advisories for core and modules, FriendsOfPHP, changelogs, Craft's critical release feed, Kirby's security feed) and from OSV, merges them into one data set, and serves it read-only. Matching against your lockfiles always happens on your side: the server never learns which packages you use.

Status: public beta. The format may change until 1.0. Provided without warranty, it is no substitute for your own review.

## Check a project

```sh
npx @knecht-works/bote check
```

Reads `composer.lock` and `package-lock.json` in the current directory, downloads the notices once, matches locally and exits with `1` when a finding reaches the chosen severity.

| Option | Meaning |
|---|---|
| `--url <url>` | Bote server, defaults to `$BOTE_URL` or `https://bote.knecht.works` |
| `--fail-on <level>` | `critical`, `high` (default), `moderate`, `low` |
| `--signals <mode>` | Release signals to show: `high` (default), `all`, `none` |
| `--cache-dir <dir>` | Keep downloaded notices between runs |
| `--json` | Print the result as JSON |

Ids listed in `config.policy.advisories.ignore-id` or `config.audit.ignore` of your `composer.json` are reported as ignored and never fail the run.

## Use the library

```ts
import { loadNotices, match, parseLockfile, subscribe } from '@knecht-works/bote'

const packages = parseLockfile('composer.lock', lockfileContent)
const notices = await loadNotices()
const { findings, skipped } = match(packages, notices)

subscribe({
  since: lastSeenSeq,
  onNotice: notice => recheckProjectsUsing(notice),
  onError: error => console.error(error),
})
```

A notice is either an advisory (a confirmed vulnerability with an id) or a release signal (a vendor marked a release as a security release, affected versions are derived). A finding has the status `affected`, `ignored` or `unknown`. `unknown` means the vendor's version range could not be read, so the package is reported instead of silently passed. Installed versions that cannot be compared, such as `dev-main`, are listed in `skipped`.

## HTTP interface

The public server is `https://bote.knecht.works`. All routes are read-only. There are no accounts, keys or cookies.

| Route | Content |
|---|---|
| `GET /v1/notices/packagist.json`, `/v1/notices/npm.json` | All active notices of one ecosystem, with ETag |
| `GET /v1/notices?since=<seq>` | Changes after a sequence number, including withdrawn notices |
| `GET /v1/stream` | Server-sent events: `hello`, `notice` (id is the sequence number), `heartbeat` every 30 seconds. Send `Last-Event-ID` to catch up |
| `GET /v1/feed.xml` | RSS with the latest 100 notices, for people and chat bots |
| `GET /health` | State of every source |

Every notice carries its `sources` and the `license` of the text it shows (`NOASSERTION` where a vendor states none). Titles come from the source; bote generates one only where the source has none (release signals, sources without a title).

## Run the server

```sh
npm install
npm run server          # http://localhost:3000, data in ./data
npm run report -- ../some-project   # data quality and findings for a local project
```

With Docker and Caddy: copy `deploy/.env.example` to `deploy/.env`, fill it in, then `docker compose -f deploy/compose.yaml up -d`.

| Variable | Meaning |
|---|---|
| `GITHUB_TOKEN` | Token without permissions. Raises the GitHub rate limit and turns on the advisories of all plugin repositories |
| `SENTRY_DSN` | Errors and data problems are reported here. Without it they only go to stderr |
| `BOTE_DISABLE_SOURCES` | Comma separated source ids to skip |
| `BOTE_DATA_DIR`, `BOTE_PUBLIC_URL`, `PORT` | Storage location, public address, port |

The database can be deleted at any time. It is rebuilt from the sources, and clients notice the rebuild and reload.

## Add a source

Write an adapter in `server/adapters/` with `fetch` and `parse`, then add one line to `server/sources.ts`. Adapters only map fields. Version ranges, ids, severities, merging and titles are handled once in `server/pipeline.ts`.

When an adapter starts mapping its source differently, bump `PARSE_VERSION` in `server/db.ts`. On the next start bote forgets its ETags and cursors and parses every source again; clients receive the changed notices as normal updates.

## License

Code: MIT. Data: per notice, see its `license` field.
