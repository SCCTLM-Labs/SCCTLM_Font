// CEP sidecar bridge for the Python font compiler.
//
// - Resolves the standalone compiler relative to the extension root:
//   `bin/compiler/scctlm-font-compiler.exe` (Windows) or
//   `bin/compiler/scctlm-font-compiler` (macOS).
// - Invokes it with `child_process.execFile` and array args only (never `exec`,
//   never a shell). Structured output is read from a temp `--result-json` file so
//   noisy stdout/stderr warnings cannot corrupt parsing.
// - A single-flight compile lock prevents overlapping compiles; timeouts (30s default)
//   terminate the whole Windows process tree via `taskkill /PID <pid> /T /F`, or the
//   process on macOS, and always clean up the temp result file.
// - Detects Windows font lock errors (`EBUSY` / `EACCES` / WinError 32) and returns
//   actionable recovery suggestions for the Export modal.

import { extensionBaseDir } from './cep-client';
import { getCepNode } from './node-fs';

export type CompilerPlatform = 'win32' | 'darwin' | 'linux' | string;

export type CompilerErrorCode =
  | 'INVALID_ARGUMENTS'
  | 'COMPILE_IN_PROGRESS'
  | 'SIDECAR_NOT_FOUND'
  | 'TIMEOUT'
  | 'EBUSY'
  | 'EACCES'
  | 'OUTPUT_LOCKED'
  | 'PREFLIGHT_FAILED'
  | 'PATH_CONTAINMENT'
  | 'COMPILE_FAILED'
  | 'INVALID_RESULT'
  | 'SPAWN_FAILED'
  | 'UNKNOWN';

export interface CompileOtfRequest {
  ufoPath: string;
  outPath: string;
  devFamilySuffix?: string;
  familyName?: string;
  styleName?: string;
  version?: string;
  designer?: string;
  copyright?: string;
  unitsPerEm?: number;
  ascender?: number;
  descender?: number;
  subroutinize?: boolean;
  timeoutMs?: number;
}

export interface CompileOtfResult {
  ok: boolean;
  command: 'compile-otf';
  outputPath?: string;
  familyName?: string;
  styleName?: string;
  glyphCount?: number;
  kernPairs?: number;
  ccmpRuleCount?: number;
  usWinAscent?: number;
  usWinDescent?: number;
  typoAscender?: number;
  typoDescender?: number;
  warnings: string[];
  errors: string[];
  code?: CompilerErrorCode;
  message?: string;
  outputLocked?: boolean;
  suggestions?: string[];
  durationMs?: number;
  sidecarPath?: string;
  raw?: unknown;
}

export interface CompileFamilyRequest {
  designSpacePath: string;
  outDir: string;
  projectRoot?: string;
  devFamilySuffix?: string;
  familyName?: string;
  version?: string;
  designer?: string;
  copyright?: string;
  unitsPerEm?: number;
  ascender?: number;
  descender?: number;
  subroutinize?: boolean;
  timeoutMs?: number;
}

export interface CompileFamilyOutput {
  instanceName: string;
  familyName: string;
  styleName: string;
  outputPath: string;
  glyphCount?: number;
  ccmpRuleCount?: number;
  usWinAscent?: number;
  usWinDescent?: number;
  tables?: string[];
}

export interface CompileFamilyResult {
  ok: boolean;
  command: 'compile-family';
  designspacePath?: string;
  outDir?: string;
  synthesizedDefault?: boolean;
  outputs: CompileFamilyOutput[];
  instanceCount?: number;
  usWinAscent?: number;
  usWinDescent?: number;
  warnings: string[];
  errors: string[];
  code?: CompilerErrorCode;
  message?: string;
  outputLocked?: boolean;
  suggestions?: string[];
  durationMs?: number;
  sidecarPath?: string;
  raw?: unknown;
}

export interface CompileVariableRequest {
  designSpacePath: string;
  outPath: string;
  cff2OutPath?: string;
  projectRoot?: string;
  devFamilySuffix?: string;
  familyName?: string;
  version?: string;
  designer?: string;
  copyright?: string;
  unitsPerEm?: number;
  ascender?: number;
  descender?: number;
  timeoutMs?: number;
}

export interface VariableAxisSummary {
  tag: string;
  minValue: number;
  defaultValue: number;
  maxValue: number;
}

export interface VariableInstanceSummary {
  name: string;
  coordinates: Record<string, number>;
}

export interface CompileVariableResult {
  ok: boolean;
  command: 'compile-variable';
  outputPath?: string;
  cff2OutputPath?: string;
  synthesizedDefault?: boolean;
  tables?: string[];
  fvarAxes?: VariableAxisSummary[];
  instances?: VariableInstanceSummary[];
  usWinAscent?: number;
  usWinDescent?: number;
  hasGvar?: boolean;
  hasCFF2?: boolean;
  hasSTAT?: boolean;
  hasHVAR?: boolean;
  warnings: string[];
  errors: string[];
  code?: CompilerErrorCode;
  message?: string;
  outputLocked?: boolean;
  suggestions?: string[];
  durationMs?: number;
  sidecarPath?: string;
  raw?: unknown;
}

export interface ValidateUfoRequest {
  ufoPath: string;
  projectRoot?: string;
  timeoutMs?: number;
}

export interface ValidateUfoResult {
  ok: boolean;
  command: 'validate-ufo';
  glyphCount?: number;
  unicodeCount?: number;
  needsNotdef?: boolean;
  warnings: string[];
  errors: string[];
  code?: CompilerErrorCode;
  message?: string;
  durationMs?: number;
  sidecarPath?: string;
  raw?: unknown;
}

export interface ExecFileError extends Error {
  code?: string | number;
  errno?: string | number;
  winerror?: number;
  signal?: string;
  killed?: boolean;
}

export interface ExecFileChild {
  pid?: number;
  kill(signal?: string | number): boolean;
}

export interface ExecFileOptions {
  windowsHide?: boolean;
  cwd?: string;
  maxBuffer?: number;
  timeout?: number;
  encoding?: string;
}

export type ExecFileCallback = (
  error: ExecFileError | null,
  stdout: string | Uint8Array,
  stderr: string | Uint8Array,
) => void;

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
  callback: ExecFileCallback,
) => ExecFileChild;

export type KillTreeFn = (
  child: ExecFileChild | null,
  pid: number,
  platform: CompilerPlatform,
) => Promise<void> | void;

export interface CompilerRunnerDeps {
  platform?: CompilerPlatform;
  extensionRoot?: string;
  execFile?: ExecFileLike;
  readFile?: (path: string) => Promise<string>;
  unlink?: (path: string) => Promise<void>;
  tmpdir?: () => string;
  join?: (...parts: string[]) => string;
  randomToken?: () => string;
  killTree?: KillTreeFn;
  timeoutMs?: number;
}

type AnyCompilerCommand = 'compile-otf' | 'compile-family' | 'compile-variable' | 'validate-ufo';
type AnyCompilerResult =
  | CompileOtfResult
  | CompileFamilyResult
  | CompileVariableResult
  | ValidateUfoResult;

export interface CompilerRunner {
  readonly sidecarPath: string;
  readonly platform: CompilerPlatform;
  compileOtf(request: CompileOtfRequest): Promise<CompileOtfResult>;
  compileFamily(request: CompileFamilyRequest): Promise<CompileFamilyResult>;
  compileVariable(request: CompileVariableRequest): Promise<CompileVariableResult>;
  validateUfo(request: ValidateUfoRequest): Promise<ValidateUfoResult>;
  isCompiling(): boolean;
}

export const DEFAULT_COMPILE_TIMEOUT_MS = 30000;
export const DEFAULT_FAMILY_TIMEOUT_MS = 180000;
export const DEFAULT_VARIABLE_TIMEOUT_MS = 180000;
const MAX_METADATA_ARG_LENGTH = 512;

export class CompilerInputError extends Error {
  readonly code: CompilerErrorCode;

  constructor(code: CompilerErrorCode, message: string) {
    super(message);
    this.name = 'CompilerInputError';
    this.code = code;
  }
}

export function sidecarExecutableName(platform: CompilerPlatform): string {
  return platform === 'win32' ? 'scctlm-font-compiler.exe' : 'scctlm-font-compiler';
}

/** Resolves `<extensionRoot>/bin/compiler/scctlm-font-compiler[.exe]` for the platform. */
export function resolveCompilerPath(
  extensionRoot: string,
  platform: CompilerPlatform,
  join: (...parts: string[]) => string = (...parts) =>
    parts.join(platform === 'win32' ? '\\' : '/'),
): string {
  const root = extensionRoot.replace(/[\\/]+$/, '');
  return join(root, 'bin', 'compiler', sidecarExecutableName(platform));
}

/** Returns `taskkill` arguments for terminating a full Windows process tree. */
export function buildTaskkillArgs(pid: number): string[] {
  return ['/PID', String(pid), '/T', '/F'];
}

/**
 * Validates an absolute local path used for compiler input/output. Rejects relative
 * paths, UNC paths, drive-relative paths, NUL bytes, `..` traversal, ADS colons and
 * disallowed extensions.
 */
export function validateCompilerPath(
  raw: unknown,
  label: string,
  options: { platform: CompilerPlatform; extension?: string },
): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} is required`);
  }
  if (raw.includes('\0')) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} contains a NUL byte`);
  }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must be a local path, not a UNC path`);
  }
  const absolute =
    options.platform === 'win32'
      ? /^[A-Za-z]:[\\/]/.test(raw)
      : raw.startsWith('/') && !raw.startsWith('//');
  if (!absolute) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must be an absolute local path`);
  }
  const rest = options.platform === 'win32' ? raw.slice(2) : raw;
  const segments = rest.split(/[\\/]+/).filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must point to a file`);
  }
  if (segments.some((segment) => segment === '.')) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must not contain '.' segments`);
  }
  if (segments.some((segment) => segment === '..')) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must not contain '..' traversal segments`);
  }
  if (segments.some((segment) => segment.includes(':'))) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must not contain ':' outside the drive prefix`);
  }
  if (raw.endsWith('/') || raw.endsWith('\\')) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must be a file path, not a directory`);
  }
  if (options.extension) {
    const last = segments[segments.length - 1];
    if (!last.toLowerCase().endsWith(options.extension.toLowerCase())) {
      throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must end with ${options.extension}`);
    }
  }
  return raw;
}

/** Validates an absolute local directory path (trailing separators trimmed). */
export function validateCompilerDirectoryPath(
  raw: unknown,
  label: string,
  options: { platform: CompilerPlatform },
): string {
  if (typeof raw !== 'string') {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} is required`);
  }
  if (raw.includes('\0')) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} contains a NUL byte`);
  }
  const trimmed = raw.replace(/[\\/]+$/, '');
  const driveRoot = options.platform === 'win32' ? /^[A-Za-z]:$/ : /^$/;
  if (trimmed.length === 0 || driveRoot.test(trimmed)) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must be a subdirectory path, not a drive root`);
  }
  return validateCompilerPath(trimmed, label, { platform: options.platform });
}

function validateMetadataString(value: unknown, label: string, maxLength = MAX_METADATA_ARG_LENGTH): string {
  if (typeof value !== 'string') {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must be a string`);
  }
  if (value.includes('\0')) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} contains a NUL byte`);
  }
  if (value.length > maxLength) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} is too long (max ${maxLength} characters)`);
  }
  return value;
}

function validateFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CompilerInputError('INVALID_ARGUMENTS', `${label} must be a finite number`);
  }
  return value;
}

function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null) return '';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : '';
}

function errorNumber(err: unknown, key: 'errno' | 'winerror'): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const value = (err as { [key: string]: unknown })[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (key === 'errno' && typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return undefined;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String(err.message ?? '');
  }
  return '';
}

/** Detects Windows font-lock errors from codes, Win32 error numbers, errno or messages. */
export function detectOutputLockCode(source: {
  code?: unknown;
  message?: unknown;
  winerror?: unknown;
  errno?: unknown;
  errnoName?: unknown;
}): 'EBUSY' | 'EACCES' | null {
  const code = typeof source.code === 'string' ? source.code : '';
  const message = typeof source.message === 'string' ? source.message : '';
  const winerror = typeof source.winerror === 'number' ? source.winerror : Number(source.winerror);
  const errnoValue = typeof source.errno === 'number' ? source.errno : Number(source.errno);
  const errnoName = typeof source.errnoName === 'string' ? source.errnoName.toUpperCase() : '';
  if (winerror === 32 || code === 'EBUSY' || errnoName === 'EBUSY' || errnoValue === 16) {
    return 'EBUSY';
  }
  if (winerror === 5 || code === 'EACCES' || errnoName === 'EACCES' || errnoName === 'EPERM' || errnoValue === 13) {
    return 'EACCES';
  }
  if (code === 'OUTPUT_LOCKED') return 'EBUSY';
  if (/EBUSY|WinError\s*32|sharing violation|being used by another process/i.test(message)) {
    return 'EBUSY';
  }
  if (/EACCES|EPERM|access is denied|permission denied/i.test(message)) {
    return 'EACCES';
  }
  return null;
}

function normalizeSidecarCode(code: string | undefined): CompilerErrorCode {
  switch (code) {
    case 'INVALID_ARGUMENTS':
      return 'INVALID_ARGUMENTS';
    case 'PREFLIGHT_FAILED':
      return 'PREFLIGHT_FAILED';
    case 'PATH_CONTAINMENT':
      return 'PATH_CONTAINMENT';
    case 'COMPILE_FAILED':
    case 'UFO_LOAD_FAILED':
    case 'IO_ERROR':
    case 'INTERNAL_ERROR':
      return 'COMPILE_FAILED';
    case 'OUTPUT_LOCKED':
    case 'EBUSY':
      return 'EBUSY';
    case 'EACCES':
      return 'EACCES';
    case 'TIMEOUT':
      return 'TIMEOUT';
    default:
      return 'UNKNOWN';
  }
}

interface SidecarErrorPayload {
  code?: string;
  message?: string;
  winerror?: number;
  errno?: number | string;
  errnoName?: string;
}

interface SidecarPayload {
  ok?: boolean;
  outputPath?: string;
  cff2OutputPath?: string;
  designspacePath?: string;
  outDir?: string;
  familyName?: string;
  styleName?: string;
  glyphCount?: number;
  unicodeCount?: number;
  needsNotdef?: boolean;
  kernPairs?: number;
  kerningPairCount?: number;
  ccmpRuleCount?: number;
  usWinAscent?: number;
  usWinDescent?: number;
  typoAscender?: number;
  typoDescender?: number;
  synthesizedDefault?: boolean;
  tables?: string[];
  outputs?: CompileFamilyOutput[];
  fvarAxes?: VariableAxisSummary[];
  instances?: VariableInstanceSummary[];
  instanceCount?: number;
  hasGvar?: boolean;
  hasCFF2?: boolean;
  hasSTAT?: boolean;
  hasHVAR?: boolean;
  durationMs?: number;
  warnings: string[];
  errors: string[];
  error?: SidecarErrorPayload;
}

/** Parses the sidecar's JSON result boundary into a validated, typed payload. */
function parseSidecarPayload(raw: unknown): SidecarPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as { [key: string]: unknown };
  const readString = (key: string): string | undefined => (typeof obj[key] === 'string' ? obj[key] : undefined);
  const readNumber = (key: string): number | undefined =>
    typeof obj[key] === 'number' && Number.isFinite(obj[key]) ? obj[key] : undefined;
  const readStringArray = (key: string): string[] => {
    const value = obj[key];
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === 'string');
  };
  const readBool = (key: string): boolean | undefined => (typeof obj[key] === 'boolean' ? obj[key] : undefined);
  const readStringArrayValue = (key: string): string[] | undefined => {
    const value = obj[key];
    if (!Array.isArray(value)) return undefined;
    return value.filter((item): item is string => typeof item === 'string');
  };
  const rawOutputs = obj.outputs;
  const outputs: CompileFamilyOutput[] | undefined = Array.isArray(rawOutputs)
    ? rawOutputs
        .map((item): CompileFamilyOutput | null => {
          if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
          const entry = item as { [key: string]: unknown };
          if (typeof entry.outputPath !== 'string') return null;
          return {
            instanceName: typeof entry.instanceName === 'string' ? entry.instanceName : '',
            familyName: typeof entry.familyName === 'string' ? entry.familyName : '',
            styleName: typeof entry.styleName === 'string' ? entry.styleName : '',
            outputPath: entry.outputPath,
            glyphCount: typeof entry.glyphCount === 'number' ? entry.glyphCount : undefined,
            ccmpRuleCount: typeof entry.ccmpRuleCount === 'number' ? entry.ccmpRuleCount : undefined,
            usWinAscent: typeof entry.usWinAscent === 'number' ? entry.usWinAscent : undefined,
            usWinDescent: typeof entry.usWinDescent === 'number' ? entry.usWinDescent : undefined,
            tables: Array.isArray(entry.tables)
              ? entry.tables.filter((tag): tag is string => typeof tag === 'string')
              : undefined,
          };
        })
        .filter((item): item is CompileFamilyOutput => item !== null)
    : undefined;
  const rawAxes = obj.fvarAxes;
  const fvarAxes: VariableAxisSummary[] | undefined = Array.isArray(rawAxes)
    ? rawAxes
        .map((item): VariableAxisSummary | null => {
          if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
          const entry = item as { [key: string]: unknown };
          if (
            typeof entry.tag !== 'string' ||
            typeof entry.minValue !== 'number' ||
            typeof entry.defaultValue !== 'number' ||
            typeof entry.maxValue !== 'number'
          ) {
            return null;
          }
          return {
            tag: entry.tag,
            minValue: entry.minValue,
            defaultValue: entry.defaultValue,
            maxValue: entry.maxValue,
          };
        })
        .filter((item): item is VariableAxisSummary => item !== null)
    : undefined;
  const rawInstances = obj.instances;
  const instances: VariableInstanceSummary[] | undefined = Array.isArray(rawInstances)
    ? rawInstances
        .map((item): VariableInstanceSummary | null => {
          if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
          const entry = item as { [key: string]: unknown };
          if (typeof entry.name !== 'string') return null;
          const coordinates: Record<string, number> = {};
          if (typeof entry.coordinates === 'object' && entry.coordinates !== null && !Array.isArray(entry.coordinates)) {
            for (const [key, value] of Object.entries(entry.coordinates as { [key: string]: unknown })) {
              if (typeof value === 'number' && Number.isFinite(value)) coordinates[key] = value;
            }
          }
          return { name: entry.name, coordinates };
        })
        .filter((item): item is VariableInstanceSummary => item !== null)
    : undefined;
  let error: SidecarErrorPayload | undefined;
  if (typeof obj.error === 'object' && obj.error !== null && !Array.isArray(obj.error)) {
    const errObj = obj.error as { [key: string]: unknown };
    error = {
      code: typeof errObj.code === 'string' ? errObj.code : undefined,
      message: typeof errObj.message === 'string' ? errObj.message : undefined,
      winerror: typeof errObj.winerror === 'number' ? errObj.winerror : undefined,
      errno:
        typeof errObj.errno === 'number' || typeof errObj.errno === 'string' ? errObj.errno : undefined,
      errnoName: typeof errObj.errnoName === 'string' ? errObj.errnoName : undefined,
    };
  }
  return {
    ok: typeof obj.ok === 'boolean' ? obj.ok : undefined,
    outputPath: readString('outputPath'),
    cff2OutputPath: readString('cff2OutputPath'),
    designspacePath: readString('designspacePath'),
    outDir: readString('outDir'),
    familyName: readString('familyName'),
    styleName: readString('styleName'),
    glyphCount: readNumber('glyphCount'),
    unicodeCount: readNumber('unicodeCount'),
    needsNotdef: typeof obj.needsNotdef === 'boolean' ? obj.needsNotdef : undefined,
    kernPairs: readNumber('kernPairs'),
    kerningPairCount: readNumber('kerningPairCount'),
    ccmpRuleCount: readNumber('ccmpRuleCount'),
    usWinAscent: readNumber('usWinAscent'),
    usWinDescent: readNumber('usWinDescent'),
    typoAscender: readNumber('typoAscender'),
    typoDescender: readNumber('typoDescender'),
    synthesizedDefault: typeof obj.synthesizedDefault === 'boolean' ? obj.synthesizedDefault : undefined,
    tables: readStringArrayValue('tables'),
    outputs,
    fvarAxes,
    instances,
    instanceCount: readNumber('instanceCount'),
    hasGvar: readBool('hasGvar'),
    hasCFF2: readBool('hasCFF2'),
    hasSTAT: readBool('hasSTAT'),
    hasHVAR: readBool('hasHVAR'),
    durationMs: readNumber('durationMs'),
    warnings: readStringArray('warnings'),
    errors: readStringArray('errors'),
    error,
  };
}

interface RawExecOutcome {
  timedOut: boolean;
  exitError: ExecFileError | null;
  spawnError: Error | null;
  stdout: string;
  stderr: string;
  rawResult: unknown;
  resultParseError: string;
  durationMs: number;
  sidecarPath: string;
}

interface ResolvedDeps {
  platform: CompilerPlatform;
  extensionRoot: string;
  execFile: ExecFileLike;
  readFile: (path: string) => Promise<string>;
  unlink: (path: string) => Promise<void>;
  tmpdir: () => string;
  join: (...parts: string[]) => string;
  randomToken: () => string;
  killTree: KillTreeFn;
  timeoutMs: number;
}

function decodeOutput(value: string | Uint8Array | null | undefined): string {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) {
    try {
      return new TextDecoder().decode(value);
    } catch {
      return '';
    }
  }
  return '';
}

function buildDefaultKillTree(execFile: ExecFileLike): KillTreeFn {
  return (child, pid, platform) => {
    if (platform === 'win32' && pid > 0) {
      return new Promise<void>((resolve) => {
        try {
          execFile(
            'taskkill',
            buildTaskkillArgs(pid),
            { windowsHide: true, timeout: 5000 },
            () => resolve(),
          );
        } catch {
          resolve();
        }
      });
    }
    try {
      if (child && typeof child.kill === 'function') child.kill('SIGKILL');
    } catch {
      // Process already exited.
    }
    if (pid > 0) {
      try {
        const proc = globalThis as typeof globalThis & {
          process?: { kill?: (id: number, signal?: string) => boolean };
        };
        proc.process?.kill?.(pid, 'SIGKILL');
      } catch {
        // Already terminated or unsupported in this host.
      }
    }
    return Promise.resolve();
  };
}

function resolveDeps(deps: CompilerRunnerDeps): ResolvedDeps {
  const node = getCepNode();
  const nodeModule = (name: string): unknown => {
    if (!node) throw new Error('CEP Node runtime (window.cep_node) is unavailable');
    return node.require(name);
  };

  let platform = deps.platform;
  if (!platform) {
    const procPlatform = (
      globalThis as typeof globalThis & { process?: { platform?: string } }
    ).process?.platform;
    if (procPlatform) platform = procPlatform;
    else if (node) {
      const os = nodeModule('os') as { platform?: () => string };
      platform = os.platform?.() ?? 'win32';
    }
  }
  if (!platform) {
    throw new Error('Unable to determine host platform for the compiler sidecar.');
  }

  const extensionRoot = deps.extensionRoot ?? extensionBaseDir();
  if (!extensionRoot) {
    throw new Error('Unable to resolve the CEP extension root directory.');
  }

  const join =
    deps.join ??
    (() => {
      const path = nodeModule('path') as { join(...parts: string[]): string };
      return path.join.bind(path);
    })();

  const execFile =
    deps.execFile ??
    (() => {
      const childProcess = nodeModule('child_process') as {
        execFile(
          file: string,
          args: string[],
          options: ExecFileOptions,
          cb: ExecFileCallback,
        ): ExecFileChild;
      };
      const bound: ExecFileLike = (file, args, options, cb) =>
        childProcess.execFile(file, [...args], options, cb);
      return bound;
    })();

  const readFile =
    deps.readFile ??
    (() => {
      const fs = nodeModule('fs') as {
        promises: { readFile(p: string, enc: string): Promise<string> };
      };
      return (p: string) => fs.promises.readFile(p, 'utf8');
    })();

  const unlink =
    deps.unlink ??
    (() => {
      const fs = nodeModule('fs') as { promises: { unlink(p: string): Promise<void> } };
      return (p: string) => fs.promises.unlink(p);
    })();

  const tmpdir =
    deps.tmpdir ??
    (() => {
      const os = nodeModule('os') as { tmpdir(): string };
      return () => os.tmpdir();
    })();

  const randomToken =
    deps.randomToken ??
    (() => {
      if (node) {
        const crypto = nodeModule('crypto') as { randomBytes(n: number): { toString(enc: string): string } };
        return () => crypto.randomBytes(12).toString('hex');
      }
      return () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    })();

  const killTree = deps.killTree ?? buildDefaultKillTree(execFile);
  return {
    platform,
    extensionRoot,
    execFile,
    readFile,
    unlink,
    tmpdir,
    join,
    randomToken,
    killTree,
    timeoutMs: deps.timeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS,
  };
}

export function createCompilerRunner(deps: CompilerRunnerDeps = {}): CompilerRunner {
  const resolved = resolveDeps(deps);
  const sidecarPath = resolveCompilerPath(resolved.extensionRoot, resolved.platform, resolved.join);
  let activeCompile: Promise<AnyCompilerResult> | null = null;

  function lockedResult<T extends AnyCompilerResult>(
    base: T,
    lockCode: 'EBUSY' | 'EACCES',
    message: string,
  ): T {
    return {
      ...base,
      ok: false,
      code: lockCode,
      message,
      outputLocked: true,
      suggestions: [
        'Enable Dev Test Build to export a versioned family name',
        'Increment the output file name',
        'Close Illustrator or Font Viewer and retry',
      ],
    } as T;
  }

  function mapSidecarFailure(
    command: AnyCompilerCommand,
    outcome: RawExecOutcome,
    payload: SidecarPayload | null,
  ): AnyCompilerResult {
    const base = {
      ok: false,
      command,
      warnings: payload?.warnings ?? [],
      errors: payload?.errors ?? [],
      raw: outcome.rawResult,
      durationMs: outcome.durationMs,
      sidecarPath,
    };
    const rawError = payload?.error;
    const rawCode = rawError?.code;
    const rawMessage = rawError?.message;
    const lockSource = {
      code: rawCode,
      message: `${rawMessage ?? ''} ${outcome.exitError ? errorMessage(outcome.exitError) : ''} ${outcome.stderr}`,
      winerror: rawError?.winerror ?? errorNumber(outcome.exitError, 'winerror'),
      errno: rawError?.errno ?? errorNumber(outcome.exitError, 'errno'),
      errnoName: rawError?.errnoName,
    };
    const lockCode = detectOutputLockCode(lockSource);
    if (lockCode) {
      return lockedResult(
        {
          ...base,
          errors: base.errors.length > 0 ? base.errors : [rawMessage ?? 'Output file is locked'],
        } as AnyCompilerResult,
        lockCode,
        rawMessage ??
          'The output font file is locked (EBUSY/EACCES). Enable Dev Test Build, use a new file name, or close applications holding the font.',
      );
    }
    if (rawError) {
      return {
        ...base,
        code: normalizeSidecarCode(rawCode),
        message: rawMessage ?? 'Compiler reported an error',
        errors: base.errors.length > 0 ? base.errors : [rawMessage ?? 'Compiler reported an error'],
      } as AnyCompilerResult;
    }
    if (outcome.exitError) {
      const code = errorCode(outcome.exitError);
      if (code === 'ENOENT' || code === 'ENOTFOUND') {
        return {
          ...base,
          code: 'SIDECAR_NOT_FOUND',
          message: `Compiler sidecar not found at ${sidecarPath}. Build it with compiler/build-exe.ps1 (Windows) or compiler/build-mac.sh (macOS).`,
          errors: [errorMessage(outcome.exitError) || 'ENOENT'],
        } as AnyCompilerResult;
      }
      const detail =
        errorMessage(outcome.exitError) || outcome.stderr.trim() || `exit code ${code || 'unknown'}`;
      return {
        ...base,
        code: 'COMPILE_FAILED',
        message: `Compiler sidecar failed: ${detail}`,
        errors: [detail],
      } as AnyCompilerResult;
    }
    return {
      ...base,
      code: 'INVALID_RESULT',
      message: `Compiler sidecar did not return valid JSON${outcome.resultParseError ? `: ${outcome.resultParseError}` : ''}`,
      errors: [outcome.resultParseError || 'Missing --result-json output'],
    } as AnyCompilerResult;
  }

  async function executeSidecar(
    command: AnyCompilerCommand,
    args: string[],
    timeoutMs: number,
  ): Promise<RawExecOutcome> {
    const startedAt = Date.now();
    const token = resolved.randomToken();
    const resultPath = resolved.join(resolved.tmpdir(), `scctlm-font-${token}.result.json`);
    const fullArgs = [command, ...args, '--result-json', resultPath];

    const outcome = await new Promise<RawExecOutcome>((resolve) => {
      let settled = false;
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let child: ExecFileChild | null = null;

      const resolveOnce = (value: RawExecOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // Node timers were cleared; no further timeout callback can run.
        resolve(value);
      };

      const finalizeWithResult = async (
        exitError: ExecFileError | null,
        stdout: string,
        stderr: string,
      ): Promise<void> => {
        let rawResult: unknown = null;
        let resultParseError = '';
        try {
          const text = await resolved.readFile(resultPath);
          try {
            rawResult = JSON.parse(text);
          } catch (parseErr) {
            resultParseError = errorMessage(parseErr) || 'Invalid result JSON';
          }
        } catch (readErr) {
          resultParseError = errorMessage(readErr) || 'Result JSON was not written';
        }
        if (settled) return;
        resolveOnce({
          timedOut: false,
          exitError,
          spawnError: null,
          stdout,
          stderr,
          rawResult,
          resultParseError,
          durationMs: Date.now() - startedAt,
          sidecarPath,
        });
      };

      try {
        child = resolved.execFile(
          sidecarPath,
          fullArgs,
          { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout, stderr) => {
            if (timedOut || settled) return;
            void finalizeWithResult(err ?? null, decodeOutput(stdout), decodeOutput(stderr));
          },
        );
      } catch (err) {
        resolveOnce({
          timedOut: false,
          exitError: null,
          spawnError: err instanceof Error ? err : new Error(String(err)),
          stdout: '',
          stderr: '',
          rawResult: null,
          resultParseError: '',
          durationMs: Date.now() - startedAt,
          sidecarPath,
        });
        return;
      }

      const pid = typeof child.pid === 'number' && Number.isFinite(child.pid) ? child.pid : 0;
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        Promise.resolve()
          .then(() => resolved.killTree(child, pid, resolved.platform))
          .catch(() => undefined)
          .finally(() => {
            resolveOnce({
              timedOut: true,
              exitError: null,
              spawnError: null,
              stdout: '',
              stderr: '',
              rawResult: null,
              resultParseError: '',
              durationMs: Date.now() - startedAt,
              sidecarPath,
            });
          });
      }, timeoutMs);
    });

    if (outcome.spawnError) {
      await resolved.unlink(resultPath).catch(() => undefined);
      const spawnMessage = errorMessage(outcome.spawnError);
      const looksMissing = /ENOENT|not found/i.test(spawnMessage);
      return {
        ...outcome,
        exitError: null,
        rawResult: null,
        resultParseError: looksMissing ? 'ENOENT' : spawnMessage,
      };
    }

    if (outcome.timedOut) {
      await resolved.unlink(resultPath).catch(() => undefined);
      return outcome;
    }

    if (outcome.rawResult !== null) {
      await resolved.unlink(resultPath).catch(() => undefined);
      return outcome;
    }

    try {
      const text = await resolved.readFile(resultPath);
      try {
        outcome.rawResult = JSON.parse(text);
        outcome.resultParseError = '';
      } catch (parseErr) {
        outcome.resultParseError = errorMessage(parseErr) || 'Invalid result JSON';
      }
    } catch (readErr) {
      if (!outcome.resultParseError) {
        outcome.resultParseError = errorMessage(readErr) || 'Result JSON was not written';
      }
    }
    await resolved.unlink(resultPath).catch(() => undefined);
    return outcome;
  }

  function timeoutResult(
    command: 'compile-otf',
    timeoutMs: number,
    outcome: RawExecOutcome,
  ): CompileOtfResult;
  function timeoutResult(
    command: 'compile-family',
    timeoutMs: number,
    outcome: RawExecOutcome,
  ): CompileFamilyResult;
  function timeoutResult(
    command: 'compile-variable',
    timeoutMs: number,
    outcome: RawExecOutcome,
  ): CompileVariableResult;
  function timeoutResult(
    command: 'validate-ufo',
    timeoutMs: number,
    outcome: RawExecOutcome,
  ): ValidateUfoResult;
  function timeoutResult(
    command: AnyCompilerCommand,
    timeoutMs: number,
    outcome: RawExecOutcome,
  ): AnyCompilerResult {
    return {
      ok: false,
      command,
      code: 'TIMEOUT',
      message: `Compiler sidecar timed out after ${timeoutMs} ms and was terminated.`,
      warnings: [],
      errors: [`Timed out after ${timeoutMs} ms`],
      durationMs: outcome.durationMs,
      sidecarPath,
      raw: outcome.rawResult,
    } as AnyCompilerResult;
  }

  function spawnFailure(command: 'compile-otf', outcome: RawExecOutcome): CompileOtfResult;
  function spawnFailure(command: 'compile-family', outcome: RawExecOutcome): CompileFamilyResult;
  function spawnFailure(command: 'compile-variable', outcome: RawExecOutcome): CompileVariableResult;
  function spawnFailure(command: 'validate-ufo', outcome: RawExecOutcome): ValidateUfoResult;
  function spawnFailure(
    command: AnyCompilerCommand,
    outcome: RawExecOutcome,
  ): AnyCompilerResult {
    const missing = outcome.resultParseError === 'ENOENT';
    const message = missing
      ? `Compiler sidecar not found at ${sidecarPath}. Build it with compiler/build-exe.ps1 (Windows) or compiler/build-mac.sh (macOS).`
      : `Failed to launch compiler sidecar: ${errorMessage(outcome.spawnError)}`;
    return {
      ok: false,
      command,
      code: missing ? 'SIDECAR_NOT_FOUND' : 'SPAWN_FAILED',
      message,
      warnings: [],
      errors: [message],
      durationMs: outcome.durationMs,
      sidecarPath,
    } as AnyCompilerResult;
  }

  interface MetadataRequestFields {
    devFamilySuffix?: string;
    familyName?: string;
    styleName?: string;
    version?: string;
    designer?: string;
    copyright?: string;
    unitsPerEm?: number;
    ascender?: number;
    descender?: number;
  }

  function appendMetadataArgs(args: string[], request: MetadataRequestFields): void {
    if (request.devFamilySuffix !== undefined) {
      const suffix = validateMetadataString(request.devFamilySuffix, 'devFamilySuffix', 64).trim();
      if (!suffix) {
        throw new CompilerInputError('INVALID_ARGUMENTS', 'devFamilySuffix must not be empty');
      }
      args.push('--dev-family-suffix', suffix);
    }
    if (request.familyName !== undefined) {
      args.push('--family-name', validateMetadataString(request.familyName, 'familyName').trim());
    }
    if (request.styleName !== undefined) {
      args.push('--style-name', validateMetadataString(request.styleName, 'styleName').trim());
    }
    if (request.version !== undefined) {
      args.push('--version', validateMetadataString(request.version, 'version', 32).trim());
    }
    if (request.designer !== undefined) {
      args.push('--designer', validateMetadataString(request.designer, 'designer'));
    }
    if (request.copyright !== undefined) {
      args.push('--copyright', validateMetadataString(request.copyright, 'copyright', 1024));
    }
    if (request.unitsPerEm !== undefined) {
      const upm = validateFiniteNumber(request.unitsPerEm, 'unitsPerEm');
      if (!Number.isInteger(upm) || upm < 16 || upm > 16384) {
        throw new CompilerInputError('INVALID_ARGUMENTS', 'unitsPerEm must be an integer between 16 and 16384');
      }
      args.push('--units-per-em', String(upm));
    }
    if (request.ascender !== undefined) {
      args.push('--ascender', String(validateFiniteNumber(request.ascender, 'ascender')));
    }
    if (request.descender !== undefined) {
      args.push('--descender', String(validateFiniteNumber(request.descender, 'descender')));
    }
  }

  function buildCompileArgs(request: CompileOtfRequest): string[] {
    const ufoPath = validateCompilerPath(request.ufoPath, 'ufoPath', { platform: resolved.platform });
    const outPath = validateCompilerPath(request.outPath, 'outPath', {
      platform: resolved.platform,
      extension: '.otf',
    });
    const args = ['--ufo', ufoPath, '--out', outPath];
    appendMetadataArgs(args, request);
    if (request.subroutinize) args.push('--subroutinize');
    return args;
  }

  function buildFamilyArgs(request: CompileFamilyRequest): string[] {
    const designSpacePath = validateCompilerPath(request.designSpacePath, 'designSpacePath', {
      platform: resolved.platform,
      extension: '.designspace',
    });
    const outDir = validateCompilerDirectoryPath(request.outDir, 'outDir', {
      platform: resolved.platform,
    });
    const args = ['--designspace', designSpacePath, '--out-dir', outDir];
    if (request.projectRoot !== undefined) {
      args.push(
        '--project-root',
        validateCompilerDirectoryPath(request.projectRoot, 'projectRoot', { platform: resolved.platform }),
      );
    }
    appendMetadataArgs(args, request);
    if (request.subroutinize) args.push('--subroutinize');
    return args;
  }

  function buildVariableArgs(request: CompileVariableRequest): string[] {
    const designSpacePath = validateCompilerPath(request.designSpacePath, 'designSpacePath', {
      platform: resolved.platform,
      extension: '.designspace',
    });
    const outPath = validateCompilerPath(request.outPath, 'outPath', {
      platform: resolved.platform,
      extension: '.ttf',
    });
    const args = ['--designspace', designSpacePath, '--out', outPath];
    if (request.cff2OutPath !== undefined) {
      args.push(
        '--cff2-out',
        validateCompilerPath(request.cff2OutPath, 'cff2OutPath', {
          platform: resolved.platform,
          extension: '.otf',
        }),
      );
    }
    if (request.projectRoot !== undefined) {
      args.push(
        '--project-root',
        validateCompilerDirectoryPath(request.projectRoot, 'projectRoot', { platform: resolved.platform }),
      );
    }
    appendMetadataArgs(args, request);
    return args;
  }

  function mapCompileOutcome(outcome: RawExecOutcome, timeoutMs: number): CompileOtfResult {
    if (outcome.timedOut) return timeoutResult('compile-otf', timeoutMs, outcome);
    if (outcome.spawnError) return spawnFailure('compile-otf', outcome);

    const payload = parseSidecarPayload(outcome.rawResult);
    if (!payload) {
      if (!outcome.exitError) {
        return {
          ok: false,
          command: 'compile-otf',
          code: 'INVALID_RESULT',
          message: `Compiler sidecar did not return valid JSON: ${outcome.resultParseError || 'missing result file'}`,
          warnings: [],
          errors: [outcome.resultParseError || 'Missing --result-json output'],
          durationMs: outcome.durationMs,
          sidecarPath,
        };
      }
      return mapSidecarFailure('compile-otf', outcome, null) as CompileOtfResult;
    }
    if (payload.ok === true) {
      const result: CompileOtfResult = {
        ok: true,
        command: 'compile-otf',
        warnings: payload.warnings,
        errors: payload.errors,
        outputPath: payload.outputPath,
        familyName: payload.familyName,
        styleName: payload.styleName,
        glyphCount: payload.glyphCount,
        kernPairs: payload.kernPairs ?? payload.kerningPairCount,
        ccmpRuleCount: payload.ccmpRuleCount,
        usWinAscent: payload.usWinAscent,
        usWinDescent: payload.usWinDescent,
        typoAscender: payload.typoAscender,
        typoDescender: payload.typoDescender,
        durationMs: payload.durationMs ?? outcome.durationMs,
        sidecarPath,
        raw: outcome.rawResult,
      };
      if (!result.outputPath) {
        return {
          ...result,
          ok: false,
          code: 'INVALID_RESULT',
          message: 'Compiler reported success without an outputPath.',
          errors: ['Missing outputPath in compiler result JSON'],
        };
      }
      return result;
    }
    return mapSidecarFailure('compile-otf', outcome, payload) as CompileOtfResult;
  }

  function mapValidateOutcome(outcome: RawExecOutcome, timeoutMs: number): ValidateUfoResult {
    if (outcome.timedOut) return timeoutResult('validate-ufo', timeoutMs, outcome);
    if (outcome.spawnError) return spawnFailure('validate-ufo', outcome);

    const payload = parseSidecarPayload(outcome.rawResult);
    if (!payload) {
      if (!outcome.exitError) {
        return {
          ok: false,
          command: 'validate-ufo',
          code: 'INVALID_RESULT',
          message: `Compiler sidecar did not return valid JSON: ${outcome.resultParseError || 'missing result file'}`,
          warnings: [],
          errors: [outcome.resultParseError || 'Missing --result-json output'],
          durationMs: outcome.durationMs,
          sidecarPath,
        };
      }
      return mapSidecarFailure('validate-ufo', outcome, null) as ValidateUfoResult;
    }
    if (payload.ok === true) {
      return {
        ok: true,
        command: 'validate-ufo',
        glyphCount: payload.glyphCount,
        unicodeCount: payload.unicodeCount,
        needsNotdef: payload.needsNotdef,
        warnings: payload.warnings,
        errors: payload.errors,
        durationMs: payload.durationMs ?? outcome.durationMs,
        sidecarPath,
        raw: outcome.rawResult,
      };
    }
    const failure = mapSidecarFailure('validate-ufo', outcome, payload) as ValidateUfoResult;
    return {
      ...failure,
      glyphCount: payload.glyphCount,
      unicodeCount: payload.unicodeCount,
      needsNotdef: payload.needsNotdef,
      warnings: payload.warnings.length > 0 ? payload.warnings : failure.warnings,
      errors: payload.errors.length > 0 ? payload.errors : failure.errors,
    };
  }

  function mapFamilyOutcome(outcome: RawExecOutcome, timeoutMs: number): CompileFamilyResult {
    if (outcome.timedOut) return timeoutResult('compile-family', timeoutMs, outcome);
    if (outcome.spawnError) return spawnFailure('compile-family', outcome);

    const payload = parseSidecarPayload(outcome.rawResult);
    if (!payload) {
      if (!outcome.exitError) {
        return {
          ok: false,
          command: 'compile-family',
          code: 'INVALID_RESULT',
          message: `Compiler sidecar did not return valid JSON: ${outcome.resultParseError || 'missing result file'}`,
          warnings: [],
          errors: [outcome.resultParseError || 'Missing --result-json output'],
          outputs: [],
          durationMs: outcome.durationMs,
          sidecarPath,
        };
      }
      return mapSidecarFailure('compile-family', outcome, null) as CompileFamilyResult;
    }
    if (payload.ok === true) {
      const outputs = payload.outputs ?? [];
      const result: CompileFamilyResult = {
        ok: true,
        command: 'compile-family',
        designspacePath: payload.designspacePath,
        outDir: payload.outDir,
        synthesizedDefault: payload.synthesizedDefault,
        outputs,
        instanceCount: payload.instanceCount ?? outputs.length,
        warnings: payload.warnings,
        errors: payload.errors,
        usWinAscent: payload.usWinAscent,
        usWinDescent: payload.usWinDescent,
        durationMs: payload.durationMs ?? outcome.durationMs,
        sidecarPath,
        raw: outcome.rawResult,
      };
      if (outputs.length === 0) {
        return {
          ...result,
          ok: false,
          code: 'INVALID_RESULT',
          message: 'Compiler reported success without any compiled family outputs.',
          errors: ['Missing outputs in compiler result JSON'],
        };
      }
      return result;
    }
    return mapSidecarFailure('compile-family', outcome, payload) as CompileFamilyResult;
  }

  function mapVariableOutcome(outcome: RawExecOutcome, timeoutMs: number): CompileVariableResult {
    if (outcome.timedOut) return timeoutResult('compile-variable', timeoutMs, outcome);
    if (outcome.spawnError) return spawnFailure('compile-variable', outcome);

    const payload = parseSidecarPayload(outcome.rawResult);
    if (!payload) {
      if (!outcome.exitError) {
        return {
          ok: false,
          command: 'compile-variable',
          code: 'INVALID_RESULT',
          message: `Compiler sidecar did not return valid JSON: ${outcome.resultParseError || 'missing result file'}`,
          warnings: [],
          errors: [outcome.resultParseError || 'Missing --result-json output'],
          durationMs: outcome.durationMs,
          sidecarPath,
        };
      }
      return mapSidecarFailure('compile-variable', outcome, null) as CompileVariableResult;
    }
    if (payload.ok === true) {
      const result: CompileVariableResult = {
        ok: true,
        command: 'compile-variable',
        outputPath: payload.outputPath,
        cff2OutputPath: payload.cff2OutputPath,
        synthesizedDefault: payload.synthesizedDefault,
        tables: payload.tables,
        fvarAxes: payload.fvarAxes,
        instances: payload.instances,
        usWinAscent: payload.usWinAscent,
        usWinDescent: payload.usWinDescent,
        hasGvar: payload.hasGvar,
        hasCFF2: payload.hasCFF2,
        hasSTAT: payload.hasSTAT,
        hasHVAR: payload.hasHVAR,
        warnings: payload.warnings,
        errors: payload.errors,
        durationMs: payload.durationMs ?? outcome.durationMs,
        sidecarPath,
        raw: outcome.rawResult,
      };
      if (!result.outputPath) {
        return {
          ...result,
          ok: false,
          code: 'INVALID_RESULT',
          message: 'Compiler reported success without an outputPath.',
          errors: ['Missing outputPath in compiler result JSON'],
        };
      }
      return result;
    }
    return mapSidecarFailure('compile-variable', outcome, payload) as CompileVariableResult;
  }

  function invocationFailure<T extends AnyCompilerResult>(
    command: AnyCompilerCommand,
    err: unknown,
    base: Partial<T>,
  ): T {
    const code = err instanceof CompilerInputError ? err.code : 'INVALID_ARGUMENTS';
    const message = err instanceof Error ? err.message : String(err);
    return {
      ...base,
      ok: false,
      command,
      code,
      message,
      warnings: [],
      errors: [message],
      sidecarPath,
    } as unknown as T;
  }

  return {
    sidecarPath,
    platform: resolved.platform,
    isCompiling(): boolean {
      return activeCompile !== null;
    },
    async compileOtf(request: CompileOtfRequest): Promise<CompileOtfResult> {
      if (activeCompile) {
        return {
          ok: false,
          command: 'compile-otf',
          code: 'COMPILE_IN_PROGRESS',
          message: 'A font compilation is already running. Wait for it to finish before starting another.',
          warnings: [],
          errors: ['Compile already in progress'],
          sidecarPath,
        };
      }
      const task = (async (): Promise<CompileOtfResult> => {
        const timeoutMs =
          typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
            ? request.timeoutMs
            : resolved.timeoutMs;
        let args: string[];
        try {
          args = buildCompileArgs(request);
        } catch (err) {
          if (err instanceof CompilerInputError) {
            return {
              ok: false,
              command: 'compile-otf',
              code: err.code,
              message: err.message,
              warnings: [],
              errors: [err.message],
              sidecarPath,
            };
          }
          const message = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            command: 'compile-otf',
            code: 'INVALID_ARGUMENTS',
            message,
            warnings: [],
            errors: [message],
            sidecarPath,
          };
        }
        const outcome = await executeSidecar('compile-otf', args, timeoutMs);
        return mapCompileOutcome(outcome, timeoutMs);
      })();
      activeCompile = task;
      try {
        return await task;
      } finally {
        if (activeCompile === task) activeCompile = null;
      }
    },
    async compileFamily(request: CompileFamilyRequest): Promise<CompileFamilyResult> {
      if (activeCompile) {
        return {
          ok: false,
          command: 'compile-family',
          code: 'COMPILE_IN_PROGRESS',
          message: 'A font compilation is already running. Wait for it to finish before starting another.',
          warnings: [],
          errors: ['Compile already in progress'],
          outputs: [],
          sidecarPath,
        };
      }
      const task = (async (): Promise<CompileFamilyResult> => {
        const timeoutMs =
          typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
            ? request.timeoutMs
            : deps.timeoutMs !== undefined
              ? resolved.timeoutMs
              : DEFAULT_FAMILY_TIMEOUT_MS;
        let args: string[];
        try {
          args = buildFamilyArgs(request);
        } catch (err) {
          return invocationFailure<CompileFamilyResult>('compile-family', err, { outputs: [] });
        }
        const outcome = await executeSidecar('compile-family', args, timeoutMs);
        return mapFamilyOutcome(outcome, timeoutMs);
      })();
      activeCompile = task;
      try {
        return await task;
      } finally {
        if (activeCompile === task) activeCompile = null;
      }
    },
    async compileVariable(request: CompileVariableRequest): Promise<CompileVariableResult> {
      if (activeCompile) {
        return {
          ok: false,
          command: 'compile-variable',
          code: 'COMPILE_IN_PROGRESS',
          message: 'A font compilation is already running. Wait for it to finish before starting another.',
          warnings: [],
          errors: ['Compile already in progress'],
          sidecarPath,
        };
      }
      const task = (async (): Promise<CompileVariableResult> => {
        const timeoutMs =
          typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
            ? request.timeoutMs
            : deps.timeoutMs !== undefined
              ? resolved.timeoutMs
              : DEFAULT_VARIABLE_TIMEOUT_MS;
        let args: string[];
        try {
          args = buildVariableArgs(request);
        } catch (err) {
          return invocationFailure<CompileVariableResult>('compile-variable', err, {});
        }
        const outcome = await executeSidecar('compile-variable', args, timeoutMs);
        return mapVariableOutcome(outcome, timeoutMs);
      })();
      activeCompile = task;
      try {
        return await task;
      } finally {
        if (activeCompile === task) activeCompile = null;
      }
    },
    async validateUfo(request: ValidateUfoRequest): Promise<ValidateUfoResult> {
      const timeoutMs =
        typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
          ? request.timeoutMs
          : resolved.timeoutMs;
      let ufoPath: string;
      try {
        ufoPath = validateCompilerPath(request.ufoPath, 'ufoPath', { platform: resolved.platform });
        if (request.projectRoot !== undefined) {
          validateCompilerPath(request.projectRoot, 'projectRoot', { platform: resolved.platform });
        }
      } catch (err) {
        const code = err instanceof CompilerInputError ? err.code : 'INVALID_ARGUMENTS';
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          command: 'validate-ufo',
          code,
          message,
          warnings: [],
          errors: [message],
          sidecarPath,
        };
      }
      const args = ['--ufo', ufoPath];
      if (request.projectRoot !== undefined) args.push('--project-root', request.projectRoot);
      const outcome = await executeSidecar('validate-ufo', args, timeoutMs);
      return mapValidateOutcome(outcome, timeoutMs);
    },
  };
}
