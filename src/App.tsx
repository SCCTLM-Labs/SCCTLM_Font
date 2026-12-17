import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { BridgeError, CepClient, extensionBaseDir } from './bridge/cep-client';
import { createCepFs, getCepNode } from './bridge/node-fs';
import { buildDirectGlyphFromPreset, buildDirectGlyphsFromUnits } from './core/batch-assign';
import { extractGuideMetrics, transformGlyphUnit, type GuideMetrics } from './core/coord-transform';
import {
  DEMO_DEFAULT_HEADLINE,
  buildDemoArtboardLayout,
  toDemoArtboardPayload,
} from './core/demo-artboard';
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

function findDemoProjectPath(): string | null {
  const node = getCepNode();
  if (!node) return null;
  const fs = node.require('fs') as { existsSync(path: string): boolean };
  const path = node.require('path') as {
    join(...parts: string[]): string;
    resolve(...parts: string[]): string;
  };
  const base = extensionBaseDir();
  const candidates: string[] = [];
  if (base) {
    candidates.push(path.join(base, 'fixtures', 'SCCTLM_TayViet_Demo.scctlm'));
    candidates.push(path.join(base, '..', 'fixtures', 'SCCTLM_TayViet_Demo.scctlm'));
    candidates.push(path.join(base, '..', '..', 'fixtures', 'SCCTLM_TayViet_Demo.scctlm'));
  }
  candidates.push(path.resolve('fixtures', 'SCCTLM_TayViet_Demo.scctlm'));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, 'metainfo.plist'))) return path.resolve(candidate);
    } catch {
      // Try the next candidate path.
    }
  }
  return null;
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
        return 'Chưa mở tài liệu Illustrator. Hãy mở một tài liệu trước.';
      case 'DOCUMENT_CHANGED':
        return 'Tài liệu Illustrator đang mở đã thay đổi. Bấm lại sau khi panel kết nối lại.';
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
    message: client ? 'Đang kết nối Illustrator…' : 'Mở panel trong Adobe Illustrator để dùng cầu nối.',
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
  const [activeTab, setActiveTab] = useState<'glyphs' | 'proofing' | 'masters' | 'workspace'>('glyphs');
  const [demoHeadline, setDemoHeadline] = useState(DEMO_DEFAULT_HEADLINE);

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
            ? `Đã kết nối Illustrator ${res.version} — ${res.document.name}`
            : `Đã kết nối Illustrator ${res.version} — chưa mở tài liệu`,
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
    if (!target) throw new Error('Đường dẫn workspace đang trống.');
    const node = getCepNode();
    if (!node) throw new Error('Thao tác workspace cần CEP Node runtime (mở trong Illustrator).');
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
          setStatus({ kind: 'info', message: 'Không cần thay đổi tương thích.' });
          return;
        }
        if (result.changedGroups) {
          setStatus({
            kind: 'info',
            message: `Đã đồng bộ groups.plist cho ${masterSnapshotsRef.current.length} master. Đã lưu snapshot để Hoàn tác.`,
          });
        } else {
          setStatus({
            kind: 'info',
            message: `Đã sửa tương thích ${result.changedGlyphs.length} glyph. Đã lưu snapshot để Hoàn tác.`,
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
        setStatus({ kind: 'info', message: 'Đã khôi phục snapshot tương thích trước đó.' });
      }
    });
  }, [refreshFixerFlags, run]);
  const handleFixerRedo = useCallback(() => {
    void run(async () => {
      if (await fixerRef.current?.redo()) {
        refreshFixerFlags();
        setStatus({ kind: 'info', message: 'Đã áp dụng lại bản sửa tương thích.' });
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
      setStatus({ kind: 'info', message: `Đã chuyển master đang chọn sang ${target.styleName || target.name}.` });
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
        message: `Đã nhân bản "${activeMaster.styleName || activeMaster.name}" thành master "${styleName}" (glyph được sao chép làm điểm khởi đầu).`,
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
      setStatus({ kind: 'info', message: `Đã xóa master "${name}".` });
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
    if (!projectRoot) throw new Error('Đường dẫn workspace đang trống.');
    if (!getCepNode()) throw new Error('Lưu dự án cần CEP Node runtime (mở trong Illustrator).');
    const current = masterSnapshotsRef.current;
    if (current.length === 0) throw new Error('Không có master nào để lưu.');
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
      message: `Đã lưu font.designspace + ${updatedMasters.length} UFO master vào ${projectRoot}`,
    });
  }, [workspacePath, designAxes, designInstances, fontInfo, metrics.unitsPerEm, kerningStore]);

  const handleLoadProject = useCallback(async (): Promise<void> => {
    const projectRoot = workspacePath.trim();
    if (!projectRoot) throw new Error('Đường dẫn workspace đang trống.');
    if (!getCepNode()) throw new Error('Mở dự án cần CEP Node runtime (mở trong Illustrator).');
    const rootFs = createCepFs(projectRoot);
    if (!(await rootFs.exists('font.designspace'))) {
      throw new Error(`Không tìm thấy font.designspace trong ${projectRoot}`);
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
    if (loadedMasters.length === 0) throw new Error('DesignSpace không có source nào.');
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
      message: `Đã mở font.designspace + ${loadedMasters.length} master từ ${projectRoot}`,
    });
  }, [workspacePath, kerningStore]);

  const handleHighlightInAi = useCallback(
    (glyphName: string) =>
      run(async () => {
        if (!client) throw new Error('Cần cầu nối Illustrator để đánh dấu lỗi.');
        const activeGlyph = glyphs[glyphName];
        if (!activeGlyph) throw new Error(`Glyph "${glyphName}" trống trong master đang chọn.`);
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
          message: `Đã đánh dấu ${res.contourCount} đường bao lệch trên ${res.layerName} (${res.artboardName}).`,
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
      if (!unit) throw new Error('Hãy chọn nét vẽ trong Illustrator trước (PathItem, CompoundPathItem hoặc GroupItem).');
      const built = buildDirectGlyphFromPreset(unit, entry, metrics);
      await persistGlyphs([built.glyph]);
      updateGlyphs((prev) => ({ ...prev, [built.glyph.name]: built.glyph }));
      setEditorGlyphName(built.glyph.name);
      setLoadedGlyphName(built.glyph.name);
      setBridgeWarnings((prev) => [...new Set([...prev, ...built.warnings])]);
      setStatus({
        kind: 'info',
        message: `Đã gán "${built.glyph.name}" từ vùng chọn Illustrator thành outline Mode A trực tiếp.`,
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
        throw new Error('Chưa gán glyph nào: hãy chọn nét vẽ và nhập chuỗi ký tự khớp.');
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
        message: `Đã gán hàng loạt ${result.glyphs.length} glyph theo từng hàng từ vùng chọn Illustrator.`,
      });
    });

  const handleGenerateVietnamese = () =>
    run(async () => {
      const store = await ensureStore();
      const result = await generateVietnameseInStore(store);
      const doc = await store.toDocument();
      updateGlyphs(glyphMapFromList(doc.glyphs));
      setBridgeWarnings(result.warnings);
      const parts = [`Đã tạo ${result.savedNames.length} glyph thành phần Tiếng Việt`];
      if (result.preservedDirect.length > 0) parts.push(`giữ nguyên ${result.preservedDirect.length} glyph trực tiếp`);
      if (result.skipped.length > 0) parts.push(`bỏ qua ${result.skipped.length} (xem cảnh báo)`);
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
      setStatus({ kind: 'info', message: `Đã tách "${name}" thành outline Mode A trực tiếp.` });
    });

  const handleSendToAI = (name: string) =>
    run(async () => {
      if (!client) return;
      const glyph = glyphs[name];
      if (!glyph) throw new Error(`Glyph "${name}" trống; hãy gán hoặc tạo trước.`);
      const flattenWarnings: string[] = [];
      const contours = flattenGlyphContours(glyph, glyphs, flattenWarnings);
      if (contours.length === 0) throw new Error(`Glyph "${name}" không có outline để vẽ.`);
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
        message: `Đã vẽ ${res.glyphName} lên ${res.artboardName} (${res.contourCount} đường bao, ${res.pointCount} điểm).`,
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
            ? `Đã tạo guides: ${res.created.join(', ')}`
            : 'Các guide SCCTLM_Guides đã tồn tại đầy đủ.',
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
      if (res.units.length === 0) combined.push('Không tìm thấy path, compound path hoặc group nào trong vùng chọn.');
      setBridgeWarnings(combined);
      setStatus({
        kind: 'info',
        message: `Đã chọn ${res.selectionCount} mục; trích xuất ${res.units.length} đơn vị glyph.`,
      });
    });

  const handleSave = () =>
    run(async () => {
      const target = workspacePath.trim();
      if (!target) throw new Error('Đường dẫn workspace đang trống.');
      const node = getCepNode();
      if (!node) throw new Error('Lưu cần CEP Node runtime (mở trong Illustrator).');
      const merged: Record<string, UfoGlyph> = { ...glyphs };
      if (loadedGlyph) merged[loadedGlyph.name] = loadedGlyph;
      const all = Object.values(merged);
      if (all.length === 0) throw new Error('Chưa có gì để lưu: hãy nhập glyph hoặc mở workspace trước.');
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
      setStatus({ kind: 'info', message: `Đã lưu ${all.length} glyph vào ${target}` });
    });

  const handleLoad = () =>
    run(async () => {
      const target = workspacePath.trim();
      if (!target) throw new Error('Đường dẫn workspace đang trống.');
      const node = getCepNode();
      if (!node) throw new Error('Mở cần CEP Node runtime (mở trong Illustrator).');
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
      setStatus({ kind: 'info', message: `Đã mở ${doc.glyphs.length} glyph từ ${target}` });
    });

  const handleLoadDemo = () =>
    run(async () => {
      const demoPath = findDemoProjectPath();
      if (!demoPath) {
        throw new Error('Không tìm thấy fixtures/SCCTLM_TayViet_Demo.scctlm. Chạy scripts/build-demo-font.py rồi npm run build.');
      }
      if (!getCepNode()) throw new Error('Nạp font demo cần CEP Node runtime (mở trong Illustrator).');
      const fs = createCepFs(demoPath);
      const store = await UfoStore.open(fs);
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
      storeRef.current = store;
      masterStoresRef.current = new Map();
      const regularMaster: AppMaster = {
        name: doc.info.styleName || 'Regular',
        styleName: doc.info.styleName || 'Regular',
        location: defaultLocation(designAxes),
        glyphs: map,
        groups: loadedGroups,
        kerning: loadedKerning,
        ufoRelPath: '.',
      };
      let loadedMasters: AppMaster[] = [regularMaster];
      try {
        const ds = await readDesignSpace(fs, 'font.designspace');
        const extra: AppMaster[] = [];
        for (const source of ds.sources) {
          try {
            const masterStore = await UfoStore.open(
              createCepFs(cepJoin(demoPath, ...source.filename.split('/'))),
            );
            const masterDoc = await masterStore.toDocument();
            const masterMap: Record<string, UfoGlyph> = {};
            for (const glyph of masterDoc.glyphs) masterMap[glyph.name] = glyph;
            extra.push({
              name: source.name,
              styleName: source.styleName || masterDoc.info.styleName || source.name,
              location: { ...source.location },
              glyphs: masterMap,
              groups: await masterStore.loadGroups(),
              kerning: await masterStore.loadKerning(),
              ufoRelPath: source.filename,
            });
          } catch {
            // Optional master; keep loading the rest of the project.
          }
        }
        if (extra.length > 0) {
          setDesignAxes(ds.axes.map((axis) => ({ ...axis })));
          setDesignInstances(
            ds.instances.map((instance) => ({ ...instance, location: { ...instance.location } })),
          );
          loadedMasters = [...extra, regularMaster];
        }
      } catch {
        // Plain UFO demo without font.designspace still loads the Regular master.
      }
      setMasters(loadedMasters);
      setActiveMasterName(regularMaster.name);
      setWorkspacePath(demoPath);
      setSelectedPair(null);
      setSelectedGlyphName(null);
      setUnits([]);
      const first = doc.glyphs.find((glyph) => glyph.name === 'A') ?? doc.glyphs[0] ?? null;
      setLoadedGlyphName(first?.name ?? null);
      setEditorGlyphName(first?.name ?? null);
      if (first) {
        setGlyphName(first.name);
        if (first.unicodes && first.unicodes.length > 0) {
          setUnicodeHex(first.unicodes[0].toString(16).toUpperCase().padStart(4, '0'));
        }
      }
      setBridgeWarnings([]);
      setStatus({
        kind: 'info',
        message: `Đã nạp ${doc.info.familyName || 'font demo'} — ${doc.glyphs.length} glyph, ${Object.keys(loadedKerning).length} dòng kern.`,
      });
    });

  const handleDrawDemoArtboard = () =>
    run(async () => {
      if (!client) throw new Error('Cần cầu nối Illustrator để tạo artboard demo.');
      if (Object.keys(glyphs).length === 0) {
        throw new Error('Chưa có glyph nào để tạo artboard demo. Hãy nạp font demo hoặc vẽ glyph trước.');
      }
      const layout = buildDemoArtboardLayout({
        glyphs,
        kerning: kerningState.kerning,
        groups: kerningState.groups,
        fontInfo,
        unitsPerEm: metrics.unitsPerEm || fontInfo.unitsPerEm || 1000,
        ascender: metrics.ascender ?? fontInfo.ascender ?? 800,
        descender: metrics.descender ?? fontInfo.descender ?? -200,
        xHeight: metrics.xHeight ?? fontInfo.xHeight ?? 520,
        capHeight: metrics.capHeight ?? fontInfo.capHeight ?? 700,
        headline: demoHeadline,
      });
      const res = await client.drawDemoArtboard(toDemoArtboardPayload(layout));
      setBridgeWarnings([...new Set([...layout.warnings, ...res.warnings])]);
      setStatus({
        kind: 'info',
        message: `Đã tạo Artboard Demo ${res.artboardName} (${res.shapeCount} đối tượng, ${res.contourCount} đường bao, ${res.pointCount} điểm).`,
      });
    });

  const buttonsDisabled = busy || !client;
  const glyphCount = Object.keys(glyphs).length;
  const kernRowCount = Object.keys(kerningState.kerning).length;
  const exportLabel = fontInfo.familyName;

  const tabs: Array<{ id: typeof activeTab; label: string; count?: number }> = [
    { id: 'glyphs', label: 'Ký tự', count: glyphCount },
    { id: 'proofing', label: 'Soi & Kerning' },
    { id: 'masters', label: 'Masters', count: masterSnapshots.length },
    { id: 'workspace', label: 'Dự án' },
  ];

  const renderTabIcon = (id: typeof activeTab) => {
    switch (id) {
      case 'glyphs':
        return (
          <svg className="tab-ic" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
          </svg>
        );
      case 'proofing':
        return (
          <svg className="tab-ic" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7V4h16v3" />
            <path d="M9 20h6" />
            <path d="M12 4v16" />
          </svg>
        );
      case 'masters':
        return (
          <svg className="tab-ic" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 6h10" />
            <path d="M18 6h2" />
            <circle cx="16" cy="6" r="2" />
            <path d="M4 12h2" />
            <path d="M10 12h10" />
            <circle cx="8" cy="12" r="2" />
            <path d="M4 18h8" />
            <path d="M16 18h4" />
            <circle cx="14" cy="18" r="2" />
          </svg>
        );
      default:
        return (
          <svg className="tab-ic" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 15V3" />
            <path d="m7 10 5 5 5-5" />
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          </svg>
        );
    }
  };

  return (
    <div className="app-shell">
      <header className="brand">
        <span className="brand-mark" aria-hidden="true">F</span>
        <span className="wordmark">
          SCCTLM <b>Font</b>
        </span>
        {version && <span className="version-chip">AI {version}</span>}
        <span
          className={`status-dot ${status.kind === 'error' ? 'is-error' : client ? 'is-on' : ''}`}
          title={client ? (docInfo ? `Đã kết nối — ${docInfo.name}` : 'Đã kết nối — chưa mở tài liệu') : 'Ngoài Illustrator'}
        />
        <span className="doc-chip">
          {docInfo ? (
            <>
              <span className="muted">Tài liệu</span> <b>{docInfo.name}</b>
            </>
          ) : (
            <span>Chưa mở tài liệu</span>
          )}
        </span>
      </header>

      <div className="status-banner" data-kind={status.kind} role="status">
        {status.message}
      </div>

      <div className="workspace-bar">
        <span className="ws-label">Master</span>
        <select
          className="sc-select ws-master"
          value={activeMasterName}
          onChange={(e) => handleSwitchMaster(e.target.value)}
          aria-label="Master đang chọn"
          disabled={busy}
        >
          {masterSnapshots.map((master) => (
            <option key={master.name} value={master.name}>
              {master.styleName || master.name}
            </option>
          ))}
        </select>
        <span className="ws-metric">
          {glyphCount} glyph · {kernRowCount} dòng kern
        </span>
        <span className="bar-spacer" />
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => setExportOpen(true)}
          disabled={busy}
        >
          Xuất font…
        </button>
      </div>

      <nav className="tabs" role="tablist" aria-label="Không gian làm việc SCCTLM Font">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`tab ${activeTab === tab.id ? 'on' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {renderTabIcon(tab.id)}
            <span>{tab.label}</span>
            {tab.count !== undefined && <span className="tab-count">{tab.count}</span>}
          </button>
        ))}
      </nav>

      {activeTab === 'glyphs' && (
        <div className="glyphs-workspace" role="tabpanel" aria-label="Không gian Ký tự">
          <section className="sc-card bridge-panel glyphs-bridge">
            <div className="sc-card-head">
              <h2 className="sc-card-title">Cầu nối Illustrator</h2>
              {docInfo ? (
                <span className="badge badge-green">
                  <span className="dot direct" />
                  {docInfo.name}
                </span>
              ) : (
                <span className="badge badge-muted">
                  <span className="dot empty" />
                  Chưa mở tài liệu
                </span>
              )}
            </div>
            <div className="sc-stack sc-stack-md">
              <div className="sc-row bridge-actions">
                <button
                  type="button"
                  onClick={handleCreateGuides}
                  disabled={buttonsDisabled}
                  className="btn"
                >
                  Tạo Guides
                </button>
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={buttonsDisabled}
                  className="btn btn-blue"
                >
                  Lấy nét đang chọn
                </button>
              </div>
              <div className="sc-grid-2">
                <label className="field">
                  <span className="field-label">Tên glyph</span>
                  <input
                    value={glyphName}
                    onChange={(e) => setGlyphName(e.target.value)}
                    className="sc-input"
                  />
                </label>
                <label className="field">
                  <span className="field-label">Unicode hex</span>
                  <input
                    value={unicodeHex}
                    onChange={(e) => setUnicodeHex(e.target.value)}
                    placeholder="0041"
                    spellCheck={false}
                    className="sc-input mono"
                  />
                </label>
              </div>
              {units.length > 1 && (
                <label className="field">
                  <span className="field-label">Đơn vị glyph đang chọn</span>
                  <select
                    value={selectedUnit}
                    onChange={(e) => setSelectedUnit(Number(e.target.value))}
                    className="sc-select"
                  >
                    {units.map((unit, index) => (
                      <option key={index} value={index}>
                        #{index + 1} {unit.kind}
                        {unit.name ? ` — ${unit.name}` : ''} ({unit.contours.length} đường bao)
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {guides.length > 0 && (
                <p className="guides-summary">
                  Guides: {guides.map((g) => g.name).join(', ')} · tỉ lệ {metrics.scale.toFixed(2)} · baseline {metrics.baselineY}
                </p>
              )}
            </div>
          </section>

          <div className="glyphs-grid">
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
          </div>

          <div className="glyphs-anchor">
            <AnchorEditor glyph={editorGlyph} glyphs={glyphs} busy={busy} onSaveGlyph={handleGlyphChange} />
          </div>

          <section className="sc-card glyphs-outline">
            <div className="sc-card-head">
              <h2 className="sc-card-title">Xem trước outline</h2>
              {loadedGlyph && <span className="badge badge-muted mono">{loadedGlyph.name}</span>}
            </div>
            <OutlinePreview glyph={loadedGlyph} />
            {warnings.length > 0 && (
              <ul className="warn-list" style={{ marginTop: 8 }}>
                {warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {activeTab === 'proofing' && (
        <div className="app-panel" role="tabpanel" aria-label="Không gian Soi & Kerning">
          <section className="sc-card">
            <div className="sc-card-head">
              <h2 className="sc-card-title">Soi &amp; Kerning</h2>
              <span className="ws-metric">
                {glyphCount} glyph · {kernRowCount} dòng kern
              </span>
            </div>
            <div className="proofing-toolbar">
              <label className="field">
                <span className="field-label">Cỡ chữ</span>
                <input
                  type="number"
                  min={8}
                  max={240}
                  value={proofingFontSize}
                  onChange={(e) => setProofingFontSize(Math.max(8, Math.min(240, Number(e.target.value) || 8)))}
                  className="sc-input sc-number"
                />
              </label>
              <label className="field field-zoom">
                <span className="field-label">Zoom</span>
                <select
                  value={proofingZoom}
                  onChange={(e) => setProofingZoom(Number(e.target.value))}
                  className="sc-select"
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((zoom) => (
                    <option key={zoom} value={zoom}>
                      {Math.round(zoom * 100)}%
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Giãn dòng</span>
                <input
                  type="number"
                  min={0.8}
                  max={3}
                  step={0.05}
                  value={proofingLineHeight}
                  onChange={(e) => setProofingLineHeight(Math.max(0.8, Math.min(3, Number(e.target.value) || 1.4)))}
                  className="sc-input sc-number"
                />
              </label>
              <label className="field">
                <span className="field-label">Tracking</span>
                <input
                  type="number"
                  step={1}
                  value={proofingTracking}
                  onChange={(e) => setProofingTracking(Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : 0)}
                  className="sc-input sc-number"
                />
              </label>
              <div className="field">
                <span className="field-label">Chế độ</span>
                <div className="seg seg-sm" role="group" aria-label="Chế độ soi chữ">
                  <button
                    type="button"
                    className={`seg-btn ${proofingMode === 'paragraph' ? 'on' : ''}`}
                    aria-pressed={proofingMode === 'paragraph'}
                    onClick={() => setProofingMode('paragraph')}
                  >
                    Đoạn văn
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${proofingMode === 'waterfall' ? 'on' : ''}`}
                    aria-pressed={proofingMode === 'waterfall'}
                    onClick={() => setProofingMode('waterfall')}
                  >
                    Waterfall
                  </button>
                </div>
              </div>
              <div className="field">
                <span className="field-label">Nền soi chữ</span>
                <div className="seg seg-sm" role="group" aria-label="Nền soi chữ">
                  <button
                    type="button"
                    className={`seg-btn ${proofingTheme === 'dark' ? 'on' : ''}`}
                    aria-pressed={proofingTheme === 'dark'}
                    onClick={() => setProofingTheme('dark')}
                  >
                    Tối
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${proofingTheme === 'light' ? 'on' : ''}`}
                    aria-pressed={proofingTheme === 'light'}
                    onClick={() => setProofingTheme('light')}
                  >
                    Sáng
                  </button>
                </div>
              </div>
            </div>
            <div className="proofing-toolbar demo-artboard-bar">
              <label className="field demo-headline-field">
                <span className="field-label">Tiêu đề Artboard Demo</span>
                <input
                  value={demoHeadline}
                  onChange={(e) => setDemoHeadline(e.target.value)}
                  placeholder={DEMO_DEFAULT_HEADLINE}
                  spellCheck={false}
                  className="sc-input"
                />
              </label>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleDrawDemoArtboard}
                disabled={busy || !client}
                title="Tạo artboard SCCTLM_Demo_Specimen trong tài liệu Illustrator hiện tại"
              >
                Tạo Artboard Demo
              </button>
            </div>
          </section>
          <div className="proofing-layout">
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
            <section className="sc-card">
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
            </section>
          </div>
        </div>
      )}

      {activeTab === 'masters' && (
        <div className="app-panel" role="tabpanel" aria-label="Không gian Masters và trục biến thiên">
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
        </div>
      )}

      {activeTab === 'workspace' && (
        <div className="app-panel" role="tabpanel" aria-label="Dự án và xuất font">
          <section className="sc-card">
            <div className="sc-card-head">
              <h2 className="sc-card-title">Workspace UFO v3</h2>
              <span className="badge badge-muted">{glyphCount} glyph</span>
            </div>
            <div className="sc-stack sc-stack-md">
              <label className="field">
                <span className="field-label">Thư mục workspace (.scctlm)</span>
                <input
                  value={workspacePath}
                  onChange={(e) => {
                    setWorkspacePath(e.target.value);
                    storeRef.current = null;
                  }}
                  spellCheck={false}
                  className="sc-input workspace-path-input"
                />
              </label>
              <div className="sc-row sc-row-between">
                <div className="sc-row sc-row-tight">
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={busy || !getCepNode()}
                    className="btn btn-primary"
                  >
                    Lưu .scctlm
                  </button>
                  <button
                    type="button"
                    onClick={handleLoad}
                    disabled={busy || !getCepNode()}
                    className="btn"
                  >
                    Mở .scctlm
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadDemo}
                    disabled={busy || !getCepNode()}
                    className="btn btn-blue"
                    title="Nạp fixtures/SCCTLM_TayViet_Demo.scctlm (Regular + Light/Bold masters)"
                  >
                    Nạp Font Demo
                  </button>
                </div>
                <span className="ws-metric">{glyphCount} glyph trong workspace</span>
              </div>
            </div>
          </section>

          <section className="sc-card">
            <div className="sc-card-head">
              <h2 className="sc-card-title">Xuất OTF tĩnh</h2>
              <span className="badge badge-muted">
                {glyphCount} glyph · {Object.keys(kerningState.groups).length} nhóm
              </span>
            </div>
            <div className="sc-stack sc-stack-md">
              <p className="export-note">
                Biên dịch workspace .scctlm đã lưu thành OTF CFF tĩnh với metric dọc an toàn tiếng Việt,
                GPOS kern/mark/mkmk và GSUB ccmp. Dùng Bản test nhanh (Dev) để tránh khóa font Windows và
                cache AdobeFnt*.lst của Illustrator.
              </p>
              <div className="export-cta-row">
                <button
                  type="button"
                  onClick={() => setExportOpen(true)}
                  disabled={busy}
                  className="btn btn-primary btn-lg"
                >
                  Xuất OTF tĩnh…
                </button>
                <span className="fs-xs muted">Family: {exportLabel}</span>
              </div>
            </div>
          </section>
        </div>
      )}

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
