import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createCompilerRunner,
  type CompileFamilyResult,
  type CompileOtfResult,
  type CompileVariableResult,
  type CompilerRunner,
} from '../bridge/compiler-runner';
import { getCepNode } from '../bridge/node-fs';
import { createOsActions, type OsActions } from '../bridge/os-actions';
import { flattenGlyphContours } from '../core/diacritic-composer';
import { outlineBounds } from '../core/glyph-layout';
import type { DesignAxis, DesignInstance } from '../core/designspace-store';
import type { FontInfo, UfoGlyph } from '../core/types';

export type ExportMode = 'static' | 'family' | 'variable';

export interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  glyphs: Record<string, UfoGlyph>;
  fontInfo: FontInfo;
  workspacePath: string;
  designSpacePath?: string;
  projectRoot?: string;
  axes?: DesignAxis[];
  instances?: DesignInstance[];
  onMetadataChange?: (info: FontInfo) => void;
  onExported?: (result: CompileOtfResult) => void;
  onSaveProject?: () => Promise<void> | void;
}

interface ExportMetadata {
  familyName: string;
  styleName: string;
  version: string;
  designer: string;
  copyright: string;
  unitsPerEm: number;
  ascender: number;
  descender: number;
}

interface StatusState {
  kind: 'idle' | 'info' | 'running' | 'success' | 'error';
  message: string;
}

interface PreflightState {
  status: 'idle' | 'running' | 'done' | 'unavailable';
  errors: string[];
  warnings: string[];
}

interface PreviewMetrics {
  yMax: number;
  yMin: number;
  usWinAscent: number;
  usWinDescent: number;
  padding: number;
}

const DEV_BUILD_KEY = 'scctlm.font.devBuildSequence';
const VERSION_RE = /^(\d+)(?:\.(\d+))?$/;

const inputClass = 'sc-input';

function parseVersion(text: string): { major: number; minor: number } | null {
  const match = VERSION_RE.exec(text.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minorRaw = match[2] ?? '';
  const minor = minorRaw ? Number((minorRaw + '000').slice(0, 3)) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
  return { major, minor };
}

function metadataFromFontInfo(info: FontInfo): ExportMetadata {
  const major = Number.isFinite(info.versionMajor) ? Number(info.versionMajor) : 1;
  const minor = Number.isFinite(info.versionMinor) ? Number(info.versionMinor) : 0;
  const designerRaw = info.lib?.['com.scctlm.designer'];
  return {
    familyName: info.familyName || 'SCCTLM Font',
    styleName: info.styleName || 'Regular',
    version: `${Math.trunc(major)}.${String(Math.max(0, Math.trunc(minor))).padStart(3, '0')}`,
    designer: typeof designerRaw === 'string' ? designerRaw : '',
    copyright: info.copyright ?? '',
    unitsPerEm:
      Number.isFinite(info.unitsPerEm) && info.unitsPerEm > 0 ? Math.trunc(info.unitsPerEm) : 1000,
    ascender: Number.isFinite(info.ascender) ? Number(info.ascender) : 800,
    descender: Number.isFinite(info.descender) ? Number(info.descender) : -200,
  };
}

function mergeFontInfoMetadata(current: FontInfo, metadata: ExportMetadata): FontInfo {
  const version = parseVersion(metadata.version);
  const lib: Record<string, unknown> = { ...(current.lib ?? {}) };
  if (metadata.designer.trim()) lib['com.scctlm.designer'] = metadata.designer.trim();
  else delete lib['com.scctlm.designer'];
  return {
    ...current,
    familyName: metadata.familyName.trim() || current.familyName,
    styleName: metadata.styleName.trim() || current.styleName,
    unitsPerEm: Number.isFinite(metadata.unitsPerEm) ? metadata.unitsPerEm : current.unitsPerEm,
    ascender: Number.isFinite(metadata.ascender) ? metadata.ascender : current.ascender,
    descender: Number.isFinite(metadata.descender) ? metadata.descender : current.descender,
    versionMajor: version ? version.major : current.versionMajor,
    versionMinor: version ? version.minor : current.versionMinor,
    copyright: metadata.copyright || current.copyright,
    lib: Object.keys(lib).length > 0 ? lib : undefined,
  };
}

function sanitizeFilePart(value: string): string {
  return (
    value
      .trim()
      .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-')
      .replace(/\s+/g, '-')
      .replace(/^-+|-+$/g, '') || 'Font'
  );
}

function dirnameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (index <= 0) return '';
  if (index === 2 && /^[A-Za-z]:/.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.slice(0, index);
}

function joinLocal(base: string, part: string): string {
  if (!base) return part;
  const separator = base.includes('\\') || /^[A-Za-z]:/.test(base) ? '\\' : '/';
  return `${base.replace(/[\\/]+$/, '')}${separator}${part}`;
}

function defaultOutputDir(workspacePath: string): string {
  const trimmed = workspacePath.trim();
  if (trimmed) return dirnameOf(trimmed);
  const node = getCepNode();
  if (node) {
    try {
      const os = node.require('os') as { homedir(): string };
      const path = node.require('path') as { join(...parts: string[]): string };
      return path.join(os.homedir(), 'Documents', 'SCCTLM_Font', 'Export');
    } catch {
      // Fall through to an empty folder; the user can type an absolute output path.
    }
  }
  return '';
}

function computeOutPath(
  baseDir: string,
  familyName: string,
  styleName: string,
  devBuild: boolean,
  devSuffix: string,
  useDocumentFonts: boolean,
): string {
  const folder = useDocumentFonts && baseDir ? joinLocal(baseDir, 'Document Fonts') : baseDir;
  const family = devBuild && devSuffix.trim()
    ? `${familyName.trim() || 'SCCTLM Font'} ${devSuffix.trim()}`
    : familyName.trim() || 'SCCTLM Font';
  const style = styleName.trim() || 'Regular';
  const fileName = `${sanitizeFilePart(family)}-${sanitizeFilePart(style)}.otf`;
  return folder ? joinLocal(folder, fileName) : fileName;
}

function allocateDevSuffix(): string {
  let next = 1;
  try {
    const storage = (globalThis as typeof globalThis & { localStorage?: Storage }).localStorage;
    if (storage) {
      const current = Number.parseInt(storage.getItem(DEV_BUILD_KEY) ?? '0', 10);
      next = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
      storage.setItem(DEV_BUILD_KEY, String(next));
    }
  } catch {
    // Storage unavailable (file:// restrictions): still produce a usable suffix.
  }
  return `Dev ${String(next).padStart(3, '0')}`;
}

function incrementOutPath(path: string): string {
  const match = /^(.*?)(?:-(\d+))?(\.otf)$/i.exec(path);
  if (!match) return `${path || 'font'}-2.otf`;
  const stem = match[1];
  const current = match[2] ? Number.parseInt(match[2], 10) : 1;
  return `${stem}-${Number.isFinite(current) ? current + 1 : 2}${match[3]}`;
}

function computeVariablePaths(
  baseDir: string,
  familyName: string,
  devBuild: boolean,
  devSuffix: string,
): { ttf: string; cff2: string } {
  const family =
    devBuild && devSuffix.trim()
      ? `${familyName.trim() || 'SCCTLM Font'} ${devSuffix.trim()}`
      : familyName.trim() || 'SCCTLM Font';
  const stem = `${sanitizeFilePart(family)}-VF`;
  const ttf = baseDir ? joinLocal(baseDir, `${stem}.ttf`) : `${stem}.ttf`;
  const cff2 = baseDir ? joinLocal(baseDir, `${stem}-CFF2.otf`) : `${stem}-CFF2.otf`;
  return { ttf, cff2 };
}

function computeFamilyOutDir(baseDir: string): string {
  return baseDir ? joinLocal(baseDir, 'Family') : 'Family';
}

function computePreviewMetrics(
  glyphs: Record<string, UfoGlyph>,
  unitsPerEm: number,
  ascender: number,
  descender: number,
): PreviewMetrics {
  const upm = Number.isFinite(unitsPerEm) && unitsPerEm > 0 ? unitsPerEm : 1000;
  const asc = Number.isFinite(ascender) ? ascender : 800;
  const desc = Number.isFinite(descender) ? descender : -200;
  let yMax = Number.NEGATIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  for (const glyph of Object.values(glyphs)) {
    const contours = flattenGlyphContours(glyph, glyphs);
    const bounds = outlineBounds(contours);
    if (!bounds) continue;
    if (bounds.maxY > yMax) yMax = bounds.maxY;
    if (bounds.minY < yMin) yMin = bounds.minY;
  }
  if (!Number.isFinite(yMax) || !Number.isFinite(yMin)) {
    yMax = Math.max(asc, 0);
    yMin = Math.min(desc, 0);
  }
  const padding = Math.max(1, Math.ceil(upm * 0.02));
  const usWinAscent = Math.ceil(Math.max(yMax, asc)) + padding;
  const usWinDescent = Math.ceil(Math.max(-yMin, -desc, 0)) + padding;
  return { yMax, yMin, usWinAscent, usWinDescent, padding };
}

export function ExportModal({
  open,
  onClose,
  glyphs,
  fontInfo,
  workspacePath,
  designSpacePath,
  projectRoot,
  axes = [],
  instances = [],
  onMetadataChange,
  onExported,
  onSaveProject,
}: ExportModalProps) {
  const runner = useMemo<CompilerRunner | null>(() => {
    if (!getCepNode()) return null;
    try {
      return createCompilerRunner();
    } catch {
      return null;
    }
  }, []);
  const osActions = useMemo<OsActions | null>(() => {
    if (!getCepNode()) return null;
    try {
      return createOsActions();
    } catch {
      return null;
    }
  }, []);

  const [mode, setMode] = useState<ExportMode>('static');
  const [metadata, setMetadata] = useState<ExportMetadata>(() => metadataFromFontInfo(fontInfo));
  const [ufoPath, setUfoPath] = useState(workspacePath);
  const [designSpacePathValue, setDesignSpacePathValue] = useState(designSpacePath ?? '');
  const [baseOutputDir, setBaseOutputDir] = useState('');
  const [outPath, setOutPath] = useState('');
  const [outPathTouched, setOutPathTouched] = useState(false);
  const [familyOutDir, setFamilyOutDir] = useState('');
  const [variableOutPath, setVariableOutPath] = useState('');
  const [cff2OutPath, setCff2OutPath] = useState('');
  const [variableOutTouched, setVariableOutTouched] = useState(false);
  const [exportCff2, setExportCff2] = useState(true);
  const [devBuild, setDevBuild] = useState(false);
  const [devSuffix, setDevSuffix] = useState('Dev 001');
  const [useDocumentFonts, setUseDocumentFonts] = useState(false);
  const [status, setStatus] = useState<StatusState>({ kind: 'idle', message: '' });
  const [actionStatus, setActionStatus] = useState<StatusState>({ kind: 'idle', message: '' });
  const [lastResult, setLastResult] = useState<CompileOtfResult | null>(null);
  const [lastFamilyResult, setLastFamilyResult] = useState<CompileFamilyResult | null>(null);
  const [lastVariableResult, setLastVariableResult] = useState<CompileVariableResult | null>(null);
  const [lastOutputPaths, setLastOutputPaths] = useState<string[]>([]);
  const [preflight, setPreflight] = useState<PreflightState>({
    status: 'idle',
    errors: [],
    warnings: [],
  });
  const [preflightNonce, setPreflightNonce] = useState(0);
  const initializedOpenRef = useRef(false);

  const localWarnings = useMemo(() => {
    const warnings: string[] = [];
    if (Object.keys(glyphs).length === 0) {
      warnings.push('The workspace has no glyphs yet; save a .scctlm workspace first.');
    }
    if (!glyphs['.notdef']) {
      warnings.push('Missing .notdef glyph; the compiler will generate a fallback .notdef in memory.');
    }
    return warnings;
  }, [glyphs]);

  const previewMetrics = useMemo(
    () => computePreviewMetrics(glyphs, metadata.unitsPerEm, metadata.ascender, metadata.descender),
    [glyphs, metadata.unitsPerEm, metadata.ascender, metadata.descender],
  );

  const metadataErrors = useMemo(() => {
    const errors: string[] = [];
    if (!metadata.familyName.trim()) errors.push('Family name is required.');
    if (!metadata.styleName.trim()) errors.push('Style name is required.');
    if (!parseVersion(metadata.version)) errors.push('Version must look like 1.000 or 1.2.');
    if (!Number.isInteger(metadata.unitsPerEm) || metadata.unitsPerEm < 16 || metadata.unitsPerEm > 16384) {
      errors.push('Units per em must be an integer between 16 and 16384.');
    }
    if (!Number.isFinite(metadata.ascender) || !Number.isFinite(metadata.descender)) {
      errors.push('Ascender and descender must be numbers.');
    } else if (metadata.ascender <= metadata.descender) {
      errors.push('Ascender must be greater than descender.');
    }
    return errors;
  }, [metadata]);

  const effectiveFamilyName =
    devBuild && devSuffix.trim()
      ? `${metadata.familyName.trim() || 'SCCTLM Font'} ${devSuffix.trim()}`
      : metadata.familyName.trim() || 'SCCTLM Font';

  // Initialize the modal draft each time it opens (but don't reset while already open
  // when onMetadataChange updates fontInfo after a successful export).
  useEffect(() => {
    if (!open) {
      initializedOpenRef.current = false;
      return;
    }
    if (initializedOpenRef.current) return;
    initializedOpenRef.current = true;
    const draft = metadataFromFontInfo(fontInfo);
    const baseDir = defaultOutputDir(workspacePath);
    setMode('static');
    setMetadata(draft);
    setUfoPath(workspacePath);
    setDesignSpacePathValue(designSpacePath ?? (baseDir ? joinLocal(baseDir, 'font.designspace') : 'font.designspace'));
    setBaseOutputDir(baseDir);
    setOutPath(computeOutPath(baseDir, draft.familyName, draft.styleName, false, '', false));
    setOutPathTouched(false);
    setFamilyOutDir(computeFamilyOutDir(baseDir));
    const variablePaths = computeVariablePaths(baseDir, draft.familyName, false, '');
    setVariableOutPath(variablePaths.ttf);
    setCff2OutPath(variablePaths.cff2);
    setVariableOutTouched(false);
    setExportCff2(true);
    setDevBuild(false);
    setDevSuffix('Dev 001');
    setUseDocumentFonts(false);
    setStatus({ kind: 'idle', message: '' });
    setActionStatus({ kind: 'idle', message: '' });
    setLastResult(null);
    setLastFamilyResult(null);
    setLastVariableResult(null);
    setLastOutputPaths([]);
  }, [open, fontInfo, workspacePath, designSpacePath]);

  // Keep the auto-computed output paths in sync until the user edits them manually.
  useEffect(() => {
    if (!open || outPathTouched) return;
    if (mode === 'static') {
      setOutPath(
        computeOutPath(
          baseOutputDir,
          metadata.familyName,
          metadata.styleName,
          devBuild,
          devSuffix,
          useDocumentFonts,
        ),
      );
      return;
    }
    if (mode === 'variable' && !variableOutTouched) {
      const paths = computeVariablePaths(baseOutputDir, metadata.familyName, devBuild, devSuffix);
      setVariableOutPath(paths.ttf);
      setCff2OutPath(paths.cff2);
    }
  }, [
    mode,
    open,
    outPathTouched,
    variableOutTouched,
    baseOutputDir,
    metadata.familyName,
    metadata.styleName,
    devBuild,
    devSuffix,
    useDocumentFonts,
  ]);

  // Pre-flight validation through the sidecar, debounced while the UFO path is typed.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const localErrors: string[] = [];
    if (mode !== 'static') {
      const designErrors: string[] = [];
      if (!(designSpacePathValue || designSpacePath || '').trim()) {
        designErrors.push('DesignSpace path is required for family/variable export.');
      }
      setPreflight({ status: 'done', errors: designErrors, warnings: localWarnings });
      return;
    }
    if (!ufoPath.trim()) localErrors.push('UFO project path is required.');
    if (!runner) {
      setPreflight({ status: 'unavailable', errors: localErrors, warnings: localWarnings });
      return;
    }
    if (localErrors.length > 0) {
      setPreflight({ status: 'done', errors: localErrors, warnings: localWarnings });
      return;
    }
    setPreflight({ status: 'running', errors: [], warnings: localWarnings });
    const handle = setTimeout(() => {
      runner
        .validateUfo({ ufoPath: ufoPath.trim() })
        .then((res) => {
          if (cancelled) return;
          const errors = [...res.errors];
          if (!res.ok && errors.length === 0) errors.push(res.message ?? 'Pre-flight failed.');
          setPreflight({
            status: 'done',
            errors,
            warnings: [...res.warnings, ...localWarnings],
          });
        })
        .catch((err) => {
          if (cancelled) return;
          setPreflight({
            status: 'done',
            errors: [err instanceof Error ? err.message : String(err)],
            warnings: localWarnings,
          });
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [open, mode, ufoPath, designSpacePathValue, designSpacePath, runner, localWarnings, preflightNonce]);

  const updateMetadata = useCallback((patch: Partial<ExportMetadata>) => {
    setMetadata((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleDevBuild = useCallback((checked: boolean) => {
    setDevBuild(checked);
    if (checked) setDevSuffix(allocateDevSuffix());
    setOutPathTouched(false);
    setVariableOutTouched(false);
  }, []);

  const handleToggleDocumentFonts = useCallback((checked: boolean) => {
    setUseDocumentFonts(checked);
    setOutPathTouched(false);
  }, []);

  const handleAdvanceDevSuffix = useCallback(() => {
    setDevSuffix(allocateDevSuffix());
    setOutPathTouched(false);
    setVariableOutTouched(false);
  }, []);

  const handleExport = useCallback(async () => {
    if (!runner) {
      setStatus({
        kind: 'error',
        message: 'Export requires the CEP Node runtime. Open this panel inside Adobe Illustrator.',
      });
      return;
    }
    if (mode === 'static') {
      const validation = [...metadataErrors];
      if (!ufoPath.trim()) validation.push('UFO project path is required.');
      if (!outPath.trim()) validation.push('Output .otf path is required.');
      if (validation.length > 0) {
        setStatus({ kind: 'error', message: validation.join(' ') });
        return;
      }
      setStatus({ kind: 'running', message: `Compiling ${effectiveFamilyName} → ${outPath.trim()}…` });
      setActionStatus({ kind: 'idle', message: '' });
      setLastResult(null);
      setLastFamilyResult(null);
      setLastVariableResult(null);
      setLastOutputPaths([]);
      try {
        const result = await runner.compileOtf({
          ufoPath: ufoPath.trim(),
          outPath: outPath.trim(),
          ...(devBuild ? { devFamilySuffix: devSuffix.trim() } : {}),
          familyName: metadata.familyName.trim(),
          styleName: metadata.styleName.trim(),
          version: metadata.version.trim(),
          designer: metadata.designer,
          copyright: metadata.copyright,
          unitsPerEm: metadata.unitsPerEm,
          ascender: metadata.ascender,
          descender: metadata.descender,
        });
        setLastResult(result);
        if (result.ok) {
          setLastOutputPaths(result.outputPath ? [result.outputPath] : []);
          const duration = typeof result.durationMs === 'number' ? ` in ${Math.round(result.durationMs)} ms` : '';
          setStatus({
            kind: 'success',
            message: `Exported ${result.outputPath ?? outPath} — ${result.glyphCount ?? 0} glyph(s), ${result.kernPairs ?? 0} kern pair(s)${duration}.`,
          });
          onMetadataChange?.(mergeFontInfoMetadata(fontInfo, metadata));
          onExported?.(result);
          if (devBuild) setDevSuffix(allocateDevSuffix());
        } else {
          setStatus({ kind: 'error', message: result.message ?? 'Export failed.' });
        }
      } catch (err) {
        setStatus({
          kind: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    const designSpace = (designSpacePathValue || designSpacePath || '').trim();
    const validation = [...metadataErrors];
    if (!designSpace) validation.push('DesignSpace path is required for family/variable export.');
    if (mode === 'family' && !familyOutDir.trim()) validation.push('Family output directory is required.');
    if (mode === 'variable' && !variableOutPath.trim()) validation.push('Variable .ttf output path is required.');
    if (mode === 'variable' && exportCff2 && !cff2OutPath.trim()) {
      validation.push('CFF2 .otf output path is required when CFF2 export is enabled.');
    }
    if (validation.length > 0) {
      setStatus({ kind: 'error', message: validation.join(' ') });
      return;
    }
    setStatus({
      kind: 'running',
      message:
        mode === 'family'
          ? `Compiling ${effectiveFamilyName} family → ${familyOutDir.trim()}…`
          : `Compiling ${effectiveFamilyName} variable font → ${variableOutPath.trim()}…`,
    });
    setActionStatus({ kind: 'idle', message: '' });
    setLastResult(null);
    setLastFamilyResult(null);
    setLastVariableResult(null);
    setLastOutputPaths([]);
    try {
      if (onSaveProject) await onSaveProject();
      if (mode === 'family') {
        const result = await runner.compileFamily({
          designSpacePath: designSpace,
          outDir: familyOutDir.trim(),
          ...(projectRoot ? { projectRoot } : {}),
          ...(devBuild ? { devFamilySuffix: devSuffix.trim() } : {}),
          familyName: metadata.familyName.trim(),
          version: metadata.version.trim(),
          designer: metadata.designer,
          copyright: metadata.copyright,
          unitsPerEm: metadata.unitsPerEm,
          ascender: metadata.ascender,
          descender: metadata.descender,
        });
        setLastFamilyResult(result);
        if (result.ok) {
          const outputs = result.outputs.map((entry) => entry.outputPath);
          setLastOutputPaths(outputs);
          const duration = typeof result.durationMs === 'number' ? ` in ${Math.round(result.durationMs)} ms` : '';
          setStatus({
            kind: 'success',
            message: `Exported ${outputs.length} Static CFF v1 .otf instance(s)${
              result.synthesizedDefault ? ' (auto-synthesized default master)' : ''
            }${duration}: ${result.outputs.map((entry) => entry.styleName).join(', ')}.`,
          });
          onMetadataChange?.(mergeFontInfoMetadata(fontInfo, metadata));
          if (devBuild) setDevSuffix(allocateDevSuffix());
        } else {
          setStatus({ kind: 'error', message: result.message ?? 'Family export failed.' });
        }
      } else {
        const result = await runner.compileVariable({
          designSpacePath: designSpace,
          outPath: variableOutPath.trim(),
          ...(exportCff2 ? { cff2OutPath: cff2OutPath.trim() } : {}),
          ...(projectRoot ? { projectRoot } : {}),
          ...(devBuild ? { devFamilySuffix: devSuffix.trim() } : {}),
          familyName: metadata.familyName.trim(),
          version: metadata.version.trim(),
          designer: metadata.designer,
          copyright: metadata.copyright,
          unitsPerEm: metadata.unitsPerEm,
          ascender: metadata.ascender,
          descender: metadata.descender,
        });
        setLastVariableResult(result);
        if (result.ok) {
          const paths = [result.outputPath, result.cff2OutputPath].filter(
            (path): path is string => typeof path === 'string' && path.length > 0,
          );
          setLastOutputPaths(paths);
          const duration = typeof result.durationMs === 'number' ? ` in ${Math.round(result.durationMs)} ms` : '';
          setStatus({
            kind: 'success',
            message: `Exported Variable Font (${result.tables?.filter((tag) => ['fvar', 'STAT', 'gvar', 'CFF2', 'HVAR'].includes(tag)).join(', ')}) ${
              result.synthesizedDefault ? 'with auto-synthesized default master ' : ''
            }${duration}.`,
          });
          onMetadataChange?.(mergeFontInfoMetadata(fontInfo, metadata));
          if (devBuild) setDevSuffix(allocateDevSuffix());
        } else {
          setStatus({ kind: 'error', message: result.message ?? 'Variable export failed.' });
        }
      }
    } catch (err) {
      setStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [
    runner,
    mode,
    metadataErrors,
    ufoPath,
    outPath,
    designSpacePathValue,
    designSpacePath,
    familyOutDir,
    variableOutPath,
    cff2OutPath,
    exportCff2,
    projectRoot,
    effectiveFamilyName,
    devBuild,
    devSuffix,
    metadata,
    fontInfo,
    onMetadataChange,
    onExported,
    onSaveProject,
  ]);

  const handleDevRecovery = useCallback(() => {
    const suffix = allocateDevSuffix();
    setDevBuild(true);
    setDevSuffix(suffix);
    setUseDocumentFonts(false);
    setOutPathTouched(false);
    setStatus({
      kind: 'info',
      message: `Dev Test Build ready with family "${metadata.familyName.trim() || 'SCCTLM Font'} ${suffix}". Click Export .otf to write an unlocked test build.`,
    });
  }, [metadata.familyName]);

  const handleIncrementFileName = useCallback(() => {
    setOutPath((prev) => incrementOutPath(prev.trim()));
    setOutPathTouched(true);
    setStatus({ kind: 'info', message: 'New output file name selected. Click Export .otf to retry.' });
  }, []);

  const handleOpenOutputFolder = useCallback(async () => {
    const target =
      lastOutputPaths[0] ??
      lastVariableResult?.outputPath ??
      lastFamilyResult?.outputs[0]?.outputPath ??
      (mode === 'variable' ? variableOutPath.trim() : mode === 'family' ? familyOutDir.trim() : outPath.trim());
    if (!osActions) {
      setActionStatus({ kind: 'error', message: 'Opening folders requires the CEP Node runtime inside Illustrator.' });
      return;
    }
    setActionStatus({ kind: 'running', message: 'Opening output folder…' });
    try {
      const res = await osActions.openOutputFolder(target);
      setActionStatus({ kind: 'info', message: `Opened ${res.targetPath} in Explorer.` });
    } catch (err) {
      setActionStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }, [lastOutputPaths, lastVariableResult, lastFamilyResult, mode, variableOutPath, familyOutDir, outPath, osActions]);

  const handlePreviewFont = useCallback(async () => {
    const target =
      lastOutputPaths.find((path) => /\.(otf|ttf)$/i.test(path)) ??
      lastResult?.outputPath ??
      (mode === 'variable' ? variableOutPath.trim() : outPath.trim());
    if (!osActions) {
      setActionStatus({ kind: 'error', message: 'Font preview requires the CEP Node runtime inside Illustrator.' });
      return;
    }
    setActionStatus({ kind: 'running', message: 'Opening Font Viewer…' });
    try {
      const res = await osActions.previewInFontViewer(target);
      setActionStatus({ kind: 'info', message: `Opened ${res.targetPath} in Font Viewer.` });
    } catch (err) {
      setActionStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }, [lastOutputPaths, lastResult, mode, variableOutPath, outPath, osActions]);

  if (!open) return null;

  const running = status.kind === 'running';
  const preflightHasErrors = preflight.status === 'done' && preflight.errors.length > 0;
  const canExport = Boolean(runner) && !running && !preflightHasErrors;
  const activeFailure =
    mode === 'static'
      ? lastResult
      : mode === 'family'
        ? lastFamilyResult && !lastFamilyResult.ok
          ? lastFamilyResult
          : null
        : lastVariableResult && !lastVariableResult.ok
          ? lastVariableResult
          : null;
  const outputLocked = Boolean(
    activeFailure &&
      !activeFailure.ok &&
      (activeFailure.outputLocked || activeFailure.code === 'EBUSY' || activeFailure.code === 'EACCES'),
  );
  const successOutput = lastOutputPaths[0];

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Export static OTF"
    >
      <div className="modal-dialog">
        <header className="modal-head">
          <div className="modal-head-main">
            <h2 className="modal-title">
              {mode === 'static'
                ? 'Export Static .otf'
                : mode === 'family'
                  ? 'Export Static .otf Family'
                  : 'Export Variable Font'}
              <span className="badge badge-muted">Font compiler</span>
            </h2>
            <p className="modal-subtitle">
              {mode === 'static'
                ? 'Compiles the UFO v3 workspace with a local fontTools + ufo2ft sidecar (CFF cubic Bézier, GPOS kern/mark/mkmk, GSUB ccmp, Vietnamese-safe vertical metrics).'
                : mode === 'family'
                  ? 'Instantiates every named DesignSpace instance via ufoProcessor + fontMath and compiles each to a true Static CFF v1 .otf via ufo2ft.compileOTF().'
                  : 'Compiles the DesignSpace with ufo2ft: Variable .ttf (gvar, default) plus optional Variable .otf (CFF2), emitting fvar, STAT and HVAR. Missing default master (Regular 400) is synthesized automatically.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={running}
            className="btn btn-sm"
            aria-label="Close export dialog"
          >
            Close
          </button>
        </header>

        <div className="export-tabs" role="tablist" aria-label="Export format">
          {(
            [
              ['static', 'Static OTF', 'Single master'],
              ['family', 'Static Family', 'All instances'],
              ['variable', 'Variable Font', '.ttf gvar + .otf CFF2'],
            ] as Array<[ExportMode, string, string]>
          ).map(([value, label, sublabel]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              title={sublabel}
              onClick={() => {
                setMode(value);
                setStatus({ kind: 'idle', message: '' });
                setLastOutputPaths([]);
              }}
              disabled={running}
              className={`export-tab ${mode === value ? 'on' : ''}`}
            >
              <span className="export-tab-main">{label}</span>
              <span className="export-tab-sub">{sublabel}</span>
            </button>
          ))}
        </div>
        {mode !== 'static' && (
          <p className="export-note">
            {axes.length} axis(es) · {instances.length} named instance(s)
            {instances.length > 0 ? `: ${instances.map((instance) => instance.styleName || instance.name).join(', ')}` : ''}
          </p>
        )}

        {!runner && (
          <p className="export-status is-error" style={{ color: 'var(--warn)' }}>
            The compiler sidecar requires the CEP Node runtime. Open this panel inside Adobe Illustrator
            (and build the sidecar with compiler/build-exe.ps1 on Windows or compiler/build-mac.sh on macOS).
          </p>
        )}

        <section className="export-section">
          <div className="export-section-head">
            <h3 className="sc-section-label">Font metadata</h3>
            <span className="badge badge-muted">Naming + metrics</span>
          </div>
          <div className="sc-grid-2">
            <label className="field">
              <span className="field-label">Family Name</span>
              <input
                value={metadata.familyName}
                onChange={(e) => updateMetadata({ familyName: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className="field">
              <span className="field-label">Style Name</span>
              <input
                value={metadata.styleName}
                onChange={(e) => updateMetadata({ styleName: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className="field">
              <span className="field-label">Version</span>
              <input
                value={metadata.version}
                onChange={(e) => updateMetadata({ version: e.target.value })}
                placeholder="1.000"
                className={`${inputClass} tabular`}
              />
            </label>
            <label className="field">
              <span className="field-label">Designer</span>
              <input
                value={metadata.designer}
                onChange={(e) => updateMetadata({ designer: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className="field" style={{ gridColumn: '1 / -1' }}>
              <span className="field-label">Copyright</span>
              <input
                value={metadata.copyright}
                onChange={(e) => updateMetadata({ copyright: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className="field">
              <span className="field-label">UPM</span>
              <input
                type="number"
                value={metadata.unitsPerEm}
                onChange={(e) => updateMetadata({ unitsPerEm: Number(e.target.value) })}
                className={`${inputClass} sc-number tabular`}
              />
            </label>
            <div className="sc-grid-2">
              <label className="field">
                <span className="field-label">Ascender</span>
                <input
                  type="number"
                  value={metadata.ascender}
                  onChange={(e) => updateMetadata({ ascender: Number(e.target.value) })}
                  className={`${inputClass} sc-number tabular`}
                />
              </label>
              <label className="field">
                <span className="field-label">Descender</span>
                <input
                  type="number"
                  value={metadata.descender}
                  onChange={(e) => updateMetadata({ descender: Number(e.target.value) })}
                  className={`${inputClass} sc-number tabular`}
                />
              </label>
            </div>
          </div>
          {metadataErrors.length > 0 && (
            <ul className="preflight-list is-error">
              {metadataErrors.map((error, index) => (
                <li key={index}>{error}</li>
              ))}
            </ul>
          )}
        </section>

        <section className="export-section">
          <div className="export-section-head">
            <h3 className="sc-section-label">Vertical metrics preview</h3>
            <span className="badge badge-green">USE_TYPO_METRICS bit set</span>
          </div>
          <div className="export-metrics">
            <span>yMax: {previewMetrics.yMax.toFixed(1)}</span>
            <span>yMin: {previewMetrics.yMin.toFixed(1)}</span>
            <span>usWinAscent: {previewMetrics.usWinAscent}</span>
            <span>usWinDescent: {previewMetrics.usWinDescent}</span>
          </div>
          <p className="export-note">
            Computed from the actual glyph bounding box (including component-based stacked accents)
            plus {previewMetrics.padding} units padding; sTypoAscender/Descender and hhea stay aligned.
          </p>
        </section>

        <section className="export-section">
          <div className="export-section-head">
            <h3 className="sc-section-label">Windows export mode</h3>
          </div>
          <label className={`dev-build-card ${devBuild ? 'is-on' : ''}`}>
            <input
              type="checkbox"
              className="switch"
              checked={devBuild}
              onChange={(e) => handleToggleDevBuild(e.target.checked)}
            />
            <span className="dev-build-text">
              <span className="dev-build-title">Dev Test Build (auto-incrementing family name)</span>
              <span className="dev-build-sub">
                Bypass Windows font locks and Illustrator&apos;s AdobeFnt*.lst cache for side-by-side kerning tests.
              </span>
            </span>
          </label>
          {devBuild && (
            <div className="dev-build-body">
              <div className="sc-row" style={{ alignItems: 'flex-end' }}>
                <label className="field">
                  <span className="field-label">Family suffix</span>
                  <input
                    value={devSuffix}
                    onChange={(e) => {
                      setDevSuffix(e.target.value);
                      setOutPathTouched(false);
                    }}
                    className="sc-input"
                    style={{ width: 128 }}
                  />
                </label>
                <button
                  type="button"
                  onClick={handleAdvanceDevSuffix}
                  className="btn btn-sm"
                >
                  Next suffix
                </button>
                <span className="fs-sm" style={{ paddingBottom: 3 }}>
                  Exports as: <b>{effectiveFamilyName}</b>
                </span>
              </div>
              <p className="export-note">
                Versioned family names bypass Windows font locks and Illustrator&apos;s AdobeFnt*.lst cache
                so kerning iterations stay side-by-side.
              </p>
            </div>
          )}
          <label className="check-row">
            <input
              type="checkbox"
              className="sc-check"
              checked={useDocumentFonts}
              onChange={(e) => handleToggleDocumentFonts(e.target.checked)}
            />
            Export into a Document Fonts folder
          </label>
          {useDocumentFonts && (
            <p className="export-note" style={{ paddingLeft: 21 }}>
              Writes into Document Fonts beside the project. Copy or point it next to your .ai document
              to test live in Illustrator without a Windows font lock.
            </p>
          )}
        </section>

        <section className="export-section">
          <div className="export-section-head">
            <h3 className="sc-section-label">Project &amp; output</h3>
          </div>
          {mode === 'static' ? (
            <>
              <label className="field">
                <span className="field-label">UFO v3 project folder (.scctlm)</span>
                <input
                  value={ufoPath}
                  onChange={(e) => setUfoPath(e.target.value)}
                  spellCheck={false}
                  className={`${inputClass} sc-mono`}
                />
              </label>
              <label className="field">
                <span className="field-label">Output .otf path</span>
                <input
                  value={outPath}
                  onChange={(e) => {
                    setOutPath(e.target.value);
                    setOutPathTouched(true);
                  }}
                  spellCheck={false}
                  className={`${inputClass} sc-mono`}
                />
              </label>
            </>
          ) : (
            <>
              <label className="field">
                <span className="field-label">DesignSpace v5 manifest (.designspace)</span>
                <input
                  value={designSpacePathValue}
                  onChange={(e) => setDesignSpacePathValue(e.target.value)}
                  spellCheck={false}
                  className={`${inputClass} sc-mono`}
                />
              </label>
              {onSaveProject && (
                <p className="export-note">
                  The current masters, groups and designspace are saved before compiling.
                </p>
              )}
              {mode === 'family' ? (
                <label className="field">
                  <span className="field-label">Output folder for family .otf instances</span>
                  <input
                    value={familyOutDir}
                    onChange={(e) => setFamilyOutDir(e.target.value)}
                    spellCheck={false}
                    className={`${inputClass} sc-mono`}
                  />
                </label>
              ) : (
                <>
                  <label className="field">
                    <span className="field-label">Variable .ttf path (gvar, default)</span>
                    <input
                      value={variableOutPath}
                      onChange={(e) => {
                        setVariableOutPath(e.target.value);
                        setVariableOutTouched(true);
                      }}
                      spellCheck={false}
                      className={`${inputClass} sc-mono`}
                    />
                  </label>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      className="sc-check"
                      checked={exportCff2}
                      onChange={(e) => setExportCff2(e.target.checked)}
                    />
                    Also export Variable .otf (CFF2)
                  </label>
                  {exportCff2 && (
                    <label className="field">
                      <span className="field-label">Optional Variable CFF2 .otf path</span>
                      <input
                        value={cff2OutPath}
                        onChange={(e) => {
                          setCff2OutPath(e.target.value);
                          setVariableOutTouched(true);
                        }}
                        spellCheck={false}
                        className={`${inputClass} sc-mono`}
                      />
                    </label>
                  )}
                </>
              )}
            </>
          )}
        </section>

        <section className="export-section">
          <div className="export-section-head">
            <h3 className="sc-section-label">Pre-flight checklist</h3>
            <button
              type="button"
              onClick={() => setPreflightNonce((n) => n + 1)}
              disabled={preflight.status === 'running' || !ufoPath.trim()}
              className="btn btn-sm"
            >
              Re-run pre-flight
            </button>
          </div>
          {mode !== 'static' ? (
            <>
              <div className="preflight-status is-wait">
                <span className="dot component" />
                Each master UFO is pre-flighted inside compile-{mode === 'family' ? 'family' : 'variable'} before
                any output is written. DesignSpace paths are validated against the project root.
              </div>
            </>
          ) : (
            <>
              {preflight.status === 'running' && (
                <div className="preflight-status is-wait">
                  <span className="dot component" />
                  Running pre-flight validation…
                </div>
              )}
              {preflight.status === 'unavailable' && (
                <div className="preflight-status is-warn">
                  <span className="dot overridden" />
                  Sidecar pre-flight unavailable without the CEP Node runtime; local warnings:
                </div>
              )}
              {preflight.status === 'idle' && (
                <div className="preflight-status">
                  <span className="dot empty" />
                  Pre-flight runs automatically before export.
                </div>
              )}
              {preflight.errors.length > 0 && (
                <ul className="preflight-list is-error">
                  {preflight.errors.map((error, index) => (
                    <li key={index}>{error}</li>
                  ))}
                </ul>
              )}
              {preflight.warnings.length > 0 && (
                <ul className="preflight-list is-warn">
                  {preflight.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              )}
              {preflight.status === 'done' && preflight.errors.length === 0 && preflight.warnings.length === 0 && (
                <div className="preflight-status is-pass">
                  <span className="dot direct" />
                  Pre-flight checks passed.
                </div>
              )}
            </>
          )}
        </section>

        <section className="export-section">
          <div className="export-actions">
            <button
              type="button"
              onClick={handleExport}
              disabled={!canExport}
              className="btn btn-primary btn-lg"
            >
              {running
                ? 'Compiling…'
                : mode === 'static'
                  ? 'Export .otf'
                  : mode === 'family'
                    ? 'Export Family (.otf)'
                    : 'Export Variable Font'}
            </button>
            <button
              type="button"
              onClick={handleOpenOutputFolder}
              disabled={!successOutput || !osActions || actionStatus.kind === 'running'}
              className="btn btn-sm"
            >
              Open Output Folder
            </button>
            <button
              type="button"
              onClick={handlePreviewFont}
              disabled={!successOutput || !osActions || actionStatus.kind === 'running'}
              className="btn btn-blue btn-sm"
            >
              Preview in Font Viewer
            </button>
          </div>
          {status.kind !== 'idle' && status.message && (
            <p
              className={`export-status ${
                status.kind === 'error'
                  ? 'is-error'
                  : status.kind === 'success'
                    ? 'is-success'
                    : status.kind === 'running'
                      ? 'is-running'
                      : ''
              }`}
            >
              {status.message}
            </p>
          )}
          {actionStatus.kind !== 'idle' && actionStatus.message && (
            <p
              className={`export-note ${actionStatus.kind === 'error' ? 'text-err' : ''}`}
            >
              {actionStatus.message}
            </p>
          )}
          {outputLocked && (
            <div className="export-lock-card">
              <p style={{ fontWeight: 600 }}>
                The output file is locked (EBUSY/EACCES). Illustrator or Font Viewer is probably holding it.
              </p>
              {activeFailure?.suggestions && activeFailure.suggestions.length > 0 && (
                <ul className="preflight-list is-warn" style={{ margin: 0 }}>
                  {activeFailure.suggestions.map((suggestion, index) => (
                    <li key={index}>{suggestion}</li>
                  ))}
                </ul>
              )}
              <div className="sc-row sc-row-tight">
                <button
                  type="button"
                  onClick={handleDevRecovery}
                  className="btn btn-amber btn-sm"
                >
                  Export as Dev Test Build
                </button>
                <button
                  type="button"
                  onClick={handleIncrementFileName}
                  className="btn btn-sm"
                >
                  Use New File Name
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
