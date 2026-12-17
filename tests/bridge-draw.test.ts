import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CepClient, type BridgeTransport } from '../src/bridge/cep-client';
import { cleanupDir, makeTempDir } from './helpers/node-fs';
import { LONG_TEMP, SHORT_TEMP, physicalTempPath } from './helpers/windows-temp';

interface VmPathPoint {
  anchor: [number, number];
  leftDirection: [number, number];
  rightDirection: [number, number];
  pointType?: string;
}

interface VmPathItem {
  name: string;
  filled: boolean;
  stroked: boolean;
  guides: boolean;
  closed: boolean;
  strokeWidth?: number;
  fillColor?: { red: number; green: number; blue: number } | null;
  strokeColor?: { red: number; green: number; blue: number } | null;
  pathPoints: VmPathPoint[];
  setEntirePath(points: Array<[number, number]>): void;
  remove(): void;
}

interface VmPathItemList extends Array<VmPathItem> {
  add?(): VmPathItem;
}

interface VmCompoundPathItem {
  name: string;
  pathItems: VmPathItemList;
  remove(): void;
}

interface VmCompoundPathList extends Array<VmCompoundPathItem> {
  add?(): VmCompoundPathItem;
}

interface VmLayer {
  name: string;
  locked: boolean;
  pathItems: VmPathItemList;
  compoundPathItems?: VmCompoundPathList;
  pageItems?: Array<VmPathItem | VmCompoundPathItem>;
}

interface VmLayerList extends Array<VmLayer> {
  add?(): VmLayer;
}

interface VmDoc {
  name: string;
  saved: boolean;
  fullName: { exists: boolean; fsName: string } | null;
  artboards: VmArtboards;
  layers: VmLayerList;
  activeLayer?: VmLayer;
}

interface VmArtboard {
  name: string;
  artboardRect: [number, number, number, number];
}

interface VmArtboards extends Array<VmArtboard> {
  add(rect: [number, number, number, number]): VmArtboard;
  setActiveArtboardIndex(index: number): void;
  getActiveArtboardIndex(): number;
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

interface DrawSandbox {
  $: { global: DrawSandbox };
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
  RGBColor?: new () => { red: number; green: number; blue: number };
  SCCTLMFontDrawBridge?: (reqPath: string) => string;
}

function makePathItem(list: VmPathItemList): VmPathItem {
  const item: VmPathItem = {
    name: '',
    filled: false,
    stroked: false,
    guides: false,
    closed: false,
    strokeWidth: 0,
    fillColor: null,
    strokeColor: null,
    pathPoints: [] as VmPathPoint[],
    setEntirePath(points: Array<[number, number]>) {
      this.pathPoints = points.map(([x, y]) => ({
        anchor: [x, y],
        leftDirection: [x, y],
        rightDirection: [x, y],
      }));
    },
    remove() {
      const index = list.indexOf(item);
      if (index >= 0) list.splice(index, 1);
    },
  };
  return item;
}

function makeLayer(): VmLayer {
  const pathItems = [] as VmPathItemList;
  pathItems.add = (): VmPathItem => {
    const item = makePathItem(pathItems);
    pathItems.push(item);
    return item;
  };
  const compoundPathItems = [] as VmCompoundPathList;
  compoundPathItems.add = (): VmCompoundPathItem => {
    const compoundPaths = [] as VmPathItemList;
    compoundPaths.add = (): VmPathItem => {
      const item = makePathItem(compoundPaths);
      compoundPaths.push(item);
      return item;
    };
    const compound: VmCompoundPathItem = {
      name: '',
      pathItems: compoundPaths,
      remove() {
        const index = compoundPathItems.indexOf(compound);
        if (index >= 0) compoundPathItems.splice(index, 1);
      },
    };
    compoundPathItems.push(compound);
    return compound;
  };
  const layer: VmLayer = { name: '', locked: false, pathItems, compoundPathItems };
  // Illustrator exposes pageItems as a superset of direct path/compound items on a layer.
  Object.defineProperty(layer, 'pageItems', { get: () => [...pathItems, ...compoundPathItems] });
  return layer;
}

function makeDoc(): VmDoc {
  const artboards = [{ name: 'Artboard 1', artboardRect: [0, 1000, 1000, 0] as [number, number, number, number] }] as VmArtboards;
  let activeIndex = 0;
  artboards.add = (rect) => {
    const artboard: VmArtboard = { name: '', artboardRect: rect };
    artboards.push(artboard);
    activeIndex = artboards.length - 1;
    return artboard;
  };
  artboards.setActiveArtboardIndex = (index) => {
    activeIndex = index;
  };
  artboards.getActiveArtboardIndex = () => activeIndex;

  const layers = [] as VmLayerList;
  layers.add = () => {
    const layer = makeLayer();
    layers.push(layer);
    return layer;
  };
  return {
    name: 'test.ai',
    saved: false,
    fullName: null,
    artboards,
    layers,
  };
}

function createDrawSandbox(): { sandbox: DrawSandbox; tempDir: string; ipcDir: string; doc: VmDoc } {
  const tempDir = makeTempDir();
  const ipcDir = join(tempDir, 'scctlm-font-ipc');
  mkdirSync(ipcDir, { recursive: true });
  const doc = makeDoc();
  const sandbox = {} as DrawSandbox;
  sandbox.$ = { global: sandbox };
  sandbox.JSON = undefined;
  sandbox.CoordinateSystem = { DOCUMENTCOORDINATESYSTEM: 'DOC' };
  sandbox.PointType = { SMOOTHPOINT: 'SMOOTH', CORNERPOINT: 'CORNER' };
  sandbox.RGBColor = class {
    red = 0;
    green = 0;
    blue = 0;
  };
  sandbox.app = {
    documents: [doc],
    activeDocument: doc,
    coordinateSystem: 'PREVIOUS',
    version: '29.0',
  };
  const Folder = ((path: string) => ({ exists: existsSync(path), fsName: path })) as DrawSandbox['Folder'];
  Folder.temp = { fsName: tempDir };
  sandbox.Folder = Folder;
  sandbox.File = (filePath: string): VmFile => {
    let content = '';
    const file: VmFile = {
      name: basename(filePath),
      fsName: filePath,
      parent: { fsName: dirname(filePath) },
      exists: existsSync(filePath),
      encoding: 'UTF-8',
      error: '',
      open(mode: string) {
        try {
          if (mode === 'r') content = readFileSync(filePath, 'utf8');
          else {
            writeFileSync(filePath, '', 'utf8');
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
        writeFileSync(filePath, content, 'utf8');
      },
      close() {},
      remove() {
        if (existsSync(filePath)) writeFileSync(filePath, '', 'utf8');
      },
    };
    return file;
  };
  return { sandbox, tempDir, ipcDir, doc };
}

function installWindowsTempAliases(sandbox: DrawSandbox, tempDir: string): void {
  const Folder = ((path: string) => ({
    exists: existsSync(physicalTempPath(path, tempDir)),
    fsName: path,
  })) as DrawSandbox['Folder'];
  Folder.temp = { fsName: SHORT_TEMP };
  sandbox.Folder = Folder;
  sandbox.File = (filePath: string): VmFile => {
    const physical = physicalTempPath(filePath, tempDir);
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
}

function loadDrawBridge(sandbox: DrawSandbox): void {
  const json2 = readFileSync(join(process.cwd(), 'host', 'json2.jsx'), 'utf8');
  const draw = readFileSync(join(process.cwd(), 'host', 'bridge-draw.jsx'), 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(json2, sandbox);
  vm.runInContext(draw, sandbox);
}

function writeRequest(ipcDir: string, token: string, request: unknown): string {
  const reqPath = join(ipcDir, `${token}.req.json`);
  writeFileSync(reqPath, JSON.stringify(request), 'utf8');
  return reqPath;
}

function samplePayload() {
  return {
    glyph: {
      name: 'acircumflexacute',
      advanceWidth: 500,
      unicodes: [0x1ea5],
      contours: [
        {
          closed: true,
          points: [
            { x: 0, y: 0, type: 'line' },
            { x: 100, y: 0, type: 'line' },
            { x: 100, y: 50 },
            { x: 50, y: 100 },
            { x: 0, y: 100, type: 'curve', smooth: true },
          ],
        },
      ],
    },
    unitsPerEm: 1000,
    aiEmSize: 1000,
    ascender: 800,
    descender: -200,
    xHeight: 500,
    capHeight: 700,
  };
}

describe('host/bridge-draw.jsx sync-back drawing', () => {
  it('draws cubic outlines onto the dedicated editing artboard with guides and restores coordinateSystem', () => {
    const { sandbox, tempDir, ipcDir, doc } = createDrawSandbox();
    loadDrawBridge(sandbox);
    const token = 'd'.repeat(32);
    const reqPath = writeRequest(ipcDir, token, {
      protocol: 1,
      id: token,
      action: 'drawGlyph',
      payload: samplePayload(),
      expectDocument: { id: 'test.ai|', name: 'test.ai' },
    });
    expect(sandbox.SCCTLMFontDrawBridge!(reqPath)).toBe('OK');
    const response = JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
      ok: boolean;
      document: { id: string; name: string };
      data: { glyphName: string; artboardName: string; artboardIndex: number; contourCount: number; pointCount: number };
      warnings: string[];
    };
    expect(response.ok).toBe(true);
    expect(response.document).toEqual({ id: 'test.ai|', name: 'test.ai' });
    expect(response.data).toMatchObject({
      glyphName: 'acircumflexacute',
      artboardName: 'SCCTLM_Editing',
      artboardIndex: 1,
      contourCount: 1,
      pointCount: 3,
    });
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');

    const artboards = doc.artboards;
    expect(artboards).toHaveLength(2);
    expect(artboards[1].name).toBe('SCCTLM_Editing');
    expect(artboards[1].artboardRect).toEqual([1100, 1000, 2500, -600]);
    expect(artboards.getActiveArtboardIndex()).toBe(1);

    const layers = doc.layers;
    const guidesLayer = layers.find((layer) => layer.name === 'SCCTLM_Guides');
    expect(guidesLayer).toBeDefined();
    expect(guidesLayer!.locked).toBe(true);
    const guideNames = guidesLayer!.pathItems.map((item) => item.name).sort();
    expect(guideNames).toEqual(['advance', 'ascender', 'baseline', 'capheight', 'descender', 'origin', 'xheight']);
    const baseline = guidesLayer!.pathItems.find((item) => item.name === 'baseline')!;
    expect(baseline.guides).toBe(true);
    expect(baseline.pathPoints[0].anchor).toEqual([1100, -200]);
    const originGuide = guidesLayer!.pathItems.find((item) => item.name === 'origin')!;
    expect(originGuide.pathPoints[0].anchor[0]).toBe(1310);
    const advanceGuide = guidesLayer!.pathItems.find((item) => item.name === 'advance')!;
    expect(advanceGuide.pathPoints[0].anchor[0]).toBe(1810);

    const editLayer = layers.find((layer) => layer.name === 'SCCTLM_Editing');
    expect(editLayer).toBeDefined();
    expect(editLayer!.pathItems).toHaveLength(1);
    const path = editLayer!.pathItems[0];
    expect(path.name).toBe('acircumflexacute contour 1');
    expect(path.filled).toBe(true);
    expect(path.stroked).toBe(false);
    expect(path.closed).toBe(true);
    expect(path.pathPoints.map((p) => p.anchor)).toEqual([
      [1310, -200],
      [1410, -200],
      [1310, -100],
    ]);
    // Cubic handles from GLIF order map to previous.right / current.left.
    expect(path.pathPoints[1].rightDirection).toEqual([1410, -150]);
    expect(path.pathPoints[2].leftDirection).toEqual([1360, -100]);
    expect(path.pathPoints[2].pointType).toBe('SMOOTH');

    // A second draw replaces the old contours on the dedicated layer instead of stacking.
    const token2 = 'e'.repeat(32);
    const reqPath2 = writeRequest(ipcDir, token2, {
      protocol: 1,
      id: token2,
      action: 'drawGlyph',
      payload: samplePayload(),
      expectDocument: { id: 'test.ai|', name: 'test.ai' },
    });
    expect(sandbox.SCCTLMFontDrawBridge!(reqPath2)).toBe('OK');
    expect(layers.filter((layer) => layer.name === 'SCCTLM_Editing')[0].pathItems).toHaveLength(1);
    expect(layers.filter((layer) => layer.name === 'SCCTLM_Guides')[0].pathItems).toHaveLength(7);
    cleanupDir(tempDir);
  });

  it('rejects document changes and malformed outlines while restoring coordinateSystem', () => {
    const { sandbox, tempDir, ipcDir } = createDrawSandbox();
    loadDrawBridge(sandbox);

    const token = 'f'.repeat(32);
    const reqPath = writeRequest(ipcDir, token, {
      protocol: 1,
      id: token,
      action: 'drawGlyph',
      payload: samplePayload(),
      expectDocument: { id: 'other.ai|', name: 'other.ai' },
    });
    expect(sandbox.SCCTLMFontDrawBridge!(reqPath)).toBe('OK');
    const changed = JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
      ok: boolean;
      error: { code: string };
    };
    expect(changed.ok).toBe(false);
    expect(changed.error.code).toBe('DOCUMENT_CHANGED');
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');

    const badPayload = samplePayload();
    badPayload.glyph.contours[0].points[1] = { x: 'not-a-number' as unknown as number, y: 0, type: 'line' };
    const token2 = '1'.repeat(32);
    const reqPath2 = writeRequest(ipcDir, token2, {
      protocol: 1,
      id: token2,
      action: 'drawGlyph',
      payload: badPayload,
      expectDocument: { id: 'test.ai|', name: 'test.ai' },
    });
    expect(sandbox.SCCTLMFontDrawBridge!(reqPath2)).toBe('OK');
    const failed = JSON.parse(readFileSync(join(ipcDir, `${token2}.res.json`), 'utf8')) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    expect(failed.ok).toBe(false);
    expect(failed.error.code).toBe('DRAW_FAILED');
    expect(failed.error.message).toContain('non-finite');
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    cleanupDir(tempDir);
  });

  it('resolves 8.3 short Folder.temp against long request paths and bare tokens', () => {
    const { sandbox, tempDir, ipcDir } = createDrawSandbox();
    installWindowsTempAliases(sandbox, tempDir);
    loadDrawBridge(sandbox);

    const request = (token: string) =>
      JSON.stringify({
        protocol: 1,
        id: token,
        action: 'drawGlyph',
        payload: samplePayload(),
        expectDocument: { id: 'test.ai|', name: 'test.ai' },
      });

    const token = '2'.repeat(32);
    writeFileSync(join(ipcDir, `${token}.req.json`), request(token), 'utf8');
    expect(sandbox.SCCTLMFontDrawBridge!(`${LONG_TEMP}\\scctlm-font-ipc\\${token}.req.json`)).toBe('OK');
    const viaLongPath = JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
      ok: boolean;
      document: { id: string };
    };
    expect(viaLongPath.ok).toBe(true);
    expect(viaLongPath.document.id).toBe('test.ai|');

    const token2 = '3'.repeat(32);
    writeFileSync(join(ipcDir, `${token2}.req.json`), request(token2), 'utf8');
    expect(sandbox.SCCTLMFontDrawBridge!(token2)).toBe('OK');
    const viaToken = JSON.parse(readFileSync(join(ipcDir, `${token2}.res.json`), 'utf8')) as { ok: boolean };
    expect(viaToken.ok).toBe(true);

    const otherDir = join(tempDir, 'other');
    mkdirSync(otherDir, { recursive: true });
    const token3 = '4'.repeat(32);
    writeFileSync(join(otherDir, `${token3}.req.json`), request(token3), 'utf8');
    expect(sandbox.SCCTLMFontDrawBridge!(`${LONG_TEMP}\\other\\${token3}.req.json`)).toBe('ERR:INVALID_PATH');
    expect(sandbox.SCCTLMFontDrawBridge!(`${LONG_TEMP}\\scctlm-font-ipc\\..\\other\\${token3}.req.json`)).toBe(
      'ERR:INVALID_PATH',
    );
    expect(sandbox.SCCTLMFontDrawBridge!(`${LONG_TEMP}\\scctlm-font-ipc\\${token3}.req.json`)).toBe('ERR:INVALID_PATH');
    cleanupDir(tempDir);
  });

  it('keeps documentInfo stable when saved flips on unsaved and saved documents', () => {
    const { sandbox, tempDir, ipcDir, doc } = createDrawSandbox();
    loadDrawBridge(sandbox);
    doc.name = 'Untitled-1';
    doc.saved = true;
    doc.fullName = { exists: false, fsName: 'G:\\Programs\\Illustrator\\Untitled-1' };

    const send = (token: string, expectDocument: { id: string; name: string }) => {
      writeFileSync(
        join(ipcDir, `${token}.req.json`),
        JSON.stringify({ protocol: 1, id: token, action: 'drawGlyph', payload: samplePayload(), expectDocument }),
        'utf8',
      );
      expect(sandbox.SCCTLMFontDrawBridge!(join(ipcDir, `${token}.req.json`))).toBe('OK');
      return JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
        ok: boolean;
        document: { id: string; name: string };
        error?: { code: string };
      };
    };

    const unsaved = { id: 'Untitled-1|', name: 'Untitled-1' };
    const first = send('5'.repeat(32), unsaved);
    expect(first.ok).toBe(true);
    expect(first.document).toEqual(unsaved);
    doc.saved = false;
    const afterDraw = send('6'.repeat(32), unsaved);
    expect(afterDraw.ok).toBe(true);
    expect(afterDraw.document).toEqual(unsaved);

    doc.name = 'saved.ai';
    doc.saved = false;
    doc.fullName = { exists: true, fsName: 'C:\\work\\saved.ai' };
    const saved = { id: 'saved.ai|C:\\work\\saved.ai', name: 'saved.ai' };
    const dirty = send('7'.repeat(32), saved);
    expect(dirty.ok).toBe(true);
    expect(dirty.document).toEqual(saved);
    cleanupDir(tempDir);
  });

  it('draws a demo specimen artboard with compound contours and restores layer/coordinate state', () => {
    const { sandbox, tempDir, ipcDir, doc } = createDrawSandbox();
    const userLayer = makeLayer();
    userLayer.name = 'User Layer';
    doc.layers.push(userLayer);
    doc.activeLayer = userLayer;
    loadDrawBridge(sandbox);

    const makeRequest = (token: string, shapes: unknown[]) => {
      const reqPath = writeRequest(ipcDir, token, {
        protocol: 1,
        id: token,
        action: 'drawDemoArtboard',
        payload: { width: 1920, height: 1080, shapes },
        expectDocument: { id: 'test.ai|', name: 'test.ai' },
      });
      expect(sandbox.SCCTLMFontDrawBridge!(reqPath)).toBe('OK');
      return JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
        ok: boolean;
        action?: string;
        data?: {
          artboardName: string;
          artboardIndex: number;
          layerName: string;
          shapeCount: number;
          contourCount: number;
          pointCount: number;
          pathItemCount: number;
          width: number;
          height: number;
          created: boolean;
        };
        warnings: string[];
        error?: { code: string; message: string };
      };
    };

    const square = (x: number, y: number, w: number, h: number, reverse = false) => {
      const pts = [
        { x, y, type: 'line' as const },
        { x: x + w, y, type: 'line' as const },
        { x: x + w, y: y + h, type: 'line' as const },
        { x, y: y + h, type: 'line' as const },
      ];
      return { points: reverse ? [...pts].reverse() : pts };
    };
    const shapes = [
      {
        name: 'background',
        contours: [square(0, 0, 1920, 1080)],
        filled: true,
        color: [14, 17, 22],
      },
      {
        name: 'letter',
        contours: [square(100, 100, 200, 200), square(140, 140, 120, 120, true)],
        filled: true,
        color: [242, 244, 247],
      },
      {
        name: 'rule',
        contours: [
          {
            points: [
              { x: 96, y: 168, type: 'move' as const },
              { x: 1824, y: 168, type: 'line' as const },
            ],
          },
        ],
        filled: false,
        stroked: true,
        strokeWidth: 2,
        color: [253, 183, 22],
      },
    ];

    const res = makeRequest('8'.repeat(32), shapes);
    expect(res.ok).toBe(true);
    expect(res.action).toBe('drawDemoArtboard');
    expect(res.data).toMatchObject({
      artboardName: 'SCCTLM_Demo_Specimen',
      artboardIndex: 1,
      layerName: 'SCCTLM_Demo_Specimen',
      shapeCount: 3,
      contourCount: 4,
      pointCount: 14,
      pathItemCount: 4,
      width: 1920,
      height: 1080,
      created: true,
    });
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    expect(doc.activeLayer).toBe(userLayer);

    expect(doc.artboards).toHaveLength(2);
    expect(doc.artboards[1].name).toBe('SCCTLM_Demo_Specimen');
    expect(doc.artboards[1].artboardRect).toEqual([1100, 1000, 3020, -80]);
    expect(doc.artboards.getActiveArtboardIndex()).toBe(1);

    const demoLayer = doc.layers.find((layer) => layer.name === 'SCCTLM_Demo_Specimen')!;
    expect(demoLayer.locked).toBe(false);
    expect(demoLayer.pathItems).toHaveLength(2);
    const backgroundPath = demoLayer.pathItems.find((item) => item.name === 'background')!;
    expect(backgroundPath.pathPoints.map((p) => p.anchor)).toEqual([
      [1100, 1000],
      [3020, 1000],
      [3020, -80],
      [1100, -80],
    ]);
    expect(backgroundPath.filled).toBe(true);
    expect(backgroundPath.fillColor).toMatchObject({ red: 14, green: 17, blue: 22 });
    const rulePath = demoLayer.pathItems.find((item) => item.name === 'rule')!;
    expect(rulePath.closed).toBe(false);
    expect(rulePath.filled).toBe(false);
    expect(rulePath.stroked).toBe(true);
    expect(rulePath.strokeWidth).toBe(2);
    expect(rulePath.strokeColor).toMatchObject({ red: 253, green: 183, blue: 22 });
    expect(rulePath.pathPoints.map((p) => p.anchor)).toEqual([
      [1196, 832],
      [2924, 832],
    ]);

    expect(demoLayer.compoundPathItems).toHaveLength(1);
    const compound = demoLayer.compoundPathItems![0];
    expect(compound.pathItems).toHaveLength(2);
    expect(compound.pathItems.map((item) => item.name)).toEqual([
      'letter contour 1',
      'letter contour 2',
    ]);
    expect(compound.pathItems[0].pathPoints[0].anchor).toEqual([1200, 900]);

    // Redraw reuses the artboard and clears the previous specimen shapes.
    const second = makeRequest('9'.repeat(32), [
      { name: 'only', contours: [square(0, 0, 10, 10)], filled: true, color: [255, 255, 255] },
    ]);
    expect(second.ok).toBe(true);
    expect(second.data).toMatchObject({ artboardIndex: 1, created: false, shapeCount: 1 });
    expect(doc.artboards).toHaveLength(2);
    expect(demoLayer.pathItems).toHaveLength(1);
    expect(demoLayer.pathItems[0].name).toBe('only');
    expect(demoLayer.compoundPathItems).toHaveLength(0);
    expect(doc.activeLayer).toBe(userLayer);
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    cleanupDir(tempDir);
  });

  it('validates demo artboard bounds, document guard and finite coordinates', () => {
    const { sandbox, tempDir, ipcDir, doc } = createDrawSandbox();
    const userLayer = makeLayer();
    userLayer.name = 'User Layer';
    doc.layers.push(userLayer);
    doc.activeLayer = userLayer;
    loadDrawBridge(sandbox);

    const send = (token: string, request: Record<string, unknown>) => {
      const reqPath = writeRequest(ipcDir, token, { protocol: 1, id: token, ...request });
      expect(sandbox.SCCTLMFontDrawBridge!(reqPath)).toBe('OK');
      return JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
        ok: boolean;
        error?: { code: string; message: string };
      };
    };

    const changed = send('a'.repeat(32), {
      action: 'drawDemoArtboard',
      payload: { width: 1920, height: 1080, shapes: [] },
      expectDocument: { id: 'other.ai|', name: 'other.ai' },
    });
    expect(changed.ok).toBe(false);
    expect(changed.error?.code).toBe('DOCUMENT_CHANGED');
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    expect(doc.activeLayer).toBe(userLayer);
    expect(doc.layers.find((layer) => layer.name === 'SCCTLM_Demo_Specimen')).toBeUndefined();

    const nonFinite = send('b'.repeat(32), {
      action: 'drawDemoArtboard',
      payload: {
        width: 1920,
        height: 1080,
        shapes: [
          {
            name: 'bad',
            filled: true,
            contours: [
              {
                points: [
                  { x: 0, y: 0, type: 'line' },
                  { x: 'not-a-number', y: 10, type: 'line' },
                ],
              },
            ],
          },
        ],
      },
      expectDocument: { id: 'test.ai|', name: 'test.ai' },
    });
    expect(nonFinite.ok).toBe(false);
    expect(nonFinite.error?.code).toBe('DRAW_FAILED');
    expect(nonFinite.error?.message).toContain('non-finite');
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    expect(doc.activeLayer).toBe(userLayer);
    expect(doc.layers.find((layer) => layer.name === 'SCCTLM_Demo_Specimen')).toBeUndefined();

    const badSize = send('c'.repeat(32), {
      action: 'drawDemoArtboard',
      payload: { width: 0, height: 1080, shapes: [] },
      expectDocument: { id: 'test.ai|', name: 'test.ai' },
    });
    expect(badSize.ok).toBe(false);
    expect(badSize.error?.code).toBe('DRAW_FAILED');
    expect(badSize.error?.message).toContain('between 32 and 4096');

    const tooMany = send('d'.repeat(32), {
      action: 'drawDemoArtboard',
      payload: {
        width: 1920,
        height: 1080,
        shapes: Array.from({ length: 5001 }, () => ({ name: 's', contours: [] })),
      },
      expectDocument: { id: 'test.ai|', name: 'test.ai' },
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.error?.code).toBe('DRAW_FAILED');
    expect(tooMany.error?.message).toContain('limit 5000');
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    expect(doc.activeLayer).toBe(userLayer);
    cleanupDir(tempDir);
  });

  it('never uses eval in bridge-draw.jsx', () => {
    const source = readFileSync(join(process.cwd(), 'host', 'bridge-draw.jsx'), 'utf8');
    expect(source).not.toMatch(/\beval\s*\(/);
  });
});

describe('CepClient.drawDemoArtboard transport', () => {
  it('sends drawDemoArtboard through the temp JSON bridge with the draw token', async () => {
    const dir = makeTempDir();
    const ipc = join(dir, 'scctlm-font-ipc');
    mkdirSync(ipc, { recursive: true });
    const evalCodes: string[] = [];
    let counter = 0;
    const docInfo = { id: 'test.ai|', name: 'test.ai' };
    const transport: BridgeTransport = {
      async evalScript(code) {
        evalCodes.push(code);
        if (code.includes('$.evalFile')) return 'ok';
        const match = /^SCCTLMFontDrawBridge\(("(?:[^"\\]|\\.)*")\)$/.exec(code);
        if (!match) throw new Error(`unexpected evalScript code: ${code}`);
        const token = JSON.parse(match[1]) as string;
        const reqPath = join(ipc, `${token}.req.json`);
        const req = JSON.parse(readFileSync(reqPath, 'utf8')) as {
          action: string;
          payload: { width: number; height: number; shapes: Array<{ name: string }> };
          expectDocument: unknown;
        };
        expect(req.action).toBe('drawDemoArtboard');
        expect(req.expectDocument).toBeNull();
        expect(req.payload.width).toBe(1920);
        expect(req.payload.height).toBe(1080);
        expect(req.payload.shapes[0].name).toBe('background');
        writeFileSync(
          reqPath.replace(/\.req\.json$/, '.res.json'),
          JSON.stringify({
            ok: true,
            action: 'drawDemoArtboard',
            document: docInfo,
            data: {
              artboardName: 'SCCTLM_Demo_Specimen',
              artboardIndex: 1,
              layerName: 'SCCTLM_Demo_Specimen',
              shapeCount: 1,
              contourCount: 1,
              pointCount: 4,
              pathItemCount: 1,
              width: 1920,
              height: 1080,
              created: true,
            },
            warnings: ['demo warning'],
          }),
          'utf8',
        );
        return 'OK';
      },
      ipcDir: () => ipc,
      tempPath: (name) => join(ipc, name),
      readFile: (p) => Promise.resolve(readFileSync(p, 'utf8')),
      writeFile: (p, data) => {
        writeFileSync(p, data, 'utf8');
        return Promise.resolve();
      },
      removeFile: (p) => {
        if (existsSync(p)) writeFileSync(p, '', 'utf8');
        return Promise.resolve();
      },
      randomId: () => (++counter).toString(16).padStart(32, '0'),
      hostScripts: () => ({ json2: 'C:/ext/host/json2.jsx', bridge: 'C:/ext/host/bridge.jsx', bridgeDraw: 'C:/ext/host/bridge-draw.jsx' }),
    };
    const client = new CepClient({ transport });
    try {
      const result = await client.drawDemoArtboard({
        width: 1920,
        height: 1080,
        shapes: [
          {
            name: 'background',
            contours: [{ points: [{ x: 0, y: 0, type: 'line' }] }],
            filled: true,
          },
        ],
      });
      expect(result).toMatchObject({
        artboardName: 'SCCTLM_Demo_Specimen',
        shapeCount: 1,
        contourCount: 1,
        pointCount: 4,
        document: docInfo,
        warnings: ['demo warning'],
      });
      expect(evalCodes.some((code) => code.includes('bridge-draw.jsx'))).toBe(true);
      expect(evalCodes.some((code) => /^SCCTLMFontDrawBridge\("[a-f0-9]{32}"\)$/.test(code))).toBe(true);
    } finally {
      cleanupDir(dir);
    }
  });
});

describe('CepClient.drawGlyph transport', () => {
  it('loads bridge-draw.jsx once and invokes SCCTLMFontDrawBridge with only the temp token', async () => {
    const dir = makeTempDir();
    const ipc = join(dir, 'scctlm-font-ipc');
    mkdirSync(ipc, { recursive: true });
    const evalCodes: string[] = [];
    let counter = 0;
    const doc = { id: 'test.ai|', name: 'test.ai' };
    const transport: BridgeTransport = {
      async evalScript(code) {
        evalCodes.push(code);
        if (code.includes('$.evalFile')) return 'ok';
        const match = /^SCCTLMFontDrawBridge\(("(?:[^"\\]|\\.)*")\)$/.exec(code);
        if (!match) throw new Error(`unexpected evalScript code: ${code}`);
        const arg = JSON.parse(match[1]) as string;
        const reqPath = /^[a-f0-9]{32}$/.test(arg) ? join(ipc, `${arg}.req.json`) : arg;
        const req = JSON.parse(readFileSync(reqPath, 'utf8')) as {
          action: string;
          payload: { glyph: { name: string } };
          expectDocument: unknown;
        };
        expect(req.action).toBe('drawGlyph');
        expect(req.payload.glyph.name).toBe('acircumflexacute');
        expect(req.expectDocument).toBeNull();
        const resPath = reqPath.replace(/\.req\.json$/, '.res.json');
        writeFileSync(
          resPath,
          JSON.stringify({
            ok: true,
            action: 'drawGlyph',
            document: doc,
            data: {
              glyphName: 'acircumflexacute',
              artboardName: 'SCCTLM_Editing',
              artboardIndex: 1,
              contourCount: 1,
              pointCount: 3,
            },
            warnings: [],
          }),
          'utf8',
        );
        return 'OK';
      },
      ipcDir: () => ipc,
      tempPath: (name) => join(ipc, name),
      readFile: (p) => Promise.resolve(readFileSync(p, 'utf8')),
      writeFile: (p, data) => {
        writeFileSync(p, data, 'utf8');
        return Promise.resolve();
      },
      removeFile: (p) => {
        if (existsSync(p)) writeFileSync(p, '', 'utf8');
        return Promise.resolve();
      },
      randomId: () => (++counter).toString(16).padStart(32, '0'),
      hostScripts: () => ({ json2: 'C:/ext/host/json2.jsx', bridge: 'C:/ext/host/bridge.jsx', bridgeDraw: 'C:/ext/host/bridge-draw.jsx' }),
    };
    const client = new CepClient({ transport });
    try {
      const result = await client.drawGlyph({
        glyph: { name: 'acircumflexacute', advanceWidth: 500, contours: [] },
        unitsPerEm: 1000,
        aiEmSize: 1000,
      });
      expect(result.contourCount).toBe(1);
      expect(result.document).toEqual(doc);
      expect(result.warnings).toEqual([]);
      const engineCode = evalCodes.find((code) => code.includes('$.evalFile'))!;
      expect(engineCode).toContain('bridge-draw.jsx');
      const drawCode = evalCodes.find((code) => code.startsWith('SCCTLMFontDrawBridge('))!;
      expect(drawCode).toMatch(/^SCCTLMFontDrawBridge\("[a-f0-9]{32}"\)$/);
      const drawRequest = evalCodes.findIndex((code) => code.startsWith('SCCTLMFontDrawBridge('));
      const engineIndex = evalCodes.findIndex((code) => code.includes('$.evalFile'));
      expect(engineIndex).toBeLessThan(drawRequest);
    } finally {
      cleanupDir(dir);
    }
  });
});
