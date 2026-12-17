import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { cleanupDir, makeTempDir } from './helpers/node-fs';
import { LONG_TEMP, SHORT_TEMP, physicalTempPath } from './helpers/windows-temp';

interface VmPathPoint {
  anchor: [number, number];
}

interface VmPathItem {
  name: string;
  guides: boolean;
  filled: boolean;
  stroked: boolean;
  pathPoints: VmPathPoint[];
  setEntirePath(points: Array<[number, number]>): void;
}

interface VmPathItemList extends Array<VmPathItem> {
  add(): VmPathItem;
}

interface VmLayer {
  name: string;
  locked: boolean;
  pathItems: VmPathItemList;
}

interface VmLayerList extends Array<VmLayer> {
  add(): VmLayer;
}

interface VmArtboard {
  name: string;
  artboardRect: [number, number, number, number];
}

interface VmArtboards extends Array<VmArtboard> {
  getActiveArtboardIndex(): number;
  setActiveArtboardIndex(index: number): void;
}

interface VmDoc {
  name: string;
  saved: boolean;
  fullName: { exists: boolean; fsName: string } | null;
  selection: unknown[];
  artboards: VmArtboards;
  activeLayer: VmLayer;
  layers: VmLayerList;
}

interface VmFile {
  name: string;
  fsName: string;
  parent: { fsName: string };
  exists: boolean;
  length?: number;
  modified?: string;
  encoding: string;
  error: string;
  open(mode: string): boolean;
  read(): string;
  write(text: string): void;
  close(): void;
  remove(): void;
}

interface BridgeSandbox {
  $: { global: BridgeSandbox };
  JSON: { parse(text: string): unknown; stringify(value: unknown): string } | undefined;
  File(path: string): VmFile;
  Folder: { (path: string): { exists: boolean; fsName: string }; temp: { fsName: string } };
  app: {
    documents: VmDoc[];
    activeDocument: VmDoc;
    coordinateSystem: string;
    version: string;
  };
  CoordinateSystem: { DOCUMENTCOORDINATESYSTEM: string };
  PointType: { SMOOTHPOINT: string; CORNERPOINT: string };
  SCCTLMFontBridge?: (tokenOrPath: string) => string;
}

interface Request {
  protocol: number;
  id: string;
  action: string;
  payload: unknown;
  expectDocument: { id: string; name: string } | null;
}

interface Response {
  ok: boolean;
  document?: { id: string; name: string } | null;
  data?: { created?: string[]; guides?: Array<{ name: string }> };
  warnings?: string[];
  error?: { code: string; message: string };
}

function makeLayer(name: string): VmLayer {
  const pathItems = [] as unknown as VmPathItemList;
  pathItems.add = () => {
    const item: VmPathItem = {
      name: '',
      guides: false,
      filled: false,
      stroked: false,
      pathPoints: [],
      setEntirePath(points: Array<[number, number]>) {
        this.pathPoints = points.map(([x, y]) => ({ anchor: [x, y] }));
      },
    };
    pathItems.push(item);
    return item;
  };
  return { name, locked: false, pathItems };
}

function createBridgeSandbox(windowsTemp = false): {
  sandbox: BridgeSandbox;
  tempDir: string;
  ipcDir: string;
  doc: VmDoc;
  initialLayer: VmLayer;
} {
  const tempDir = makeTempDir();
  const ipcDir = join(tempDir, 'scctlm-font-ipc');
  mkdirSync(ipcDir, { recursive: true });

  const layers = [] as unknown as VmLayerList;
  const artboards = [{ name: 'Artboard 1', artboardRect: [0, 1000, 1000, 0] as [number, number, number, number] }] as VmArtboards;
  artboards.getActiveArtboardIndex = () => 0;
  artboards.setActiveArtboardIndex = () => {};

  const initialLayer = makeLayer('Layer 1');
  const doc = {
    name: 'test.ai',
    saved: false,
    fullName: null,
    selection: [],
    artboards,
    layers,
    activeLayer: initialLayer,
  } as VmDoc;
  layers.push(initialLayer);
  layers.add = () => {
    const layer = makeLayer('');
    layers.push(layer);
    doc.activeLayer = layer;
    return layer;
  };

  const sandbox = {} as BridgeSandbox;
  sandbox.$ = { global: sandbox };
  sandbox.JSON = undefined;
  sandbox.CoordinateSystem = { DOCUMENTCOORDINATESYSTEM: 'DOC' };
  sandbox.PointType = { SMOOTHPOINT: 'SMOOTH', CORNERPOINT: 'CORNER' };
  sandbox.app = {
    documents: [doc],
    activeDocument: doc,
    coordinateSystem: 'PREVIOUS',
    version: '26.0.2',
  };

  const resolvePhysical = (path: string): string => (windowsTemp ? physicalTempPath(path, tempDir) : path);
  const Folder = ((path: string) => ({ exists: existsSync(resolvePhysical(path)), fsName: path })) as BridgeSandbox['Folder'];
  Folder.temp = { fsName: windowsTemp ? SHORT_TEMP : tempDir };
  sandbox.Folder = Folder;
  sandbox.File = (filePath: string): VmFile => {
    const physical = resolvePhysical(filePath);
    const norm = filePath.replace(/\\/g, '/');
    const slash = norm.lastIndexOf('/');
    let content = '';
    return {
      name: norm.slice(slash + 1),
      fsName: filePath,
      parent: { fsName: norm.slice(0, slash) },
      get exists() {
        return existsSync(physical);
      },
      get length() {
        return existsSync(physical) ? statSync(physical).size : 0;
      },
      get modified() {
        return existsSync(physical) ? String(statSync(physical).mtimeMs) : '';
      },
      encoding: 'UTF-8',
      error: '',
      open(mode: string) {
        try {
          if (mode === 'r') content = readFileSync(physical, 'utf8');
          else {
            writeFileSync(physical, '', 'utf8');
            content = '';
          }
          return true;
        } catch {
          return false;
        }
      },
      read() {
        return content;
      },
      write(text: string) {
        content += text;
        writeFileSync(physical, content, 'utf8');
      },
      close() {},
      remove() {
        if (existsSync(physical)) writeFileSync(physical, '', 'utf8');
      },
    };
  };
  return { sandbox, tempDir, ipcDir, doc, initialLayer };
}

function loadBridge(sandbox: BridgeSandbox): void {
  const json2 = readFileSync(join(process.cwd(), 'host', 'json2.jsx'), 'utf8');
  const bridge = readFileSync(join(process.cwd(), 'host', 'bridge.jsx'), 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(json2, sandbox);
  vm.runInContext(bridge, sandbox);
}

function writeReq(ipcDir: string, token: string, request: Omit<Request, 'protocol' | 'id'>): void {
  writeFileSync(join(ipcDir, `${token}.req.json`), JSON.stringify({ protocol: 1, id: token, ...request }), 'utf8');
}

function readRes(ipcDir: string, token: string): Response | null {
  const path = join(ipcDir, `${token}.res.json`);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Response) : null;
}

describe('host/bridge.jsx live Illustrator regressions', () => {
  it('resolves 8.3 short Folder.temp against long request paths and bare tokens', () => {
    const { sandbox, tempDir, ipcDir } = createBridgeSandbox(true);
    loadBridge(sandbox);

    const ping = { action: 'ping', payload: {}, expectDocument: null };
    const token = 'a'.repeat(32);
    writeReq(ipcDir, token, ping);
    expect(sandbox.SCCTLMFontBridge!(`${LONG_TEMP}\\scctlm-font-ipc\\${token}.req.json`)).toBe('OK');
    const viaLongPath = readRes(ipcDir, token);
    expect(viaLongPath?.ok).toBe(true);
    expect(viaLongPath?.document).toEqual({ id: 'test.ai|', name: 'test.ai' });

    const token2 = 'b'.repeat(32);
    writeReq(ipcDir, token2, ping);
    expect(sandbox.SCCTLMFontBridge!(token2)).toBe('OK');
    expect(readRes(ipcDir, token2)?.ok).toBe(true);

    const otherDir = join(tempDir, 'other');
    mkdirSync(otherDir, { recursive: true });
    const token3 = 'c'.repeat(32);
    writeFileSync(
      join(otherDir, `${token3}.req.json`),
      JSON.stringify({ protocol: 1, id: token3, ...ping }),
      'utf8',
    );
    expect(sandbox.SCCTLMFontBridge!(`${LONG_TEMP}\\other\\${token3}.req.json`)).toBe('ERR:INVALID_PATH');
    expect(sandbox.SCCTLMFontBridge!(`${LONG_TEMP}\\scctlm-font-ipc\\..\\other\\${token3}.req.json`)).toBe(
      'ERR:INVALID_PATH',
    );
    expect(sandbox.SCCTLMFontBridge!(`${LONG_TEMP}\\scctlm-font-ipc\\${token3}.req.json`)).toBe('ERR:INVALID_PATH');
    expect(sandbox.SCCTLMFontBridge!(`${LONG_TEMP}\\scctlm-font-ipc\\..\\scctlm-font-ipc\\${token}.req.json`)).toBe(
      'ERR:INVALID_PATH',
    );
    expect(readRes(ipcDir, token3)).toBeNull();
    cleanupDir(tempDir);
  });

  it('keeps documentInfo stable when saved flips on unsaved and saved documents', () => {
    const { sandbox, tempDir, ipcDir, doc } = createBridgeSandbox();
    loadBridge(sandbox);

    doc.name = 'Untitled-1';
    doc.saved = true;
    doc.fullName = { exists: false, fsName: 'G:\\Programs\\Illustrator\\Untitled-1' };
    const unsaved = { id: 'Untitled-1|', name: 'Untitled-1' };
    const token = 'd'.repeat(32);
    writeReq(ipcDir, token, { action: 'createGuides', payload: {}, expectDocument: unsaved });
    expect(sandbox.SCCTLMFontBridge!(token)).toBe('OK');
    const first = readRes(ipcDir, token);
    expect(first?.ok).toBe(true);
    expect(first?.document).toEqual(unsaved);

    doc.saved = false;
    const token2 = 'e'.repeat(32);
    writeReq(ipcDir, token2, { action: 'createGuides', payload: {}, expectDocument: unsaved });
    expect(sandbox.SCCTLMFontBridge!(token2)).toBe('OK');
    const afterDraw = readRes(ipcDir, token2);
    expect(afterDraw?.ok).toBe(true);
    expect(afterDraw?.document).toEqual(unsaved);

    doc.name = 'saved.ai';
    doc.saved = false;
    doc.fullName = { exists: true, fsName: 'C:\\work\\saved.ai' };
    const saved = { id: 'saved.ai|C:\\work\\saved.ai', name: 'saved.ai' };
    const token3 = 'f'.repeat(32);
    writeReq(ipcDir, token3, { action: 'createGuides', payload: {}, expectDocument: saved });
    expect(sandbox.SCCTLMFontBridge!(token3)).toBe('OK');
    const dirty = readRes(ipcDir, token3);
    expect(dirty?.ok).toBe(true);
    expect(dirty?.document).toEqual(saved);
    cleanupDir(tempDir);
  });

  it('restores an unlocked active layer after locking SCCTLM_Guides', () => {
    const { sandbox, tempDir, ipcDir, doc, initialLayer } = createBridgeSandbox();
    loadBridge(sandbox);

    const expectDocument = { id: 'test.ai|', name: 'test.ai' };
    const token = '1'.repeat(32);
    writeReq(ipcDir, token, { action: 'createGuides', payload: {}, expectDocument });
    expect(sandbox.SCCTLMFontBridge!(token)).toBe('OK');
    const response = readRes(ipcDir, token);
    expect(response?.ok).toBe(true);
    expect(response?.data?.created).toHaveLength(7);

    const guides = doc.layers.find((layer) => layer.name === 'SCCTLM_Guides')!;
    expect(guides.locked).toBe(true);
    expect(doc.activeLayer).toBe(initialLayer);
    expect(doc.activeLayer.locked).toBe(false);

    // If the previously active layer is locked, fall back to the first unlocked layer.
    const other = makeLayer('Other');
    doc.layers.push(other);
    initialLayer.locked = true;
    doc.activeLayer = initialLayer;
    const token2 = '2'.repeat(32);
    writeReq(ipcDir, token2, { action: 'createGuides', payload: {}, expectDocument });
    expect(sandbox.SCCTLMFontBridge!(token2)).toBe('OK');
    expect(readRes(ipcDir, token2)?.ok).toBe(true);
    expect(doc.activeLayer).toBe(other);
    expect(doc.activeLayer.locked).toBe(false);

    // A locked previous layer that is also the guides layer never remains active.
    doc.activeLayer = guides;
    const token3 = '3'.repeat(32);
    writeReq(ipcDir, token3, { action: 'createGuides', payload: {}, expectDocument });
    expect(sandbox.SCCTLMFontBridge!(token3)).toBe('OK');
    expect(doc.activeLayer).toBe(other);
    cleanupDir(tempDir);
  });
});
