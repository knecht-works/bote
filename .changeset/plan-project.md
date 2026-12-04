---
"@knecht-works/bote": minor
---

`planProject` plans a whole project from its files: it picks the lockfile per ecosystem the way the package managers do (the one `packageManager` in package.json names first), reads the manifest and the ignored ids, and returns the issues, the actions that close them sorted by kind and severity, the issues the updates close everywhere, and files it could not read. `affects` tells whether a notice published later concerns a planned project, without planning it again. `watchNotices` loads the notices once and keeps them current over the stream. `createPlanner` runs `planProject` on a worker thread, so planning never stalls a server
