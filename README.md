# ALPEN 3D

ALPEN 3D ist eine lokale, vollständig offline-fähige 3D-Engine für topografische Kartografie im Browser. Die Anwendung kombiniert ein prozedurales alpines Höhenmodell (`192 × 192` Rasterpunkte, `72'962` Dreiecke auf `10.0 km × 10.0 km` Grundfläche) mit vier kartografischen WebGL2-Shadern, partikelbasierter hydraulischer Erosion, interaktiver Geländeformung, einem A*-Routenplaner nach SAC-Wanderzeitformel sowie Exporten nach OBJ, SVG und PNG.

Die Gestaltung folgt der Schweizer Kartografie-Tradition (Swisstopo und Eduard Imhof): dunkles Schiefer-Atelier (`#131517`) mit umschaltbarem hellem Karten-Atelier (`#F2F0EA`), 4px-Abstandsraster, tabellarische Zahlen (`font-variant-numeric: tabular-nums`) mit Schweizer Tausendertrennzeichen, einheitliche 1.5px-SVG-Symbole und ein einzelner Signalakzent (`#D9381E` / `#E85038`). Die gesamte Codebasis besteht aus nativen ES-Modulen ohne Bundler, ohne externe 3D-Bibliotheken und ohne CDN-Abhängigkeiten.

## Architektur

```text
project-02-alpen-terrain-3d/
├── index.html                  Einstiegspunkt (HTML5, de-CH, Inline-SVG-Favicon)
├── server.py                   Lokaler HTTP-Server (strikt 127.0.0.1, Port 8102, Pfadschutz, /api/health)
├── vercel.json                 Statische Deployment-Konfiguration mit Sicherheits- und Cache-Headern
├── start.bat                   Windows-Startskript (CRLF, Port 8102, öffnet Browser)
├── start.sh                    macOS/Linux-Startskript (LF, Port 8102, öffnet Browser)
├── SPEC.md                     Schnittstellen- und Architekturvertrag
├── src/
│   ├── engine/
│   │   ├── math3d.js           Vektor-, Mat4-, Projektions- und Ray-Unprojection-Mathematik
│   │   ├── terrain.js          Höhenmodell, Presets, hydraulische Erosion, Pinsel, Raycast, Gipfelerkennung
│   │   ├── routing.js          8-Nachbarschaft A*-Alpin-Routing, SAC-Zeitformel und T1–T4-Klassifikation
│   │   ├── camera.js           Orbit-, Ortho-, Drohnen- und Routenflug-Kamera mit Federdämpfung
│   │   ├── webglRenderer.js    WebGL2-GLSL-Renderer (4 Modi, Wasser, Himmel, Sockel, Route) + Canvas2D-Fallback
│   │   └── exporters.js        Wavefront-OBJ-, Profil-SVG- und Kartenposter-PNG-Export
│   ├── ui/
│   │   ├── icons.js            1.5px-SVG-Icon-Register ohne Emojis
│   │   ├── profileChart.js     Interaktives Höhenprofil-Diagramm auf Canvas2D
│   │   └── app.js              Hauptsteuerung, Top-Bar, Inspektor, Routen-Drawer, Gipfel-Labels und LV95-HUD
│   └── styles/
│       ├── tokens.css          Design-Tokens für dunkles und helles Karten-Atelier (4px-Raster)
│       └── app.css             Layout-, Panel-, HUD- und Mobil-Stile (inklusive 390×844)
└── tests/
    └── test_suite.py           Automatisierte Server-, Modulgraph-, Guardrail- und Konfigurations-Tests
```

## Kartografische Shader-Modi

Der WebGL2-Renderer (`src/engine/webglRenderer.js`) stellt vier umschaltbare Darstellungsmodi mit dynamischer Sonnenposition, Schneegrenze, Seespiegel, atmosphärischem Dunst und animierter Wasseroberfläche (Fresnel-Reflexion und Sonnenreflex) bereit. Falls WebGL2 im Browser nicht verfügbar ist, greift ein Canvas2D-Fallback.

1. **Alpin (`alpin`)**
   Höhen- und neigungsabhängige Biom-Schattierung mit Nadelwald, Alpweiden, Granitfels und Schneedecke, direktionalem Sonnenlicht mit Umgebungsverdeckung sowie entfernungsabhängigem Luftperspektiven-Dunst.
2. **Swisstopo (`swisstopo`)**
   Reliefschattierung nach Eduard Imhof mit präzisen, bildschirmraum-geglätteten (`fwidth()`) Höhenlinien im 50-m-Nebenintervall und 250-m-Hauptintervall sowie ruhiger Seefärbung.
3. **Hangneigung (`slope`)**
   Klassische Schweizer Lawinen-Hangneigungsklassen (`<30°`, `30–35°`, `35–40°`, `40–45°`, `>45°`) zur unmittelbaren Beurteilung von Steilpassagen.
4. **Hypsometrie (`hypsometric`)**
   Höhenstufen-Farbbänder nach Schweizer Atlas-Kartografie, kombiniert mit Reliefschattierung und Höhenlinien.

## Hydraulische Erosion und Geländeformung

Das Höhenmodell (`src/engine/terrain.js`) bildet einen `10.0 km × 10.0 km` grossen Ausschnitt mit Höhenlagen zwischen `800 m ü. M.` und `4'200 m ü. M.` ab. Vier topografische Presets stehen zur Auswahl: `gotthard`, `engadin`, `berner-firn` und `wallis`.

- **Hydraulische Erosion**: `runHydraulicErosion(droplets)` simuliert Regentropfen als Partikel über das Höhenfeld, trägt Sediment in steilen Rinnen ab, lagert es in flachen Talböden wieder ab und berechnet anschliessend alle Flächennormalen neu.
- **Interaktive Geländeformung**: Im Werkzeugmodus `Formen` lässt sich das Terrain direkt per Raycast auf die 3D-Oberfläche bearbeiten. Vier Pinselmodi stehen bereit:
  - `raise`: Gelände anheben und Grate aufbauen.
  - `carve`: Täler, Kare und Rinnen einschneiden.
  - `smooth`: Steile Übergänge und Kanten glätten.
  - `glaciate`: Gletscherbecken ausformen und Mulden abrunden.
- **Automatische Gipfelerkennung**: `detectPeaks()` identifiziert lokale Gipfel inklusive Höhe und Schartenhöhe (Prominenz) für die projizierten 3D-Kartenbeschriftungen.

## A*-Alpin-Routenplaner und SAC-Formel

Der Routenplaner (`src/engine/routing.js`) berechnet im Modus `Route` einen realen Pfad zwischen zwei frei wählbaren Punkten auf dem Höhenraster:

- **8-Nachbarschaft A***: Bewertet horizontale Distanz, Höhengewinn, Steilheit sowie Wasserflächen. Unterwasserzellen werden stark bestraft; steile Hänge (`>35°` stark erhöhter Widerstand, `>45°` nahezu unpassierbar) werden automatisch umgangen.
- **SAC-Wanderzeitformel**: Die Gehzeit (`sacTimeMin`) berechnet sich nach der Richtlinie der Schweizer Wanderwege bzw. des SAC aus Horizontaldistanz und vertikalem Auf- und Abstieg und wird im Schweizer Format (z. B. `3 Std. 25 Min.`) ausgegeben.
- **Schwierigkeitsbewertung**: Einstufung gemäss SAC-Wanderskala in `T1 Wandern`, `T2 Bergwandern`, `T3 Anspruchsvoll` und `T4 Alpinwandern` auf Basis der maximalen Hangneigung und Höhenlage.
- **Visualisierung**: Die berechnete Route erscheint als schwebendes 3D-Band mit Start-, Ziel- und Hover-Markierungen über dem Terrain, gekoppelt an das interaktive Höhenprofil-Diagramm (`src/ui/profileChart.js`) und den automatischen Routenflug der Kamera (`AlpineCamera.setRoutePath`).

## Exporte

Alle Exporte (`src/engine/exporters.js`) erfolgen vollständig lokal im Browser ohne Server-Upload:

- **Wavefront OBJ (`exportTerrainOBJ`)**: Exportiert das aktuelle 3D-Höhenmodell inklusive Vertices (`v`), Normalen (`vn`) und Dreiecksflächen (`f`) für Blender, MeshLab oder CAD-Programme.
- **Höhenprofil SVG (`exportProfileSVG`)**: Erzeugt eine vektorbasierte Schweizer Typografie-Grafik des aktiven Routen-Höhenprofils mit Höhenachsen, Distanzskala, Auf-/Abstieg und SAC-Gehzeit.
- **Kartenposter PNG (`exportPosterPNG`)**: Rendert eine hochauflösende PNG-Karte aus dem aktuellen 3D-Viewport, ergänzt um Schweizer Kartentitelblock, grafischen Massstab, Nordpfeil, Kameratelemetrie und Höhenstatistik.

## Lokaler Start

Voraussetzung ist Python 3 (getestet mit Python 3.15). Der lokale Server bindet ausschliesslich an `127.0.0.1` und niemals an `0.0.0.0`.

### Windows (1-Klick-Start)

`start.bat` per Doppelklick starten oder in PowerShell bzw. Eingabeaufforderung ausführen:

```powershell
.\start.bat
```

### macOS / Linux

```sh
chmod +x start.sh
./start.sh
```

### Direkter Start über Python

```sh
python server.py --port 8102 --open
```

Optionen von `server.py`:
- `--port <nummer>`: Lokaler TCP-Port (Standard `8102` oder Umgebungsvariable `PORT`).
- `--open`: Öffnet `http://127.0.0.1:<port>/` nach dem Start im Standardbrowser.
- `--quiet`: Unterdrückt einzelne Zugriffszeilen im Protokoll.

Statusprüfung des laufenden Servers:

```sh
curl http://127.0.0.1:8102/api/health
```

Erwartete Antwort:

```json
{"status": "ok", "app": "ALPEN 3D", "version": "1.0.0"}
```

## Automatisierte Tests

Die Test-Suite nutzt ausschliesslich die Python-Standardbibliothek:

```sh
python -m unittest discover -s tests -v
```

Geprüft werden:
- **Server-Sicherheit und HTTP-Vertrag**: Strikte Loopback-Bindung an `127.0.0.1`, `/api/health`, Sicherheits-Header (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Cache-Control`), UTF-8-MIME-Typen für HTML/JS/CSS, `404` für fehlende Dateien sowie `403` für Pfad-Traversal, Backslashes, versteckte Dateien (`.git`, `.claude`), `server.py`, `tests/` und Verzeichnisauflistungen.
- **Statische Assets und ES-Modul-Importgraph**: Prüfung aller lokalen Asset-Referenzen in `index.html`, vollständige Analyse aller relativen `import`- und `export`-Anweisungen in `src/**/*.js` sowie Abgleich gegen alle Vertrags-Exporte aus `SPEC.md`.
- **Guardrails**: Abwesenheit von Eszett im gesamten Projekt, kein `eval(` oder `new Function(`, keine externen CDN-URLs, keine Neon- oder AI-Slop-Marker, keine Ausrufezeichen in `README.md` sowie verpflichtende `requestAnimationFrame`-Entkopplung in jedem `ResizeObserver` unter `src/`.
- **Konfiguration**: Gültige `vercel.json`, CRLF-Zeilenenden für `start.bat`, LF-Zeilenenden für `start.sh` sowie vollständige `.gitignore`.

## Deployment

### Vercel

Das Projekt ist über `vercel.json` als statische Anwendung mit Sicherheits- und Cache-Headern vorkonfiguriert:

```sh
npx vercel
```

Für ein Produktions-Deployment:

```sh
npx vercel --prod
```

### GitHub und GitHub Pages

Repository initialisieren und auf GitHub übertragen:

```sh
git init
git add .
git commit -m "ALPEN 3D Erstveröffentlichung"
git branch -M main
git remote add origin https://github.com/<organisation>/<repository>.git
git push -u origin main
```

Für GitHub Pages unter *Settings -> Pages* als Quelle `Deploy from a branch`, Branch `main` und Ordner `/ (root)` wählen. Da ALPEN 3D ausschliesslich relative ES-Modulpfade verwendet, läuft die Anwendung direkt auf statischem Hosting ohne Build-Schritt.
