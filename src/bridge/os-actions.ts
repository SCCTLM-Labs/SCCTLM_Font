// Safe OS actions for exported fonts.
//
// - "Open Output Folder": Windows `C:\Windows\explorer.exe` with
//   `['/select,', resolvedPath]`; macOS `/usr/bin/open -R <path>`.
// - "Preview in Font Viewer": Windows `C:\Windows\System32\fontview.exe` with
//   `[resolvedOtfPath]`; macOS `/usr/bin/open -a "Font Book" <path>`.
// - Every command uses `execFile` with array arguments (never `exec`/a shell).
// - Strictly rejects UNC paths (`\\server\share`), non-absolute/relative paths,
//   `.`/`..` traversal, ADS colons, control characters and non-`.otf`/`.ttf` file
//   extensions.

import type { ExecFileChild, ExecFileError, ExecFileLike, ExecFileOptions } from './compiler-runner';
import { getCepNode } from './node-fs';

export type OsActionPlatform = 'win32' | 'darwin' | 'linux' | string;
export type OsActionName = 'openOutputFolder' | 'previewFont';

export type OsActionErrorCode =
  | 'INVALID_PATH'
  | 'UNC_NOT_ALLOWED'
  | 'PATH_NOT_ABSOLUTE'
  | 'PATH_TRAVERSAL'
  | 'INVALID_EXTENSION'
  | 'UNSUPPORTED_PLATFORM'
  | 'EXEC_FAILED';

export class OsActionError extends Error {
  readonly code: OsActionErrorCode;

  constructor(code: OsActionErrorCode, message: string) {
    super(message);
    this.name = 'OsActionError';
    this.code = code;
  }
}

export interface OsActionCommand {
  action: OsActionName;
  targetPath: string;
  command: string;
  args: string[];
}

export interface OsActionResult extends OsActionCommand {
  ok: true;
}

export interface OsActionsDeps {
  platform?: OsActionPlatform;
  execFile?: ExecFileLike;
  windowsDir?: string;
  timeoutMs?: number;
}

export interface OsActions {
  readonly platform: OsActionPlatform;
  openOutputFolder(path: string): Promise<OsActionResult>;
  previewInFontViewer(fontPath: string): Promise<OsActionResult>;
}

const FONT_EXTENSIONS = ['.otf', '.ttf'];

/**
 * Validates and normalizes an absolute local filesystem path. Rejects UNC paths,
 * relative paths, traversal, drive-relative paths and unexpected file extensions.
 */
export function validateLocalOsPath(
  raw: unknown,
  platform: OsActionPlatform,
  options: { action: OsActionName },
): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new OsActionError('INVALID_PATH', 'Path is required');
  }
  if (raw.includes('\0')) {
    throw new OsActionError('INVALID_PATH', 'Path contains a NUL byte');
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    throw new OsActionError('INVALID_PATH', 'Path contains control characters');
  }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new OsActionError('UNC_NOT_ALLOWED', 'UNC paths (\\\\server\\share) are not allowed');
  }
  const windows = platform === 'win32';
  if (platform !== 'win32' && platform !== 'darwin') {
    throw new OsActionError('UNSUPPORTED_PLATFORM', `Unsupported platform for OS actions: ${platform}`);
  }
  const absolute = windows ? /^[A-Za-z]:[\\/]/.test(raw) : raw.startsWith('/') && !raw.startsWith('//');
  if (!absolute) {
    throw new OsActionError('PATH_NOT_ABSOLUTE', 'Path must be an absolute local path');
  }
  const rest = windows ? raw.slice(2) : raw;
  const rawSegments = rest.split(/[\\/]+/).filter((segment) => segment.length > 0);
  for (const segment of rawSegments) {
    if (segment === '..') {
      throw new OsActionError('PATH_TRAVERSAL', `Path traversal ('..') is not allowed: ${raw}`);
    }
    if (segment === '.' || segment.endsWith('.')) {
      throw new OsActionError('INVALID_PATH', `Invalid path segment: ${segment}`);
    }
    if (segment.includes(':')) {
      throw new OsActionError('INVALID_PATH', 'Alternate data streams / colons are not allowed in paths');
    }
    if (windows && /[<>"|?*]/.test(segment)) {
      throw new OsActionError('INVALID_PATH', `Invalid Windows path segment: ${segment}`);
    }
  }
  const isRoot = rawSegments.length === 0;
  if (isRoot && options.action === 'previewFont') {
    throw new OsActionError('INVALID_EXTENSION', 'A font file path ending in .otf or .ttf is required');
  }
  if (raw.endsWith('/') || raw.endsWith('\\')) {
    if (options.action === 'previewFont') {
      throw new OsActionError('INVALID_PATH', 'Font viewer path must point to a file');
    }
  }
  const lastSegment = rawSegments[rawSegments.length - 1] ?? '';
  const lower = lastSegment.toLowerCase();
  const hasExtension = lastSegment.lastIndexOf('.') > 0;
  const fontExtension = FONT_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (options.action === 'previewFont') {
    if (isRoot || !fontExtension) {
      throw new OsActionError(
        'INVALID_EXTENSION',
        `Font viewer only accepts .otf or .ttf files: ${raw}`,
      );
    }
  } else if (hasExtension && !fontExtension) {
    throw new OsActionError(
      'INVALID_EXTENSION',
      `Only .otf/.ttf files or extensionless folders can be opened: ${raw}`,
    );
  }
  if (windows) {
    const drive = raw.slice(0, 2);
    return rawSegments.length === 0 ? `${drive}\\` : `${drive}\\${rawSegments.join('\\')}`;
  }
  return rawSegments.length === 0 ? '/' : `/${rawSegments.join('/')}`;
}

/** Builds the exact executable + array args for a safe OS action. */
export function buildOsActionCommand(
  action: OsActionName,
  rawPath: string,
  options: { platform: OsActionPlatform; windowsDir?: string },
): OsActionCommand {
  const targetPath = validateLocalOsPath(rawPath, options.platform, { action });
  if (options.platform === 'win32') {
    const winDir = (options.windowsDir ?? 'C:\\Windows').replace(/[\\/]+$/, '');
    if (action === 'openOutputFolder') {
      return {
        action,
        targetPath,
        command: `${winDir}\\explorer.exe`,
        args: ['/select,', targetPath],
      };
    }
    return {
      action,
      targetPath,
      command: `${winDir}\\System32\\fontview.exe`,
      args: [targetPath],
    };
  }
  if (options.platform === 'darwin') {
    if (action === 'openOutputFolder') {
      return { action, targetPath, command: '/usr/bin/open', args: ['-R', targetPath] };
    }
    return {
      action,
      targetPath,
      command: '/usr/bin/open',
      args: ['-a', 'Font Book', targetPath],
    };
  }
  throw new OsActionError('UNSUPPORTED_PLATFORM', `Unsupported platform for OS actions: ${options.platform}`);
}

function resolvePlatform(deps: OsActionsDeps): OsActionPlatform {
  if (deps.platform) return deps.platform;
  const procPlatform = (globalThis as typeof globalThis & { process?: { platform?: string } }).process?.platform;
  if (procPlatform) return procPlatform;
  const node = getCepNode();
  if (node) {
    const os = node.require('os') as { platform?: () => string };
    const result = os.platform?.();
    if (result) return result;
  }
  throw new OsActionError('UNSUPPORTED_PLATFORM', 'Unable to determine host platform for OS actions');
}

function resolveExecFile(deps: OsActionsDeps): ExecFileLike {
  if (deps.execFile) return deps.execFile;
  const node = getCepNode();
  if (!node) {
    throw new OsActionError('EXEC_FAILED', 'CEP Node runtime is unavailable for OS actions');
  }
  const childProcess = node.require('child_process') as {
    execFile(
      file: string,
      args: string[],
      options: ExecFileOptions,
      callback: (error: ExecFileError | null, stdout: string, stderr: string) => void,
    ): ExecFileChild;
  };
  return (file, args, opts, callback) => childProcess.execFile(file, [...args], opts, callback);
}

function resolveWindowsDir(deps: OsActionsDeps): string {
  if (deps.windowsDir) return deps.windowsDir;
  const procEnv = (
    globalThis as typeof globalThis & { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  const systemRoot = procEnv?.SystemRoot || procEnv?.WINDIR;
  return systemRoot && /^[A-Za-z]:\\/.test(systemRoot) ? systemRoot : 'C:\\Windows';
}

export function createOsActions(deps: OsActionsDeps = {}): OsActions {
  const platform = resolvePlatform(deps);
  const windowsDir = resolveWindowsDir(deps);
  const timeoutMs = deps.timeoutMs ?? 5000;

  function run(action: OsActionName, rawPath: string): Promise<OsActionResult> {
    let built: OsActionCommand;
    try {
      built = buildOsActionCommand(action, rawPath, { platform, windowsDir });
    } catch (err) {
      return Promise.reject(err instanceof OsActionError ? err : new OsActionError('INVALID_PATH', String(err)));
    }
    const execFile = resolveExecFile(deps);
    return new Promise<OsActionResult>((resolve, reject) => {
      try {
        execFile(
          built.command,
          built.args,
          { windowsHide: false, timeout: timeoutMs },
          (error) => {
            if (!error) {
              resolve({ ...built, ok: true });
              return;
            }
            const exitCode = typeof error.code === 'number' ? error.code : Number(error.code);
            // Explorer.exe exits with code 1 even when it opens a window successfully.
            if (action === 'openOutputFolder' && /explorer\.exe$/i.test(built.command) && exitCode === 1) {
              resolve({ ...built, ok: true });
              return;
            }
            const message =
              error.code === 'ENOENT'
                ? `Executable not found: ${built.command}`
                : error instanceof Error && error.message
                  ? error.message
                  : `Failed to launch ${built.command}`;
            reject(new OsActionError('EXEC_FAILED', message));
          },
        );
      } catch (err) {
        reject(
          new OsActionError(
            'EXEC_FAILED',
            err instanceof Error ? err.message : `Failed to launch ${built.command}`,
          ),
        );
      }
    });
  }

  return {
    platform,
    openOutputFolder(path: string): Promise<OsActionResult> {
      return run('openOutputFolder', path);
    },
    previewInFontViewer(fontPath: string): Promise<OsActionResult> {
      return run('previewFont', fontPath);
    },
  };
}
