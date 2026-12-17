import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { BridgeError, CepClient } from './bridge/cep-client';
import { createCepFs, getCepNode } from './bridge/node-fs';
import { buildDirectGlyphFromPreset, buildDirectGlyphsFromUnits } from './core/batch-assign';
import { extractGuideMetrics, transformGlyphUnit, type GuideMetrics } from './core/coord-transform';
import { decomposeGlyph, flattenGlyphContours, generateVietnameseInStore } from './core/diacritic-composer';
import {
  DEFAULT_WEIGHT_AXIS,
  defaultLocation,
  isLocationAtDefault,
  readDesignSpace,
  validateDesignSpaceDocument,
  writeDesignSpace,
  type DesignAxis,
  type DesignInstance,
  type DesignSpaceDocument,
} from './core/designspace-store';
import {
  CompatibilityFixer,
  buildMismatchHighlightPayload,
  checkCompatibility,
  type CompatibilityFixResult,
  type CompatibilityReport,
  type MasterWorkspaceState,
  type FixerPersistChanges,
} from './core/compatibility-checker';
import type { GroupsMap, KerningMap } from './core/glyph-layout';
import { KerningStore, type KerningState, type MetricField } from './core/kerning-store';
import { UfoStore } from './core/ufo-store';
import type { AiGlyphUnit, DocumentInfo, FontInfo, GuideLine, UfoGlyph } from './core/types';
import {
  VIETNAMESE_DIACRITIC_STRESS,
  parseSavedProofingStrings,
  withSavedProofingStrings,
} from './data/proofing-presets';
import type { UnicodePresetEntry } from './data/unicode-presets';
import { AnchorEditor } from './ui/AnchorEditor';
import { KerningInspector } from './ui/KerningInspector';
import { OutlinePreview } from './ui/OutlinePreview';
import { ProofingCanvas, type ProofingVariableConfig, type SelectedPair } from './ui/ProofingCanvas';
import { UnicodeGrid } from './ui/UnicodeGrid';
import { ExportModal } from './ui/ExportModal';
import { MastersManager } from './ui/MastersManager';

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

function glyphMapFromList(list: UfoGlyph[]): Record<string, UfoGlyph> {
  const map: Record<string, UfoGlyph> = {};
  for (const glyph of list) map[glyph.name] = glyph;
  return map;
}

interface AppMaster {
  name: string;
  styleName: string;
  location: Record<string, number>;
  glyphs: Record<string, UfoGlyph>;
  groups: GroupsMap;
  kerning: KerningMap;
  ufoRelPath?: string;
}

function cepJoin(...parts: string[]): string {
  const node = getCepNode();
  if (!node) return parts.filter(Boolean).join('/');
  const path = node.require('path') as { join(...parts: string[]): string };
  return path.join(...parts.filter(Boolean));
}

function cloneRecord<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sanitizeProjectName(value: string, fallback: string): string {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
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
  const kerningStore = useMemo(() => new KerningStore(), []);
  const [kerningState, setKerningState] = useState<KerningState>(() => kerningStore.getState());
  useEffect(() => {
    const sync = () => setKerningState(kerningStore.getState());
    sync();
    return kerningStore.subscribe(sync);
  }, [kerningStore]);
  const glyphs = kerningState.glyphs;
  const updateGlyphs = useCallback(
    (updater: Record<string, UfoGlyph> | ((prev: Record<string, UfoGlyph>) => Record<string, UfoGlyph>)) => {
      const prev = kerningStore.getState().glyphs;
      const next = typeof updater === 'function' ? updater(prev) : updater;
      kerningStore.replaceGlyphs(next);
    },
    [kerningStore],
  );
  const [loadedGlyphName, setLoadedGlyphName] = useState<string | null>(null);
  const [workspacePath, setWorkspacePath] = useState(() => defaultWorkspacePath());
  const [bridgeWarnings, setBridgeWarnings] = useState<string[]>([]);
  const [editorGlyphName, setEditorGlyphName] = useState<string | null>(null);
  const storeRef = useRef<UfoStore | null>(null);
  const persistChainRef = useRef<Promise<void>>(Promise.resolve());
  const [proofingText, setProofingText] = useState(VIETNAMESE_DIACRITIC_STRESS);
  const [proofingFontSize, setProofingFontSize] = useState(56);
  const [proofingZoom, setProofingZoom] = useState(1);
  const [proofingLineHeight, setProofingLineHeight] = useState(1.4);
  const [proofingTracking, setProofingTracking] = useState(0);
  const [proofingTheme, setProofingTheme] = useState<'dark' | 'light'>('dark');
  const [proofingMode, setProofingMode] = useState<'paragraph' | 'waterfall'>('paragraph');
  const [selectedPair, setSelectedPair] = useState<SelectedPair | null>(null);
  const [selectedGlyphName, setSelectedGlyphName] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const metrics = useMemo(() => extractGuideMetrics(guides), [guides]);
  const [fontInfo, setFontInfo] = useState<FontInfo>(() => defaultFontInfo(metrics));

  // --- Phase 5: multi-master / variable font state ---
  const [designAxes, setDesignAxes] = useState<DesignAxis[]>(() => [{ ...DEFAULT_WEIGHT_AXIS }]);
  const [designInstances, setDesignInstances] = useState<DesignInstance[]>(() => [
    { name: 'Light', styleName: 'Light', location: { wght: 300 } },
    { name: 'Regular', styleName: 'Regular', location: { wght: 400 } },
    { name: 'Bold', styleName: 'Bold', location: { wght: 700 } },
  ]);
  const [masters, setMasters] = useState<AppMaster[]>(() => [
    {
      name: 'Regular',
      styleName: 'Regular',
      location: defaultLocation([DEFAULT_WEIGHT_AXIS]),
      glyphs: {},
      groups: {},
      kerning: {},
    },
  ]);
  const [activeMasterName, setActiveMasterName] = useState('Regular');
  const [compatibilityReport, setCompatibilityReport] = useState<CompatibilityReport | null>(null);
  const [fixerCanUndo, setFixerCanUndo] = useState(false);
  const [fixerCanRedo, setFixerCanRedo] = useState(false);
  const masterStoresRef = useRef<Map<string, UfoStore>>(new Map());
  const activeMasterNameRef = useRef(activeMasterName);
  activeMasterNameRef.current = activeMasterName;
  const masterSnapshotsRef = useRef<AppMaster[]>([]);
  const masterSnapshots = useMemo<AppMaster[]>(() => {
    return masters.map((master) =>
      master.name === activeMasterName
        ? {
            ...master,
            glyphs,
            groups: kerningState.groups,
            kerning: kerningState.kerning,
          }
        : master,
    );
  }, [masters, activeMasterName, glyphs, kerningState.groups, kerningState.kerning]);
  masterSnapshotsRef.current = masterSnapshots;
  const captureMasters = useCallback((): AppMaster[] => masterSnapshotsRef.current, []);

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

  const editorGlyph = useMemo<UfoGlyph | null>(() => {
    if (editorGlyphName && glyphs[editorGlyphName]) return glyphs[editorGlyphName];
    return loadedGlyph;
  }, [editorGlyphName, glyphs, loadedGlyph]);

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

  const ensureStore = async (): Promise<UfoStore> => {
    const target = workspacePath.trim();
    if (!target) throw new Error('Workspace path is empty.');
    const node = getCepNode();
    if (!node) throw new Error('Workspace operations require the CEP Node runtime (open inside Illustrator).');
    if (storeRef.current) return storeRef.current;
    const fs = createCepFs(target);
    let store: UfoStore;
    if (await fs.exists('metainfo.plist')) {
      store = await UfoStore.open(fs);
      const doc = await store.toDocument();
      setFontInfo(doc.info);
      const current = kerningStore.getState();
      const merged = glyphMapFromList(doc.glyphs);
      for (const [name, glyph] of Object.entries(current.glyphs)) merged[name] = glyph;
      if (Object.keys(current.glyphs).length > 0) await store.saveGlyphs(Object.values(current.glyphs));
      const loadedKerning = await store.loadKerning();
      const loadedGroups = await store.loadGroups();
      const loadedLib = await store.loadLib();
      kerningStore.resetState({
        glyphs: merged,
        kerning: Object.keys(current.kerning).length > 0 ? current.kerning : loadedKerning,
        groups: Object.keys(current.groups).length > 0 ? current.groups : loadedGroups,
        proofingStrings:
          current.proofingStrings.length > 0 ? current.proofingStrings : parseSavedProofingStrings(loadedLib),
      });
    } else {
      store = await UfoStore.create(fs, defaultFontInfo(metrics), Object.values(kerningStore.getState().glyphs));
    }
    storeRef.current = store;
    return store;
  };

  const persistGlyphs = async (list: UfoGlyph[]): Promise<void> => {
    if (list.length === 0) return;
    const store = await ensureStore();
    await store.saveGlyphs(list);
  };

  const persistKerningState = useCallback(() => {
    const ufo = storeRef.current;
    if (!ufo) return;
    persistChainRef.current = persistChainRef.current.then(async () => {
      try {
        await kerningStore.saveToUfo(ufo);
      } catch (err) {
        setStatus({ kind: 'error', message: describeError(err) });
      }
    });
  }, [kerningStore]);

  const handleSetPairKern = useCallback(
    (left: string, right: string, value: number) => {
      try {
        kerningStore.setPairKern(left, right, value);
        if (!kerningStore.isBatching()) persistKerningState();
      } catch (err) {
        setStatus({ kind: 'error', message: describeError(err) });
      }
    },
    [kerningStore, persistKerningState],
  );

  const handleRemovePairKern = useCallback(
    (left: string, right: string) => {
      try {
        if (kerningStore.removePairKern(left, right)) persistKerningState();
      } catch (err) {
        setStatus({ kind: 'error', message: describeError(err) });
      }
    },
    [kerningStore, persistKerningState],
  );

  const handleSetGroupPairKern = useCallback(
    (leftGroup: string, rightGroup: string, value: number) => {
      handleSetPairKern(leftGroup, rightGroup, value);
    },
    [handleSetPairKern],
  );

  const handleSetMetric = useCallback(
    (glyphName: string, field: MetricField, value: number) => {
      try {
        kerningStore.setMetric(glyphName, field, value);
        if (!kerningStore.isBatching()) persistKerningState();
      } catch (err) {
        setStatus({ kind: 'error', message: describeError(err) });
      }
    },
    [kerningStore, persistKerningState],
  );

  const handleAssignGlyphToGroup = useCallback(
    (side: 1 | 2, glyphName: string, groupName: string | null) => {
      try {
        if (kerningStore.assignGlyphToGroup(side, glyphName, groupName)) persistKerningState();
      } catch (err) {
        setStatus({ kind: 'error', message: describeError(err) });
      }
    },
    [kerningStore, persistKerningState],
  );

  const handleSetMetricLock = useCallback(
    (glyphName: string, locked: boolean) => {
      try {
        if (kerningStore.setMetricLock(glyphName, locked)) persistKerningState();
      } catch (err) {
        setStatus({ kind: 'error', message: describeError(err) });
      }
    },
    [kerningStore, persistKerningState],
  );

  const handleAddProofingString = useCallback(
    (text: string) => {
      if (kerningStore.addProofingString(text)) persistKerningState();
    },
    [kerningStore, persistKerningState],
  );

  const handleRemoveProofingString = useCallback(
    (text: string) => {
      if (kerningStore.removeProofingString(text)) persistKerningState();
    },
    [kerningStore, persistKerningState],
  );

  const handleSelectPair = useCallback((left: string, right: string) => {
    setSelectedPair({ left, right });
  }, []);
  const handleBeginEdit = useCallback(() => kerningStore.beginBatch(), [kerningStore]);
  const handleEndEdit = useCallback(() => {
    if (kerningStore.endBatch()) persistKerningState();
  }, [kerningStore, persistKerningState]);
  const handleUndo = useCallback(() => {
    if (kerningStore.undo()) persistKerningState();
  }, [kerningStore, persistKerningState]);
  const handleRedo = useCallback(() => {
    if (kerningStore.redo()) persistKerningState();
  }, [kerningStore, persistKerningState]);

  // --- Phase 5: compatibility inspection, Auto-Fixer, masters & project ---
  useEffect(() => {
    const timer = setTimeout(() => {
      if (masterSnapshots.length < 2) {
        setCompatibilityReport(null);
        return;
      }
      setCompatibilityReport(
        checkCompatibility(
          masterSnapshots.map((master) => ({
            name: master.name,
            glyphs: master.glyphs,
            groups: master.groups,
          })),
        ),
      );
    }, 120);
    return () => clearTimeout(timer);
  }, [masterSnapshots]);

  const fixerRef = useRef<CompatibilityFixer | null>(null);
  const applyWorkspaceStateRef = useRef<(next: MasterWorkspaceState) => void>(() => undefined);
  const persistFixerChangesRef = useRef<(changes: FixerPersistChanges) => Promise<void>>(
    async () => undefined,
  );
  if (!fixerRef.current) {
    fixerRef.current = new CompatibilityFixer({
      getState: () => ({
        masters: masterSnapshotsRef.current.map((master) => ({
          name: master.name,
          glyphs: master.glyphs,
          groups: master.groups,
        })),
      }),
      setState: (next) => applyWorkspaceStateRef.current(next),
      persist: (changes) => persistFixerChangesRef.current(changes),
    });
  }
  const refreshFixerFlags = useCallback(() => {
    setFixerCanUndo(Boolean(fixerRef.current?.canUndo()));
    setFixerCanRedo(Boolean(fixerRef.current?.canRedo()));
  }, []);

  applyWorkspaceStateRef.current = (next: MasterWorkspaceState) => {
    const byName = new Map(next.masters.map((master) => [master.name, master]));
    const updated = masterSnapshotsRef.current.map((existing) => {
      const incoming = byName.get(existing.name);
      if (!incoming) return existing;
      return { ...existing, glyphs: incoming.glyphs, groups: incoming.groups ?? {} };
    });
    setMasters(updated);
    const activeNext = updated.find((master) => master.name === activeMasterNameRef.current);
    if (activeNext) {
      kerningStore.resetState({
        glyphs: activeNext.glyphs,
        kerning: activeNext.kerning,
        groups: activeNext.groups,
        proofingStrings: kerningStore.getState().proofingStrings,
      });
      const first = Object.keys(activeNext.glyphs).sort()[0] ?? null;
      if (first && (!loadedGlyphName || !activeNext.glyphs[loadedGlyphName])) {
        setLoadedGlyphName(first);
        setEditorGlyphName(first);
      }
    }
  };

  persistFixerChangesRef.current = async (changes: FixerPersistChanges) => {
    for (const change of changes.masters) {
      let store = masterStoresRef.current.get(change.name);
      if (
        !store &&
        masterStoresRef.current.size === 0 &&
        storeRef.current &&
        change.name === activeMasterNameRef.current
      ) {
        store = storeRef.current;
      }
      if (!store) continue;
      try {
        if (change.glyphs && change.glyphs.length > 0) await store.saveGlyphs(change.glyphs);
        if (change.groups) await store.saveGroups(change.groups);
      } catch (err) {
        setStatus({ kind: 'error', message: describeError(err) });
      }
    }
  };

  const runFixerAction = useCallback(
    async (action: (fixer: CompatibilityFixer) => Promise<CompatibilityFixResult>) => {
      const fixer = fixerRef.current;
      if (!fixer) return;
      await run(async () => {
        const result = await action(fixer);
        refreshFixerFlags();
        if (!result.changed) {
          setStatus({ kind: 'info', message: 'No compatibility changes were needed.' });
          return;
        }
        if (result.changedGroups) {
          setStatus({
            kind: 'info',
            message: `Harmonized groups.plist across ${masterSnapshotsRef.current.length} masters. Snapshot saved for Undo.`,
          });
        } else {
          setStatus({
            kind: 'info',
            message: `Compatibility fix updated ${result.changedGlyphs.length} glyph(s). Pre-flight snapshot saved for Undo.`,
          });
        }
      });
    },
    [refreshFixerFlags, run],
  );

  const handleAutoFix = useCallback(
    (glyphName?: string) => {
      void runFixerAction((fixer) =>
        fixer.applyAutoFix({ glyphNames: glyphName ? [glyphName] : undefined }),
      );
    },
    [runFixerAction],
  );
  const handleDecomposeAll = useCallback(
    (glyphName: string) => {
      void runFixerAction((fixer) => fixer.decomposeInAllMasters(glyphName));
    },
    [runFixerAction],
  );
  const handlePromoteLines = useCallback(
    (glyphName: string) => {
      void runFixerAction((fixer) => fixer.promoteLinesToCubic(glyphName));
    },
    [runFixerAction],
  );
  const handleHarmonizeGroups = useCallback(() => {
    void runFixerAction((fixer) => fixer.harmonizeGroups());
  }, [runFixerAction]);
  const handleFixerUndo = useCallback(() => {
    void run(async () => {
      if (await fixerRef.current?.undo()) {
        refreshFixerFlags();
        setStatus({ kind: 'info', message: 'Restored the previous compatibility snapshot.' });
      }
    });
  }, [refreshFixerFlags, run]);
  const handleFixerRedo = useCallback(() => {
    void run(async () => {
      if (await fixerRef.current?.redo()) {
        refreshFixerFlags();
        setStatus({ kind: 'info', message: 'Re-applied the compatibility fix.' });
      }
    });
  }, [refreshFixerFlags, run]);

  const handleSwitchMaster = useCallback(
    (name: string) => {
      if (name === activeMasterNameRef.current) return;
      const current = captureMasters();
      const target = current.find((master) => master.name === name);
      if (!target) return;
      setMasters(current);
      setActiveMasterName(name);
      storeRef.current = masterStoresRef.current.get(name) ?? null;
      kerningStore.resetState({
        glyphs: target.glyphs,
        kerning: target.kerning,
        groups: target.groups,
        proofingStrings: kerningStore.getState().proofingStrings,
      });
      const first = Object.keys(target.glyphs).sort()[0] ?? null;
      setLoadedGlyphName(first);
      setEditorGlyphName(first);
      setStatus({ kind: 'info', message: `Switched active master to ${target.styleName || target.name}.` });
    },
    [captureMasters, kerningStore],
  );

  const handleCloneMaster = useCallback(
    (name: string, styleName: string, location: Record<string, number>) => {
      const current = captureMasters();
      const activeMaster =
        current.find((master) => master.name === activeMasterNameRef.current) ?? current[0];
      if (!activeMaster) return;
      const normalized: Record<string, number> = {};
      for (const axis of designAxes) normalized[axis.tag] = location[axis.tag] ?? axis.default;
      const clone: AppMaster = {
        name,
        styleName,
        location: normalized,
        glyphs: cloneRecord(activeMaster.glyphs),
        groups: cloneRecord(activeMaster.groups ?? {}),
        kerning: cloneRecord(activeMaster.kerning),
      };
      setMasters([...current, clone]);
      setActiveMasterName(name);
      masterStoresRef.current.delete(name);
      storeRef.current = null;
      kerningStore.resetState({
        glyphs: clone.glyphs,
        kerning: clone.kerning,
        groups: clone.groups,
        proofingStrings: kerningStore.getState().proofingStrings,
      });
      const first = Object.keys(clone.glyphs).sort()[0] ?? null;
      setLoadedGlyphName(first);
      setEditorGlyphName(first);
      setStatus({
        kind: 'info',
        message: `Cloned "${activeMaster.styleName || activeMaster.name}" as master "${styleName}" (glyphs copied as a starting point).`,
      });
    },
    [captureMasters, designAxes, kerningStore],
  );

  const handleRemoveMaster = useCallback(
    (name: string) => {
      const current = captureMasters();
      if (current.length <= 1) return;
      const next = current.filter((master) => master.name !== name);
      masterStoresRef.current.delete(name);
      setMasters(next);
      if (name === activeMasterNameRef.current) {
        const target = next[0];
        setActiveMasterName(target.name);
        storeRef.current = masterStoresRef.current.get(target.name) ?? null;
        kerningStore.resetState({
          glyphs: target.glyphs,
          kerning: target.kerning,
          groups: target.groups,
          proofingStrings: kerningStore.getState().proofingStrings,
        });
        const first = Object.keys(target.glyphs).sort()[0] ?? null;
        setLoadedGlyphName(first);
        setEditorGlyphName(first);
      }
      setStatus({ kind: 'info', message: `Removed master "${name}".` });
    },
    [captureMasters, kerningStore],
  );

  const handleUpdateMasterLocation = useCallback(
    (name: string, location: Record<string, number>) => {
      const normalized: Record<string, number> = {};
      for (const axis of designAxes) {
        const value = location[axis.tag];
        normalized[axis.tag] = typeof value === 'number' && Number.isFinite(value) ? value : axis.default;
      }
      setMasters((prev) =>
        prev.map((master) => (master.name === name ? { ...master, location: normalized } : master)),
      );
    },
    [designAxes],
  );

  const handleAxesChange = useCallback((nextAxes: DesignAxis[]) => {
    const normalize = (location: Record<string, number>): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const axis of nextAxes) {
        const value = location[axis.tag];
        out[axis.tag] = typeof value === 'number' && Number.isFinite(value) ? value : axis.default;
      }
      return out;
    };
    setDesignAxes(nextAxes);
    setMasters((prev) =>
      prev.map((master) => ({ ...master, location: normalize(master.location) })),
    );
    setDesignInstances((prev) =>
      prev.map((instance) => ({ ...instance, location: normalize(instance.location) })),
    );
  }, []);

  const handleInstancesChange = useCallback((next: DesignInstance[]) => {
    setDesignInstances(next.map((instance) => ({ ...instance, location: { ...instance.location } })));
  }, []);

  const handleSaveProject = useCallback(async (): Promise<void> => {
    const projectRoot = workspacePath.trim();
    if (!projectRoot) throw new Error('Workspace path is empty.');
    if (!getCepNode()) throw new Error('Saving project requires the CEP Node runtime (open inside Illustrator).');
    const current = masterSnapshotsRef.current;
    if (current.length === 0) throw new Error('There are no masters to save.');
    const rootFs = createCepFs(projectRoot);
    const doc: DesignSpaceDocument = {
      formatVersion: '5.0',
      axes: designAxes.map((axis) => ({ ...axis })),
      sources: [],
      instances: designInstances.map((instance) => ({
        ...instance,
        location: { ...instance.location },
        ...(instance.filename ? { filename: instance.filename } : {}),
      })),
    };
    const updatedMasters: AppMaster[] = [];
    const usedPaths = new Set<string>();
    const stores = new Map<string, UfoStore>();
    for (const master of current) {
      const base = sanitizeProjectName(master.styleName || master.name, 'Master');
      let folder = base;
      let counter = 2;
      let rel = `masters/${folder}.ufo`;
      while (usedPaths.has(rel.toLowerCase())) {
        folder = `${base}-${counter++}`;
        rel = `masters/${folder}.ufo`;
      }
      usedPaths.add(rel.toLowerCase());
      const masterRoot = cepJoin(projectRoot, ...rel.split('/'));
      const masterFs = createCepFs(masterRoot);
      const info: FontInfo = {
        ...fontInfo,
        familyName: fontInfo.familyName || 'SCCTLM Font',
        styleName: master.styleName || master.name,
        unitsPerEm: fontInfo.unitsPerEm || metrics.unitsPerEm,
      };
      const store = await UfoStore.create(masterFs, info, Object.values(master.glyphs));
      await store.saveGroups(master.groups ?? {});
      await store.saveKerning(master.kerning ?? {});
      const existingLib = await store.loadLib();
      await store.saveLib(
        withSavedProofingStrings(existingLib, kerningStore.getState().proofingStrings) ?? {},
      );
      stores.set(master.name, store);
      updatedMasters.push({ ...master, ufoRelPath: rel });
      doc.sources.push({
        name: master.name,
        styleName: master.styleName || master.name,
        familyName: info.familyName,
        location: { ...master.location },
        filename: rel,
      });
    }
    validateDesignSpaceDocument(doc);
    await writeDesignSpace(rootFs, 'font.designspace', doc);
    masterStoresRef.current = stores;
    setMasters(updatedMasters);
    const activeStore = stores.get(activeMasterNameRef.current);
    if (activeStore) storeRef.current = activeStore;
    setStatus({
      kind: 'info',
      message: `Saved font.designspace + ${updatedMasters.length} master UFO(s) to ${projectRoot}`,
    });
  }, [workspacePath, designAxes, designInstances, fontInfo, metrics.unitsPerEm, kerningStore]);

  const handleLoadProject = useCallback(async (): Promise<void> => {
    const projectRoot = workspacePath.trim();
    if (!projectRoot) throw new Error('Workspace path is empty.');
    if (!getCepNode()) throw new Error('Loading project requires the CEP Node runtime (open inside Illustrator).');
    const rootFs = createCepFs(projectRoot);
    if (!(await rootFs.exists('font.designspace'))) {
      throw new Error(`No font.designspace found in ${projectRoot}`);
    }
    const doc = await readDesignSpace(rootFs, 'font.designspace');
    const loadedMasters: AppMaster[] = [];
    const stores = new Map<string, UfoStore>();
    const libs = new Map<string, Record<string, unknown>>();
    for (const source of doc.sources) {
      const masterRoot = cepJoin(projectRoot, ...source.filename.split('/'));
      const masterFs = createCepFs(masterRoot);
      const store = await UfoStore.open(masterFs);
      const masterDoc = await store.toDocument();
      const map: Record<string, UfoGlyph> = {};
      for (const glyph of masterDoc.glyphs) map[glyph.name] = glyph;
      loadedMasters.push({
        name: source.name,
        styleName: source.styleName || masterDoc.info.styleName || source.name,
        location: { ...source.location },
        glyphs: map,
        groups: await store.loadGroups(),
        kerning: await store.loadKerning(),
        ufoRelPath: source.filename,
      });
      stores.set(source.name, store);
      libs.set(source.name, await store.loadLib());
    }
    if (loadedMasters.length === 0) throw new Error('DesignSpace contains no sources.');
    setDesignAxes(doc.axes.map((axis) => ({ ...axis })));
    setDesignInstances(
      doc.instances.map((instance) => ({ ...instance, location: { ...instance.location } })),
    );
    setMasters(loadedMasters);
    masterStoresRef.current = stores;
    const defaultSource =
      doc.sources.find((source) => isLocationAtDefault(source.location, doc.axes)) ??
      doc.sources[0];
    const activeMaster =
      loadedMasters.find((master) => master.name === defaultSource.name) ?? loadedMasters[0];
    setActiveMasterName(activeMaster.name);
    const activeStore = stores.get(activeMaster.name) ?? null;
    storeRef.current = activeStore;
    if (activeStore) setFontInfo(activeStore.getFontInfo());
    kerningStore.resetState({
      glyphs: activeMaster.glyphs,
      kerning: activeMaster.kerning,
      groups: activeMaster.groups,
      proofingStrings: parseSavedProofingStrings(libs.get(activeMaster.name) ?? {}),
    });
    const first = Object.keys(activeMaster.glyphs).sort()[0] ?? null;
    setLoadedGlyphName(first);
    setEditorGlyphName(first);
    setStatus({
      kind: 'info',
      message: `Loaded font.designspace + ${loadedMasters.length} master(s) from ${projectRoot}`,
    });
  }, [workspacePath, kerningStore]);

  const handleHighlightInAi = useCallback(
    (glyphName: string) =>
      run(async () => {
        if (!client) throw new Error('Highlighting requires the Illustrator bridge.');
        const activeGlyph = glyphs[glyphName];
        if (!activeGlyph) throw new Error(`Glyph "${glyphName}" is empty in the active master.`);
        const payload = buildMismatchHighlightPayload(
          glyphName,
          activeGlyph,
          compatibilityReport?.glyphs[glyphName],
        );
        const res = await client.highlightMismatch({
          glyphName: payload.glyphName,
          issues: payload.issues,
          contours: payload.contours,
          unitsPerEm: metrics.unitsPerEm,
          aiEmSize: metrics.aiEmSize,
        });
        setStatus({
          kind: 'info',
          message: `Highlighted ${res.contourCount} mismatch contour(s) on ${res.layerName} (${res.artboardName}).`,
        });
      }),
    [client, glyphs, compatibilityReport, metrics.unitsPerEm, metrics.aiEmSize, run],
  );

  const variableConfig = useMemo<ProofingVariableConfig>(
    () => ({
      axes: designAxes,
      masters: masterSnapshots.map((master) => ({
        name: master.name,
        location: master.location,
        glyphs: master.glyphs,
        kerning: master.kerning,
        groups: master.groups,
      })),
      instances: designInstances,
    }),
    [designAxes, masterSnapshots, designInstances],
  );

  const resolvedDesignSpacePath = workspacePath.trim()
    ? cepJoin(workspacePath.trim(), 'font.designspace')
    : '';

  const handleAssignCell = (entry: UnicodePresetEntry) =>
    run(async () => {
      if (!client) return;
      let sourceUnits = units;
      if (sourceUnits.length === 0) {
        const res = await client.importSelection();
        setDocInfo(res.document);
        setGuides(res.guides);
        sourceUnits = res.units;
        setUnits(res.units);
        setSelectedUnit(0);
        setBridgeWarnings(res.warnings);
      }
      const unit = sourceUnits[selectedUnit] ?? sourceUnits[0];
      if (!unit) throw new Error('Select artwork in Illustrator first (PathItem, CompoundPathItem or GroupItem).');
      const built = buildDirectGlyphFromPreset(unit, entry, metrics);
      await persistGlyphs([built.glyph]);
      updateGlyphs((prev) => ({ ...prev, [built.glyph.name]: built.glyph }));
      setEditorGlyphName(built.glyph.name);
      setLoadedGlyphName(built.glyph.name);
      setBridgeWarnings((prev) => [...new Set([...prev, ...built.warnings])]);
      setStatus({
        kind: 'info',
        message: `Assigned "${built.glyph.name}" from Illustrator selection as direct Mode A outlines.`,
      });
    });

  const handleBatchAssign = (sequence: string) =>
    run(async () => {
      if (!client) return;
      const res = await client.importSelection();
      setDocInfo(res.document);
      setGuides(res.guides);
      setUnits(res.units);
      setSelectedUnit(0);
      const importWarnings = res.warnings;
      const result = buildDirectGlyphsFromUnits(res.units, sequence, metrics);
      if (result.glyphs.length === 0) {
        throw new Error('No glyphs were assigned: select artwork and enter a matching character sequence.');
      }
      await persistGlyphs(result.glyphs);
      updateGlyphs((prev) => {
        const next = { ...prev };
        for (const glyph of result.glyphs) next[glyph.name] = glyph;
        return next;
      });
      setEditorGlyphName(result.glyphs[0].name);
      setLoadedGlyphName(result.glyphs[0].name);
      setBridgeWarnings([...new Set([...importWarnings, ...result.warnings])]);
      setStatus({
        kind: 'info',
        message: `Batch assigned ${result.glyphs.length} glyph(s) row-by-row from the Illustrator selection.`,
      });
    });

  const handleGenerateVietnamese = () =>
    run(async () => {
      const store = await ensureStore();
      const result = await generateVietnameseInStore(store);
      const doc = await store.toDocument();
      updateGlyphs(glyphMapFromList(doc.glyphs));
      setBridgeWarnings(result.warnings);
      const parts = [`Generated ${result.savedNames.length} Vietnamese component glyph(s)`];
      if (result.preservedDirect.length > 0) parts.push(`preserved ${result.preservedDirect.length} direct glyph(s)`);
      if (result.skipped.length > 0) parts.push(`skipped ${result.skipped.length} (see warnings)`);
      setStatus({ kind: 'info', message: `${parts.join(', ')}.` });
    });

  const handleDecompose = (name: string) =>
    run(async () => {
      const glyph = glyphs[name];
      if (!glyph || !glyph.components || glyph.components.length === 0) return;
      const decomposed = decomposeGlyph(glyph, glyphs);
      await persistGlyphs([decomposed]);
      updateGlyphs((prev) => ({ ...prev, [decomposed.name]: decomposed }));
      setEditorGlyphName(name);
      setStatus({ kind: 'info', message: `Decomposed "${name}" to direct Mode A outlines.` });
    });

  const handleSendToAI = (name: string) =>
    run(async () => {
      if (!client) return;
      const glyph = glyphs[name];
      if (!glyph) throw new Error(`Glyph "${name}" is empty; assign or generate it first.`);
      const flattenWarnings: string[] = [];
      const contours = flattenGlyphContours(glyph, glyphs, flattenWarnings);
      if (contours.length === 0) throw new Error(`Glyph "${name}" has no outline to draw.`);
      const res = await client.drawGlyph({
        glyph: {
          name: glyph.name,
          advanceWidth: glyph.advanceWidth,
          contours,
          ...(glyph.unicodes ? { unicodes: glyph.unicodes } : {}),
        },
        unitsPerEm: metrics.unitsPerEm,
        aiEmSize: metrics.aiEmSize,
        ascender: metrics.ascender ?? undefined,
        descender: metrics.descender ?? undefined,
        xHeight: metrics.xHeight ?? undefined,
        capHeight: metrics.capHeight ?? undefined,
      });
      setBridgeWarnings([...new Set([...flattenWarnings, ...res.warnings])]);
      setStatus({
        kind: 'info',
        message: `Drew ${res.glyphName} onto ${res.artboardName} (${res.contourCount} contour(s), ${res.pointCount} point(s)).`,
      });
    });

  const handleGlyphChange = (updated: UfoGlyph) => {
    updateGlyphs((prev) => ({ ...prev, [updated.name]: updated }));
    setEditorGlyphName(updated.name);
    if (storeRef.current) {
      storeRef.current.saveGlyph(updated).catch((err) => {
        setStatus({ kind: 'error', message: describeError(err) });
      });
    }
  };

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
      const baseInfo = defaultFontInfo(metrics);
      const info: FontInfo = {
        ...baseInfo,
        ...fontInfo,
        unitsPerEm: metrics.unitsPerEm,
        ascender: fontInfo.ascender ?? metrics.ascender ?? 800,
        descender: fontInfo.descender ?? metrics.descender ?? -200,
        xHeight: fontInfo.xHeight ?? metrics.xHeight ?? 500,
        capHeight: fontInfo.capHeight ?? metrics.capHeight ?? 700,
        lib: {
          ...(baseInfo.lib ?? {}),
          ...(fontInfo.lib ?? {}),
          'com.scctlm.font': { aiEmSize: metrics.aiEmSize },
        },
      };
      const store = await UfoStore.create(fs, info, all);
      storeRef.current = store;
      updateGlyphs(merged);
      const state = kerningStore.getState();
      await store.saveGroups(state.groups);
      await store.saveKerning(state.kerning);
      const existingLib = await store.loadLib();
      await store.saveLib(withSavedProofingStrings(existingLib, state.proofingStrings) ?? {});
      kerningStore.consumeDirtyGlyphs();
      setLoadedGlyphName(loadedGlyph ? loadedGlyph.name : null);
      setEditorGlyphName(loadedGlyph ? loadedGlyph.name : null);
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
      storeRef.current = store;
      const doc = await store.toDocument();
      setFontInfo(doc.info);
      const map: Record<string, UfoGlyph> = {};
      for (const glyph of doc.glyphs) map[glyph.name] = glyph;
      const loadedKerning = await store.loadKerning();
      const loadedGroups = await store.loadGroups();
      const loadedLib = await store.loadLib();
      kerningStore.resetState({
        glyphs: map,
        kerning: loadedKerning,
        groups: loadedGroups,
        proofingStrings: parseSavedProofingStrings(loadedLib),
      });
      setSelectedPair(null);
      setSelectedGlyphName(null);
      setUnits([]);
      setLoadedGlyphName(doc.glyphs[0]?.name ?? null);
      setEditorGlyphName(doc.glyphs[0]?.name ?? null);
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

      <UnicodeGrid
        glyphs={glyphs}
        busy={busy}
        onAssignCell={handleAssignCell}
        onBatchAssign={handleBatchAssign}
        onGenerateVietnamese={handleGenerateVietnamese}
        onSendToAI={handleSendToAI}
        onDecompose={handleDecompose}
        onSelectGlyph={setEditorGlyphName}
      />

      <AnchorEditor glyph={editorGlyph} glyphs={glyphs} busy={busy} onSaveGlyph={handleGlyphChange} />

      <MastersManager
        axes={designAxes}
        masters={masterSnapshots.map((master) => ({
          name: master.name,
          styleName: master.styleName,
          location: master.location,
          glyphs: master.glyphs,
          groups: master.groups,
        }))}
        instances={designInstances}
        activeMaster={activeMasterName}
        compatibility={compatibilityReport}
        busy={busy}
        canUndo={fixerCanUndo}
        canRedo={fixerCanRedo}
        onAxesChange={handleAxesChange}
        onInstancesChange={handleInstancesChange}
        onSwitchMaster={handleSwitchMaster}
        onCloneMaster={handleCloneMaster}
        onRemoveMaster={handleRemoveMaster}
        onUpdateMasterLocation={handleUpdateMasterLocation}
        onAutoFix={handleAutoFix}
        onDecomposeAll={handleDecomposeAll}
        onPromoteLines={handlePromoteLines}
        onHarmonizeGroups={handleHarmonizeGroups}
        onHighlightInAi={handleHighlightInAi}
        onUndo={handleFixerUndo}
        onRedo={handleFixerRedo}
        onSaveProject={() => {
          void run(handleSaveProject);
        }}
        onLoadProject={() => {
          void run(handleLoadProject);
        }}
        canHighlightInAi={Boolean(client && docInfo)}
      />

      <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Proofing &amp; kerning</h2>
          <span className="text-[11px] text-neutral-500">
            {Object.keys(glyphs).length} glyph(s) · {Object.keys(kerningState.kerning).length} kern row(s)
          </span>
        </div>
        <div className="flex flex-wrap items-end gap-2 text-[11px] text-neutral-400">
          <label className="space-y-1">
            Font size
            <input
              type="number"
              min={8}
              max={240}
              value={proofingFontSize}
              onChange={(e) => setProofingFontSize(Math.max(8, Math.min(240, Number(e.target.value) || 8)))}
              className="w-16 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100 outline-none focus:border-sky-600"
            />
          </label>
          <label className="space-y-1">
            Zoom
            <select
              value={proofingZoom}
              onChange={(e) => setProofingZoom(Number(e.target.value))}
              className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100"
            >
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((zoom) => (
                <option key={zoom} value={zoom}>
                  {Math.round(zoom * 100)}%
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            Line height
            <input
              type="number"
              min={0.8}
              max={3}
              step={0.05}
              value={proofingLineHeight}
              onChange={(e) => setProofingLineHeight(Math.max(0.8, Math.min(3, Number(e.target.value) || 1.4)))}
              className="w-16 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100 outline-none focus:border-sky-600"
            />
          </label>
          <label className="space-y-1">
            Tracking
            <input
              type="number"
              step={1}
              value={proofingTracking}
              onChange={(e) => setProofingTracking(Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : 0)}
              className="w-16 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100 outline-none focus:border-sky-600"
            />
          </label>
          <label className="space-y-1">
            Mode
            <select
              value={proofingMode}
              onChange={(e) => setProofingMode(e.target.value === 'waterfall' ? 'waterfall' : 'paragraph')}
              className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100"
            >
              <option value="paragraph">Paragraph</option>
              <option value="waterfall">Waterfall</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => setProofingTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            className="rounded-md bg-neutral-700 px-2.5 py-1.5 text-xs font-medium hover:bg-neutral-600"
          >
            {proofingTheme === 'dark' ? 'Dark preview' : 'Light preview'}
          </button>
        </div>
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
          <ProofingCanvas
            glyphs={glyphs}
            kerning={kerningState.kerning}
            groups={kerningState.groups}
            variable={variableConfig}
            text={proofingText}
            unitsPerEm={metrics.unitsPerEm}
            ascender={metrics.ascender ?? undefined}
            descender={metrics.descender ?? undefined}
            fontSize={proofingFontSize * proofingZoom}
            lineHeight={proofingLineHeight}
            tracking={proofingTracking}
            theme={proofingTheme}
            mode={proofingMode}
            selectedPair={selectedPair}
            selectedGlyph={selectedGlyphName}
            onSelectPair={handleSelectPair}
            onSelectGlyph={setSelectedGlyphName}
            onSetPairKern={handleSetPairKern}
            onSetMetric={handleSetMetric}
            onBeginEdit={handleBeginEdit}
            onEndEdit={handleEndEdit}
            onUndo={handleUndo}
            onRedo={handleRedo}
          />
          <KerningInspector
            glyphs={glyphs}
            kerning={kerningState.kerning}
            groups={kerningState.groups}
            proofingStrings={kerningState.proofingStrings}
            text={proofingText}
            selectedPair={selectedPair}
            selectedGlyph={selectedGlyphName}
            canUndo={kerningStore.canUndo()}
            canRedo={kerningStore.canRedo()}
            onSelectText={setProofingText}
            onAddProofingString={handleAddProofingString}
            onRemoveProofingString={handleRemoveProofingString}
            onSelectPair={handleSelectPair}
            onSelectGlyph={setSelectedGlyphName}
            onSetPairKern={handleSetPairKern}
            onRemovePairKern={handleRemovePairKern}
            onSetGroupPairKern={handleSetGroupPairKern}
            onSetMetric={handleSetMetric}
            onAssignGlyphToGroup={handleAssignGlyphToGroup}
            onSetMetricLock={handleSetMetricLock}
            onUndo={handleUndo}
            onRedo={handleRedo}
          />
        </div>
      </section>

      <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">UFO v3 workspace</h2>
        <label className="block space-y-1 text-[11px] text-neutral-400">
          Workspace folder (.scctlm)
          <input
            value={workspacePath}
            onChange={(e) => {
              setWorkspacePath(e.target.value);
              storeRef.current = null;
            }}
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

      <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Static OTF export</h2>
          <span className="text-[11px] text-neutral-500">
            {Object.keys(glyphs).length} glyph(s) · {Object.keys(kerningState.groups).length} group(s)
          </span>
        </div>
        <p className="text-[11px] text-neutral-400">
          Compile the saved .scctlm workspace to a static CFF .otf with Vietnamese-safe vertical metrics,
          GPOS kern/mark/mkmk and GSUB ccmp. Use Dev Test Build to bypass Windows font locks and Illustrator&apos;s
          AdobeFnt*.lst cache.
        </p>
        <button
          type="button"
          onClick={() => setExportOpen(true)}
          disabled={busy}
          className="rounded-md bg-emerald-700 px-3 py-2 text-xs font-medium hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Export Static .otf…
        </button>
      </section>

      {exportOpen && (
        <ExportModal
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          glyphs={glyphs}
          fontInfo={fontInfo}
          workspacePath={workspacePath}
          designSpacePath={resolvedDesignSpacePath}
          projectRoot={workspacePath.trim() || undefined}
          axes={designAxes}
          instances={designInstances}
          onMetadataChange={setFontInfo}
          onSaveProject={handleSaveProject}
        />
      )}
    </div>
  );
}
