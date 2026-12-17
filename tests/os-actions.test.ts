import { describe, expect, it, vi } from 'vitest';
import {
  OsActionError,
  buildOsActionCommand,
  createOsActions,
  validateLocalOsPath,
  type OsActionName,
  type OsActionPlatform,
} from '../src/bridge/os-actions';
import type {
  ExecFileCallback,
  ExecFileChild,
  ExecFileError,
  ExecFileLike,
} from '../src/bridge/compiler-runner';

const WIN_FONT = 'C:\\Users\\dev\\Documents\\MyFont.otf';
const WIN_FOLDER = 'C:\\Users\\dev\\Documents\\Export';

function captureOsError(fn: () => unknown): OsActionError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OsActionError);
    return err as OsActionError;
  }
  throw new Error('Expected OsActionError');
}

function makeExecHarness() {
  const calls: Array<{
    file: string;
    args: string[];
    options: Record<string, unknown>;
    callback: ExecFileCallback;
  }> = [];
  let nextChild: ExecFileChild = { pid: 100, kill: vi.fn(() => true) };
  const execFile: ExecFileLike = (file, args, options, callback) => {
    calls.push({ file, args: [...args], options: { ...options }, callback });
    return nextChild;
  };
  return {
    execFile,
    calls,
    setChild(child: ExecFileChild) {
      nextChild = child;
    },
  };
}

function succeed(call: { callback: ExecFileCallback }) {
  call.callback(null, '', '');
}

function fail(call: { callback: ExecFileCallback }, error: Partial<ExecFileError> & Error) {
  call.callback(error, '', '');
}

describe('safe OS action command construction', () => {
  it('builds Windows explorer /select and fontview commands with array args', () => {
    expect(buildOsActionCommand('openOutputFolder', WIN_FONT, { platform: 'win32' })).toEqual({
      action: 'openOutputFolder',
      targetPath: WIN_FONT,
      command: 'C:\\Windows\\explorer.exe',
      args: ['/select,', WIN_FONT],
    });
    expect(buildOsActionCommand('openOutputFolder', WIN_FOLDER, { platform: 'win32' })).toEqual({
      action: 'openOutputFolder',
      targetPath: WIN_FOLDER,
      command: 'C:\\Windows\\explorer.exe',
      args: ['/select,', WIN_FOLDER],
    });
    expect(buildOsActionCommand('previewFont', WIN_FONT, { platform: 'win32' })).toEqual({
      action: 'previewFont',
      targetPath: WIN_FONT,
      command: 'C:\\Windows\\System32\\fontview.exe',
      args: [WIN_FONT],
    });
    expect(buildOsActionCommand('previewFont', 'C:/Users/dev/Documents/MyFont.ttf', { platform: 'win32' })).toEqual({
      action: 'previewFont',
      targetPath: 'C:\\Users\\dev\\Documents\\MyFont.ttf',
      command: 'C:\\Windows\\System32\\fontview.exe',
      args: ['C:\\Users\\dev\\Documents\\MyFont.ttf'],
    });
    expect(
      buildOsActionCommand('previewFont', WIN_FONT, { platform: 'win32', windowsDir: 'D:\\WinNT\\' }),
    ).toEqual({
      action: 'previewFont',
      targetPath: WIN_FONT,
      command: 'D:\\WinNT\\System32\\fontview.exe',
      args: [WIN_FONT],
    });
  });

  it('builds macOS open -R and Font Book commands', () => {
    const font = '/Users/dev/Documents/MyFont.otf';
    expect(buildOsActionCommand('openOutputFolder', font, { platform: 'darwin' })).toEqual({
      action: 'openOutputFolder',
      targetPath: font,
      command: '/usr/bin/open',
      args: ['-R', font],
    });
    expect(buildOsActionCommand('openOutputFolder', '/Users/dev/Documents/Export', { platform: 'darwin' })).toEqual({
      action: 'openOutputFolder',
      targetPath: '/Users/dev/Documents/Export',
      command: '/usr/bin/open',
      args: ['-R', '/Users/dev/Documents/Export'],
    });
    expect(buildOsActionCommand('previewFont', font, { platform: 'darwin' })).toEqual({
      action: 'previewFont',
      targetPath: font,
      command: '/usr/bin/open',
      args: ['-a', 'Font Book', font],
    });
    expect(
      buildOsActionCommand('previewFont', '/Users/dev/Documents/MyFont.ttf', { platform: 'darwin' }).args,
    ).toEqual(['-a', 'Font Book', '/Users/dev/Documents/MyFont.ttf']);
  });

  it.each<[OsActionName, string, OsActionPlatform, string]>([
    ['openOutputFolder', '\\\\server\\share\\MyFont.otf', 'win32', 'UNC_NOT_ALLOWED'],
    ['previewFont', '\\\\server\\share\\MyFont.otf', 'win32', 'UNC_NOT_ALLOWED'],
    ['openOutputFolder', '//server/share/MyFont.otf', 'darwin', 'UNC_NOT_ALLOWED'],
    ['previewFont', '//server/share/MyFont.otf', 'darwin', 'UNC_NOT_ALLOWED'],
    ['openOutputFolder', 'MyFont.otf', 'win32', 'PATH_NOT_ABSOLUTE'],
    ['previewFont', '..\\MyFont.otf', 'win32', 'PATH_NOT_ABSOLUTE'],
    ['previewFont', 'folder/MyFont.otf', 'darwin', 'PATH_NOT_ABSOLUTE'],
    ['openOutputFolder', 'C:relative\\out', 'win32', 'PATH_NOT_ABSOLUTE'],
    ['openOutputFolder', 'C:\\Users\\dev\\..\\Windows\\MyFont.otf', 'win32', 'PATH_TRAVERSAL'],
    ['previewFont', '/Users/dev/../MyFont.otf', 'darwin', 'PATH_TRAVERSAL'],
    ['previewFont', 'C:\\Users\\dev\\MyFont.exe', 'win32', 'INVALID_EXTENSION'],
    ['previewFont', 'C:\\Users\\dev\\MyFont.txt', 'win32', 'INVALID_EXTENSION'],
    ['previewFont', 'C:\\Users\\dev\\MyFont', 'win32', 'INVALID_EXTENSION'],
    ['openOutputFolder', 'C:\\Users\\dev\\run.exe', 'win32', 'INVALID_EXTENSION'],
    ['openOutputFolder', '/Users/dev/run.sh', 'darwin', 'INVALID_EXTENSION'],
    ['previewFont', 'C:\\Users\\dev\\MyFont.otf:evil', 'win32', 'INVALID_PATH'],
    ['previewFont', 'C:\\Users\\dev\\MyFont\0.otf', 'win32', 'INVALID_PATH'],
  ])('rejects %s with %s (%s -> %s)', (action, path, platform, expectedCode) => {
    const error = captureOsError(() => buildOsActionCommand(action, path, { platform }));
    expect(error.code).toBe(expectedCode);
  });

  it('rejects unsupported platforms and validates successful local paths', () => {
    const unsupported = captureOsError(() =>
      buildOsActionCommand('openOutputFolder', '/home/dev/MyFont.otf', { platform: 'linux' }),
    );
    expect(unsupported.code).toBe('UNSUPPORTED_PLATFORM');

    expect(validateLocalOsPath(WIN_FONT, 'win32', { action: 'previewFont' })).toBe(WIN_FONT);
    expect(validateLocalOsPath('C:\\Users\\dev\\Folders\\My Font', 'win32', { action: 'openOutputFolder' })).toBe(
      'C:\\Users\\dev\\Folders\\My Font',
    );
    expect(validateLocalOsPath('/Users/dev/Fonts/MyFont.ttf', 'darwin', { action: 'previewFont' })).toBe(
      '/Users/dev/Fonts/MyFont.ttf',
    );
    // Trailing slash is tolerated for folder opens only.
    expect(validateLocalOsPath('C:\\Users\\dev\\Export\\', 'win32', { action: 'openOutputFolder' })).toBe(
      'C:\\Users\\dev\\Export',
    );
    expect(
      captureOsError(() => validateLocalOsPath('C:\\Users\\dev\\MyFont.otf\\', 'win32', { action: 'previewFont' }))
        .code,
    ).toBe('INVALID_PATH');
  });
});

describe('safe OS action execFile wrappers', () => {
  it('launches Windows explorer and fontview via execFile without a shell', async () => {
    const harness = makeExecHarness();
    const actions = createOsActions({
      platform: 'win32',
      windowsDir: 'C:\\Windows',
      execFile: harness.execFile,
    });
    expect(actions.platform).toBe('win32');

    const folderPending = actions.openOutputFolder(WIN_FONT);
    expect(harness.calls).toHaveLength(1);
    expect(harness.calls[0].file).toBe('C:\\Windows\\explorer.exe');
    expect(harness.calls[0].args).toEqual(['/select,', WIN_FONT]);
    expect(harness.calls[0].options.shell).toBeUndefined();
    expect(harness.calls[0].options.windowsHide).toBe(false);
    succeed(harness.calls[0]);
    const folderResult = await folderPending;
    expect(folderResult.ok).toBe(true);
    expect(folderResult.command).toBe('C:\\Windows\\explorer.exe');

    const previewPending = actions.previewInFontViewer(WIN_FONT);
    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[1].file).toBe('C:\\Windows\\System32\\fontview.exe');
    expect(harness.calls[1].args).toEqual([WIN_FONT]);
    succeed(harness.calls[1]);
    const previewResult = await previewPending;
    expect(previewResult.ok).toBe(true);
    expect(previewResult.targetPath).toBe(WIN_FONT);
  });

  it('uses macOS /usr/bin/open args and rejects invalid paths before execFile', async () => {
    const harness = makeExecHarness();
    const actions = createOsActions({ platform: 'darwin', execFile: harness.execFile });
    const font = '/Users/dev/Documents/MyFont.otf';

    const openPending = actions.openOutputFolder(font);
    expect(harness.calls[0].file).toBe('/usr/bin/open');
    expect(harness.calls[0].args).toEqual(['-R', font]);
    succeed(harness.calls[0]);
    await openPending;

    const previewPending = actions.previewInFontViewer(font);
    expect(harness.calls[1].args).toEqual(['-a', 'Font Book', font]);
    succeed(harness.calls[1]);
    await previewPending;

    await expect(actions.previewInFontViewer('..\\evil.otf')).rejects.toMatchObject({
      code: 'PATH_NOT_ABSOLUTE',
    });
    await expect(actions.openOutputFolder('\\\\server\\share\\x.otf')).rejects.toMatchObject({
      code: 'UNC_NOT_ALLOWED',
    });
    await expect(actions.previewInFontViewer('/Users/dev/MyFont.exe')).rejects.toMatchObject({
      code: 'INVALID_EXTENSION',
    });
    expect(harness.calls).toHaveLength(2);
  });

  it('tolerates explorer exit code 1 but rejects fontview failures and missing executables', async () => {
    const harness = makeExecHarness();
    const actions = createOsActions({
      platform: 'win32',
      windowsDir: 'C:\\Windows',
      execFile: harness.execFile,
    });

    const explorerPending = actions.openOutputFolder(WIN_FONT);
    fail(harness.calls[0], Object.assign(new Error('exit code 1'), { code: 1 }));
    await expect(explorerPending).resolves.toMatchObject({ ok: true });

    const fontviewPending = actions.previewInFontViewer(WIN_FONT);
    fail(harness.calls[1], Object.assign(new Error('fontview crashed'), { code: 1 }));
    await expect(fontviewPending).rejects.toMatchObject({ code: 'EXEC_FAILED' });

    const missingPending = actions.previewInFontViewer(WIN_FONT);
    fail(harness.calls[2], Object.assign(new Error('spawn fontview ENOENT'), { code: 'ENOENT' }));
    await expect(missingPending).rejects.toMatchObject({
      code: 'EXEC_FAILED',
      message: expect.stringContaining('Executable not found'),
    });
  });
});
