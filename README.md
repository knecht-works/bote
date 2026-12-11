# Bote

[![npm](https://img.shields.io/npm/v/@knecht-works/bote?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@knecht-works/bote)
[![CI](https://github.com/knecht-works/bote/actions/workflows/ci.yml/badge.svg)](https://github.com/knecht-works/bote/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Bote collects advisories straight from PHP and Node vendors, merges them into one data set and serves it read-only. Run `npx @knecht-works/bote check` to see if your project is affected. Matching always happens on your side and the server never knows which packages you use.

## Sources

- GitHub repository advisories of the frameworks and of every Craft, Statamic, Kirby and Nuxt plugin
- Drupal's advisories for core and modules
- FriendsOfPHP, with the GitHub repository advisories it links to
- Craft's changelog and critical release feed
- Statamic's security releases
- Kirby's security feed
- OSV, for the reviewed GitHub advisories of all Packagist and npm packages

Missing a source? [Request it](https://github.com/knecht-works/bote/issues/new?template=new-source.yml).

## Check a project

```sh
npx @knecht-works/bote check
```

Reads `composer.lock`, `bun.lock`, `pnpm-lock.yaml`, `yarn.lock` and `package-lock.json` in the current directory, downloads the notices once, matches locally and exits with `1` when a finding reaches the chosen severity. If only a binary `bun.lockb` is present, it exits with `2` and asks to migrate with `bun install --save-text-lockfile`.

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

const packages = [
  ...parseLockfile('composer.lock', composerLock),
  ...parseLockfile('package-lock.json', packageLock),
]
const notices = await loadNotices()
const { findings, skipped } = match(packages, notices)

subscribe({
  since: lastSeenSeq,
  onNotice: (notice) => {
    const { findings } = match(packages, [notice])
    if (findings.length > 0) report(findings)
  },
  onError: error => console.error(error),
})
```

The stream sends every notice to every client. To follow one project, match each notice against its packages as above: only notices that hit an installed version produce findings, and the server still never learns which packages you use.

A notice is either an advisory (a confirmed vulnerability with an id) or a release signal (a vendor marked a release as a security release, affected versions are derived). A finding has the status `affected`, `ignored` or `unknown`. `unknown` means the vendor's version range could not be read, so the package is reported instead of silently passed. Installed versions that cannot be compared, such as `dev-main`, are listed in `skipped`.

### Plan updates

```ts
import { loadNotices, parseLockfile, parseManifest, planUpdates } from '@knecht-works/bote'

const packages = parseLockfile('composer.lock', lockfileContent)
const { requires, platform } = parseManifest('composer.json', manifestContent)
const plan = await planUpdates('Packagist', packages, await loadNotices(), { roots: requires, platform, dev: false })
```

`planUpdates` answers which version to install and what it closes. It reads the requirements in the lockfile and the releases on Packagist or npm, so a fix that another package holds back shows up under the package to update instead of on its own:

- `updates`: packages of your manifest to update, each with `unlocks`, the fixes it makes possible, and `constraintAllows`, false when the manifest constraint has to change first
- `transitive`: fixes a plain `composer update` or `npm update` brings
- `blocked`: fixes that no release of a requiring package allows yet, or none that runs on the platform, with `blockedBy`: the package and version whose constraint `on` a dependency or `php` excludes the fix
- `unresolved`: fixes that depend on a package the registry does not know, such as one from a private repository or a branch
- `unfixed`: packages without a fixed release

Lockfiles of npm (`package-lock.json`), pnpm (`pnpm-lock.yaml`, lockfile 5 to 9), yarn (`yarn.lock`, classic and 2+) and Bun (`bun.lock`, text lockfile) are read, as is `composer.lock`. yarn keeps every locked package that still fits, even on an update, so in a yarn project `transitive` lists fixes that resolving the package and the packages that require it again brings (remove their entries from `yarn.lock` and run `yarn install`). yarn.lock does not tell dev packages apart. In Bun 1.4+, `bun update` updates both direct and transitive dependencies within their ranges; older Bun versions only updated direct dependencies. Binary `bun.lockb` files are not parsed; migrate them to `bun.lock` with `bun install --save-text-lockfile`.

`platform` is the PHP version and extensions to resolve against, like Composer's `config.platform`; `parseManifest` reads it from there. With `dev: false` only production fixes are planned, while dev packages still constrain them. When the release that closes everything is out of reach, the plan falls back to one that closes part of it and lists the rest under `open`.

### Plan a project

```ts
import { affects, planProject, watchNotices } from '@knecht-works/bote'

const feed = watchNotices({ onNotice: notice => affects(plan, notice) && planAgain() })
const plan = await planProject({ 'composer.json': composerJson, 'composer.lock': composerLock }, { notices: await feed.notices() })
```

A large lockfile computes for seconds. A server plans with `createPlanner().plan(files, { notices })` instead, which runs `planProject` on a worker thread and keeps the loaded releases for an hour.

`watchNotices` loads the notices once and keeps the list current over the stream; `since` replays what came after a sequence number through `onNotice`, so a service can catch up after a restart.

`planProject` takes the files of the project root (`PROJECT_FILES` lists the text files to read, missing ones can be left out; `PRESENCE_FILES` lists binary files like `bun.lockb` where a boolean suffices) and does the rest: it picks one lockfile per ecosystem the way the package managers do, preferring the one `packageManager` in package.json names, reads the manifest and the ids `composer.json` ignores, and plans each with `planUpdates`. If only `bun.lockb` exists for the npm ecosystem, `problems` reports it with the `bun install --save-text-lockfile` hint. Composer dev packages are left out, since they never reach production, while a Node build bundles its devDependencies. The result has:

- `issues`: every open issue once, worst first
- `actions`: what to do, sorted by kind (`update`, `refresh`, `blocked`, `unresolved`, `unfixed`) and severity, each with the issue ids it `closes` and leaves `open`
- `closable`: the issue ids the `update` and `refresh` actions close everywhere they occur
- `lockfiles`: what was planned, with the `command` of a plain update
- `problems`: files that were there but could not be read
- `installed` and `ignoreIds`: what `affects` matches a later notice against
- `seq`: the highest sequence number of the notices planned against, to pass to `subscribe` as `since`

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

## License

Code: MIT. Data: per notice, see its `license` field.
