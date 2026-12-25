import { glyphWatch } from './glyph-watch';
// CEP <-> ExtendScript transport.
// - Single-flight queue: one evalScript call at a time, never overlapping.
// - Payloads travel via random-named temp JSON files; evalScript only receives the
//   validated 32-hex request token as a JSON string literal. No payload is interpolated into JSX.
// - Every call is bound to the active Illustrator document (id + name); a changed
//   document is reported as DOCUMENT_CHANGED instead of mutating the wrong file.
// - Engine load is done once via $.evalFile of the fixed host/*.jsx files.

import { noteOwnDocumentChange } from './document-watch';
import type { ArtboardRead, GlyphArtboardLayout } from '../core/artboard-layout';
import type { DemoArtboardPayload } from '../core/demo-artboard';
import type { AiGlyphUnit, BridgeResponse, DocumentInfo, FontContour, GuideLine } from '../core/types';
import { getCepNode } from './node-fs';

export const IPC_DIR_NAME = 'scctlm-font-ipc';
const REQUEST_ID = /^[a-f0-9]{32}$/;
const DEFAULT_TIMEOUT_MS = 15000;

export interface BridgeTransport {
  evalScript(code: string): Promise<string>;
  ipcDir(): string;
  tempPath(name: string): string;
  readFile(absPath: string): Promise<string>;
  writeFile(absPath: string, data: string): Promise<void>;
  removeFile(absPath: string): Promise<void>;
  randomId(): string;
  hostScripts(): { json2: string; bridge: string; bridgeDraw?: string };
}

export class BridgeError extends Error {
  readonly code: string;
  readonly document?: DocumentInfo | null;

  constructor(code: string, message: string, document?: DocumentInfo | null) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.document = document;
  }
}

interface CepGlobal {
  __adobe_cep__?: {
    evalScript(code: string, callback: (result: string) => void): void;
  };
}

function getCepGlobal(): CepGlobal {
  return globalThis as typeof globalThis & CepGlobal;
}

function jsLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Directory that contains the built index.html (and host/*.jsx). */
export function extensionBaseDir(): string {
  const loc = globalThis.location;
  if (!loc) return '';
  let pathname = decodeURIComponent(loc.pathname ?? '');
  if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1);
  const dir = pathname.replace(/[^/\\]*$/, '');
  return dir.replace(/[\\/]+$/, '');
}

/** Production transport backed by window.cep_node and window.__adobe_cep__. */
export function createCepTransport(): BridgeTransport {
  const node = getCepNode();
  const cep = getCepGlobal().__adobe_cep__;
  if (!node) throw new BridgeError('NO_CEP_NODE', 'CEP Node runtime is unavailable (--enable-nodejs missing?)');
  if (!cep) throw new BridgeError('NO_CEP_RUNTIME', 'CEP evalScript runtime is unavailable (open the panel inside Illustrator)');

  const fs = node.require('fs') as {
    promises: {
      readFile(p: string, enc: string): Promise<string>;
      writeFile(p: string, data: string, enc: string): Promise<void>;
      unlink(p: string): Promise<void>;
    };
    mkdirSync(p: string, opts: { recursive: boolean }): void;
  };
  const os = node.require('os') as { tmpdir(): string };
  const path = node.require('path') as { join(...parts: string[]): string };
  const crypto = node.require('crypto') as { randomBytes(n: number): { toString(enc: string): string } };

  const ipcDir = path.join(os.tmpdir(), IPC_DIR_NAME);
  fs.mkdirSync(ipcDir, { recursive: true });
  const base = extensionBaseDir();

  return {
    evalScript(code) {
      return new Promise((resolve) => {
        cep.evalScript(code, (result) => resolve(typeof result === 'string' ? result : String(result ?? '')));
      });
    },
    ipcDir: () => ipcDir,
    tempPath: (name) => path.join(ipcDir, name),
    readFile: (absPath) => fs.promises.readFile(absPath, 'utf8'),
    writeFile: (absPath, data) => fs.promises.writeFile(absPath, data, 'utf8'),
    removeFile: async (absPath) => {
      try {
        await fs.promises.unlink(absPath);
      } catch {
        // Already removed.
      }
    },
    randomId: () => crypto.randomBytes(16).toString('hex'),
    hostScripts: () => ({
      json2: `${base}/host/json2.jsx`,
      bridge: `${base}/host/bridge.jsx`,
      bridgeDraw: `${base}/host/bridge-draw.jsx`,
    }),
  };
}

export interface CepClientOptions {
  timeoutMs?: number;
  transport?: BridgeTransport;
}

export interface SelectionResult {
  units: AiGlyphUnit[];
  guides: GuideLine[];
  warnings: string[];
  selectionCount: number;
  truncated?: boolean;
  document: DocumentInfo | null;
}

export interface DrawGlyphPayload {
  glyph: {
    name: string;
    advanceWidth: number;
    contours: FontContour[];
    unicodes?: number[];
  };
  unitsPerEm: number;
  aiEmSize: number;
  ascender?: number;
  descender?: number;
  xHeight?: number;
  capHeight?: number;
}

export interface DrawGlyphResult {
  glyphName: string;
  artboardName: string;
  artboardIndex: number;
  contourCount: number;
  pointCount: number;
  document: DocumentInfo | null;
  warnings: string[];
}

export interface HighlightMismatchRequest {
  glyphName: string;
  issues: string[];
  contours: Array<{ contourIndex: number; points: Array<{ x: number; y: number }> }>;
  unitsPerEm: number;
  aiEmSize: number;
}

export interface HighlightMismatchResult {
  glyphName: string;
  layerName: string;
  artboardName: string;
  artboardIndex: number;
  contourCount: number;
  pointCount: number;
  document: DocumentInfo | null;
  warnings: string[];
}

export interface DemoArtboardResult {
  artboardName: string;
  artboardIndex: number;
  layerName: string;
  shapeCount: number;
  contourCount: number;
  pointCount: number;
  pathItemCount: number;
  width: number;
  height: number;
  created?: boolean;
  document: DocumentInfo | null;
  warnings: string[];
}

export interface CreateGlyphArtboardsPayload {
  layout: GlyphArtboardLayout;
  glyphs: { name: string; advanceWidth?: number; contours: FontContour[] }[];
  /** Redraw ascender/descender/x-height/cap-height guides on artboards that already exist. */
  refreshGuides?: boolean;
  /** Replace the artwork of existing artboards with these outlines; adds no artboards. */
  redraw?: boolean;
}

export interface CreateGlyphArtboardsResult {
  created: string[];
  skipped: string[];
  refreshed: string[];
  artboardCount: number;
  warnings: string[];
}

export interface ReadGlyphArtboardsResult {
  artboards: ArtboardRead[];
  warnings: string[];
}

export interface GuidesResult {
  guides: GuideLine[];
  created: string[];
  document: DocumentInfo | null;
  warnings: string[];
}

export interface PingResult {
  version: string;
  document: DocumentInfo | null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseDocumentInfo(value: unknown): DocumentInfo | null {
  if (typeof value !== 'object' || value === null) return null;
  if (!('id' in value) || !('name' in value)) return null;
  const id = asString(value.id);
  const name = asString(value.name);
  return id !== undefined && name !== undefined ? { id, name } : null;
}

function parseBridgeResponse(raw: unknown, action: string): BridgeResponse {
  if (typeof raw !== 'object' || raw === null) throw new BridgeError('BAD_RESPONSE', 'Empty bridge response');
  if (!('ok' in raw) || typeof raw.ok !== 'boolean') throw new BridgeError('BAD_RESPONSE', 'Bridge response missing ok flag');
  let error: BridgeResponse['error'];
  if ('error' in raw && raw.error && typeof raw.error === 'object') {
    if ('code' in raw.error && typeof raw.error.code === 'string' && 'message' in raw.error && typeof raw.error.message === 'string') {
      error = { code: raw.error.code, message: raw.error.message };
    }
  }
  let warnings: string[] = [];
  if ('warnings' in raw && Array.isArray(raw.warnings)) {
    warnings = raw.warnings.filter((w): w is string => typeof w === 'string');
  }
  return {
    ok: raw.ok,
    action,
    document: 'document' in raw ? parseDocumentInfo(raw.document) : null,
    data: 'data' in raw ? raw.data : undefined,
    warnings,
    error,
  };
}

export class CepClient {
  private readonly transport: BridgeTransport;
  private readonly timeoutMs: number;
  private tail: Promise<void> = Promise.resolve();
  private enginePromise: Promise<void> | null = null;
  private activeDocument: DocumentInfo | null = null;

  constructor(options: CepClientOptions = {}) {
    this.transport = options.transport ?? createCepTransport();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  getBoundDocument(): DocumentInfo | null {
    return this.activeDocument;
  }

  private runSingleFlight<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private ensureEngine(): Promise<void> {
    if (!this.enginePromise) {
      const { json2, bridge, bridgeDraw } = this.transport.hostScripts();
      let code =
        'try{$.evalFile(File(' +
        jsLiteral(json2) +
        '));$.evalFile(File(' +
        jsLiteral(bridge) +
        '));';
      if (bridgeDraw) code += '$.evalFile(File(' + jsLiteral(bridgeDraw) + '));';
      code += '"ok";}catch(e){"LOAD_ERR:"+(e&&e.message?e.message:String(e));}';
      this.enginePromise = this.transport.evalScript(code).then((result) => {
        if (result !== 'ok') {
          this.enginePromise = null;
          throw new BridgeError('ENGINE_LOAD', `Could not load Illustrator bridge: ${result}`);
        }
      });
    }
    return this.enginePromise;
  }

  private async evalWithTimeout(code: string, timeoutMs = this.timeoutMs): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.transport.evalScript(code),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new BridgeError('TIMEOUT', `Illustrator did not respond within ${timeoutMs} ms`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async invoke<T>(
    action: string,
    payload: unknown,
    allowDocumentChange = false,
    entry: 'bridge' | 'draw' = 'bridge',
    timeoutMs?: number,
  ): Promise<BridgeResponse<T>> {
    return this.runSingleFlight(async () => {
      await this.ensureEngine();
      const id = this.transport.randomId();
      if (!REQUEST_ID.test(id)) throw new BridgeError('BAD_REQUEST_ID', 'IPC request id is not a 128-bit hex token');

      const ipcDir = this.transport.ipcDir();
      const reqPath = this.transport.tempPath(`${id}.req.json`);
      const resPath = this.transport.tempPath(`${id}.res.json`);
      if (!reqPath.startsWith(ipcDir) || !resPath.startsWith(ipcDir)) {
        throw new BridgeError('BAD_IPC_PATH', 'IPC paths escaped the temp directory');
      }

      const request = {
        protocol: 1,
        id,
        action,
        payload: payload ?? {},
        expectDocument: this.activeDocument,
      };
      await this.transport.writeFile(reqPath, JSON.stringify(request));
      try {
        const entryFn = entry === 'draw' ? 'SCCTLMFontDrawBridge' : 'SCCTLMFontBridge';
        const evalResult = await this.evalWithTimeout(`${entryFn}(${jsLiteral(id)})`, timeoutMs);
        let response: BridgeResponse<T>;
        try {
          const raw = JSON.parse(await this.transport.readFile(resPath)) as unknown;
          response = parseBridgeResponse(raw, action) as BridgeResponse<T>;
        } catch (err) {
          if (err instanceof BridgeError) throw err;
          const detail = err instanceof Error ? err.message : String(err);
          throw new BridgeError(
            'NO_RESPONSE',
            evalResult === 'OK'
              ? `Bridge wrote no readable response (${detail})`
              : `Illustrator bridge failed: ${evalResult || detail}`,
          );
        }
        if (!response.ok) {
          const code = response.error?.code ?? 'BRIDGE_ERROR';
          const message = response.error?.message ?? 'Illustrator bridge reported an error';
          const doc = response.document ?? null;
          if (code === 'DOCUMENT_CHANGED') this.activeDocument = doc;
          throw new BridgeError(code, message, doc);
        }
        if (response.document) {
          if (this.activeDocument && !allowDocumentChange) {
            if (this.activeDocument.id !== response.document.id || this.activeDocument.name !== response.document.name) {
              this.activeDocument = response.document;
              throw new BridgeError('DOCUMENT_CHANGED', 'Active Illustrator document changed during the operation', response.document);
            }
          }
          this.activeDocument = response.document;
        } else if (allowDocumentChange) {
          this.activeDocument = null;
        }
        return response;
      } finally {
        await this.transport.removeFile(reqPath);
        await this.transport.removeFile(resPath);
      }
    });
  }

  /** Returns Illustrator version and active document, and rebinds the document guard. */
  async ping(): Promise<PingResult> {
    const res = await this.invoke<PingResult>('ping', {}, true);
    return res.data ?? { version: '', document: null };
  }

  /** Creates the SCCTLM_Guides layer with named metric guides on the active artboard. */
  async createGuides(): Promise<GuidesResult> {
    const res = await this.invoke<Omit<GuidesResult, 'warnings'>>('createGuides', {});
    const data = res.data ?? { guides: [], created: [], document: null };
    return { ...data, warnings: res.warnings ?? [] };
  }

  /** One artboard per glyph: creates missing artboards (+ guides, + existing outlines). */
  async createGlyphArtboards(payload: CreateGlyphArtboardsPayload): Promise<CreateGlyphArtboardsResult> {
    const res = await this.invoke<{ created: string[]; skipped: string[]; refreshed: string[]; artboardCount: number }>(
      'createGlyphArtboards',
      payload,
      false,
      'draw',
      120000,
    );
    const data = res.data ?? { created: [], skipped: [], refreshed: [], artboardCount: 0 };
    return { ...data, warnings: res.warnings ?? [] };
  }

  /** Activates the artboard named after the glyph and fits it in the window. View change only. */
  async focusGlyphArtboard(name: string): Promise<boolean> {
    const send = () => this.invoke<{ found: boolean }>('focusGlyphArtboard', { name }, true);
    // The user may have switched documents since the last call: retry once against the new one.
    const res = await send().catch((err) => {
      if (err instanceof BridgeError && err.code === 'DOCUMENT_CHANGED') return send();
      throw err;
    });
    return res.data?.found === true;
  }

  /** Opens (optionally creates), saves or closes a glyph set file. */
  async glyphFile(op: 'open' | 'save' | 'close', path: string, create = false): Promise<{ found: boolean; created: boolean; openedNow: boolean }> {
    if (op !== 'save') noteOwnDocumentChange();
    const res = await this.invoke<{ found: boolean; created: boolean; openedNow: boolean }>('glyphFile', { op, path, create }, true, 'bridge', 120000);
    if (op === 'save' || res.data?.created === true) glyphWatch.accept(path);
    return { found: res.data?.found === true, created: res.data?.created === true, openedNow: res.data?.openedNow === true };
  }

  /** Renames a set file from its old name, including one that is open. */
  async migrateGlyphFile(path: string, legacy: string): Promise<void> {
    noteOwnDocumentChange();
    await this.invoke('glyphFile', { op: 'migrate', path, legacy }, true, 'bridge', 120000);
    glyphWatch.accept(path);
  }

  /** Reads every artboard's artwork as one glyph unit (artboard name = glyph name). */
  async readGlyphArtboards(): Promise<ReadGlyphArtboardsResult> {
    const res = await this.invoke<{ artboards: ArtboardRead[]; warnings: string[] }>(
      'readGlyphArtboards',
      {},
      false,
      'bridge',
      120000,
    );
    return { artboards: res.data?.artboards ?? [], warnings: res.warnings ?? [] };
  }

  /** Extracts the Illustrator selection as raw glyph units plus SCCTLM_Guides guides. */
  async importSelection(options: { maxUnits?: number } = {}): Promise<SelectionResult> {
    const res = await this.invoke<SelectionResult>('importSelection', { ...options });
    return res.data ?? { units: [], guides: [], warnings: [], selectionCount: 0, document: null };
  }

  /**
   * Marks mismatched contours on the SCCTLM_Editing artboard. The payload travels
   * through the IPC temp request JSON; evalScript receives only the 32-hex token.
   */
  async highlightMismatch(payload: HighlightMismatchRequest): Promise<HighlightMismatchResult> {
    const res = await this.invoke<Omit<HighlightMismatchResult, 'document' | 'warnings'>>(
      'highlightMismatch',
      payload,
      false,
      'draw',
    );
    const data = res.data ?? {
      glyphName: payload.glyphName,
      layerName: 'SCCTLM_Mismatch',
      artboardName: 'SCCTLM_Editing',
      artboardIndex: -1,
      contourCount: 0,
      pointCount: 0,
    };
    return { ...data, document: res.document ?? null, warnings: res.warnings ?? [] };
  }

  /** Draws a glyph's resolved cubic outlines onto the dedicated SCCTLM_Editing artboard. */
  async drawGlyph(payload: DrawGlyphPayload): Promise<DrawGlyphResult> {
    const res = await this.invoke<Omit<DrawGlyphResult, 'document' | 'warnings'>>('drawGlyph', payload, false, 'draw');
    const data = res.data ?? {
      glyphName: payload.glyph.name,
      artboardName: 'SCCTLM_Editing',
      artboardIndex: -1,
      contourCount: 0,
      pointCount: 0,
    };
    return { ...data, document: res.document ?? null, warnings: res.warnings ?? [] };
  }

  /**
   * Draws the full font-specimen artboard on SCCTLM_Demo_Specimen through the temp-file
   * JSON draw bridge. Uses a longer timeout because hundreds of vector outlines can be
   * created in one Illustrator script call.
   */
  async drawDemoArtboard(payload: DemoArtboardPayload): Promise<DemoArtboardResult> {
    const res = await this.invoke<Omit<DemoArtboardResult, 'document' | 'warnings'>>(
      'drawDemoArtboard',
      payload,
      false,
      'draw',
      60000,
    );
    const data = res.data ?? {
      artboardName: 'SCCTLM_Demo_Specimen',
      artboardIndex: -1,
      layerName: 'SCCTLM_Demo_Specimen',
      shapeCount: 0,
      contourCount: 0,
      pointCount: 0,
      pathItemCount: 0,
      width: payload.width,
      height: payload.height,
      created: false,
    };
    return { ...data, document: res.document ?? null, warnings: res.warnings ?? [] };
  }
}
