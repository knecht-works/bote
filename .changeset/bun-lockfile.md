---
"@knecht-works/bote": minor
---

Bun projects with text `bun.lock` lockfiles are supported in `parseLockfile`, `planProject` and `bote check`, including workspaces, `npm:` aliases, scoped packages and `packageManager: "bun@..."` selection. Projects that only have a binary `bun.lockb` can report its presence via `files['bun.lockb'] = true` (listed in `PRESENCE_FILES`) without downloading binary content, and receive a problem entry pointing to `bun install --save-text-lockfile`.
