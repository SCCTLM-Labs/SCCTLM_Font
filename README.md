# SCCTLM_Font

Adobe Illustrator CEP panel + local font compiler for Vietnamese glyph design, proofing/kerning, static OTF export, and variable font families. Phase 1 covers the cross-platform (Windows + macOS) CEP base, Illustrator ExtendScript bridge, UFO v3 store, and a minimal panel UI.

## Requirements

- Adobe Illustrator 2022 (v26) or later (CEP 11/12, Windows or macOS)
- Node.js 20+ (built with Node 22) and `npm ci` from the committed `package-lock.json`

## Architecture

```text
Illustrator selection / SCCTLM_Guides layer
  ↓ host/bridge.jsx (ES3 ExtendScript, document-coordinate pinned)
Temp JSON handoff: %TEMP%/scctlm-font-ipc/<128-bit hex>.{req,res}.json
  ↓ src/bridge/cep-client.ts (single-flight queue, document id/name guard)
src/core/coord-transform.ts (AI pt → Font UPM, baseline alignment, winding normalization)
  ↓ src/core/ufo-store.ts (async mutex, atomic temp→rename writes, strict XML/plist)
.scctlm workspace folder (full UFO v3: metainfo, fontinfo, layercontents, glyphs/contents.plist, *.glif)
```

- **Build:** Vite (`base: './'`) emits a non-module IIFE bundle (`dist/assets/app.js`), a classic `<script defer>` tag, and a single stylesheet, so the panel loads over CEP's `file://` origin without CORS/module errors. `index.html` enforces CSP `script-src 'self'; object-src 'none'`.
- **Bridge security:** `evalScript` receives only the validated temp request path; payloads and responses are JSON files under `Folder.temp/scctlm-font-ipc`. The bridge validates the path basename/parent, checks the active document id/name against the bound document, and returns `DOCUMENT_CHANGED` instead of touching another document.
- **Geometry:** `PathItem`, `CompoundPathItem`, and recursive `GroupItem` children are extracted as single glyph units. Guides (`guides === true`), clipping paths, hidden and locked items are skipped; unexpanded `TextFrame`, `RasterItem`/`PlacedItem`, and live strokes raise warnings. All reads pin `CoordinateSystem.DOCUMENTCOORDINATESYSTEM` and restore it in `finally`.
- **UFO v3:** Glyph filenames use the official `userNameToFileName` mangling (`A` → `A_.glif`, `a` → `a.glif`, reserved Windows device names escaped). XML parsing rejects DTDs/entity declarations and unknown entity references (`processEntities: false`). `contents.plist` and `layercontents.plist` paths are validated as single safe filenames inside the workspace root.
- **Coordinate transform:** `SCCTLM_Guides` named guides (`baseline`, `origin`, `advance`, `ascender`, `descender`, `xheight`, `capheight`) map Illustrator points to font units (1000 UPM default, 1000 pt em). Degenerate zero-length guides, non-axis-aligned metric guides, and collapsed em boxes are ignored with warnings. Closed cubic contours preserve handles and smooth flags; CFF winding is normalized (outer counter-clockwise, holes clockwise).

## Dev install (symlink to `dist/`, dev only)

Enable CEP `PlayerDebugMode` (CSXS 9–14) and link the built extension into the per-user CEP extensions folder. Production releases install a signed ZXP into the system CEP folder instead; `PlayerDebugMode` is a dev-only setting.

```bash
npm ci
npm run build

# Windows (PowerShell)
npm run install:win        # %APPDATA%\Adobe\CEP\extensions\com.scctlm.font -> dist\
npm run uninstall:win

# macOS
npm run install:mac        # ~/Library/Application Support/Adobe/CEP/extensions/com.scctlm.font -> dist/
npm run uninstall:mac
```

Restart Illustrator, then open **Window > Extensions > SCCTLM Font**. Because the extension is linked to `dist/`, re-running `npm run build` updates the installed panel in place; reload/reopen the panel (and restart Illustrator after manifest or JSX changes).

## Phase 1 panel usage

1. Open an Illustrator document and click **Create Guides** — creates the locked `SCCTLM_Guides` layer with named metric guides tied to the active artboard.
2. Select a path, compound path, or group and click **Import Selected Glyph (Test)** — the outline is converted and previewed as a numeric SVG path (baseline, origin, and advance lines shown).
3. **Save .scctlm** / **Load .scctlm** writes or reads a complete UFO v3 workspace folder at the shown path (default `~/Documents/SCCTLM_Font/Default.scctlm`).

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Vite dev server (browser preview only; CEP APIs unavailable) |
| `npm run build` | `tsc --noEmit` + Vite production build to `dist/` (copies `CSXS/`, `host/`, `icons/`) |
| `npm test` | Vitest unit suite (filename mangling, coordinate transform, UFO store, CEP client, JSX JSON polyfill) |
| `npm run install:win` / `uninstall:win` | Windows dev junction + `PlayerDebugMode` |
| `npm run install:mac` / `uninstall:mac` | macOS dev symlink + `PlayerDebugMode` |

## Layout

| Path | Purpose |
|---|---|
| `CSXS/manifest.xml` | CEP 11/12 manifest (`ILST`, `com.scctlm.font.panel`, `--enable-nodejs --mixed-context`) |
| `index.html` | Panel entry with strict CSP |
| `host/bridge.jsx` | ES3 ExtendScript bridge (`SCCTLMFontBridge`) |
| `host/json2.jsx` | ES3 JSON stringify + recursive-descent parser (no eval) |
| `src/core/` | UFO v3 filename mangling, coordinate transform, strict plist/XML, UFO store |
| `src/bridge/` | CEP single-flight client, scoped Node filesystem adapter |
| `src/ui/` | Outline preview and numeric SVG path data |
| `scripts/` | Dev install/uninstall scripts for Windows (`.ps1`) and macOS (`.sh`) |
| `tests/` | Vitest suites |

## Notes

- `SCCTLM_Ilus` uses a build-free vanilla JS CEP layout; `SCCTLM_Font` keeps the same CEP manifest conventions, `window.cep_node.require` isolation, `PlayerDebugMode` CSXS 9–14 install/installer behavior, and ExtendScript style, but builds the panel with Vite + React + TypeScript as required by the plan.
- No Illustrator runtime or Python ufoLib2 is required for `npm test`. A Python `ufoLib2.Font.open()` smoke check was run separately against a generated workspace (see Phase 1 report).
