# SCCTLM_Font

Adobe Illustrator CEP panel + local font compiler for Vietnamese glyph design, proofing/kerning, static OTF export, and variable font families. Phase 1 covers the cross-platform (Windows + macOS) CEP base, Illustrator ExtendScript bridge, UFO v3 store, and a minimal panel UI. Phase 2 adds the Unicode grid, 134 precomposed Vietnamese NFC presets, dual-mode diacritics (direct vectors or anchors + components), per-glyph delta persistence, batch assignment, and sync-back drawing to Illustrator.

## Requirements

- Adobe Illustrator 2022 (v26) or later (CEP 11/12, Windows or macOS)
- Node.js 20+ (built with Node 22) and `npm ci` from the committed `package-lock.json`
- Python 3.11+ and [uv](https://docs.astral.sh/uv/) for the local compiler sidecar (`compiler/pyproject.toml` + committed `uv.lock`); end users only need the packaged `bin/compiler/scctlm-font-compiler.exe` (Windows) / `bin/compiler/scctlm-font-compiler` (macOS)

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
- **Bridge security:** `evalScript` receives only the validated 32-hex request token (a full path inside the IPC dir is still accepted for compatibility); payloads and responses are JSON files under `Folder.temp/scctlm-font-ipc`. The bridge validates the filename/parent folder, resolves through `Folder.temp` so Windows 8.3 short paths match long paths, checks the active document id/name against the bound document, and returns `DOCUMENT_CHANGED` instead of touching another document.
- **Geometry:** `PathItem`, `CompoundPathItem`, and recursive `GroupItem` children are extracted as single glyph units. Guides (`guides === true`), clipping paths, hidden and locked items are skipped; unexpanded `TextFrame`, `RasterItem`/`PlacedItem`, and live strokes raise warnings. All reads pin `CoordinateSystem.DOCUMENTCOORDINATESYSTEM` and restore it in `finally`.
- **UFO v3:** Glyph filenames use the official `userNameToFileName` mangling (`A` → `A_.glif`, `a` → `a.glif`, reserved Windows device names escaped). XML parsing rejects DTDs/entity declarations and unknown entity references (`processEntities: false`). `contents.plist` and `layercontents.plist` paths are validated as single safe filenames inside the workspace root.
- **Coordinate transform:** `SCCTLM_Guides` named guides (`baseline`, `origin`, `advance`, `ascender`, `descender`, `xheight`, `capheight`) map Illustrator points to font units (1000 UPM default, 1000 pt em). Degenerate zero-length guides, non-axis-aligned metric guides, and collapsed em boxes are ignored with warnings. Closed cubic contours preserve handles and smooth flags; CFF winding is normalized (outer counter-clockwise, holes clockwise).
- **Unicode & Vietnamese presets:** `src/data/unicode-presets.ts` defines Basic Latin, digits/punctuation, zero-width combining marks (`U+0300`–`U+0323` + horn `U+031B`, optional stacked compound marks, and structural `strokecomb`), and all 134 precomposed NFC Vietnamese glyphs (67 uppercase + 67 lowercase) with canonical decomposition recipes.
- **Diacritics engine:** `src/core/diacritic-composer.ts` supports Mode A direct contours and Mode B `<component>` composition. Anchors: base `top`/`bottom`/`horn`/`ogonek`/`stroke`, mark `_top`/`_bottom`/`_horn`/`_ogonek`/`_stroke`, and dual `_top` + `top` on `circumflexcomb`/`brevecomb` for mark-on-mark stacking (with optional explicit compounds such as `circumflexcomb_acutecomb`). Per-glyph nudges persist inside each `.glif` `<lib>` under `com.scctlm.componentDeltas`, so regeneration after moving a base anchor keeps manual offsets. Composed glyphs can be decomposed or replaced with AI vectors without touching other glyphs.
- **Batch assignment:** `src/core/batch-assign.ts` sorts top-level Illustrator selection units (`GroupItem`/`CompoundPathItem`/`PathItem`) left-to-right, row-by-row and maps them to a typed Unicode sequence; `host/bridge.jsx` returns all units through the temp JSON response file (`payload.maxUnits` caps extraction).
- **Sync back to Illustrator:** `host/bridge-draw.jsx` reads a temp request file, verifies the bound document id/name, draws cubic Bézier outlines onto the dedicated `SCCTLM_Editing` artboard with `SCCTLM_Guides`, and restores `app.coordinateSystem` in `finally`. No payload text is interpolated into `evalScript()`.
- **OTF compiler sidecar (Phase 4):** `compiler/cli.py` validates a UFO v3 project (`preflight.py`: defusedxml + strict path containment, open contours, anchors, duplicate unicodes, `groups.plist` prefixes, component cycles, fallback `.notdef`) then compiles via `ufoLib2` + `ufo2ft` to a static CFF `.otf` (`optimizeCFF=1`; non-subroutinized by default). `vietnamese_features.py` computes `OS/2.usWinAscent`/`usWinDescent` from real glyph bounds plus padding while aligning `sTypoAscender`/`sTypoDescender` and `hhea` with `USE_TYPO_METRICS`, injects GSUB `ccmp` stacked-mark pairs, and relies on ufo2ft for GPOS `kern`/`mark`/`mkmk`. Output and `--result-json` are written atomically. `src/bridge/compiler-runner.ts` resolves `bin/compiler/` relative to the extension root, invokes `execFile` (no shell) with a single-flight lock and 30s timeout (`taskkill /PID <pid> /T /F` on Windows), parses `--result-json`, and maps `EBUSY`/`EACCES` font locks to recovery actions. `src/bridge/os-actions.ts` wraps `explorer.exe`/`fontview.exe` (Windows) and `/usr/bin/open` (macOS) while rejecting UNC paths, traversal and non-`.otf`/`.ttf` extensions.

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

## Phase 2 panel usage

1. **Unicode grid:** switch between `Basic Latin`, `Tiếng Việt (134)`, `Bộ Dấu`, `Số & Dấu câu`, and `Custom Unicode`; search by character, glyph name or `U+XXXX`; completion counters and `empty`/`direct`/`component`/`overridden` badges update live.
2. **Mode A — direct assignment:** draw/select artwork in Illustrator, select a Unicode cell and click **Assign from AI** (combining marks are saved zero-width with default mark anchors). For multi-glyph selections, enter a typed sequence (for example `ABCDEF` or Vietnamese text) and click **Batch Assign**; selection units are ordered row-by-row, left-to-right.
3. **Mode B — anchors + components:** draw base glyphs (`a e i o u y d` + uppercase) and combining marks, then use **Anchors & diacritics** to add/drag anchors (`top`, `bottom`, `horn`, `ogonek`, `_top`, `_bottom`, `_horn`, plus `top` on stacking marks) or double-click the canvas to place one. Click **Generate Vietnamese (134)** to write all available composed glyphs in one atomic store batch. Nudge a composed glyph's diacritic offsets in the same panel to store per-glyph deltas in `<lib> com.scctlm.componentDeltas`.
4. **Decompose / replace:** **Decompose** converts one composed glyph to direct Mode A contours; **Assign from AI** on a composed cell replaces it with the selected AI vectors. Other auto-generated glyphs stay untouched.
5. **Send to AI:** select a cell with a glyph and click **Send to AI** to draw its resolved cubic outlines on the `SCCTLM_Editing` artboard with `SCCTLM_Guides` metric guides.

## Phase 4 panel usage

1. **Build the sidecar** once per machine (requires `uv` and Python 3.11+):
   - Windows: `pwsh -File compiler/build-exe.ps1` → `bin/compiler/scctlm-font-compiler.exe` (`--onedir`, no UPX; runs `uv sync --frozen`, `pip-audit`, PyInstaller).
   - macOS: `bash compiler/build-mac.sh` → `bin/compiler/scctlm-font-compiler`.
   - `npm run build` copies `bin/` into `dist/bin/`, so the dev-installed CEP extension resolves `bin/compiler/` automatically.
2. Save the workspace with **Save .scctlm**, then click **Export Static .otf…**. Edit family/style/version/designer/copyright/UPM/ascender/descender and check the live `usWinAscent`/`usWinDescent` preview (computed from all glyph bounds including component-based stacked uppercase accents).
3. **Pre-flight** lists blocking errors and warnings (open contours, anchors, duplicate unicodes, bad group prefixes, component cycles, missing `.notdef`). The compiler auto-generates a fallback `.notdef` in memory only; the source UFO is never mutated.
4. **Dev Test Build** toggles an auto-incrementing family suffix (e.g. `MyFont Dev 001`) and optionally targets a **Document Fonts** folder. Use it to bypass Windows font locks (`EBUSY`/`EACCES`) and Illustrator's `AdobeFnt*.lst` cache while iterating kerning. If an export hits a lock, the modal offers **Export as Dev Test Build** and **Use New File Name**.
5. After a successful export use **Open Output Folder** (`explorer.exe /select, <path>` or `/usr/bin/open -R`) and **Preview in Font Viewer** (`fontview.exe` or `/usr/bin/open -a "Font Book"`).

## Phase 5 panel usage

1. **Masters & variable axes:** define DesignSpace v5 axes (default `wght` 100–900 default 400; optional `wdth`, `slnt`, or a custom 4-letter axis), edit named masters/instances, switch the active master, or **Clone active master** (glyphs, groups and kerning are copied as a starting point).
2. **Point compatibility:** every glyph is compared across masters for contour count, point count, segment types, contour order, CFF winding (CCW outer / CW inner), start-point alignment, anchors/components, mixed component-vs-outline masters, and `groups.plist` kerning group parity.
3. **Auto-Fixer (Undo-backed):** captures a pre-flight snapshot before changing any `.glif`, normalizes winding, reorders contours by containment hierarchy (outer before counter, then bounding-box proximity — safe for `O`, `0`, `Ộ`, `Ớ`), and rotates start points only across segment-type-compatible indices. One-click helpers offer **Promote line → cubic** (1/3–2/3 handles), **Decompose in all masters**, **Harmonize groups**, **Undo fix**/**Redo**, and **Highlight in AI** (temp-file JSON handoff to `host/bridge-draw.jsx`; never `evalScript` string interpolation).
4. **Realtime variable preview:** with 2+ masters, the proofing canvas shows axis sliders, named instance presets, and a **Play / bounce** animation interpolating outlines, anchors, `<lib> com.scctlm.componentDeltas`, sidebearings/advance widths and kerning in JS.
5. **Save/Load project:** writes `font.designspace` and `masters/<Style>.ufo` folders inside the project workspace, with strict path containment and DTD-disabled XML parsing.
6. **Family & variable export:** the Export modal now has tabs for **Static `.otf` (Single Master)**, **Static `.otf` Family (all instances)**, and **Variable Font** (`.ttf` `gvar` default + optional `.otf` `CFF2`, 180s timeout). `compile-family` instantiates every named instance via `ufoProcessor` + `fontMath` and compiles true Static CFF v1 `.otf` files via `ufo2ft.compileOTF()`. `compile-variable` auto-synthesizes a missing default master (e.g. `Regular 400` from Light 300 + Bold 700), computes Vietnamese-safe `OS/2.usWinAscent`/`usWinDescent` across all masters, and emits `fvar`, `STAT`, `gvar`/`CFF2`, and `HVAR`.

## Demo font & Artboard Demo

- **Generate demo fixture:** `compiler/.venv/Scripts/python.exe scripts/build-demo-font.py` writes `fixtures/SCCTLM_TayViet_Demo.scctlm` (234+ glyphs: Vietnamese handwritten calligraphic Latin/digits/punctuation, 8 zero-width Vietnamese combining marks, all 134 precomposed Vietnamese NFC glyphs, 41 kerning pairs, Light 300 + Bold 700 + root Regular 400 masters) and compiles `fixtures/demo-export/SCCTLM_TayViet_Demo-Regular.otf`, `SCCTLM_TayViet_Demo-{Light,Regular,Bold}.otf` and `SCCTLM_TayViet_Demo-VF.ttf` through the packaged compiler sidecar. `npm run build` copies the fixture into `dist/fixtures/`.
- **Nạp Font Demo** (Dự án tab) loads the bundled demo project (Regular root + Light/Bold masters) into the panel in one click.
- **Tạo Artboard Demo** (Soi & Kerning tab) lays out the current font's actual outlines and kerning on a `SCCTLM_Demo_Specimen` artboard (`1920 × 1080 pt`, dedicated layer) inside the active Illustrator document through the temp-file JSON draw bridge (`drawDemoArtboard`); the `.otf` does not need to be installed.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Vite dev server (browser preview only; CEP APIs unavailable) |
| `npm run build` | `tsc --noEmit` + Vite production build to `dist/` (copies `CSXS/`, `host/`, `icons/` and `bin/` if the sidecar is built) |
| `npm test` | Vitest unit suite (filename mangling, coordinate transform, UFO store, CEP client, JSX JSON polyfill, 134 Vietnamese presets, diacritic composition/deltas, batch assignment, bridge draw, compiler runner lock/timeout/lock-recovery, safe OS actions) |
| `compiler/build-exe.ps1` / `compiler/build-mac.sh` | `uv sync --frozen` + `pip-audit` + PyInstaller `--onedir --noupx` producing `bin/compiler/scctlm-font-compiler[.exe]` |
| `scripts/build-demo-font.py` | Regenerates `fixtures/SCCTLM_TayViet_Demo.scctlm` and compiles the static OTF, family OTF and variable TTF demo binaries |
| `pytest` in `compiler/` | Python compiler tests: Vietnamese `.otf` compile (134 codepoints, GPOS kern/mark/mkmk, GSUB ccmp, `usWinAscent`), component-cycle/path-traversal/XXE rejection, dev suffix isolation, 2-master default-master synthesis, Static CFF v1 family instances, Variable `.ttf`/`CFF2` tables |
| `npm run install:win` / `uninstall:win` | Windows dev junction + `PlayerDebugMode` |
| `npm run install:mac` / `uninstall:mac` | macOS dev symlink + `PlayerDebugMode` |

## Layout

| Path | Purpose |
|---|---|
| `CSXS/manifest.xml` | CEP 11/12 manifest (`ILST`, `com.scctlm.font.panel`, `--enable-nodejs --mixed-context`) |
| `index.html` | Panel entry with strict CSP |
| `host/bridge.jsx` | ES3 ExtendScript bridge (`SCCTLMFontBridge`) |
| `host/bridge-draw.jsx` | ES3 sync-back bridge (`SCCTLMFontDrawBridge`) drawing to `SCCTLM_Editing` |
| `host/json2.jsx` | ES3 JSON stringify + recursive-descent parser (no eval) |
| `src/core/` | UFO v3 filename mangling, coordinate transform, strict plist/XML, UFO store, diacritic composer, batch assign, DesignSpace v5 store, compatibility checker/Auto-Fixer, variable interpolator |
| `src/data/` | Unicode categories, 134 Vietnamese NFC presets, combining mark specs |
| `src/bridge/` | CEP single-flight client, scoped Node filesystem adapter, compiler sidecar runner, safe OS actions |
| `src/ui/` | Outline preview, numeric SVG path data, Unicode grid, anchor/diacritic editor, Masters Manager, Variable Preview Bar, Export Modal |
| `compiler/` | Python 3.11+ sidecar (`cli.py`, `preflight.py`, `vietnamese_features.py`, `var_compile.py`), pinned `pyproject.toml`/`uv.lock`, packaging scripts and pytest suite |
| `scripts/` | Dev install/uninstall scripts for Windows (`.ps1`) / macOS (`.sh`) and `build-demo-font.py` |
| `tests/` | Vitest suites |

## Notes

- `SCCTLM_Ilus` uses a build-free vanilla JS CEP layout; `SCCTLM_Font` keeps the same CEP manifest conventions, `window.cep_node.require` isolation, `PlayerDebugMode` CSXS 9–14 install/installer behavior, and ExtendScript style, but builds the panel with Vite + React + TypeScript as required by the plan.
- No Illustrator runtime or Python ufoLib2 is required for `npm test`; the ufoLib2 compatibility test skips cleanly when the module is unavailable on the machine. Python compiler tests run in `compiler/` via `uv run --frozen pytest` (or the project venv's `pytest`).
