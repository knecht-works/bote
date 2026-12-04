---
"@knecht-works/bote": minor
---

`planUpdates` tells which version to install and which issues it closes, including fixes that only a newer release of a requiring package allows. It follows how Composer and npm resolve: Composer `replace` and `conflict`, the PHP platform, and the copies npm nests per requirer. A fix that no release allows is listed under `blocked` with the package holding it back, one that depends on a package the registry does not know under `unresolved`, and a fix found blocked never leaves its updates behind on the plan
