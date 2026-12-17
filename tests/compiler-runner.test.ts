import { describe, expect, it, vi } from 'vitest';
import {
  buildTaskkillArgs,
  createCompilerRunner,
  detectOutputLockCode,
  resolveCompilerPath,
  validateCompilerPath,
  type CompileOtfResult,
  type CompilerRunnerDeps,
  type ExecFileCallback,
  type ExecFileChild,
  type ExecFileLike,
} from '../src/bridge/compiler-runner';

interface ExecCall {
  file: string;
  args: string[];
  options: Record<string, unknown>;
  callback: ExecFileCallback;
}

interface HarnessOptions {
  platform?: 'win32' | 'darwin';
  timeoutMs?: number;
  killTree?: CompilerRunnerDeps['killTree'];
  pid?: number;
}

function makeHarness(options: HarnessOptions = {}) {
  const platform = options.platform ?? 'win32';
  const separator = platform === 'darwin' ? '/' : '\\';
  const files = new Map<string, string>();
  const calls: ExecCall[] = [];
  const children: ExecFileChild[] = [];
  let counter = 0;

  const execFile: ExecFileLike = (file, args, execOptions, callback) => {
    const child: ExecFileChild = {
      pid: options.pid ?? 4242,
      kill: vi.fn(() => true),
    };
    children.push(child);
    calls.push({
      file,
      args: [...args],
      options: { ...execOptions },
      callback,
    });
    return child;
  };

  const deps: CompilerRunnerDeps = {
    platform,
    extensionRoot: platform === 'darwin' ? '/Applications/CEP/scctlm-font' : 'C:\\CEP\\scctlm-font',
    execFile,
    join: (...parts) => parts.join(separator),
    tmpdir: () => (platform === 'darwin' ? '/tmp' : 'C:\\Temp'),
    randomToken: () => `token${++counter}`,
    readFile: async (path) => {
      const value = files.get(path);
      if (value === undefined) {
        const error = new Error('ENOENT: no such file') as Error & { code: string };
        error.code = 'ENOENT';
        throw error;
      }
      return value;
    },
    unlink: async (path) => {
      files.delete(path);
    },
    ...(options.killTree ? { killTree: options.killTree } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };

  function findResultArg(args: string[]): string {
    const index = args.indexOf('--result-json');
    if (index < 0 || index + 1 >= args.length) throw new Error('--result-json missing');
    return args[index + 1];
  }

  function respond(index: number, payload: unknown, optionsOverride?: { stdout?: string; stderr?: string }) {
    const call = calls[index];
    if (!call) throw new Error(`no call at ${index}`);
    files.set(findResultArg(call.args), JSON.stringify(payload));
    call.callback(
      null,
      optionsOverride?.stdout ?? '',
      optionsOverride?.stderr ?? '',
    );
  }

  return { deps, files, calls, children, findResultArg, respond, platform };
}

const WIN_UFO = 'C:\\Users\\dev\\Documents\\MyFont.scctlm';
const WIN_OUT = 'C:\\Users\\dev\\Documents\\MyFont.otf';

describe('compiler-runner sidecar resolution and argv', () => {
  it('resolves platform-specific sidecar paths relative to the extension root', () => {
    expect(resolveCompilerPath('C:\\CEP\\ext', 'win32')).toBe(
      'C:\\CEP\\ext\\bin\\compiler\\scctlm-font-compiler.exe',
    );
    expect(resolveCompilerPath('/Applications/CEP/ext/', 'darwin')).toBe(
      '/Applications/CEP/ext/bin/compiler/scctlm-font-compiler',
    );
  });

  it('maps taskkill arguments for full Windows process-tree termination', () => {
    expect(buildTaskkillArgs(12345)).toEqual(['/PID', '12345', '/T', '/F']);
  });

  it('invokes compile-otf with execFile, array args and --result-json (no shell)', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const pending = runner.compileOtf({
      ufoPath: WIN_UFO,
      outPath: WIN_OUT,
      devFamilySuffix: 'Dev 001',
      familyName: 'MyFont',
      styleName: 'Italic',
      version: '1.002',
      designer: 'Designer',
      copyright: 'Copyright 2026',
      unitsPerEm: 1000,
      ascender: 850,
      descender: -250,
      subroutinize: true,
    });

    expect(harness.calls).toHaveLength(1);
    const call = harness.calls[0];
    expect(call.file).toBe('C:\\CEP\\scctlm-font\\bin\\compiler\\scctlm-font-compiler.exe');
    expect(runner.sidecarPath).toBe(call.file);
    expect(call.options.shell).toBeUndefined();
    expect(call.options.windowsHide).toBe(true);
    const resultIndex = call.args.indexOf('--result-json');
    const resultPath = call.args[resultIndex + 1];
    expect(resultPath).toBe('C:\\Temp\\scctlm-font-token1.result.json');
    expect(call.args).toEqual([
      'compile-otf',
      '--ufo', WIN_UFO,
      '--out', WIN_OUT,
      '--dev-family-suffix', 'Dev 001',
      '--family-name', 'MyFont',
      '--style-name', 'Italic',
      '--version', '1.002',
      '--designer', 'Designer',
      '--copyright', 'Copyright 2026',
      '--units-per-em', '1000',
      '--ascender', '850',
      '--descender', '-250',
      '--subroutinize',
      '--result-json', resultPath,
    ]);

    harness.respond(
      0,
      {
        ok: true,
        command: 'compile-otf',
        outputPath: WIN_OUT,
        familyName: 'MyFont Dev 001',
        styleName: 'Italic',
        glyphCount: 155,
        kernPairs: 12,
        ccmpRuleCount: 8,
        usWinAscent: 1210,
        usWinDescent: 240,
        typoAscender: 850,
        typoDescender: -250,
        warnings: ['Missing .notdef; generated fallback'],
        errors: [],
        durationMs: 321,
      },
      { stdout: 'WARNING: noisy fontTools warning that must not corrupt JSON\n' },
    );

    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.outputPath).toBe(WIN_OUT);
    expect(result.familyName).toBe('MyFont Dev 001');
    expect(result.glyphCount).toBe(155);
    expect(result.kernPairs).toBe(12);
    expect(result.usWinAscent).toBe(1210);
    expect(result.usWinDescent).toBe(240);
    expect(result.warnings).toEqual(['Missing .notdef; generated fallback']);
    expect(result.errors).toEqual([]);
    // Temp result JSON is always cleaned up.
    expect(harness.files.has(resultPath)).toBe(false);
  });

  it('uses the extensionless sidecar binary on macOS', async () => {
    const harness = makeHarness({ platform: 'darwin' });
    const runner = createCompilerRunner(harness.deps);
    const pending = runner.compileOtf({
      ufoPath: '/Users/dev/Documents/MyFont.scctlm',
      outPath: '/Users/dev/Documents/MyFont.otf',
    });
    expect(harness.calls[0].file).toBe('/Applications/CEP/scctlm-font/bin/compiler/scctlm-font-compiler');
    expect(harness.findResultArg(harness.calls[0].args)).toBe('/tmp/scctlm-font-token1.result.json');
    harness.respond(0, { ok: true, outputPath: '/Users/dev/Documents/MyFont.otf' });
    const result = await pending;
    expect(result.ok).toBe(true);
  });
});

describe('compiler-runner single-flight lock and timeout cleanup', () => {
  it('rejects overlapping compiles while one is in flight', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const req = { ufoPath: WIN_UFO, outPath: WIN_OUT };
    const first = runner.compileOtf(req);
    expect(runner.isCompiling()).toBe(true);
    expect(harness.calls).toHaveLength(1);

    const second = await runner.compileOtf({ ...req, outPath: 'C:\\Users\\dev\\Documents\\Other.otf' });
    expect(second.ok).toBe(false);
    expect(second.code).toBe('COMPILE_IN_PROGRESS');
    expect(harness.calls).toHaveLength(1);

    harness.respond(0, { ok: true, outputPath: WIN_OUT });
    const firstResult = await first;
    expect(firstResult.ok).toBe(true);
    expect(runner.isCompiling()).toBe(false);

    // Lock is released after completion.
    const third = runner.compileOtf(req);
    expect(harness.calls).toHaveLength(2);
    harness.respond(1, { ok: true, outputPath: WIN_OUT });
    expect((await third).ok).toBe(true);
  });

  it('terminates the Windows process tree on timeout and frees the lock', async () => {
    vi.useFakeTimers();
    try {
      const killTree = vi.fn(async () => undefined);
      const harness = makeHarness({ timeoutMs: 25, killTree, pid: 7777 });
      const runner = createCompilerRunner(harness.deps);
      const pending = runner.compileOtf({ ufoPath: WIN_UFO, outPath: WIN_OUT });
      expect(runner.isCompiling()).toBe(true);
      expect(killTree).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(25);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.code).toBe('TIMEOUT');
      expect(killTree).toHaveBeenCalledTimes(1);
      const [killedChild, pid, platform] = killTree.mock.calls[0] as unknown as [
        ExecFileChild | null,
        number,
        string,
      ];
      expect(killedChild?.pid).toBe(7777);
      expect(pid).toBe(7777);
      expect(platform).toBe('win32');
      expect(runner.isCompiling()).toBe(false);
      // Timeout cleanup removes the temp result path.
      expect(harness.findResultArg(harness.calls[0].args)).toContain('scctlm-font-token1.result.json');
      expect(harness.files.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('kills the child process on macOS timeout using the default tree killer', async () => {
    vi.useFakeTimers();
    try {
      const harness = makeHarness({ platform: 'darwin', timeoutMs: 20, pid: 0 });
      const runner = createCompilerRunner(harness.deps);
      const pending = runner.compileOtf({
        ufoPath: '/Users/dev/Documents/MyFont.scctlm',
        outPath: '/Users/dev/Documents/MyFont.otf',
      });
      expect(harness.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(20);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.code).toBe('TIMEOUT');
      const child = harness.children[0];
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('compiler-runner Windows lock and error mapping', () => {
  it('maps sidecar OUTPUT_LOCKED/WinError 32 to EBUSY with recovery suggestions', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const pending = runner.compileOtf({ ufoPath: WIN_UFO, outPath: WIN_OUT });
    harness.respond(0, {
      ok: false,
      command: 'compile-otf',
      error: {
        code: 'OUTPUT_LOCKED',
        message: 'Output file is locked or inaccessible; use Dev Test Build or a new file name.',
        winerror: 32,
        errno: 13,
        errnoName: 'EACCES',
      },
      errors: ['Output file is locked'],
      warnings: ['preflight warning'],
    });
    const result: CompileOtfResult = await pending;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('EBUSY');
    expect(result.outputLocked).toBe(true);
    expect(result.suggestions).toContain('Enable Dev Test Build to export a versioned family name');
    expect(result.suggestions).toContain('Increment the output file name');
    expect(result.errors).toEqual(['Output file is locked']);
    expect(result.warnings).toEqual(['preflight warning']);
  });

  it('maps EACCES lock variants and detects lock codes from messages', async () => {
    expect(
      detectOutputLockCode({ code: 'OUTPUT_LOCKED', winerror: 5, errnoName: 'EACCES' }),
    ).toBe('EACCES');
    expect(detectOutputLockCode({ code: 'EBUSY' })).toBe('EBUSY');
    expect(detectOutputLockCode({ message: 'Error: EBUSY: resource busy or locked' })).toBe('EBUSY');
    expect(
      detectOutputLockCode({ message: 'WinError 32: The process cannot access the file' }),
    ).toBe('EBUSY');
    expect(detectOutputLockCode({ message: 'EACCES: permission denied' })).toBe('EACCES');
    expect(detectOutputLockCode({ message: 'some unrelated error' })).toBeNull();

    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const pending = runner.compileOtf({ ufoPath: WIN_UFO, outPath: WIN_OUT });
    harness.respond(0, {
      ok: false,
      error: { code: 'OUTPUT_LOCKED', message: 'Access denied', winerror: 5, errnoName: 'EACCES' },
      errors: ['Access denied'],
      warnings: [],
    });
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('EACCES');
    expect(result.outputLocked).toBe(true);
  });

  it('preserves preflight errors and warnings from the structured result', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const pending = runner.compileOtf({ ufoPath: WIN_UFO, outPath: WIN_OUT });
    const call = harness.calls[0];
    harness.files.set(harness.findResultArg(call.args), JSON.stringify({
      ok: false,
      command: 'compile-otf',
      error: { code: 'PREFLIGHT_FAILED', message: 'Preflight failed with 2 error(s)' },
      errors: ['Component cycle detected: a -> b -> a', 'Duplicate unicode U+0041'],
      warnings: ['Missing .notdef glyph'],
      durationMs: 12,
    }));
    const exitError = Object.assign(new Error('Command failed with exit code 2'), { code: 2 });
    call.callback(exitError, '', '');
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PREFLIGHT_FAILED');
    expect(result.message).toContain('Preflight failed');
    expect(result.errors).toEqual([
      'Component cycle detected: a -> b -> a',
      'Duplicate unicode U+0041',
    ]);
    expect(result.warnings).toEqual(['Missing .notdef glyph']);
    expect(result.outputLocked).toBeUndefined();
  });

  it('reports missing sidecar and invalid result JSON distinctly', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const missingPending = runner.compileOtf({ ufoPath: WIN_UFO, outPath: WIN_OUT });
    const enoent = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
    harness.calls[0].callback(enoent, '', '');
    const missing = await missingPending;
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('SIDECAR_NOT_FOUND');
    expect(missing.message).toContain('compiler/build-exe.ps1');

    const invalidPending = runner.compileOtf({ ufoPath: WIN_UFO, outPath: WIN_OUT });
    const call = harness.calls[1];
    harness.files.set(harness.findResultArg(call.args), '{not valid json');
    call.callback(null, '', '');
    const invalid = await invalidPending;
    expect(invalid.ok).toBe(false);
    expect(invalid.code).toBe('INVALID_RESULT');

    // Result JSON is cleaned up even on parse failure.
    expect(harness.files.has(harness.findResultArg(call.args))).toBe(false);
  });

  it('rejects invalid paths/metadata before spawning the sidecar', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const cases: Array<Record<string, unknown>> = [
      { ufoPath: 'relative\\MyFont.scctlm', outPath: WIN_OUT },
      { ufoPath: WIN_UFO, outPath: 'relative\\out.otf' },
      { ufoPath: WIN_UFO, outPath: 'C:\\Users\\dev\\out.ttf' },
      { ufoPath: WIN_UFO, outPath: 'C:\\Users\\dev\\..\\out.otf' },
      { ufoPath: '\\\\server\\share\\MyFont.scctlm', outPath: WIN_OUT },
      { ufoPath: WIN_UFO, outPath: 'C:\\Users\\dev\\out.otf', familyName: 'Bad\0Name' },
      { ufoPath: WIN_UFO, outPath: WIN_OUT, unitsPerEm: 10 },
    ];
    for (const request of cases) {
      const result = await runner.compileOtf(request as unknown as Parameters<typeof runner.compileOtf>[0]);
      expect(result.ok).toBe(false);
      expect(result.code).toBe('INVALID_ARGUMENTS');
    }
    expect(harness.calls).toHaveLength(0);
    expect(() => validateCompilerPath('C:\\a\\out.otf', 'outPath', { platform: 'win32', extension: '.otf' })).not.toThrow();
    expect(() => validateCompilerPath('/tmp/a.otf', 'outPath', { platform: 'darwin', extension: '.otf' })).not.toThrow();
  });
});

describe('compiler-runner validateUfo', () => {
  it('parses validate-ufo result JSON and cleans up temp file', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const pending = runner.validateUfo({ ufoPath: WIN_UFO });
    const call = harness.calls[0];
    expect(call.file).toContain('scctlm-font-compiler.exe');
    expect(call.args.slice(0, 3)).toEqual(['validate-ufo', '--ufo', WIN_UFO]);
    const resultPath = harness.findResultArg(call.args);
    harness.respond(0, {
      ok: true,
      command: 'validate-ufo',
      glyphCount: 140,
      unicodeCount: 134,
      needsNotdef: true,
      warnings: ['Missing .notdef glyph'],
      errors: [],
    });
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.glyphCount).toBe(140);
    expect(result.unicodeCount).toBe(134);
    expect(result.needsNotdef).toBe(true);
    expect(result.warnings).toEqual(['Missing .notdef glyph']);
    expect(harness.files.has(resultPath)).toBe(false);
  });

  it('rejects relative or UNC ufo paths without spawning', async () => {
    const harness = makeHarness();
    const runner = createCompilerRunner(harness.deps);
    const rel = await runner.validateUfo({ ufoPath: 'MyFont.scctlm' });
    expect(rel.ok).toBe(false);
    expect(rel.code).toBe('INVALID_ARGUMENTS');
    const unc = await runner.validateUfo({ ufoPath: '\\\\server\\share\\MyFont.scctlm' });
    expect(unc.ok).toBe(false);
    expect(unc.code).toBe('INVALID_ARGUMENTS');
    expect(harness.calls).toHaveLength(0);
  });
});
