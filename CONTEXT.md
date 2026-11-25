# Bote

Bote sammelt Sicherheitsmeldungen für PHP- und Node-Webstacks bei Herstellern und aus OSV und stellt sie als einen Bestand bereit, gegen den Projekte lokal abgeglichen werden.

## Language

### Bestand

**Notice**:
Ein Eintrag im Bestand, der genau eine Sicherheitslücke oder ein Sicherheitsrelease beschreibt und alle davon betroffenen Pakete nennt. Es gibt zwei Arten: Advisory und Release Signal.
_Avoid_: Record, Eintrag, Meldung, Advisory als Oberbegriff

**Advisory**:
Eine Notice über eine bestätigte Lücke, die vom Vendor oder aus OSV stammt und eine dort vergebene ID trägt.
_Avoid_: Vulnerability, CVE als Synonym

**Release Signal**:
Eine Notice, die nur besagt, dass ein bestimmtes Release Sicherheitsfixes enthält. Die betroffenen Versionen sind abgeleitet und nicht vom Vendor bestätigt.
_Avoid_: Changelog-Advisory, Silent Patch

**Affected Package**:
Ein Paket innerhalb einer Notice mit seinen betroffenen Versionen und seinen Fix-Versionen. Eine Notice hat eines oder mehrere.
_Avoid_: Vulnerability (GitHub-Begriff), Paket-Eintrag

**Bestand**:
Die Gesamtheit aller Notices, die Bote zu einem Zeitpunkt bereitstellt.
_Avoid_: Feed, Datenbank, Spiegel

### Herkunft

**Vendor**:
Der Hersteller eines Pakets, der selbst über dessen Lücken berichtet. Seine Angaben gelten vor denen aus OSV.
_Avoid_: Maintainer, Upstream

**Source**:
Eine konkrete Stelle, an der Bote Notices abholt, etwa die Repo-Advisories eines bestimmten Repos oder der OSV-Dump eines Ökosystems.
_Avoid_: Feed, Endpoint

**Adapter**:
Die Übersetzung eines Source-Formats in die einheitliche Eingangsform. Mehrere Sources können denselben Adapter nutzen.
_Avoid_: Collector, Scraper, Importer

### Abgleich

**Installed Package**:
Ein Paket in einer bestimmten Version, wie es im Lockfile eines Projekts steht.
_Avoid_: Dependency, Abhängigkeit

**Finding**:
Die Feststellung, dass ein Installed Package eines Projekts von einer Notice betroffen ist. Ein Finding entsteht beim Consumer, nie auf dem Bote-Server.
_Avoid_: Treffer, Alert, Issue

## Relationships

- Eine **Notice** ist entweder ein **Advisory** oder ein **Release Signal**.
- Eine **Notice** hat ein oder mehrere **Affected Packages**.
- Eine **Notice** kann aus mehreren **Sources** stammen. Weichen die Angaben ab, gilt die des **Vendors**.
- Ein **Finding** verbindet genau eine **Notice** mit genau einem **Installed Package**.
- Ein **Finding** aus einem **Advisory** ist eine bestätigte Lücke. Ein **Finding** aus einem **Release Signal** ist ein Hinweis auf ein verfügbares Sicherheitsrelease.
