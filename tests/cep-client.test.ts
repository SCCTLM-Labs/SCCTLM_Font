import { mkdirSync, promises as fsp, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { BridgeError, CepClient, type BridgeTransport } from '../src/bridge/cep-client';
import { cleanupDir, makeTempDir } from './helpers/node-fs';

interface RequestPayload {
  protocol: number;
  id: string;
  action: string;
  payload: unknown;
  expectDocument: { id: string; name: string } | null;
}

type Handler = (req: RequestPayload, reqPath: string) => Promise<unknown> | unknown;

const doc1 = { id: 'Untitled-1|', name: 'Untitled-1' };
const doc2 = { id: 'other.ai|/tmp/other.ai', name: 'other.ai' };

function makeHarness(handler: Handler) {
  const dir = makeTempDir();
  const ipc = join(dir, 'scctlm-font-ipc');
  mkdirSync(ipc, { recursive: true });
  const evalCodes: string[] = [];
  const requests: RequestPayload[] = [];
  let active = 0;
  let maxActive = 0;
  let counter = 0;

  const transport: BridgeTransport = {
    async evalScript(code) {
      evalCodes.push(code);
      if (code.includes('$.evalFile')) return 'ok';
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        const match = /^SCCTLMFontBridge\(("(?:[^"\\]|\\.)*")\)$/.exec(code);
        if (!match) throw new Error(`unexpected evalScript code: ${code}`);
        const arg = JSON.parse(match[1]) as string;
        const reqPath = /^[a-f0-9]{32}$/.test(arg) ? join(ipc, `${arg}.req.json`) : arg;
        // Yield once so an unserialized client would overlap and bump maxActive.
        await Promise.resolve();
        const req = JSON.parse(await fsp.readFile(reqPath, 'utf8')) as RequestPayload;
        requests.push(req);
        const res = await handler(req, reqPath);
        if (res === 'HANG') return new Promise<string>(() => undefined);
        const resPath = reqPath.replace(/\.req\.json$/, '.res.json');
        if (res === 'NO_RESPONSE') return 'OK';
        await fsp.writeFile(resPath, JSON.stringify(res), 'utf8');
        return 'OK';
      } finally {
        active--;
      }
    },
    ipcDir: () => ipc,
    tempPath: (name) => join(ipc, name),
    readFile: (p) => fsp.readFile(p, 'utf8'),
    writeFile: (p, data) => fsp.writeFile(p, data, 'utf8'),
    removeFile: async (p) => {
      await fsp.unlink(p).catch(() => undefined);
    },
    randomId: () => (++counter).toString(16).padStart(32, '0'),
    hostScripts: () => ({ json2: 'C:/ext/host/json2.jsx', bridge: 'C:/ext/host/bridge.jsx' }),
  };

  return {
    transport,
    evalCodes,
    requests,
    getMaxActive: () => maxActive,
    cleanup: () => cleanupDir(dir),
  };
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe('CepClient single-flight temp-file bridge', () => {
  it('serializes concurrent calls, binds the document, and never interpolates payloads', async () => {
    const harness = makeHarness((req) => {
      if (req.action === 'ping') {
        return { ok: true, action: 'ping', document: doc1, data: { version: '29.0', document: doc1 }, warnings: [] };
      }
      if (req.action === 'createGuides') {
        expect(req.expectDocument).toEqual(doc1);
        return { ok: true, action: 'createGuides', document: doc1, data: { guides: [], created: ['baseline'], document: doc1 }, warnings: [] };
      }
      expect(req.expectDocument).toEqual(doc1);
      return {
        ok: true,
        action: 'importSelection',
        document: doc1,
        data: { units: [], guides: [], warnings: [], selectionCount: 0, document: doc1 },
        warnings: [],
      };
    });
    cleanup = harness.cleanup;
    const client = new CepClient({ transport: harness.transport });

    const [ping, guides, selection] = await Promise.all([client.ping(), client.createGuides(), client.importSelection()]);
    expect(harness.getMaxActive()).toBe(1);
    expect(ping.version).toBe('29.0');
    expect(guides.created).toEqual(['baseline']);
    expect(selection.selectionCount).toBe(0);
    expect(harness.requests.map((r) => r.action)).toEqual(['ping', 'createGuides', 'importSelection']);
    expect(client.getBoundDocument()).toEqual(doc1);

    for (const code of harness.evalCodes) {
      expect(code).not.toContain('importSelection');
      expect(code).not.toContain('createGuides');
      if (code.startsWith('SCCTLMFontBridge(')) {
        expect(code).toMatch(/^SCCTLMFontBridge\("[a-f0-9]{32}"\)$/);
      }
    }
  });

  it('rejects with DOCUMENT_CHANGED and rebinds when the active document drifts', async () => {
    let stage = 0;
    const harness = makeHarness((req) => {
      if (req.action === 'ping') {
        return { ok: true, action: 'ping', document: doc1, data: { version: '29.0', document: doc1 }, warnings: [] };
      }
      stage++;
      if (stage === 1) {
        return {
          ok: false,
          action: req.action,
          document: doc2,
          error: { code: 'DOCUMENT_CHANGED', message: 'Active document changed; refresh the panel and retry.' },
        };
      }
      expect(req.expectDocument).toEqual(doc2);
      return { ok: true, action: 'createGuides', document: doc2, data: { guides: [], created: [], document: doc2 }, warnings: [] };
    });
    cleanup = harness.cleanup;
    const client = new CepClient({ transport: harness.transport });
    await client.ping();

    await expect(client.createGuides()).rejects.toMatchObject({ name: 'BridgeError', code: 'DOCUMENT_CHANGED' });
    expect(client.getBoundDocument()).toEqual(doc2);
    const retry = await client.createGuides();
    expect(retry.document).toEqual(doc2);
  });

  it('times out a stuck call but keeps the queue usable for later calls', async () => {
    let stuck = true;
    const harness = makeHarness((req) => {
      if (req.action === 'ping') {
        if (req.payload && typeof req.payload === 'object' && 'never' in req.payload) return 'HANG';
        return { ok: true, action: 'ping', document: null, data: { version: '29.0', document: null }, warnings: [] };
      }
      if (stuck) {
        stuck = false;
        return 'HANG';
      }
      return { ok: true, action: 'createGuides', document: null, data: { guides: [], created: [], document: null }, warnings: [] };
    });
    cleanup = harness.cleanup;
    const client = new CepClient({ transport: harness.transport, timeoutMs: 500 });

    await expect(client.createGuides()).rejects.toMatchObject({ code: 'TIMEOUT' });
    const result = await client.createGuides();
    expect(result.created).toEqual([]);
  });

  it('reports a missing response file as NO_RESPONSE', async () => {
    const harness = makeHarness(() => 'NO_RESPONSE');
    cleanup = harness.cleanup;
    const client = new CepClient({ transport: harness.transport });
    await expect(client.ping()).rejects.toMatchObject({ code: 'NO_RESPONSE' });
  });

  it('refreshes binding to null when ping reports no open document', async () => {
    const harness = makeHarness(() => ({
      ok: true,
      action: 'ping',
      document: null,
      data: { version: '29.0', document: null },
      warnings: [],
    }));
    cleanup = harness.cleanup;
    const client = new CepClient({ transport: harness.transport });
    const res = await client.ping();
    expect(res.document).toBeNull();
    expect(client.getBoundDocument()).toBeNull();
  });

  it('throws a typed BridgeError when CEP transport is unavailable', () => {
    const saved = (globalThis as { __adobe_cep__?: unknown }).__adobe_cep__;
    delete (globalThis as { __adobe_cep__?: unknown }).__adobe_cep__;
    try {
      expect(() => new CepClient()).toThrow(BridgeError);
    } finally {
      if (saved !== undefined) (globalThis as { __adobe_cep__?: unknown }).__adobe_cep__ = saved;
    }
  });
});

describe('host/json2.jsx ExtendScript JSON polyfill', () => {
  const source = readFileSync(join(process.cwd(), 'host', 'json2.jsx'), 'utf8');

  function loadJson2() {
    const sandbox: Record<string, unknown> = {};
    sandbox.JSON = undefined;
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox);
    return sandbox.JSON as { parse(text: string): unknown; stringify(value: unknown): string };
  }

  it('parses and stringifies Unicode, escapes and nested structures without eval', () => {
    const json = loadJson2();
    const value = {
      name: 'A_\u1EA4',
      text: 'quote " backslash \\ newline \n tab \t lineSep \u2028',
      nums: [0, -1, 1.5e-3, 1000],
      flags: [true, false, null],
      nested: { ok: 'yes' },
    };
    const text = json.stringify(value);
    expect(json.parse(text)).toEqual(value);
    expect(json.parse('{"u":"\\u0041\\u1EA4"}')).toEqual({ u: 'A\u1EA4' });
    expect(json.parse('[1, 2, {"a": true}]')).toEqual([1, 2, { a: true }]);
  });

  it('rejects malformed JSON, trailing garbage and __proto__ keys', () => {
    const json = loadJson2();
    for (const bad of ['', '{', '{"a":}', '[1,2', '{"a":1} extra', '{"a":"\\x"}', '{"__proto__":{"x":1}}']) {
      expect(() => json.parse(bad), bad).toThrow();
    }
  });
});
