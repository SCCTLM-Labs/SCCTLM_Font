import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { extractGuideMetrics } from '../src/core/coord-transform';
import {
  buildDirectGlyphFromUnit,
  buildDirectGlyphsFromUnits,
  computeUnitBounds,
  mapSelectionToSequence,
  sequenceCharacters,
  sortSelectionUnits,
} from '../src/core/batch-assign';
import type { AiContour, AiGlyphUnit, Vec2 } from '../src/core/types';
import { cleanupDir, makeTempDir } from './helpers/node-fs';

function rectContour(x: number, y: number, width: number, height: number): AiContour {
  const pts: Vec2[] = [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ];
  return {
    closed: true,
    points: pts.map((anchor) => ({
      a: anchor,
      l: anchor,
      r: anchor,
    })),
  };
}

interface UnitOptions {
  kind?: 'path' | 'compound' | 'group';
  width?: number;
  height?: number;
  contours?: number;
}

function makeUnit(name: string, x: number, y: number, options: UnitOptions = {}): AiGlyphUnit {
  const width = options.width ?? 100;
  const height = options.height ?? 100;
  const contours: AiContour[] = [];
  const count = options.contours ?? 1;
  for (let i = 0; i < count; i++) {
    contours.push(rectContour(x + i * 10, y, width, height));
  }
  return {
    kind: options.kind ?? 'path',
    name,
    contours,
  };
}

const metrics = extractGuideMetrics([], { unitsPerEm: 1000, aiEmSize: 1000 });

describe('batch-assign selection ordering', () => {
  it('sorts GroupItem units left-to-right, row-by-row with top rows first', () => {
    const units: AiGlyphUnit[] = [
      makeUnit('E', 150, 0, { kind: 'group', contours: 2 }),
      makeUnit('B', 150, 300, { kind: 'group', contours: 2 }),
      makeUnit('F', 300, 0, { kind: 'group', contours: 2 }),
      makeUnit('A', 0, 300, { kind: 'group', contours: 2 }),
      makeUnit('D', 0, 0, { kind: 'group', contours: 2 }),
      makeUnit('C', 300, 300, { kind: 'group', contours: 2 }),
    ];
    const sorted = sortSelectionUnits(units);
    expect(sorted.map((unit) => unit.name)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    // Group units stay intact: both disjoint contours remain in one glyph unit.
    expect(sorted.every((unit) => unit.kind === 'group' && unit.contours.length === 2)).toBe(true);
  });

  it('keeps CompoundPathItem units intact and tolerates small per-row baseline jitter', () => {
    const units: AiGlyphUnit[] = [
      makeUnit('right', 200, 298, { kind: 'compound', contours: 2 }),
      makeUnit('lower', 100, 0, { kind: 'group', contours: 2 }),
      makeUnit('left', 0, 302, { kind: 'compound', contours: 2 }),
      makeUnit('lower-left', 0, 1, { kind: 'group', contours: 2 }),
    ];
    const sorted = sortSelectionUnits(units);
    expect(sorted.map((unit) => unit.name)).toEqual(['left', 'right', 'lower-left', 'lower']);
  });

  it('malformed units without finite anchors keep their relative order at the end', () => {
    const units: AiGlyphUnit[] = [
      { kind: 'path', name: 'empty', contours: [] },
      makeUnit('B', 100, 0),
      makeUnit('A', 0, 0),
    ];
    const sorted = sortSelectionUnits(units);
    expect(sorted.map((unit) => unit.name)).toEqual(['A', 'B', 'empty']);
  });

  it('computes unit bounds in document coordinates', () => {
    const bounds = computeUnitBounds(makeUnit('A', 10, 20, { width: 100, height: 200 }));
    expect(bounds).toEqual({
      minX: 10,
      minY: 20,
      maxX: 110,
      maxY: 220,
      width: 100,
      height: 200,
      centerX: 60,
      centerY: 120,
    });
  });
});

describe('batch-assign sequence mapping', () => {
  it('splits sequences by Unicode scalar and ignores line breaks/tabs', () => {
    expect(sequenceCharacters('AẤ\nB\tC')).toEqual(['A', 'Ấ', 'B', 'C']);
    expect(sequenceCharacters('ĐẾ')).toEqual(['Đ', 'Ế']);
  });

  it('maps row-major units to ASCII and Vietnamese sequences', () => {
    const units = [
      makeUnit('u5', 300, 0),
      makeUnit('u3', 300, 200),
      makeUnit('u1', 0, 200),
      makeUnit('u4', 150, 0),
      makeUnit('u2', 150, 200),
      makeUnit('u6', 450, 0),
    ];
    const ascii = mapSelectionToSequence(units, 'ABCDEF');
    expect(ascii.assignments.map((a) => [a.glyphName, a.codepoint])).toEqual([
      ['A', 0x41],
      ['B', 0x42],
      ['C', 0x43],
      ['D', 0x44],
      ['E', 0x45],
      ['F', 0x46],
    ]);
    expect(ascii.warnings).toEqual([]);

    const vietnamese = mapSelectionToSequence(units.slice(0, 5), 'ẤằệỔữ');
    expect(vietnamese.assignments.map((a) => a.glyphName)).toEqual([
      'Acircumflexacute',
      'abrevegrave',
      'ecircumflexdotbelow',
      'Ocircumflexhookabove',
      'uhorntilde',
    ]);
    expect(vietnamese.assignments.map((a) => a.codepoint)).toEqual([0x1ea4, 0x1eb1, 0x1ec7, 0x1ed4, 0x1eef]);
  });

  it('warns on count mismatches and reports unmatched items', () => {
    const units = [makeUnit('a', 0, 0), makeUnit('b', 100, 0), makeUnit('c', 200, 0)];
    const tooManyChars = mapSelectionToSequence(units, 'ABCDE');
    expect(tooManyChars.assignments.map((a) => a.glyphName)).toEqual(['A', 'B', 'C']);
    expect(tooManyChars.unmatchedChars).toEqual(['D', 'E']);
    expect(tooManyChars.warnings.some((w) => w.includes('2 character(s)'))).toBe(true);

    const tooFewChars = mapSelectionToSequence(units, 'AB');
    expect(tooFewChars.assignments.map((a) => a.glyphName)).toEqual(['A', 'B']);
    expect(tooFewChars.unmatchedUnits).toHaveLength(1);
    expect(tooFewChars.warnings.some((w) => w.includes('1 selected item(s)'))).toBe(true);
  });
});

describe('batch-assign direct glyph building', () => {
  it('builds one glyph per GroupItem unit without splitting disjoint contours', () => {
    const units: AiGlyphUnit[] = [
      makeUnit('g3', 300, 0, { kind: 'group', contours: 2 }),
      makeUnit('g1', 0, 0, { kind: 'group', contours: 2 }),
      makeUnit('g2', 150, 0, { kind: 'compound', contours: 2 }),
    ];
    const result = buildDirectGlyphsFromUnits(units, 'ABC', metrics);
    expect(result.warnings).toEqual([]);
    expect(result.glyphs.map((g) => g.name)).toEqual(['A', 'B', 'C']);
    expect(result.glyphs.map((g) => g.unicodes)).toEqual([[0x41], [0x42], [0x43]]);
    expect(result.glyphs.map((glyph) => glyph.advanceWidth)).toEqual([160, 310, 460]);
    for (const glyph of result.glyphs) {
      expect(glyph.contours).toHaveLength(2);
      expect(glyph.anchors?.map((a) => a.name)).toEqual(['top', 'bottom']);
    }
  });

  it('marks combining marks zero-width with Unicode Mn codepoints and default mark anchors', () => {
    const units = [makeUnit('m1', 0, 0, { width: 40, height: 80 }), makeUnit('m2', 100, 0, { width: 40, height: 80 })];
    const result = buildDirectGlyphsFromUnits(units, '\u0301\u0323', metrics);
    expect(result.glyphs.map((g) => g.name)).toEqual(['acutecomb', 'dotbelowcomb']);
    expect(result.glyphs.map((g) => g.unicodes)).toEqual([[0x0301], [0x0323]]);
    expect(result.glyphs.every((g) => g.advanceWidth === 0)).toBe(true);
    expect(result.glyphs[0].anchors?.map((a) => a.name)).toEqual(['_top']);
    expect(result.glyphs[1].anchors?.map((a) => a.name)).toEqual(['_bottom']);
    expect(result.glyphs[0].anchors?.[0]).toMatchObject({ x: 20, y: 0 });
    expect(result.glyphs[1].anchors?.[0]).toMatchObject({ x: 120, y: 80 });
  });

  it('assigns custom characters via uniXXXX fallback names and deduplicates repeated glyph names', () => {
    const units = [makeUnit('g1', 0, 0), makeUnit('g2', 100, 0), makeUnit('g3', 200, 0)];
    const built = buildDirectGlyphFromUnit(units[0], '☃', metrics);
    expect(built.glyph.name).toBe('uni2603');
    expect(built.glyph.unicodes).toEqual([0x2603]);

    const batch = buildDirectGlyphsFromUnits(units, 'AAA', metrics);
    expect(batch.glyphs.map((g) => g.name)).toEqual(['A']);
    expect(batch.warnings.some((w) => w.includes('Duplicate glyph name'))).toBe(true);

    const disableAnchors = buildDirectGlyphsFromUnits([makeUnit('g1', 0, 0)], 'A', metrics, { autoAnchors: false });
    expect(disableAnchors.glyphs[0].anchors).toBeUndefined();
  });
});

interface VmFile {
  name: string;
  fsName: string;
  parent: { fsName: string };
  exists: boolean;
  encoding: string;
  error: string;
  open(mode: string): boolean;
  read(): string;
  write(text: string): void;
  close(): void;
  remove(): void;
}

interface VmSandbox {
  $: { global: VmSandbox };
  JSON: { parse(text: string): unknown; stringify(value: unknown): string } | undefined;
  File(path: string): VmFile;
  Folder: { (path: string): { exists: boolean; fsName: string }; temp: { fsName: string } };
  app: {
    documents: unknown[];
    activeDocument: Record<string, unknown>;
    coordinateSystem: string;
    version: string;
  };
  CoordinateSystem: { DOCUMENTCOORDINATESYSTEM: string };
  PointType: { SMOOTHPOINT: string; CORNERPOINT: string };
  SCCTLMFontBridge?: (reqPath: string) => string;
}

function createBridgeSandbox(selection: unknown[], docName = 'test.ai'): { sandbox: VmSandbox; tempDir: string; ipcDir: string } {
  const tempDir = makeTempDir();
  const ipcDir = join(tempDir, 'scctlm-font-ipc');
  mkdirSync(ipcDir, { recursive: true });
  const doc = {
    name: docName,
    saved: false,
    fullName: null,
    selection,
    layers: [],
    artboards: [{ artboardRect: [0, 1000, 1000, 0] }],
  };
  const sandbox = {} as VmSandbox;
  sandbox.$ = { global: sandbox };
  sandbox.JSON = undefined;
  sandbox.CoordinateSystem = { DOCUMENTCOORDINATESYSTEM: 'DOC' };
  sandbox.PointType = { SMOOTHPOINT: 'SMOOTH', CORNERPOINT: 'CORNER' };
  sandbox.app = {
    documents: [doc],
    activeDocument: doc,
    coordinateSystem: 'PREVIOUS',
    version: '29.0',
  };
  const Folder = ((path: string) => ({ exists: existsSync(path), fsName: path })) as VmSandbox['Folder'];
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
        if (existsSync(filePath)) {
          writeFileSync(filePath, '', 'utf8');
        }
      },
    };
    return file;
  };
  return { sandbox, tempDir, ipcDir };
}

function pathItem(name: string, x: number, y: number): Record<string, unknown> {
  const pts = [
    [x, y],
    [x + 100, y],
    [x + 100, y + 100],
    [x, y + 100],
  ].map((anchor) => ({
    anchor,
    leftDirection: anchor,
    rightDirection: anchor,
    pointType: 'CORNER',
  }));
  return {
    typename: 'PathItem',
    name,
    hidden: false,
    locked: false,
    guides: false,
    clipping: false,
    stroked: false,
    strokeWidth: 0,
    closed: true,
    pathPoints: pts,
  };
}

describe('host/bridge.jsx multi-item extraction through temp JSON', () => {
  it('returns 134 selection units through the temp response file and restores coordinateSystem', () => {
    const groupChildren = [pathItem('child1', 0, 0), pathItem('child2', 20, 0)];
    const selection: unknown[] = [
      {
        typename: 'GroupItem',
        name: 'disjoint-group',
        hidden: false,
        locked: false,
        pageItems: groupChildren,
      },
      ...Array.from({ length: 133 }, (_, i) => pathItem(`g${i}`, i * 10, 0)),
    ];
    const { sandbox, tempDir, ipcDir } = createBridgeSandbox(selection);
    const json2 = readFileSync(join(process.cwd(), 'host', 'json2.jsx'), 'utf8');
    const bridge = readFileSync(join(process.cwd(), 'host', 'bridge.jsx'), 'utf8');
    vm.createContext(sandbox);
    vm.runInContext(json2, sandbox);
    vm.runInContext(bridge, sandbox);

    const token = 'a'.repeat(32);
    const reqPath = join(ipcDir, `${token}.req.json`);
    writeFileSync(
      reqPath,
      JSON.stringify({
        protocol: 1,
        id: token,
        action: 'importSelection',
        payload: {},
        expectDocument: { id: 'test.ai|', name: 'test.ai' },
      }),
      'utf8',
    );
    const result = sandbox.SCCTLMFontBridge!(reqPath);
    expect(result).toBe('OK');
    const response = JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
      ok: boolean;
      data: { units: Array<{ kind: string; contours: unknown[] }>; selectionCount: number; truncated: boolean };
      warnings: string[];
    };
    expect(response.ok).toBe(true);
    expect(response.data.selectionCount).toBe(134);
    expect(response.data.units).toHaveLength(134);
    expect(response.data.units[0].kind).toBe('group');
    expect(response.data.units[0].contours).toHaveLength(2);
    expect(response.data.units[1].kind).toBe('path');
    expect(response.data.truncated).toBe(false);
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    cleanupDir(tempDir);
  });

  it('honors payload.maxUnits and marks truncated responses', () => {
    const selection = Array.from({ length: 10 }, (_, i) => pathItem(`g${i}`, i * 10, 0));
    const { sandbox, tempDir, ipcDir } = createBridgeSandbox(selection);
    const json2 = readFileSync(join(process.cwd(), 'host', 'json2.jsx'), 'utf8');
    const bridge = readFileSync(join(process.cwd(), 'host', 'bridge.jsx'), 'utf8');
    vm.createContext(sandbox);
    vm.runInContext(json2, sandbox);
    vm.runInContext(bridge, sandbox);

    const token = 'b'.repeat(32);
    const reqPath = join(ipcDir, `${token}.req.json`);
    writeFileSync(
      reqPath,
      JSON.stringify({
        protocol: 1,
        id: token,
        action: 'importSelection',
        payload: { maxUnits: 3 },
        expectDocument: { id: 'test.ai|', name: 'test.ai' },
      }),
      'utf8',
    );
    expect(sandbox.SCCTLMFontBridge!(reqPath)).toBe('OK');
    const response = JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
      ok: boolean;
      data: { units: unknown[]; truncated: boolean };
      warnings: string[];
    };
    expect(response.ok).toBe(true);
    expect(response.data.units).toHaveLength(3);
    expect(response.data.truncated).toBe(true);
    expect(response.warnings.some((w) => w.includes('exceeds 3 glyph units'))).toBe(true);
    expect(sandbox.app.coordinateSystem).toBe('PREVIOUS');
    cleanupDir(tempDir);
  });

  it('rejects a document change before extracting any units', () => {
    const selection = Array.from({ length: 5 }, (_, i) => pathItem(`g${i}`, i * 10, 0));
    const { sandbox, tempDir, ipcDir } = createBridgeSandbox(selection, 'current.ai');
    const json2 = readFileSync(join(process.cwd(), 'host', 'json2.jsx'), 'utf8');
    const bridge = readFileSync(join(process.cwd(), 'host', 'bridge.jsx'), 'utf8');
    vm.createContext(sandbox);
    vm.runInContext(json2, sandbox);
    vm.runInContext(bridge, sandbox);

    const token = 'c'.repeat(32);
    const reqPath = join(ipcDir, `${token}.req.json`);
    writeFileSync(
      reqPath,
      JSON.stringify({
        protocol: 1,
        id: token,
        action: 'importSelection',
        payload: {},
        expectDocument: { id: 'other.ai|', name: 'other.ai' },
      }),
      'utf8',
    );
    expect(sandbox.SCCTLMFontBridge!(reqPath)).toBe('OK');
    const response = JSON.parse(readFileSync(join(ipcDir, `${token}.res.json`), 'utf8')) as {
      ok: boolean;
      error: { code: string };
    };
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('DOCUMENT_CHANGED');
    cleanupDir(tempDir);
  });
});
