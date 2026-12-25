import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { BridgeError, CepClient, extensionBaseDir } from './bridge/cep-client';
import { createCepFs, getCepNode } from './bridge/node-fs';
import { claimPanelKeys } from './bridge/key-interest';
import { createOsActions } from './bridge/os-actions';
import { glyphWatch } from './bridge/glyph-watch';
import { lastProject, pickFolder, rememberProject } from './bridge/project-location';
import { DocumentTracker, onDocumentActivate, ownerOfFile, samePath, type GlyphFileOwner } from './bridge/document-watch';
import {
  buildDirectGlyphFromPreset,
  buildDirectGlyphFromUnit,
  buildDirectGlyphsFromNames,
  buildDirectGlyphsFromUnits,
  codepointFromObjectName,
} from './core/batch-assign';
import { artboardMetrics, GLYPH_ARTBOARD_LAYOUT, readSpaceGlyph, sameOutline } from './core/artboard-layout';
import { createAutoFit, extractGuideMetrics, transformGlyphUnit, type GuideMetrics } from './core/coord-transform';
import {
  DEMO_DEFAULT_HEADLINE,
  buildDemoArtboardLayout,
  toDemoArtboardPayload,
} from './core/demo-artboard';
import { decomposeGlyph, flattenGlyphContours, generateVietnameseInStore } from './core/diacritic-composer';
import {
  accentsFromArtboard,
  dependentsOf,
  followBaseWidths,
  isBaseLetter,
  isLinkedGlyph,
  linkDependents,
  linkToBases,
} from './core/base-link';
import { syncMark } from './core/mark-sync';
import { adjustUpperMarks, type MarkAdjust } from './core/mark-scale';
import { masterNameError } from './core/master-name';
import { VietnameseTab } from './ui/VietnameseTab';
import { alternateOf, nextAlternateName } from './core/alternates';
import { italicStyleName, measure, planTransform, transformGlyphs, type TransformRequest, type Zones } from './core/transform';
import { SetSidebar, type MarkId } from './ui/SetSidebar';
import { WarningList } from './ui/WarningList';
import { UpdateButton, UpdateCard } from './ui/UpdateCard';
import { getLang, setLang, tr, type Lang } from './ui/i18n';
import { ALL_SET_FILES, masterFolderName, glyphFilePath, groupBySetFile, legacyGlyphFilePath, setFileOf } from './core/glyph-files';
import { autoKernGroups, kernTarget, suggestKerning } from './core/kern-tools';
import { autoSpace, suggestStemGap } from './core/auto-space';
import { backupProject } from './bridge/backup';
import type { ReadGlyphArtboardsResult } from './bridge/cep-client';
import { getUnicodePresetsForCategory , type UnicodeCategoryId } from './data/unicode-presets';
import {
  DEFAULT_WEIGHT_AXIS,
  limitAxesToMasters,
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
  autoFixWorkspaceState,
  buildMismatchHighlightPayload,
  checkCompatibility,
  type CompatibilityFixResult,
  type CompatibilityReport,
  type MasterWorkspaceState,
  type FixerPersistChanges,
} from './core/compatibility-checker';
import { keepContourOrder, matchGlyph, matchSummary } from './core/variable-match';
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
    candidates.push(path.join(base, 'fixtures', 'SCCTLM_Demo.scctlm'));
    candidates.push(path.join(base, '..', 'fixtures', 'SCCTLM_Demo.scctlm'));
    candidates.push(path.join(base, '..', '..', 'fixtures', 'SCCTLM_Demo.scctlm'));
  }
  candidates.push(path.resolve('fixtures', 'SCCTLM_Demo.scctlm'));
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

function fontZones(info: FontInfo): Zones {
  return {
    unitsPerEm: info.unitsPerEm,
    xHeight: info.xHeight ?? info.unitsPerEm * 0.5,
    capHeight: info.capHeight ?? info.unitsPerEm * 0.7,
    ascender: info.ascender ?? info.unitsPerEm * 0.8,
    descender: info.descender ?? -info.unitsPerEm * 0.2,
  };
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
  // Folder the current data was saved to or opened from.
  const [projectPath, setProjectPath] = useState<string | null>(null);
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
  // In-panel confirmation: window.confirm opens as an unusable minimized stub in CEP on Windows.
  const [confirmBox, setConfirmBox] = useState<{ message: string; resolve(ok: boolean): void } | null>(null);
  const askConfirm = (message: string) =>
    new Promise<boolean>((resolve) => setConfirmBox({ message, resolve }));
  const answerConfirm = (ok: boolean) => {
    confirmBox?.resolve(ok);
    setConfirmBox(null);
  };
  // Straight-side gap typed in the auto-spacing form; null while closed.
  const [spacing, setSpacing] = useState<string | null>(null);
  // "Mới…" form; null while closed.
  const [newFont, setNewFont] = useState<{ family: string; style: string } | null>(null);
  const [lang, setLanguage] = useState<Lang>(getLang);
  const pickLang = (next: Lang) => {
    setLang(next);
    setLanguage(next);
  };
  const [activeTab, setActiveTab] = useState<'glyphs' | 'vi' | 'proofing' | 'masters' | 'workspace'>('glyphs');
  // The drawing tab shows a character set ('glyphs') or one mark's letters ('vi').
  const [category, setCategory] = useState<UnicodeCategoryId>('vietnamese');
  const [mark, setMark] = useState<MarkId>('acutecomb');
  const pickCategory = useCallback((id: UnicodeCategoryId) => {
    setCategory(id);
    setActiveTab('glyphs');
  }, []);
  const [demoHeadline, setDemoHeadline] = useState(DEMO_DEFAULT_HEADLINE);
  const [autoFit, setAutoFit] = useState(true);

  const metrics = useMemo(() => extractGuideMetrics(guides), [guides]);
  const fit = useMemo(() => createAutoFit(units, metrics, autoFit), [units, metrics, autoFit]);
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
  const zones = useMemo(() => fontZones(fontInfo), [fontInfo]);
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
    return buildUfoGlyph(unit, glyphName, unicodeHex, fit.resolve(unit));
  }, [units, selectedUnit, glyphName, unicodeHex, fit]);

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
    // In a multi-master project a master without a store has not been saved yet;
    // opening the project root here would write into the wrong UFO.
    if (masterStoresRef.current.size > 0) throw new Error('Master này chưa được lưu. Hãy bấm Lưu… trước.');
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
    // A new, never-saved font has no folder yet: keep it in memory until "Lưu…".
    if (!storeRef.current && (masterStoresRef.current.size > 0 || !workspacePath.trim())) return;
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

  // Dragging on the canvas edits the pair in force, or the group pair, so accented letters follow.
  const handleCanvasKern = useCallback(
    (left: string, right: string, value: number) => {
      const state = kerningStore.getState();
      handleSetPairKern(...kernTarget(left, right, state.kerning, state.groups), value);
    },
    [kerningStore, handleSetPairKern],
  );
  const [kernOnly, setKernOnly] = useState(true);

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

  // Why each glyph that cannot interpolate yet does not; null while there is only one master.
  const mismatches = useMemo(() => {
    if (!compatibilityReport) return null;
    const masters = captureMasters();
    return Object.fromEntries(
      compatibilityReport.incompatibleGlyphs.map((name) => [name, matchGlyph(name, masters).details]),
    );
  }, [compatibilityReport, captureMasters]);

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
  /** Auto-Fix for one glyph from the Draw tab, saying straight away whether it now matches. */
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
    async (name: string, styleName: string, location: Record<string, number>, request: TransformRequest | null) => {
      const current = captureMasters();
      const activeMaster =
        current.find((master) => master.name === activeMasterNameRef.current) ?? current[0];
      if (!activeMaster) return;
      const zones = fontZones(fontInfo);
      // The same change for every master, each measured on its own letters.
      const reshape = (master: AppMaster, only?: ReadonlySet<string>) =>
        transformGlyphs(master.glyphs, zones, planTransform(request!, measure(master.glyphs, zones)), only);
      const warn = (names: string[]) =>
        names.length ? ` Nên xem lại ${names.length} chữ bị bí nét: ${names.slice(0, 8).join(', ')}.` : '';

      if (request?.slant) {
        const ok = await askConfirm(
          'Tạo font nghiêng từ font này? Font đang mở sẽ được đóng, phần chưa bấm Lưu… sẽ mất.',
        );
        if (!ok) return;
        const suspects = new Set<string>();
        const slanted = current.map((master) => {
          const result = reshape(master);
          result.suspects.forEach((glyph) => suspects.add(glyph));
          const style = italicStyleName(master.styleName || master.name);
          return { ...master, name: style, styleName: style, glyphs: result.glyphs, ufoRelPath: undefined };
        });
        const shown = slanted[current.indexOf(activeMaster)]!;
        storeRef.current = null;
        masterStoresRef.current = new Map();
        fixerRef.current = null;
        setFixerCanUndo(false);
        setFixerCanRedo(false);
        setProjectPath(null);
        setWorkspacePath('');
        setDesignInstances((prev) =>
          prev.map((instance) => ({
            ...instance,
            name: italicStyleName(instance.name),
            styleName: italicStyleName(instance.styleName),
            filename: undefined,
          })),
        );
        setMasters(slanted);
        setActiveMasterName(shown.name);
        setFontInfo((prev) => ({ ...prev, styleName: shown.styleName, italicAngle: -request.slant }));
        kerningStore.resetState({
          glyphs: shown.glyphs,
          kerning: shown.kerning,
          groups: shown.groups,
          proofingStrings: kerningStore.getState().proofingStrings,
        });
        setCompatibilityReport(null);
        setUnits([]);
        setStatus({
          kind: 'info',
          message: `Đã tạo font nghiêng ${request.slant}° (chưa lưu). Bấm Lưu… và chọn một thư mục MỚI để không đè lên font thẳng.${warn([...suspects])}`,
        });
        return;
      }

      let only: Set<string> | undefined;
      if (request?.scope === 'set') only = new Set(getUnicodePresetsForCategory(category).map((entry) => entry.glyphName));
      if (request?.scope === 'glyph') only = new Set(editorGlyphName ? [editorGlyphName] : []);
      const reshaped = request ? reshape(activeMaster, only) : null;
      const normalized: Record<string, number> = {};
      for (const axis of designAxes) normalized[axis.tag] = location[axis.tag] ?? axis.default;
      const clone: AppMaster = {
        name,
        styleName,
        location: normalized,
        glyphs: reshaped ? reshaped.glyphs : cloneRecord(activeMaster.glyphs),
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
        message: `Đã nhân bản "${activeMaster.styleName || activeMaster.name}" thành master "${styleName}" (${reshaped ? 'đã biến đổi nét' : 'glyph được sao chép làm điểm khởi đầu'}). Bấm Lưu… để ghi master mới ra đĩa.${warn(reshaped?.suspects ?? [])}`,
      });
    },
    [captureMasters, designAxes, kerningStore, fontInfo, category, editorGlyphName],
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

  const bindProject = useCallback((path: string): void => {
    setProjectPath(path);
    setWorkspacePath(path);
    rememberProject(path);
  }, []);

  const handleSaveProject = useCallback(async (rootPath?: string): Promise<void> => {
    const projectRoot = (rootPath ?? workspacePath).trim();
    if (!projectRoot) throw new Error('Đường dẫn workspace đang trống.');
    if (!getCepNode()) throw new Error('Lưu dự án cần CEP Node runtime (mở trong Illustrator).');
    const current = masterSnapshotsRef.current;
    if (current.every((master) => Object.keys(master.glyphs).length === 0)) {
      throw new Error('Chưa có glyph nào để lưu (tránh ghi đè dự án cũ bằng dự án trống).');
    }
    const rootFs = createCepFs(projectRoot);
    backupProject(projectRoot);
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
    bindProject(projectRoot);
    const count = updatedMasters.reduce((sum, master) => sum + Object.keys(master.glyphs).length, 0);
    setStatus({
      kind: 'info',
      message: `Đã lưu ${count} glyph lúc ${new Date().toLocaleTimeString('vi-VN')} vào ${projectRoot}`,
    });
  }, [workspacePath, designAxes, designInstances, fontInfo, metrics.unitsPerEm, kerningStore, bindProject]);

  const handleLoadProject = useCallback(async (rootPath?: string, preferred?: string): Promise<void> => {
    const projectRoot = (rootPath ?? workspacePath).trim();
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
      loadedMasters.find((master) => master.name === (preferred ?? defaultSource.name)) ?? loadedMasters[0];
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
    bindProject(projectRoot);
    setStatus({
      kind: 'info',
      message: `Đã mở ${Object.keys(activeMaster.glyphs).length} glyph (${loadedMasters.length} master) từ ${projectRoot}`,
    });
  }, [workspacePath, kerningStore, bindProject]);

  const handleRenameMaster = (next: string) =>
    run(async () => {
      const name = next.trim();
      const current = activeMasterNameRef.current;
      const snapshots = captureMasters();
      const master = snapshots.find((item) => item.name === current);
      if (!master || name === (master.styleName || master.name)) return;
      const problem = masterNameError(name, current, snapshots);
      if (problem) throw new Error(problem);

      // The set .ai files sit in artboards/<master>, so that folder follows the new name.
      let undoFolder = () => {};
      const node = getCepNode();
      if (node && projectPath) {
        const fs = node.require('fs') as { existsSync(path: string): boolean; renameSync(from: string, to: string): void };
        const folderOf = (value: string) => glyphFilePath(projectPath, value, 'Latin').replace(/\/[^/]*$/, '');
        const from = folderOf(current);
        const to = folderOf(name);
        if (from !== to && fs.existsSync(from)) {
          if (from.toLowerCase() !== to.toLowerCase() && fs.existsSync(to)) {
            throw new Error(`Thư mục ${to} đã có sẵn, hãy chọn tên khác.`);
          }
          try {
            fs.renameSync(from, to);
          } catch {
            throw new Error(`Không đổi được thư mục ${from}. Đóng các file .ai của master này rồi thử lại.`);
          }
          const done: [string, string][] = [];
          undoFolder = () => {
            done.forEach(([before, after]) => fs.renameSync(after, before));
            fs.renameSync(to, from);
          };
          for (const set of ALL_SET_FILES) {
            const before = `${to}/${glyphFilePath(projectPath, current, set).split('/').pop()}`;
            const after = glyphFilePath(projectPath, name, set);
            if (before !== after && fs.existsSync(before)) {
              fs.renameSync(before, after);
              done.push([before, after]);
            }
          }
        }
      }

      const renamed = snapshots.map((item) => (item.name === current ? { ...item, name, styleName: name } : item));
      const store = masterStoresRef.current.get(current);
      masterStoresRef.current.delete(current);
      if (store) masterStoresRef.current.set(name, store);
      masterSnapshotsRef.current = renamed;
      activeMasterNameRef.current = name;
      setMasters(renamed);
      setActiveMasterName(name);

      // Save at once, otherwise the project on disk would still point at the old folder.
      const save = Boolean(projectPath) && renamed.some((item) => Object.keys(item.glyphs).length > 0);
      if (save) {
        try {
          await handleSaveProject(projectPath!);
        } catch (error) {
          undoFolder();
          const restored = snapshots.map((item) => ({ ...item }));
          masterSnapshotsRef.current = restored;
          activeMasterNameRef.current = current;
          setMasters(restored);
          setActiveMasterName(current);
          throw error;
        }
      }
      setStatus({
        kind: 'info',
        message: `Đã đổi tên master thành "${name}".${save ? ' Dự án đã được lưu.' : ' Bấm Lưu để ghi ra đĩa.'}`,
      });
    });

  const [focusGlyph, setFocusGlyph] = useState<string | null>(null);

  const goToGlyph = (glyphName: string, master: string) => {
    handleSwitchMaster(master);
    setActiveTab('glyphs');
    setFocusGlyph(glyphName);
  };

  /** Copies a glyph from a master that has it into the ones that do not, to be edited there. */
  const handleCloneGlyph = (glyphName: string) =>
    run(async () => {
      const snapshots = captureMasters();
      const source = snapshots.find((master) => master.glyphs[glyphName]);
      const targets = snapshots.filter((master) => !master.glyphs[glyphName]);
      if (!source || targets.length === 0) return;
      backupNow();
      const original = source.glyphs[glyphName];
      const copies = new Map<string, UfoGlyph>();
      for (const target of targets) {
        const copy = cloneRecord(original);
        // A composed glyph only works where its parts exist; otherwise copy the outline itself.
        if (copy.components?.some((part) => !target.glyphs[part.base])) {
          copy.contours = cloneRecord(flattenGlyphContours(original, source.glyphs));
          copy.components = [];
        }
        copies.set(target.name, copy);
        const store =
          masterStoresRef.current.get(target.name) ??
          (target.name === activeMasterNameRef.current ? storeRef.current : null);
        if (store) await store.saveGlyph(copy);
      }
      const next = snapshots.map((master) => {
        const copy = copies.get(master.name);
        return copy ? { ...master, glyphs: { ...master.glyphs, [glyphName]: copy } } : master;
      });
      masterSnapshotsRef.current = next;
      setMasters(next);
      const activeCopy = copies.get(activeMasterNameRef.current);
      if (activeCopy) updateGlyphs((prev) => ({ ...prev, [glyphName]: activeCopy }));

      // An empty artboard already waiting in a set file gets the copied outline; drawn art is left alone.
      const notes: string[] = [];
      if (client && projectPath) {
        for (const target of targets) {
          const file = glyphFilePath(projectPath, target.name, setFileOf(glyphName));
          const opened = await client.glyphFile('open', file);
          if (!opened.found) continue;
          const board = (await client.readGlyphArtboards()).artboards.find((item) => item.name === glyphName);
          if (board?.unit) {
            notes.push(`Artboard "${glyphName}" của ${target.name} đang có nét vẽ nên được giữ nguyên.`);
          } else {
            const copy = copies.get(target.name)!;
            await client.createGlyphArtboards({
              layout: artboardLayout(),
              glyphs: [
                {
                  name: glyphName,
                  advanceWidth: copy.advanceWidth,
                  contours: flattenGlyphContours(copy, { ...target.glyphs, [glyphName]: copy }),
                },
              ],
              redraw: Boolean(board),
            });
            await client.glyphFile('save', file);
          }
          if (opened.openedNow) await client.glyphFile('close', file);
        }
      }
      setBridgeWarnings(notes);
      setStatus({
        kind: 'info',
        message: `Đã chép "${glyphName}" sang ${targets.map((master) => master.styleName || master.name).join(', ')}. Bấm "Đi tới chữ" rồi mở trong Illustrator để sửa.`,
      });
    });

  /** Starts a second drawing of a character in every master, copied from the chosen glyph. */
  const handleAddAlternate = (glyphName: string) =>
    run(async () => {
      const snapshots = captureMasters();
      const name = nextAlternateName(glyphName, snapshots.flatMap((master) => Object.keys(master.glyphs)));
      if (!name) throw new Error(`"${glyphName}" đã có đủ 20 ký tự thay thế.`);
      backupNow();
      const next: AppMaster[] = [];
      for (const master of snapshots) {
        const source = master.glyphs[glyphName];
        if (!source) {
          next.push(master);
          continue;
        }
        // No Unicode: the alternate is reached through its stylistic set.
        const copy: UfoGlyph = { ...cloneRecord(source), name, unicodes: [] };
        // It kerns like the glyph it was copied from.
        const groups = Object.fromEntries(
          Object.entries(master.groups ?? {}).map(([group, members]) => [
            group,
            members.includes(glyphName) ? [...members, name] : members,
          ]),
        );
        const store =
          masterStoresRef.current.get(master.name) ??
          (master.name === activeMasterNameRef.current ? storeRef.current : null);
        if (store) {
          await store.saveGlyph(copy);
          await store.saveGroups(groups);
        }
        next.push({ ...master, glyphs: { ...master.glyphs, [name]: copy }, groups });
      }
      masterSnapshotsRef.current = next;
      setMasters(next);
      const active = next.find((master) => master.name === activeMasterNameRef.current) ?? next[0];
      kerningStore.resetState({
        glyphs: active.glyphs,
        kerning: active.kerning,
        groups: active.groups,
        proofingStrings: kerningStore.getState().proofingStrings,
      });
      setActiveTab('glyphs');
      setFocusGlyph(name);
      setStatus({
        kind: 'info',
        message: `Đã thêm "${name}" (chép từ "${glyphName}"). Bấm Mở trong Illustrator để vẽ kiểu khác. Khi xuất font, bật Stylistic Set ${alternateOf(name)!.set} để dùng.`,
      });
    });

  const handleRecheck = () =>
    run(async () => {
      if (!projectPath) return;
      const ok = await askConfirm(
        `Đọc lại dự án từ thư mục rồi kiểm tra lại? Thay đổi chưa Lưu (ví dụ kerning) sẽ mất.\n${projectPath}`,
      );
      if (!ok) return;
      setCompatibilityReport(null);
      await handleLoadProject(projectPath, activeMasterNameRef.current);
      setBridgeWarnings([]);
      setStatus({ kind: 'info', message: 'Đã đọc lại dự án từ thư mục và kiểm tra lại.' });
    });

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
      // The preview slider stops where the exported font's will.
      axes: limitAxesToMasters(designAxes, masterSnapshots),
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

  const activeUfoRel = masters.find((master) => master.name === activeMasterName)?.ufoRelPath;
  const staticUfoPath =
    projectPath && activeUfoRel ? cepJoin(projectPath, ...activeUfoRel.split('/')) : workspacePath;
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
      const assignFit = createAutoFit(sourceUnits, metrics, autoFit);
      const built = buildDirectGlyphFromPreset(unit, entry, metrics, { resolveMetrics: assignFit.resolve });
      if (alternateOf(entry.glyphName)) Object.assign(built.glyph, { name: entry.glyphName, unicodes: [] });
      const list = followBaseWidths(glyphs, [built.glyph]);
      await persistGlyphs(list);
      updateGlyphs((prev) => ({ ...prev, ...glyphMapFromList(list) }));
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
      const batchFit = createAutoFit(res.units, metrics, autoFit);
      const result = buildDirectGlyphsFromUnits(res.units, sequence, metrics, { resolveMetrics: batchFit.resolve });
      if (result.glyphs.length === 0) {
        throw new Error('Chưa gán glyph nào: hãy chọn nét vẽ và nhập chuỗi ký tự khớp.');
      }
      const list = followBaseWidths(glyphs, result.glyphs);
      await persistGlyphs(list);
      updateGlyphs((prev) => ({ ...prev, ...glyphMapFromList(list) }));
      setEditorGlyphName(result.glyphs[0].name);
      setLoadedGlyphName(result.glyphs[0].name);
      setBridgeWarnings([...new Set([...importWarnings, ...result.warnings])]);
      setStatus({
        kind: 'info',
        message: `Đã gán hàng loạt ${result.glyphs.length} glyph theo từng hàng từ vùng chọn Illustrator.`,
      });
    });

  const handleNamedAssign = () =>
    run(async () => {
      if (!client) return;
      const res = await client.importSelection();
      setDocInfo(res.document);
      setGuides(res.guides);
      setUnits(res.units);
      setSelectedUnit(0);
      const result = buildDirectGlyphsFromNames(res.units, metrics);
      if (result.glyphs.length === 0) {
        throw new Error(
          'Không gán được glyph nào: hãy chọn các object có tên dạng uni1EA0 (hoặc tên ký tự / tên glyph chuẩn).',
        );
      }
      const list = followBaseWidths(glyphs, result.glyphs);
      await persistGlyphs(list);
      updateGlyphs((prev) => ({ ...prev, ...glyphMapFromList(list) }));
      setEditorGlyphName(result.glyphs[0].name);
      setLoadedGlyphName(result.glyphs[0].name);
      const skippedNote =
        result.skipped.length > 0
          ? [`Bỏ qua ${result.skipped.length} object không nhận ra tên: ${result.skipped.slice(0, 8).join(', ')}`]
          : [];
      setBridgeWarnings([...new Set([...res.warnings, ...result.warnings, ...skippedNote])]);
      setStatus({
        kind: 'info',
        message: `Đã gán ${result.glyphs.length} glyph theo tên object (tỉ lệ ×${result.scale.toFixed(2)}).`,
      });
    });

  const toBoard = (entry: { glyphName: string; zeroWidth?: boolean }) => {
    const existing = glyphs[entry.glyphName];
    return {
      name: entry.glyphName,
      advanceWidth: entry.zeroWidth ? 0 : existing?.advanceWidth,
      contours: existing ? flattenGlyphContours(existing, glyphs) : [],
    };
  };

  const artboardLayout = () => ({
    ...GLYPH_ARTBOARD_LAYOUT,
    capHeight: fontInfo.capHeight ?? GLYPH_ARTBOARD_LAYOUT.capHeight,
    xHeight: fontInfo.xHeight ?? GLYPH_ARTBOARD_LAYOUT.xHeight,
    ascender: fontInfo.ascender ?? GLYPH_ARTBOARD_LAYOUT.ascender,
    descender: fontInfo.descender ?? GLYPH_ARTBOARD_LAYOUT.descender,
  });

  const handleCreateArtboards = (entries: UnicodePresetEntry[], refreshGuides = false) =>
    run(async () => {
      if (!client) return;
      const list = entries.map(toBoard);
      const layout = artboardLayout();
      const root = requireProjectFolder();
      let created = 0;
      let refreshed = 0;
      const files: string[] = [];
      const warnings: string[] = [];
      for (const [set, part] of groupBySetFile(list, (glyph) => glyph.name)) {
        const file = glyphFilePath(root, activeMasterName, set);
        if (!(await client.glyphFile('open', file, !refreshGuides)).found) continue;
        const res = await client.createGlyphArtboards({ layout, glyphs: part, refreshGuides });
        await client.glyphFile('save', file);
        created += res.created.length;
        refreshed += res.refreshed.length;
        files.push(file.split('/').pop()!);
        warnings.push(...res.warnings);
      }
      setBridgeWarnings(warnings);
      setStatus({
        kind: 'info',
        message: refreshGuides
          ? `Đã vẽ lại guides trên ${refreshed} artboard (tạo thêm ${created} artboard mới).`
          : `Đã tạo ${created} artboard mới trong ${files.join(', ')} (thư mục artboards/${activeMasterName}). Vẽ chữ, lưu file, rồi bấm "Đọc file .ai và xem thử".`,
      });
    });

  /** Starts an empty font. Nothing on disk is touched until the user saves. */
  const handleCreateFont = async () => {
    if (!newFont) return;
    const family = newFont.family.trim();
    const style = newFont.style.trim() || 'Regular';
    if (!family) {
      setStatus({ kind: 'error', message: 'Hãy nhập tên font.' });
      return;
    }
    if (glyphCount > 0 && !(await askConfirm('Đóng font đang mở? Phần chưa bấm Lưu… sẽ mất.'))) return;
    storeRef.current = null;
    masterStoresRef.current = new Map();
    fixerRef.current = null;
    setFixerCanUndo(false);
    setFixerCanRedo(false);
    setProjectPath(null);
    setWorkspacePath('');
    setDesignAxes([{ ...DEFAULT_WEIGHT_AXIS }]);
    setDesignInstances([
      { name: style, styleName: style, location: defaultLocation([DEFAULT_WEIGHT_AXIS]) },
    ]);
    setMasters([
      {
        name: style,
        styleName: style,
        location: defaultLocation([DEFAULT_WEIGHT_AXIS]),
        glyphs: {},
        groups: {},
        kerning: {},
      },
    ]);
    setActiveMasterName(style);
    setFontInfo({
      ...defaultFontInfo(metrics),
      familyName: family,
      styleName: style,
      ascender: 800,
      descender: -200,
      xHeight: 500,
      capHeight: 700,
    });
    kerningStore.resetState({ glyphs: {}, kerning: {}, groups: {}, proofingStrings: [] });
    setCompatibilityReport(null);
    setSelectedPair(null);
    setSelectedGlyphName(null);
    setUnits([]);
    setBridgeWarnings([]);
    setLoadedGlyphName(null);
    setEditorGlyphName(null);
    setActiveTab('glyphs');
    setNewFont(null);
    setStatus({ kind: 'info', message: `Đã tạo font mới "${family}" (${style}). Bấm Lưu… để chọn nơi lưu.` });
  };

  const handleOpenArtboard = (name: string) =>
    run(async () => {
      if (!client) return;
      if (!projectPath) {
        // Without a project folder only the document already open can be searched.
        if (!(await client.focusGlyphArtboard(name))) {
          throw new Error('Hãy bấm Lưu… để chọn thư mục font trước, các file .ai sẽ nằm trong đó.');
        }
      } else {
        const set = setFileOf(name);
        const file = glyphFilePath(projectPath, activeMasterName, set);
        // A missing set file or artboard is made on the spot, with the stored outlines drawn on it.
        const opened = await client.glyphFile('open', file, true);
        if (opened.created || !(await client.focusGlyphArtboard(name))) {
          const presets = (['basic-latin', 'vietnamese', 'dau', 'digits-punctuation', 'symbols'] as const)
            .flatMap((category) => [...getUnicodePresetsForCategory(category)])
            .filter((entry) => (opened.created ? setFileOf(entry.glyphName) === set : entry.glyphName === name));
          const entries: { glyphName: string; zeroWidth?: boolean }[] = [...presets];
          if (!entries.some((entry) => entry.glyphName === name)) entries.push({ glyphName: name });
          const res = await client.createGlyphArtboards({ layout: artboardLayout(), glyphs: entries.map(toBoard) });
          await client.glyphFile('save', file);
          setBridgeWarnings(res.warnings);
          if (!(await client.focusGlyphArtboard(name))) throw new Error(`Chưa tạo được artboard "${name}".`);
        }
      }
      setStatus({ kind: 'info', message: `Đã mở artboard "${name}". Master đang chọn: ${activeMasterName}.` });
    });

  const autoBackedUp = useRef(false);

  /** Reads the open document, or every set file of the active master and then shows the preview. */
  /** `only`: set files the user just saved, read without saving anything back into them. */
  const handleReadArtboards = (fromSetFiles = false, showPreview = false, only?: string[]) =>    run(async () => {
      if (!client) return;
      let res: ReadGlyphArtboardsResult;
      if (fromSetFiles) {
        const root = requireProjectFolder();
        res = { artboards: [], warnings: [] };
        let count = 0;
        for (const file of only ?? ALL_SET_FILES.map((set) => glyphFilePath(root, activeMasterName, set))) {
          const opened = await client.glyphFile('open', file);
          if (!opened.found) continue;
          if (!only && !opened.openedNow) await client.glyphFile('save', file);
          const part = await client.readGlyphArtboards();
          res.artboards.push(...part.artboards);
          res.warnings.push(...part.warnings);
          if (opened.openedNow) await client.glyphFile('close', file);
          glyphWatch.accept(file);
          count++;
        }
        if (count === 0) throw new Error(`Master ${activeMasterName} chưa có file .ai nào. Hãy bấm "Tạo file .ai" trước.`);
      } else {
        res = await client.readGlyphArtboards();
      }
      const changed: UfoGlyph[] = [];
      const warn: string[] = [...res.warnings];
      const unknown: string[] = [];
      let unchanged = 0;
      let empty = 0;
      for (const board of res.artboards) {
        const alternate = alternateOf(board.name);
        // A custom glyph with its own name is recognised by the Unicode it already has.
        const cp = codepointFromObjectName(alternate?.base ?? board.name) ?? glyphs[board.name]?.unicodes?.[0] ?? null;
        if (cp === null) {
          if (board.unit) unknown.push(board.name || '(không tên)');
          continue;
        }
        if (!board.unit) {
          const space = readSpaceGlyph(board, cp);
          if (!space) empty++;
          else if (Math.abs((glyphs[space.name]?.advanceWidth ?? -10) - space.advanceWidth) <= 1) unchanged++;
          else changed.push(space);
          continue;
        }
        const boardMetrics = artboardMetrics(board);
        const built = buildDirectGlyphFromUnit(board.unit, String.fromCodePoint(cp), boardMetrics, {
          resolveMetrics: () => boardMetrics,
          ...(alternate || glyphs[board.name] ? { glyphName: board.name } : {}),
        });
        if (alternate) built.glyph.unicodes = [];
        for (const w of built.warnings) warn.push(`${board.name}: ${w}`);
        const existing = glyphs[built.glyph.name];
        if (existing && isLinkedGlyph(existing)) {
          // The letter follows its base glyph; only the accent is read from this artboard.
          const accents = keepContourOrder(existing.contours, accentsFromArtboard(existing.contours, built.glyph.contours));
          if (sameOutline(existing.contours, accents)) unchanged++;
          else changed.push({ ...existing, contours: accents });
          continue;
        }
        if (
          existing &&
          Math.abs(existing.advanceWidth - built.glyph.advanceWidth) <= 1 &&
          sameOutline(flattenGlyphContours(existing, glyphs), built.glyph.contours)
        ) {
          unchanged++;
          continue;
        }
        if (existing) built.glyph.contours = keepContourOrder(existing.contours, built.glyph.contours);
        changed.push(built.glyph);
      }
      let synced = '';
      let matching = '';
      if (changed.length > 0) {
        // One safety copy per session before the automatic updates start.
        if (only && !autoBackedUp.current) {
          backupNow();
          autoBackedUp.current = true;
        }
        // Accented letters follow an edited letter: link any that still carry a copy of the old one.
        const bases = new Set(changed.map((g) => g.name).filter((name) => glyphs[name] && isBaseLetter(name)));
        let edits = changed;
        if (bases.size > 0) {
          const current = captureMasters();
          const active = current.findIndex((master) => master.name === activeMasterNameRef.current);
          const merged = { ...glyphs, ...glyphMapFromList(changed.filter((g) => !bases.has(g.name))) };
          const inputs = current.map((master, index) => (index === active ? merged : master.glyphs));
          const link = linkDependents(active < 0 ? [merged] : inputs, bases);
          const mine = link.changed[Math.max(active, 0)] ?? {};
          edits = [...changed.filter((g) => !mine[g.name]), ...Object.values(mine)];
          if (active >= 0 && link.linked.length > 0 && current.length > 1) {
            const next: AppMaster[] = [];
            for (const [index, master] of current.entries()) {
              const updates = index === active ? [] : Object.values(link.changed[index] ?? {});
              if (updates.length > 0) await masterStoresRef.current.get(master.name)?.saveGlyphs(updates);
              next.push(index === active ? { ...master, glyphs } : { ...master, glyphs: { ...master.glyphs, ...link.changed[index] } });
            }
            // A save later in this same read must see the new links.
            masterSnapshotsRef.current = next;
            setMasters(next);
          }
          if (link.skipped.length > 0) {
            warn.push(`Chưa đồng bộ được (thân chữ đã khác chữ gốc từ trước): ${link.skipped.join(', ')}`);
          }
        }
        const list = followBaseWidths(glyphs, edits);
        await persistGlyphs(list);
        // Say straight away whether what was just edited still interpolates.
        const updated = { ...glyphs, ...glyphMapFromList(list) };
        matching = matchSummary(
          list.map((g) => g.name),
          captureMasters().map((master) =>
            master.name === activeMasterNameRef.current ? { name: master.name, glyphs: updated } : master,
          ),
        );
        updateGlyphs((prev) => ({ ...prev, ...glyphMapFromList(list) }));
        if (bases.size > 0) {
          const next = { ...glyphs, ...glyphMapFromList(list) };
          const followers = dependentsOf(next, bases);
          if (followers.length > 0) {
            const redrawn = await redrawArtboards(followers.map((name) => next[name]!), next, true);
            // Back to the file that was being edited.
            if (only?.[0]) await client.glyphFile('open', only[0]);
            synced = ` Đồng bộ ${followers.length} chữ có dấu theo ${[...bases].join(', ')}, vẽ lại ${redrawn} artboard.`;
          }
        }
        setEditorGlyphName(changed[0].name);
        setLoadedGlyphName(changed[0].name);
      }
      if (unknown.length > 0) warn.push(`Bỏ qua artboard không nhận ra tên: ${unknown.slice(0, 8).join(', ')}`);
      setBridgeWarnings([...new Set(warn)]);
      let saved = false;
      if (fromSetFiles && !only) {
        // The screen has not re-rendered yet, so hand the new data to the save directly.
        const state = kerningStore.getState();
        masterSnapshotsRef.current = captureMasters().map((master) =>
          master.name === activeMasterNameRef.current
            ? { ...master, glyphs: state.glyphs, groups: state.groups, kerning: state.kerning }
            : master,
        );
        await handleSaveProject(requireProjectFolder());
        saved = true;
      }
      setStatus({
        kind: 'info',
        message: `${only ? 'Tự đồng bộ. ' : ''}Đọc ${res.artboards.length} artboard: cập nhật ${changed.length} glyph, ${unchanged} không đổi, ${empty} trống.${saved ? ' Đã lưu dự án.' : ''}${synced}${matching}`,
      });
      if (showPreview) setActiveTab('proofing');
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
      setStatus({
        kind: 'info',
        message:
          result.savedNames.length === 0 && result.skipped.length === 0 && result.preservedDirect.length > 0
            ? `Cả ${result.preservedDirect.length} chữ có dấu đã có nét vẽ riêng nên không tạo thêm. Muốn chữ có dấu đổi theo chữ gốc, bấm "Liên kết chữ có dấu với chữ gốc".`
            : `${parts.join(', ')}.`,
      });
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

  /** Keeps a copy of the saved project before something overwrites it. */
  const backupNow = () => {
    if (projectPath) backupProject(projectPath);
  };

  const requireProjectFolder = (): string => {
    if (!projectPath) throw new Error('Hãy bấm Lưu… để chọn thư mục font trước, các file .ai sẽ nằm trong đó.');
    return projectPath;
  };

  /** Redraws the existing artboards of these glyphs; a failure only warns, the font is already saved. */
  const redrawArtboards = async (list: UfoGlyph[], map: Record<string, UfoGlyph>, closeAfter = false): Promise<number> => {
    if (!client) return 0;
    try {
      const boards = list.map((glyph) => ({
        name: glyph.name,
        advanceWidth: glyph.advanceWidth,
        contours: flattenGlyphContours(glyph, map),
      }));
      const redraw = async (part: typeof boards) =>
        (await client.createGlyphArtboards({ layout: GLYPH_ARTBOARD_LAYOUT, glyphs: part, redraw: true })).refreshed.length;
      // Without set files for this master, redraw in the open document.
      let total = 0;
      let used = false;
      if (projectPath) {
        for (const [set, part] of groupBySetFile(boards, (glyph) => glyph.name)) {
          const file = glyphFilePath(projectPath, activeMasterName, set);
          const opened = await client.glyphFile('open', file);
          if (!opened.found) continue;
          used = true;
          total += await redraw(part);
          await client.glyphFile('save', file);
          if (closeAfter && opened.openedNow) await client.glyphFile('close', file);
          // Our own save is not an edit to read back.
          glyphWatch.accept(file);
        }
      }
      return used ? total : await redraw(boards);
    } catch (err) {
      setBridgeWarnings((prev) => [...prev, `Chưa vẽ lại được artboard: ${describeError(err)}. Đừng "Đọc lại" file cũ.`]);
      return 0;
    }
  };

  /** Auto-Fix for one glyph from the Draw tab: the artboard is redrawn and the result reported. */
  const handleFixGlyph = (glyphName: string) =>
    run(async () => {
      const fixer = fixerRef.current;
      if (!fixer) return;
      // Worked out beforehand: the screen has not re-rendered when the fixer returns.
      const after = autoFixWorkspaceState({ masters: captureMasters() }, { glyphNames: [glyphName] });
      const result = await fixer.applyAutoFix({ glyphNames: [glyphName] });
      refreshFixerFlags();
      let lead = `Auto-Fix không đổi gì ở ${glyphName}.`;
      if (result.changed) {
        const map = after.masters.find((master) => master.name === activeMasterNameRef.current)?.glyphs;
        const glyph = map?.[glyphName];
        const redrawn = map && glyph ? await redrawArtboards([glyph], map) : 0;
        lead = `Đã Auto-Fix ${glyphName}${redrawn > 0 ? ', vẽ lại artboard' : ''}.`;
      }
      setStatus({ kind: 'info', message: `${lead}${matchSummary([glyphName], after.masters)}` });
    });

  /** Lists preset characters the active master lacks, and glyphs identical in every master. */
  const handleCheckMissing = () => {
    const wanted = (['basic-latin', 'vietnamese', 'digits-punctuation', 'symbols'] as const).flatMap((category) => [
      ...getUnicodePresetsForCategory(category),
    ]);
    const missing = [...new Set(wanted.filter((entry) => !glyphs[entry.glyphName]).map((entry) => entry.char))];
    const current = captureMasters();
    const same =
      current.length > 1
        ? Object.values(current[0].glyphs)
            .filter(
              (glyph) =>
                glyph.contours.length > 0 &&
                current.slice(1).every((m) => m.glyphs[glyph.name] && sameOutline(glyph.contours, m.glyphs[glyph.name].contours)),
            )
            .map((glyph) => glyph.name)
        : [];
    setBridgeWarnings([
      ...(missing.length ? [`Còn thiếu ${missing.length} ký tự: ${missing.join(' ')}`] : []),
      ...(same.length ? [`${same.length} glyph giống hệt nhau giữa các master: ${same.join(', ')}`] : []),
    ]);
    setStatus({
      kind: 'info',
      message: `Master ${activeMasterName}: thiếu ${missing.length} ký tự, ${same.length} glyph chưa khác nhau giữa các master. Chi tiết ở phần cảnh báo.`,
    });
  };

  const handleAutoSpace = (stemGap: number) =>
    run(async () => {
      setSpacing(null);
      if (!Number.isFinite(stemGap) || stemGap < 0) throw new Error('Khoảng hở phải là số không âm.');
      const updated = autoSpace(glyphs, stemGap);
      if (updated.length === 0) {
        setStatus({ kind: 'info', message: 'Khoảng cách đã đúng, không có gì thay đổi.' });
        return;
      }
      const ok = await askConfirm(
        `Canh khoảng cách ${updated.length} chữ cái (master ${activeMasterName}) và vẽ lại artboard của chúng.\n` +
          'Chỉnh sửa chưa "Đọc lại" trên các artboard đó sẽ mất. Artboard được vẽ lại trong file .ai của master này (nếu chưa có thì trong file đang mở).',
      );
      if (!ok) return;
      backupNow();
      await persistGlyphs(updated);
      const next = { ...glyphs, ...glyphMapFromList(updated) };
      updateGlyphs((prev) => ({ ...prev, ...glyphMapFromList(updated) }));
      const redrawn = await redrawArtboards(updated, next);
      setStatus({ kind: 'info', message: `Đã canh khoảng cách ${updated.length} chữ, vẽ lại ${redrawn} artboard.` });
    });

  /** Copies the mark of one glyph to all letters using it (active master) and redraws their artboards. */
  const handleSyncMark = (name: string) =>
    run(async () => {
      const result = syncMark(glyphs, name);
      if (result.error) throw new Error(result.error);
      if (result.updated.length === 0) {
        setStatus({ kind: 'info', message: `Dấu của "${name}" đã giống nhau ở các chữ khác.` });
        return;
      }
      const ok = await askConfirm(
        `Chép dấu của "${name}" sang ${result.updated.length} chữ (master ${activeMasterName}) và vẽ lại artboard của chúng.\n` +
          'Chỉnh sửa chưa "Đọc lại" trên các artboard đó sẽ mất. Artboard được vẽ lại trong file .ai của master này (nếu chưa có thì trong file đang mở).',
      );
      if (!ok) return;
      backupNow();
      await persistGlyphs(result.updated);
      const next = { ...glyphs, ...glyphMapFromList(result.updated) };
      updateGlyphs((prev) => ({ ...prev, ...glyphMapFromList(result.updated) }));
      const redrawn = await redrawArtboards(result.updated, next);
      setBridgeWarnings(
        result.skipped.length > 0 ? [`Không tách được dấu, giữ nguyên: ${result.skipped.join(', ')}`] : [],
      );
      setStatus({
        kind: 'info',
        message: `Đã đồng bộ dấu sang ${result.updated.length} chữ, vẽ lại ${redrawn} artboard. Hãy canh lại vị trí dấu rồi "Đọc lại từ artboard".`,
      });
    });

  const handleAdjustUpperMarks = (adjust: MarkAdjust) =>
    run(async () => {
      const result = adjustUpperMarks(glyphs, adjust);
      const what = `cỡ ${Math.round(adjust.scale * 100)}%, ngang ${adjust.dx}, dọc ${adjust.dy}`;
      if (result.updated.length === 0) {
        setStatus({ kind: 'info', message: 'Không tìm thấy dấu nào trên chữ hoa để chỉnh.' });
        return;
      }
      const ok = await askConfirm(
        `Chỉnh dấu của ${result.updated.length} chữ hoa (${what}; master ${activeMasterName}) và vẽ lại artboard của chúng.\n` +
          'Chỉnh sửa chưa "Đọc lại" trên các artboard đó sẽ mất.',
      );
      if (!ok) return;
      backupNow();
      await persistGlyphs(result.updated);
      const next = { ...glyphs, ...glyphMapFromList(result.updated) };
      updateGlyphs((prev) => ({ ...prev, ...glyphMapFromList(result.updated) }));
      const redrawn = await redrawArtboards(result.updated, next);
      setBridgeWarnings(result.skipped.length > 0 ? [`Không tách được dấu, giữ nguyên: ${result.skipped.join(', ')}`] : []);
      setStatus({
        kind: 'info',
        message: `Đã chỉnh dấu ${result.updated.length} chữ hoa (${what}), vẽ lại ${redrawn} artboard.`,
      });
    });

  /** Turns each accented glyph's copy of a letter into a link, in every master at once. */
  const handleLinkBases = () =>
    run(async () => {
      const current = captureMasters();
      const result = linkToBases(current.map((master) => master.glyphs));
      if (result.linked.length === 0) {
        setStatus({
          kind: 'info',
          message:
            result.skipped.length > 0
              ? `Không liên kết được chữ nào: ${result.skipped.length} chữ có phần thân khác chữ gốc.`
              : 'Các chữ có dấu đã được liên kết từ trước.',
        });
        return;
      }
      if (!(await askConfirm(`Liên kết ${result.linked.length} chữ có dấu với chữ gốc? Sau đó sửa chữ gốc (ví dụ a) thì các chữ này đổi theo, nét dấu giữ nguyên.`))) return;
      backupNow();
      const next: AppMaster[] = [];
      for (const [index, master] of current.entries()) {
        const updates = Object.values(result.changed[index]);
        const store =
          masterStoresRef.current.get(master.name) ??
          (master.name === activeMasterNameRef.current ? storeRef.current : null);
        if (store && updates.length > 0) await store.saveGlyphs(updates);
        next.push({ ...master, glyphs: { ...master.glyphs, ...result.changed[index] } });
      }
      setMasters(next);
      const active = next.find((master) => master.name === activeMasterNameRef.current) ?? next[0];
      kerningStore.resetState({
        glyphs: active.glyphs,
        kerning: active.kerning,
        groups: active.groups,
        proofingStrings: kerningStore.getState().proofingStrings,
      });
      // Older Auto-Fix snapshots would undo the links.
      fixerRef.current = null;
      setFixerCanUndo(false);
      setFixerCanRedo(false);
      setBridgeWarnings(
        result.skipped.length > 0 ? [`Chưa liên kết (thân chữ khác chữ gốc): ${result.skipped.join(', ')}`] : [],
      );
      setStatus({
        kind: 'info',
        message: `Đã liên kết ${result.linked.length} chữ có dấu, còn ${result.skipped.length} chữ giữ nguyên.`,
      });
    });

  /** Saves new kerning/groups to every master and reloads the active one. */
  const applyKerning = async (next: AppMaster[]) => {
    backupNow();
    await persistChainRef.current;
    for (const master of next) {
      const store =
        masterStoresRef.current.get(master.name) ??
        (master.name === activeMasterNameRef.current ? storeRef.current : null);
      if (!store) continue;
      await store.saveGroups(master.groups);
      await store.saveKerning(master.kerning);
    }
    setMasters(next);
    const active = next.find((master) => master.name === activeMasterNameRef.current) ?? next[0];
    kerningStore.resetState({
      glyphs: active.glyphs,
      kerning: active.kerning,
      groups: active.groups,
      proofingStrings: kerningStore.getState().proofingStrings,
    });
  };

  /** The masters to kern, or the workspace itself when there is no master list. */
  const kernMasters = (): AppMaster[] => {
    const current = captureMasters();
    if (current.length > 0) return current;
    const state = kerningStore.getState();
    return [{ name: activeMasterNameRef.current, styleName: '', location: {}, ...state }];
  };

  const handleAutoKernGroups = () =>
    run(async () => {
      const current = kernMasters();
      const names = [...new Set(current.flatMap((master) => Object.keys(master.glyphs)))];
      const next = current.map((master) => {
        const made = autoKernGroups(names, master.groups ?? {}, [master.kerning ?? {}]);
        return { master: { ...master, groups: made.groups, kerning: made.kernings[0] }, added: made.added };
      });
      const added = Math.max(...next.map((entry) => entry.added));
      if (added === 0) {
        setStatus({ kind: 'info', message: 'Chữ có dấu đã nằm trong nhóm kern từ trước.' });
        return;
      }
      if (!(await askConfirm(`Xếp chữ có dấu vào nhóm kern của chữ gốc (${current.length} master)? Cặp đã kern như AV sẽ áp dụng cho cả ÁV, ÀV…`))) return;
      await applyKerning(next.map((entry) => entry.master));
      setStatus({ kind: 'info', message: `Đã thêm ${added} vị trí vào nhóm kern.` });
    });

  const handleSuggestKern = () =>
    run(async () => {
      const current = kernMasters();
      let total = 0;
      const next = current.map((master) => {
        const kerning = { ...master.kerning };
        for (const s of suggestKerning(master.glyphs, master.kerning ?? {}, master.groups ?? {})) {
          kerning[s.left] = { ...kerning[s.left], [s.right]: s.value };
          total++;
        }
        return { ...master, kerning };
      });
      if (total === 0) {
        setStatus({ kind: 'info', message: 'Không có cặp nào cần gợi ý (các cặp hay hở đã kern hoặc đã vừa).' });
        return;
      }
      if (!(await askConfirm(`Thêm ${total} giá trị kern gợi ý (${current.length} master)? Cặp bạn đã chỉnh được giữ nguyên. Hãy soát lại bằng mắt.`))) return;
      await applyKerning(next);
      setStatus({ kind: 'info', message: `Đã thêm ${total} giá trị kern gợi ý.` });
    });

  /** Removes a glyph from every master, so the masters stay compatible. */
  const handleDeleteGlyph = (name: string) =>
    run(async () => {
      const current = captureMasters();
      const dependents = new Set<string>();
      for (const master of current) {
        for (const glyph of Object.values(master.glyphs)) {
          if (glyph.components?.some((component) => component.base === name)) dependents.add(glyph.name);
        }
      }
      if (dependents.size > 0) {
        const list = [...dependents].slice(0, 6).join(', ');
        throw new Error(
          `Không xóa được "${name}": ${dependents.size} glyph đang ghép từ nó (${list}…). Hãy Tách hoặc xóa các glyph đó trước.`,
        );
      }
      const scope = current.length > 1 ? ` khỏi cả ${current.length} master` : '';
      if (!(await askConfirm(`Xóa glyph "${name}"${scope}? Không hoàn tác được. Artboard trong Illustrator vẫn giữ nguyên, nên nếu còn nét trên đó thì lần Đọc file sau chữ sẽ quay lại.`))) return;

      backupNow();
      const without = <T,>(record: Record<string, T>): Record<string, T> =>
        Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));
      const next: AppMaster[] = [];
      for (const master of current) {
        const groups = Object.fromEntries(
          Object.entries(master.groups ?? {}).map(([group, members]) => [group, members.filter((m) => m !== name)]),
        );
        const kerning = Object.fromEntries(
          Object.entries(without(master.kerning)).map(([left, row]) => [left, without(row)]),
        );
        const store =
          masterStoresRef.current.get(master.name) ??
          (master.name === activeMasterNameRef.current ? storeRef.current : null);
        if (store) {
          await store.deleteGlyph(name);
          await store.saveGroups(groups);
          await store.saveKerning(kerning);
        }
        next.push({ ...master, glyphs: without(master.glyphs), groups, kerning });
      }
      setMasters(next);
      const active = next.find((master) => master.name === activeMasterNameRef.current) ?? next[0];
      kerningStore.resetState({
        glyphs: active.glyphs,
        kerning: active.kerning,
        groups: active.groups,
        proofingStrings: kerningStore.getState().proofingStrings,
      });
      // Older Auto-Fix snapshots would bring the deleted glyph back.
      fixerRef.current = null;
      setFixerCanUndo(false);
      setFixerCanRedo(false);
      if (loadedGlyphName === name) setLoadedGlyphName(null);
      if (editorGlyphName === name) setEditorGlyphName(null);
      setSelectedPair(null);
      setStatus({ kind: 'info', message: `Đã xóa glyph "${name}".` });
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

  /** Opens a folder that holds a single UFO (the older save format). */
  const loadUfo = async (target: string): Promise<void> => {
      const store = await UfoStore.open(createCepFs(target));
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
      masterStoresRef.current = new Map();
      setMasters([
        {
          name: 'Regular',
          styleName: doc.info.styleName || 'Regular',
          location: defaultLocation([DEFAULT_WEIGHT_AXIS]),
          glyphs: map,
          groups: loadedGroups,
          kerning: loadedKerning,
        },
      ]);
      setActiveMasterName('Regular');
      bindProject(target);
      setStatus({ kind: 'info', message: `Đã mở ${doc.glyphs.length} glyph từ ${target}` });
  };

  const projectKind = async (path: string): Promise<'designspace' | 'ufo' | null> => {
    const fs = createCepFs(path);
    if (await fs.exists('font.designspace')) return 'designspace';
    return (await fs.exists('metainfo.plist')) ? 'ufo' : null;
  };

  const openProjectAt = async (path: string): Promise<void> => {
    const kind = await projectKind(path);
    if (kind === 'designspace') await handleLoadProject(path);
    else if (kind === 'ufo') await loadUfo(path);
    else throw new Error(`Thư mục này chưa có dự án SCCTLM Font: ${path}`);
  };

  // Always ask where to save; the dialog starts in the current project so OK saves in place.
  const handleSaveClick = () =>
    run(async () => {
      const target = pickFolder('Chọn thư mục để lưu dự án font', projectPath ?? lastProject() ?? '');
      if (!target) return;
      if (
        target !== projectPath &&
        (await projectKind(target)) !== null &&
        !(await askConfirm(`Thư mục này đã có một dự án. Ghi đè bằng dữ liệu đang mở?\n${target}`))
      ) {
        return;
      }
      await handleSaveProject(target);
    });

  const handleOpenClick = () =>
    run(async () => {
      const target = pickFolder('Chọn thư mục dự án font để mở', projectPath ?? lastProject() ?? '');
      if (target) await openProjectAt(target);
    });

  useEffect(() => claimPanelKeys(), []);

  // The panel's own shortcuts (Delete and kerning undo/redo are handled where they apply).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key !== 's' && key !== 'r') return;
      e.preventDefault();
      if (busy || e.repeat) return;
      if (key === 's') {
        if (projectPath) void run(() => handleSaveProject(projectPath));
        else void handleSaveClick();
      } else if (projectPath && client) {
        void handleReadArtboards(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Saving a set .ai file in Illustrator updates the font by itself.
  const autoSync = useRef(() => {});
  const triedRename = useRef(new Set<string>());
  autoSync.current = () => {
    if (busy || !client || !projectPath || confirmBox) return;
    // Files made before the master became part of the name are renamed once.
    const node = getCepNode();
    if (node) {
      const fs = node.require('fs') as { existsSync(path: string): boolean };
      const old = masterSnapshotsRef.current
        .flatMap((master) =>
          ALL_SET_FILES.map((set) => ({
            path: glyphFilePath(projectPath, master.name, set),
            legacy: legacyGlyphFilePath(projectPath, master.name, set),
          })),
        )
        .filter((file) => !triedRename.current.has(file.legacy) && fs.existsSync(file.legacy) && !fs.existsSync(file.path));
      if (old.length > 0) {
        old.forEach((file) => triedRename.current.add(file.legacy));
        void run(async () => {
          for (const file of old) await client.migrateGlyphFile(file.path, file.legacy);
          setStatus({ kind: 'info', message: `Đã đổi tên ${old.length} file .ai cho kèm tên master.` });
        });
        return;
      }
    }
    const changed = glyphWatch.poll(ALL_SET_FILES.map((set) => glyphFilePath(projectPath, activeMasterName, set)));
    if (changed.length === 0) return;
    // Accepted first, so a file that fails to read is not retried every second.
    changed.forEach((file) => glyphWatch.accept(file));
    void handleReadArtboards(true, false, changed);
  };
  useEffect(() => {
    const timer = window.setInterval(() => autoSync.current(), 1000);
    return () => window.clearInterval(timer);
  }, []);

  /** The font project the document in front belongs to, if any. */
  const activeDocumentId = async (): Promise<string> => (await client?.ping())?.document?.id ?? '';
  const ownerOfDocument = async (id: string): Promise<GlyphFileOwner | null> => {
    if (!getCepNode()) return null;
    const owner = ownerOfFile(id.slice(id.indexOf('|') + 1));
    return owner && (await projectKind(owner.root)) === 'designspace' ? owner : null;
  };

  // Switching to the file's master has to wait until its project is on screen.
  const [wantedMaster, setWantedMaster] = useState<GlyphFileOwner | null>(null);
  useEffect(() => {
    if (!wantedMaster || busy || !samePath(projectPath, wantedMaster.root)) return;
    const target = masterSnapshots.find((master) => masterFolderName(master.name) === wantedMaster.master);
    if (target) handleSwitchMaster(target.name);
    setWantedMaster(null);
  }, [wantedMaster, busy, projectPath, masterSnapshots, handleSwitchMaster]);

  // Bringing a project's .ai file to the front opens that project.
  const followDocument = async (id: string) => {
    const owner = await ownerOfDocument(id);
    if (!owner) return;
    if (samePath(owner.root, projectPath)) {
      setWantedMaster(owner);
      return;
    }
    const drawn = masterSnapshotsRef.current.some((master) => Object.keys(master.glyphs).length > 0);
    if (drawn && !projectPath) {
      setStatus({
        kind: 'error',
        message: `Font đang mở chưa lưu nên chưa tự chuyển sang dự án của file này. Bấm Lưu trước: ${owner.root}`,
      });
      return;
    }
    await run(async () => {
      // Nothing of the project being left is lost: it is saved, with the usual backup.
      if (drawn && projectPath) await handleSaveProject(projectPath);
      await openProjectAt(owner.root);
      setWantedMaster(owner);
    });
  };

  // Illustrator does not always announce a switch of document, so the panel also asks.
  const tracker = useRef(new DocumentTracker());
  const checking = useRef(false);
  const checkDocument = useRef(async () => {});
  checkDocument.current = async () => {
    // The panel opens files itself while it works, so look only once it is idle.
    if (!client || busy || confirmBox || checking.current) return;
    checking.current = true;
    try {
      const id = await activeDocumentId();
      if (tracker.current.see(id)) await followDocument(id);
    } catch (err) {
      setStatus({ kind: 'error', message: describeError(err) });
    } finally {
      checking.current = false;
    }
  };
  useEffect(() => {
    const check = () => void checkDocument.current();
    check();
    const timer = window.setInterval(check, 1500);
    const stop = onDocumentActivate(check);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);

  // On start: the project of the file in front, otherwise the last one saved or opened.
  const reopenedRef = useRef(false);
  useEffect(() => {
    if (reopenedRef.current) return;
    reopenedRef.current = true;
    if (!getCepNode()) return;
    void run(async () => {
      const owner = await activeDocumentId()
        .then(ownerOfDocument)
        .catch(() => null);
      const path = owner?.root ?? lastProject();
      if (!path) return;
      await openProjectAt(path);
      if (owner) setWantedMaster(owner);
    });
  });


  const handleLoadDemo = () =>
    run(async () => {
      const demoPath = findDemoProjectPath();
      if (!demoPath) {
        throw new Error('Không tìm thấy fixtures/SCCTLM_Demo.scctlm. Chạy scripts/build-inter-demo.py rồi npm run build.');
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
      const demoStores = new Map<string, UfoStore>([[regularMaster.name, store]]);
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
            demoStores.set(source.name, masterStore);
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
      masterStoresRef.current = demoStores;
      // The demo is not the user's project: drop the "Dự án" binding.
      setProjectPath(null);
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
    { id: 'glyphs', label: 'Vẽ chữ' },
    { id: 'proofing', label: 'Kern' },
    { id: 'masters', label: 'Master' },
    { id: 'workspace', label: 'Dự án' },
  ];

  const handleOpenProjectFolder = () =>
    run(async () => {
      // Explorer on Windows, Finder on macOS.
      if (projectPath) await createOsActions().openOutputFolder(projectPath);
    });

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
    <div className={`app-shell ${activeTab === 'glyphs' ? 'is-drawing' : ''}`}>
      <header className="top">
        <div className="top-card top-brand">
          <div className="top-name" title={docInfo ? `Đã kết nối — ${docInfo.name}` : 'Chưa mở tài liệu'}>
            <b>{fontInfo.familyName || 'SCCTLM Font'}</b>
            <span>
              <span className={`status-dot ${status.kind === 'error' ? 'is-error' : client ? 'is-on' : ''}`} />
              {version ? ` AI ${version}` : ` ${tr('Ngoài Illustrator')}`}
            </span>
          </div>
          <UpdateButton
            confirm={(next) =>
              glyphCount > 0
                ? askConfirm(tr('Cập nhật lên bản {0}? Bảng sẽ tải lại, phần chưa bấm Lưu… sẽ mất.', next))
                : Promise.resolve(true)
            }
            report={(kind, message) => setStatus({ kind, message })}
          />
          <div className="seg" role="group" aria-label="Ngôn ngữ / Language">
            {(['vi', 'en'] as const).map((code) => (
              <button
                key={code}
                type="button"
                className={`seg-btn ${lang === code ? 'on' : ''}`}
                aria-pressed={lang === code}
                title={code === 'vi' ? 'Tiếng Việt' : 'English'}
                onClick={() => pickLang(code)}
              >
                {code.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <nav className="top-card tabs" role="tablist" aria-label="Không gian làm việc SCCTLM Font">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={(activeTab === 'vi' ? 'glyphs' : activeTab) === tab.id}
              className={`tab ${(activeTab === 'vi' ? 'glyphs' : activeTab) === tab.id ? 'on' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {renderTabIcon(tab.id)}
              <span>{tr(tab.label)}</span>
            </button>
          ))}
        </nav>
        <span className="bar-spacer" />
        <div className="top-card top-actions">
          <button type="button" className="btn" onClick={() => setNewFont({ family: '', style: 'Regular' })} disabled={busy}>
            {tr('Mới')}
          </button>
          <button type="button" className="btn" onClick={handleOpenClick} disabled={busy || !getCepNode()}>
            {tr('Mở')}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => (projectPath ? void run(() => handleSaveProject(projectPath)) : void handleSaveClick())}
            disabled={busy || !getCepNode()}
          >
            {tr('Lưu')}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setExportOpen(true)} disabled={busy}>
            {tr('Xuất font')}
          </button>
        </div>
        <span className="top-break" />
        <div className="top-card top-masters">
          <div className="seg" role="group" aria-label="Master đang chọn">
            {masterSnapshots.map((master) => (
              <button
                key={master.name}
                type="button"
                className={`seg-btn ${master.name === activeMasterName ? 'on' : ''}`}
                aria-pressed={master.name === activeMasterName}
                disabled={busy}
                onClick={() => handleSwitchMaster(master.name)}
              >
                {master.styleName || master.name}
              </button>
            ))}
          </div>
          <button type="button" className="btn" onClick={() => setActiveTab('masters')}>
            + Master
          </button>
        </div>
        <div className="top-card top-path">
          <div>
            <small>{tr(projectPath ? 'Đã lưu dự án tại' : 'Chưa lưu dự án')}</small>
            <span title={projectPath ?? undefined}>{projectPath ?? tr('Bấm Lưu trước khi tắt Illustrator.')}</span>
          </div>
          {projectPath && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !client}
              onClick={() => handleReadArtboards(true)}
              title="Lưu file .ai đang mở, đọc các chữ vào font và lưu dự án"
            >
              {tr('Đọc file')}
            </button>
          )}
          {projectPath && (
            <button type="button" className="btn" onClick={handleOpenProjectFolder}>
              {tr('Mở thư mục')}
            </button>
          )}
        </div>
      </header>
      {confirmBox && (
        <div
          role="alertdialog"
          aria-modal="true"
          style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <div className="sc-card sc-stack sc-stack-md" style={{ maxWidth: 340 }}>
            <p style={{ margin: 0, whiteSpace: 'pre-line', wordBreak: 'break-word' }}>{confirmBox.message}</p>
            <div className="sc-row sc-row-tight">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => answerConfirm(true)}>
                {tr('Đồng ý')}
              </button>
              <button type="button" autoFocus className="btn btn-sm" onClick={() => answerConfirm(false)}>
                {tr('Hủy')}
              </button>
            </div>
          </div>
        </div>
      )}

      {spacing !== null && (
        <form
          className="sc-card sc-stack sc-stack-md"
          onSubmit={(e) => {
            e.preventDefault();
            void handleAutoSpace(spacing.trim() === '' ? NaN : Number(spacing));
          }}
        >
          <label className="field">
            <span className="field-label">Khoảng hở cạnh nét thẳng (đơn vị font; nét tròn và chéo tự hẹp hơn)</span>
            <input autoFocus className="sc-input mono" inputMode="numeric" value={spacing} onChange={(e) => setSpacing(e.target.value)} />
          </label>
          <div className="sc-row sc-row-tight">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              Canh
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSpacing(null)}>
              Hủy
            </button>
          </div>
        </form>
      )}

      <div className="status-banner" data-kind={status.kind} role="status">
        {status.message}
      </div>
      <WarningList
        warnings={warnings}
        glyphs={glyphs}
        onGoToGlyph={(glyphName) => {
          setActiveTab('glyphs');
          setFocusGlyph(glyphName);
        }}
      />


      {newFont && (
        <form
          className="sc-card sc-stack sc-stack-md"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreateFont();
          }}
        >
          <label className="field">
            <span className="field-label">Tên font mới</span>
            <input
              autoFocus
              className="sc-input"
              value={newFont.family}
              onChange={(e) => setNewFont({ ...newFont, family: e.target.value })}
              placeholder="Ví dụ: SCCTLM Ruby"
            />
          </label>
          <label className="field">
            <span className="field-label">Kiểu đầu tiên (Regular, Light, Bold…)</span>
            <input
              className="sc-input"
              value={newFont.style}
              onChange={(e) => setNewFont({ ...newFont, style: e.target.value })}
            />
          </label>
          <div className="sc-row sc-row-tight">
            <button type="submit" className="btn btn-primary btn-sm">
              Tạo
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setNewFont(null)}>
              Hủy
            </button>
          </div>
        </form>
      )}


      {/* Stays mounted behind the mark screen, so search text and custom characters are kept. */}
      {(activeTab === 'glyphs' || activeTab === 'vi') && (
        <div
          className="glyphs-workspace"
          role="tabpanel"
          aria-label="Không gian Ký tự"
          style={activeTab === 'vi' ? { display: 'none' } : undefined}
        >
          <div className="glyphs-grid">
            <UnicodeGrid
              category={category}
              onCategory={pickCategory}
              sidebar={
                <SetSidebar category={category} mark={null} onCategory={pickCategory} onMark={(id) => { setMark(id); setActiveTab('vi'); }} />
              }
              glyphs={glyphs}
              mismatches={mismatches}
              fixable={compatibilityReport?.incompatibleGlyphs.filter((name) => compatibilityReport.glyphs[name]?.fixable.autoFix)}
              onFixGlyph={handleFixGlyph}
              busy={busy}
              onAssignCell={handleAssignCell}
              onBatchAssign={handleBatchAssign}
              onNamedAssign={handleNamedAssign}
              onCreateArtboards={handleCreateArtboards}
              guideMetrics={{
                capHeight: fontInfo.capHeight ?? 700,
                xHeight: fontInfo.xHeight ?? 500,
                ascender: fontInfo.ascender ?? 800,
                descender: fontInfo.descender ?? -200,
              }}
              onGuideMetricsChange={(next) => setFontInfo((prev) => ({ ...prev, ...next }))}
              onReadArtboards={() => handleReadArtboards()}
              onReadGlyphFiles={() => handleReadArtboards(true, true)}
              onOpenArtboard={handleOpenArtboard}
              onSendToAI={handleSendToAI}
              focusGlyph={focusGlyph}
              onFocusDone={() => setFocusGlyph(null)}
              onDeleteGlyph={handleDeleteGlyph}
              onAddAlternate={handleAddAlternate}
              onSyncMark={handleSyncMark}
              onCheckMissing={handleCheckMissing}
              onAutoSpace={() => setSpacing(String(suggestStemGap(glyphs)))}
              onDecompose={handleDecompose}
              onSelectGlyph={setEditorGlyphName}
            />
          </div>

          <details className="sc-card glyphs-advanced">
            <summary>Công cụ nâng cao: lấy nét đang chọn, xem outline</summary>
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
              <label className="sc-row" style={{ gap: 8, alignItems: 'center' }}>
                <input type="checkbox" checked={autoFit} onChange={(e) => setAutoFit(e.target.checked)} />
                <span>
                  Tự scale vừa khung
                  {units.length > 0 && fit.applied ? ` (đang phóng ×${fit.factor.toFixed(2)})` : ''}
                </span>
              </label>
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


          <section className="sc-card glyphs-outline">
            <div className="sc-card-head">
              <h2 className="sc-card-title">Xem trước outline</h2>
              {loadedGlyph && <span className="badge badge-muted mono">{loadedGlyph.name}</span>}
            </div>
            <OutlinePreview glyph={loadedGlyph} />
          </section>
          </details>
        </div>
      )}

      {activeTab === 'vi' && (
        <VietnameseTab
          key={mark}
          mark={mark}
          sidebar={<SetSidebar category={category} mark={mark} onCategory={pickCategory} onMark={setMark} />}
          glyphs={glyphs}
          busy={busy}
          onSelectGlyph={setEditorGlyphName}
          onOpenArtboard={handleOpenArtboard}
          onSyncMark={handleSyncMark}
          onAdjustUpperMarks={handleAdjustUpperMarks}
          onGenerate={handleGenerateVietnamese}
          onLinkBases={handleLinkBases}
          onDeleteGlyph={handleDeleteGlyph}
        >
          <AnchorEditor glyph={editorGlyph} glyphs={glyphs} busy={busy} onSaveGlyph={handleGlyphChange} />
        </VietnameseTab>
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
              editMaster={variableConfig.masters.find((master) => master.name === activeMasterName)}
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
              onSetPairKern={handleCanvasKern}
              kernOnly={kernOnly}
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
                kernOnly={kernOnly}
                onKernOnlyChange={setKernOnly}
                onAutoGroups={handleAutoKernGroups}
                onSuggestKern={handleSuggestKern}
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
            // A new italic font starts with the transform controls off, so it is not slanted twice.
            key={fontInfo.italicAngle ?? 0}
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
            activeGlyphs={glyphs}
            zones={zones}
            onRenameMaster={handleRenameMaster}
            onGoToGlyph={goToGlyph}
            onCloneGlyph={handleCloneGlyph}
            onRecheck={projectPath ? handleRecheck : undefined}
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
          <UpdateCard />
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
                    setProjectPath(null);
                  }}
                  spellCheck={false}
                  className="sc-input workspace-path-input"
                />
              </label>
              <div className="sc-row sc-row-between">
                <div className="sc-row sc-row-tight">
                  <button
                    type="button"
                    onClick={handleSaveClick}
                    disabled={busy || !getCepNode()}
                    className="btn btn-primary"
                  >
                    Lưu…
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenClick}
                    disabled={busy || !getCepNode()}
                    className="btn"
                  >
                    Mở…
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadDemo}
                    disabled={busy || !getCepNode()}
                    className="btn btn-blue"
                    title="Nạp fixtures/SCCTLM_Demo.scctlm (Regular + Light/Bold masters)"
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
          workspacePath={staticUfoPath}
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
