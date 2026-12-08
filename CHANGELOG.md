# @knecht-works/bote

## 0.3.0

### Minor Changes

- [#7](https://github.com/knecht-works/bote/pull/7) [`b9ca956`](https://github.com/knecht-works/bote/commit/b9ca956722d54dfb6369c867b96dee7e62284626) Thanks [@samuelreichor](https://github.com/samuelreichor)! - Bun projects with text `bun.lock` lockfiles are supported in `parseLockfile`, `planProject` and `bote check`, including workspaces, `npm:` aliases, scoped packages and `packageManager: "bun@..."` selection. Projects that only have a binary `bun.lockb` can report its presence via `files['bun.lockb'] = true` (listed in `PRESENCE_FILES`) without downloading binary content, and receive a problem entry pointing to `bun install --save-text-lockfile`.

## 0.2.1

### Patch Changes

- [`4a18d70`](https://github.com/knecht-works/bote/commit/4a18d70986236e880124836af7a01ffd1cd5f0c5) Thanks [@samuelreichor](https://github.com/samuelreichor)! - The planner prefers a release the manifest allows over one past it, so a Composer package is no longer moved to a new major that closes fewer issues only because the allowed release needs one more dependency raised

## 0.2.0

### Minor Changes

- [`5c6fde8`](https://github.com/knecht-works/bote/commit/5c6fde88348d0dd788652780b226d01d6ba77827) Thanks [@samuelreichor](https://github.com/samuelreichor)! - `planProject` plans a whole project from its files: it picks the lockfile per ecosystem the way the package managers do (the one `packageManager` in package.json names first), reads the manifest and the ignored ids, and returns the issues, the actions that close them sorted by kind and severity, the issues the updates close everywhere, and files it could not read. `affects` tells whether a notice published later concerns a planned project, without planning it again. `watchNotices` loads the notices once and keeps them current over the stream. `createPlanner` runs `planProject` on a worker thread, so planning never stalls a server

## 0.1.0

### Minor Changes

- [`02342b4`](https://github.com/knecht-works/bote/commit/02342b468ff0876cb879425ec04fd0ba361094a7) Thanks [@samuelreichor](https://github.com/samuelreichor)! - `planUpdates` tells which version to install and which issues it closes, including fixes that only a newer release of a requiring package allows. It follows how Composer and npm resolve: Composer `replace` and `conflict`, the PHP platform, and the copies npm nests per requirer. A fix that no release allows is listed under `blocked` with the package holding it back, one that depends on a package the registry does not know under `unresolved`, and a fix found blocked never leaves its updates behind on the plan

- [`548a5b0`](https://github.com/knecht-works/bote/commit/548a5b0da101c1f56895177489f7e40c0428c749) Thanks [@samuelreichor](https://github.com/samuelreichor)! - `yarn.lock` (classic and yarn 2+) and `pnpm-lock.yaml` are read next to `composer.lock` and `package-lock.json`, by the library and the CLI

- [`2412045`](https://github.com/knecht-works/bote/commit/24120455ed6ae9d4c1aaf5ed9c6a66c0f3a2d923) Thanks [@samuelreichor](https://github.com/samuelreichor)! - bote validates with `zod/mini`, so bundles that include it get smaller

## 0.0.5

### Patch Changes

- [`785910b`](https://github.com/knecht-works/bote/commit/785910b86fcd01455fdeadcea7843b2c86bb0fa7) Thanks [@samuelreichor](https://github.com/samuelreichor)! - Fix release script

## 0.0.4

### Patch Changes

- [`554a477`](https://github.com/knecht-works/bote/commit/554a477ec87cb1ad37bc692e96f63424f26d43c6) Thanks [@samuelreichor](https://github.com/samuelreichor)! - Adjust Readme

## 0.0.3

### Patch Changes

- [`e6758e1`](https://github.com/knecht-works/bote/commit/e6758e141b808b9b166b127b50bca8e22ac409c4) Thanks [@samuelreichor](https://github.com/samuelreichor)! - Init Changelog
