import { useCallback, useEffect, useMemo, useState } from 'react';
import { BridgeError, CepClient } from './bridge/cep-client';
import { createCepFs, getCepNode } from './bridge/node-fs';
import { extractGuideMetrics, transformGlyphUnit, type GuideMetrics } from './core/coord-transform';
import { UfoStore } from './core/ufo-store';
import type { AiGlyphUnit, DocumentInfo, FontInfo, GuideLine, UfoGlyph } from './core/types';
import { OutlinePreview } from './ui/OutlinePreview';

function defaultWorkspacePath(): string {
  const node = getCepNode();
  if (!node) return '';
  const os = node.require('os') as { homedir(): string };
  const path = node.require('path') as { join(...parts: string[]): string };
  return path.join(os.homedir(), 'Documents', 'SCCTLM_Font', 'Default.scctlm');
}

function createBridgeClient(): CepClient | null {
  try {
    return new CepClient();
  } catch {
    return null;
  }
}

function describeError(err: unknown): string {
  if (err instanceof BridgeError) {
    switch (err.code) {
      case 'NO_DOCUMENT':
        return 'Open an Illustrator document first.';
      case 'DOCUMENT_CHANGED':
        return 'The active Illustrator document changed. Click again after the panel reconnects.';
      case 'TIMEOUT':
        return err.message;
      default:
        return `${err.message} (${err.code})`;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

function parseUnicodeHex(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[0-9A-Fa-f]{1,6}$/.test(trimmed)) return null;
  const code = parseInt(trimmed, 16);
  return code <= 0x10ffff ? code : null;
}

function buildUfoGlyph(unit: AiGlyphUnit, name: string, unicodeHex: string, metrics: GuideMetrics): { glyph: UfoGlyph; warnings: string[] } {
  const result = transformGlyphUnit(unit, metrics);
  const glyph: UfoGlyph = {
    name: name.trim() || (unit.name ?? '').trim() || 'glyph',
    advanceWidth: result.advanceWidth,
    contours: result.contours,
  };
  const code = parseUnicodeHex(unicodeHex);
  if (code !== null) glyph.unicodes = [code];
  return { glyph, warnings: result.warnings };
}

function defaultFontInfo(metrics: GuideMetrics): FontInfo {
  return {
    familyName: 'SCCTLM Font',
    styleName: 'Regular',
    unitsPerEm: metrics.unitsPerEm,
    ascender: metrics.ascender ?? 800,
    descender: metrics.descender ?? -200,
    xHeight: metrics.xHeight ?? 500,
    capHeight: metrics.capHeight ?? 700,
    versionMajor: 1,
    versionMinor: 0,
    lib: { 'com.scctlm.font': { aiEmSize: metrics.aiEmSize } },
  };
}

export function App() {
  const client = useMemo(() => createBridgeClient(), []);
  const [version, setVersion] = useState<string>('');
  const [docInfo, setDocInfo] = useState<DocumentInfo | null>(null);
  const [status, setStatus] = useState<{ kind: 'info' | 'error'; message: string }>({
    kind: 'info',
    message: client ? 'Connecting to Illustrator…' : 'Open this panel inside Adobe Illustrator to use the bridge.',
  });
  const [busy, setBusy] = useState(false);
  const [guides, setGuides] = useState<GuideLine[]>([]);
  const [units, setUnits] = useState<AiGlyphUnit[]>([]);
  const [selectedUnit, setSelectedUnit] = useState(0);
  const [glyphName, setGlyphName] = useState('A');
  const [unicodeHex, setUnicodeHex] = useState('0041');
  const [glyphs, setGlyphs] = useState<Record<string, UfoGlyph>>({});
  const [loadedGlyphName, setLoadedGlyphName] = useState<string | null>(null);
  const [workspacePath, setWorkspacePath] = useState(() => defaultWorkspacePath());
  const [bridgeWarnings, setBridgeWarnings] = useState<string[]>([]);

  const metrics = useMemo(() => extractGuideMetrics(guides), [guides]);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    client
      .ping()
      .then((res) => {
        if (cancelled) return;
        setVersion(res.version);
        setDocInfo(res.document);
        setStatus({
          kind: 'info',
          message: res.document
            ? `Connected to Illustrator ${res.version} — ${res.document.name}`
            : `Connected to Illustrator ${res.version} — no document open`,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus({ kind: 'error', message: describeError(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const imported = useMemo(() => {
    const unit = units[selectedUnit];
    if (!unit) return null;
    return buildUfoGlyph(unit, glyphName, unicodeHex, metrics);
  }, [units, selectedUnit, glyphName, unicodeHex, metrics]);

  const loadedGlyph = useMemo<UfoGlyph | null>(() => {
    if (imported) return imported.glyph;
    if (loadedGlyphName && glyphs[loadedGlyphName]) return glyphs[loadedGlyphName];
    const names = Object.keys(glyphs).sort();
    return names.length > 0 ? glyphs[names[0]] : null;
  }, [imported, glyphs, loadedGlyphName]);

  const warnings = useMemo(() => {
    const all = [...bridgeWarnings, ...metrics.warnings, ...(imported?.warnings ?? [])];
    return [...new Set(all)];
  }, [bridgeWarnings, metrics.warnings, imported]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setStatus({ kind: 'error', message: describeError(err) });
      if (err instanceof BridgeError && err.document) setDocInfo(err.document);
    } finally {
      setBusy(false);
    }
  }, []);

  const handleCreateGuides = () =>
    run(async () => {
      if (!client) return;
      const res = await client.createGuides();
      setDocInfo(res.document);
      setGuides(res.guides);
      setBridgeWarnings(res.warnings);
      setStatus({
        kind: 'info',
        message:
          res.created.length > 0
            ? `Created guides: ${res.created.join(', ')}`
            : 'All SCCTLM_Guides guides already exist.',
      });
    });

  const handleImport = () =>
    run(async () => {
      if (!client) return;
      const res = await client.importSelection();
      setDocInfo(res.document);
      setGuides(res.guides);
      setUnits(res.units);
      setSelectedUnit(0);
      setLoadedGlyphName(null);
      const combined = [...res.warnings];
      if (res.units.length === 0) combined.push('No importable path, compound path or group found in the selection.');
      setBridgeWarnings(combined);
      setStatus({
        kind: 'info',
        message: `Selected ${res.selectionCount} item(s); extracted ${res.units.length} glyph unit(s).`,
      });
    });

  const handleSave = () =>
    run(async () => {
      const target = workspacePath.trim();
      if (!target) throw new Error('Workspace path is empty.');
      const node = getCepNode();
      if (!node) throw new Error('Saving requires the CEP Node runtime (open inside Illustrator).');
      const merged: Record<string, UfoGlyph> = { ...glyphs };
      if (loadedGlyph) merged[loadedGlyph.name] = loadedGlyph;
      const all = Object.values(merged);
      if (all.length === 0) throw new Error('Nothing to save: import a glyph or load a workspace first.');
      const fs = createCepFs(target);
      const info = defaultFontInfo(metrics);
      await UfoStore.create(fs, info, all);
      setGlyphs(merged);
      setLoadedGlyphName(loadedGlyph ? loadedGlyph.name : null);
      setStatus({ kind: 'info', message: `Saved ${all.length} glyph(s) to ${target}` });
    });

  const handleLoad = () =>
    run(async () => {
      const target = workspacePath.trim();
      if (!target) throw new Error('Workspace path is empty.');
      const node = getCepNode();
      if (!node) throw new Error('Loading requires the CEP Node runtime (open inside Illustrator).');
      const fs = createCepFs(target);
      const store = await UfoStore.open(fs);
      const doc = await store.toDocument();
      const map: Record<string, UfoGlyph> = {};
      for (const glyph of doc.glyphs) map[glyph.name] = glyph;
      setGlyphs(map);
      setUnits([]);
      setLoadedGlyphName(doc.glyphs[0]?.name ?? null);
      if (doc.glyphs[0]) {
        setGlyphName(doc.glyphs[0].name);
        if (doc.glyphs[0].unicodes && doc.glyphs[0].unicodes.length > 0) {
          setUnicodeHex(doc.glyphs[0].unicodes[0].toString(16).toUpperCase().padStart(4, '0'));
        }
      }
      setBridgeWarnings([]);
      setStatus({ kind: 'info', message: `Loaded ${doc.glyphs.length} glyph(s) from ${target}` });
    });

  const buttonsDisabled = busy || !client;

  return (
    <div className="min-h-full space-y-4 p-4 text-sm">
      <header className="space-y-1">
        <div className="flex items-baseline justify-between">
          <h1 className="text-base font-semibold tracking-wide">SCCTLM Font</h1>
          {version && <span className="text-[11px] text-neutral-400">AI {version}</span>}
        </div>
        <p className={`text-xs ${status.kind === 'error' ? 'text-red-400' : 'text-neutral-400'}`}>{status.message}</p>
        {docInfo && <p className="truncate text-[11px] text-neutral-500">Document: {docInfo.name}</p>}
      </header>

      <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Illustrator bridge</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleCreateGuides}
            disabled={buttonsDisabled}
            className="flex-1 rounded-md bg-neutral-700 px-3 py-2 text-xs font-medium hover:bg-neutral-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Create Guides
          </button>
          <button
            type="button"
            onClick={handleImport}
            disabled={buttonsDisabled}
            className="flex-1 rounded-md bg-sky-700 px-3 py-2 text-xs font-medium hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Import Selected Glyph (Test)
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-[11px] text-neutral-400">
            Glyph name
            <input
              value={glyphName}
              onChange={(e) => setGlyphName(e.target.value)}
              className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-100 outline-none focus:border-sky-600"
            />
          </label>
          <label className="space-y-1 text-[11px] text-neutral-400">
            Unicode hex
            <input
              value={unicodeHex}
              onChange={(e) => setUnicodeHex(e.target.value)}
              placeholder="0041"
              className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-100 outline-none focus:border-sky-600"
            />
          </label>
        </div>
        {units.length > 1 && (
          <label className="block space-y-1 text-[11px] text-neutral-400">
            Selected glyph unit
            <select
              value={selectedUnit}
              onChange={(e) => setSelectedUnit(Number(e.target.value))}
              className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-100"
            >
              {units.map((unit, index) => (
                <option key={index} value={index}>
                  #{index + 1} {unit.kind}
                  {unit.name ? ` — ${unit.name}` : ''} ({unit.contours.length} contour
                  {unit.contours.length === 1 ? '' : 's'})
                </option>
              ))}
            </select>
          </label>
        )}
        {guides.length > 0 && (
          <p className="text-[11px] text-neutral-500">
            Guides: {guides.map((g) => g.name).join(', ')} · scale {metrics.scale.toFixed(2)} · baseline {metrics.baselineY}
          </p>
        )}
      </section>

      <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Outline preview</h2>
          {loadedGlyph && <span className="text-[11px] text-neutral-300">{loadedGlyph.name}</span>}
        </div>
        <OutlinePreview glyph={loadedGlyph} />
        {warnings.length > 0 && (
          <ul className="list-disc space-y-1 rounded-md border border-amber-700/50 bg-amber-950/30 p-2 pl-5 text-[11px] text-amber-300">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">UFO v3 workspace</h2>
        <label className="block space-y-1 text-[11px] text-neutral-400">
          Workspace folder (.scctlm)
          <input
            value={workspacePath}
            onChange={(e) => setWorkspacePath(e.target.value)}
            spellCheck={false}
            className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 font-mono text-[11px] text-neutral-100 outline-none focus:border-sky-600"
          />
        </label>
        <div className="flex items-center justify-between gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={busy || !getCepNode()}
              className="rounded-md bg-emerald-700 px-3 py-2 text-xs font-medium hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Save .scctlm
            </button>
            <button
              type="button"
              onClick={handleLoad}
              disabled={busy || !getCepNode()}
              className="rounded-md bg-neutral-700 px-3 py-2 text-xs font-medium hover:bg-neutral-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Load .scctlm
            </button>
          </div>
          <span className="text-[11px] text-neutral-500">
            {Object.keys(glyphs).length} glyph(s) in workspace
          </span>
        </div>
      </section>
    </div>
  );
}
