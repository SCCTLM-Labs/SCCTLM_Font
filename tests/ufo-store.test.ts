import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PathContainmentError, ScopedFs, normalizeRelativePath } from '../src/bridge/node-fs';
import { parsePlist, XmlSecurityError, type PlistValue } from '../src/core/plist';
import { UfoStore, UfoStoreError } from '../src/core/ufo-store';
import type { FontInfo, UfoGlyph } from '../src/core/types';
import { cleanupDir, makeTempDir, nodeRawFs, pathModule } from './helpers/node-fs';

const fontInfo: FontInfo = {
  familyName: 'SCCTLM Test',
  styleName: 'Regular',
  unitsPerEm: 1000,
  ascender: 800,
  descender: -200,
  xHeight: 500,
  capHeight: 700,
  versionMajor: 1,
  versionMinor: 0,
  lib: { 'com.scctlm.font': { aiEmSize: 1000 } },
};

function triangleGlyph(name: string, advance: number, unicode?: number): UfoGlyph {
  return {
    name,
    advanceWidth: advance,
    contours: [
      {
        points: [
          { x: 0, y: 0, type: 'line' },
          { x: advance, y: 0, type: 'line' },
          { x: advance / 2, y: 700, type: 'line' },
        ],
      },
    ],
    ...(unicode !== undefined ? { unicodes: [unicode] } : {}),
  };
}

describe('ufo-store (UFO v3 round-trip)', () => {
  let dir: string;
  let fs: ScopedFs;

  beforeEach(() => {
    dir = makeTempDir();
    fs = new ScopedFs(nodeRawFs, dir, pathModule);
  });

  afterEach(() => {
    cleanupDir(dir);
  });

  it('writes manifest plists, contents.plist and glif files with A_ and a filenames', async () => {
    const glyphA = { ...triangleGlyph('A', 600, 0x41), lib: { 'com.scctlm.font': { note: 'a & b < c' } }, anchors: [{ name: 'top', x: 300, y: 700 }] };
    const glyphLower = triangleGlyph('a', 500, 0x61);
    await UfoStore.create(fs, fontInfo, [glyphA, glyphLower]);

    for (const rel of [
      'metainfo.plist',
      'fontinfo.plist',
      'layercontents.plist',
      'glyphs/contents.plist',
      'glyphs/A_.glif',
      'glyphs/a.glif',
    ]) {
      expect(existsSync(join(dir, rel)), rel).toBe(true);
    }

    const metainfo = parsePlist(readFileSync(join(dir, 'metainfo.plist'), 'utf8'), 'metainfo');
    expect(metainfo).toMatchObject({ formatVersion: 3, creator: 'com.scctlm.font' });

    const layerContents = parsePlist(readFileSync(join(dir, 'layercontents.plist'), 'utf8'), 'layers');
    expect(layerContents).toEqual([['public.default', 'glyphs']]);

    const contents = parsePlist(readFileSync(join(dir, 'glyphs/contents.plist'), 'utf8'), 'contents');
    expect(contents).toEqual({ A: 'A_.glif', a: 'a.glif' });

    const glifXml = readFileSync(join(dir, 'glyphs/A_.glif'), 'utf8');
    expect(glifXml).toContain('<glyph name="A" format="2">');
    expect(glifXml).toContain('<advance width="600"/>');
    expect(glifXml).toContain('<unicode hex="0041"/>');
    expect(glifXml).toContain('<anchor name="top" x="300" y="700"/>');
    expect(glifXml).toContain('<string>a &amp; b &lt; c</string>');
  });

  it('round-trips glyphs, unicode, lib, anchors, cubic curves and components', async () => {
    const curved: UfoGlyph = {
      name: 'O',
      advanceWidth: 700,
      unicodes: [0x4f],
      contours: [
        {
          points: [
            { x: 0, y: 350, type: 'curve', smooth: true },
            { x: 0, y: 700 },
            { x: 350, y: 700 },
            { x: 700, y: 350, type: 'curve', smooth: true },
            { x: 700, y: 0 },
            { x: 350, y: 0 },
          ],
        },
      ],
      lib: { deep: { list: [1, 2, 'three'], flag: true } },
    };
    const composed: UfoGlyph = {
      name: 'Aacute',
      advanceWidth: 600,
      unicodes: [0xc1],
      contours: [],
      components: [{ base: 'A', xOffset: 10, yOffset: 20 }],
    };

    await UfoStore.create(fs, fontInfo, [curved, composed]);
    const reopened = await UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule));
    expect(reopened.listGlyphNames()).toEqual(['Aacute', 'O']);
    const loadedCurved = await reopened.loadGlyph('O');
    expect(loadedCurved).toEqual(curved);
    const loadedComposed = await reopened.loadGlyph('Aacute');
    expect(loadedComposed).toEqual(composed);
    const doc = await reopened.toDocument();
    expect(doc.info).toEqual(fontInfo);
    expect(doc.glyphs.map((g) => g.name)).toEqual(['Aacute', 'O']);
  });

  it('supports incremental saveGlyph with mutex-serialized concurrent writes', async () => {
    const store = await UfoStore.create(fs, fontInfo, [triangleGlyph('A', 600, 0x41)]);
    const first = await store.saveGlyph(triangleGlyph('A', 610, 0x41));
    expect(first).toBe('A_.glif');

    const created = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.saveGlyph(triangleGlyph(`g${i}`, 400 + i, 0x30 + i)),
      ),
    );
    expect(created).toHaveLength(8);

    const reopened = await UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule));
    expect(reopened.listGlyphNames()).toHaveLength(9);
    expect((await reopened.loadGlyph('A'))?.advanceWidth).toBe(610);
    expect((await reopened.loadGlyph('g7'))?.advanceWidth).toBe(407);
    const contents = parsePlist(readFileSync(join(dir, 'glyphs/contents.plist'), 'utf8'), 'contents') as Record<string, PlistValue>;
    expect(Object.keys(contents)).toHaveLength(9);
    expect(existsSync(join(dir, 'glyphs/g7.glif'))).toBe(true);

    expect(await store.deleteGlyph('g0')).toBe(true);
    expect(await UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule)).then((s) => s.hasGlyph('g0'))).toBe(false);
  });

  it('overwrites a workspace cleanly and removes stale glif files', async () => {
    await UfoStore.create(fs, fontInfo, [triangleGlyph('A', 600), triangleGlyph('a', 500)]);
    await UfoStore.create(fs, fontInfo, [triangleGlyph('A', 600)]);
    const contents = parsePlist(readFileSync(join(dir, 'glyphs/contents.plist'), 'utf8'), 'contents');
    expect(contents).toEqual({ A: 'A_.glif' });
    expect(existsSync(join(dir, 'glyphs/a.glif'))).toBe(false);
  });

  it('rejects path traversal in contents.plist and layercontents.plist', async () => {
    await UfoStore.create(fs, fontInfo, [triangleGlyph('A', 600)]);
    const contentsPath = join(dir, 'glyphs/contents.plist');
    const original = readFileSync(contentsPath, 'utf8');

    for (const bad of ['../escape.glif', '..\\escape.glif', 'sub/escape.glif', '/etc/passwd', 'C:\\evil.glif', 'a:b.glif']) {
      writeFileSync(
        contentsPath,
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>evil</key><string>${bad.replace(/&/g, '&amp;')}</string></dict></plist>`,
        'utf8',
      );
      await expect(UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule))).rejects.toThrow(UfoStoreError);
    }
    writeFileSync(contentsPath, original, 'utf8');

    const layerPath = join(dir, 'layercontents.plist');
    writeFileSync(
      layerPath,
      '<?xml version="1.0"?><plist version="1.0"><array><array><string>public.default</string><string>../outside</string></array></array></plist>',
      'utf8',
    );
    await expect(UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule))).rejects.toThrow(UfoStoreError);
  });

  it('rejects DTD, entity declarations and unknown entity references in XML', async () => {
    await UfoStore.create(fs, fontInfo, [triangleGlyph('A', 600, 0x41)]);
    const glifPath = join(dir, 'glyphs/A_.glif');
    const original = readFileSync(glifPath, 'utf8');

    writeFileSync(
      glifPath,
      '<?xml version="1.0"?><!DOCTYPE glyph [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><glyph name="A" format="2"><advance width="600"/></glyph>',
      'utf8',
    );
    await expect(UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule)).then((s) => s.loadGlyph('A'))).rejects.toThrow(
      /DTD|entity/i,
    );

    writeFileSync(
      glifPath,
      '<?xml version="1.0"?><glyph name="A" format="2"><advance width="600"/><lib><dict><key>k</key><string>&xxe;</string></dict></lib></glyph>',
      'utf8',
    );
    await expect(UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule)).then((s) => s.loadGlyph('A'))).rejects.toThrow(
      XmlSecurityError,
    );

    writeFileSync(glifPath, original, 'utf8');
    writeFileSync(
      join(dir, 'metainfo.plist'),
      '<?xml version="1.0"?><!DOCTYPE plist [<!ENTITY boom "x">]><plist version="1.0"><dict><key>formatVersion</key><integer>3</integer></dict></plist>',
      'utf8',
    );
    await expect(UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule))).rejects.toThrow(XmlSecurityError);
  });

  it('rejects wrong UFO format version and mismatched glyph names', async () => {
    await UfoStore.create(fs, fontInfo, [triangleGlyph('A', 600)]);
    const metaPath = join(dir, 'metainfo.plist');
    const originalMeta = readFileSync(metaPath, 'utf8');
    writeFileSync(metaPath, originalMeta.replace('<integer>3</integer>', '<integer>2</integer>'), 'utf8');
    await expect(UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule))).rejects.toThrow(/formatVersion must be 3/);
    writeFileSync(metaPath, originalMeta, 'utf8');

    const glifPath = join(dir, 'glyphs/A_.glif');
    writeFileSync(glifPath, readFileSync(glifPath, 'utf8').replace('name="A"', 'name="B"'), 'utf8');
    const store = await UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule));
    await expect(store.loadGlyph('A')).rejects.toThrow(/does not match contents.plist/);
  });
});

describe('node-fs path containment and atomic writes', () => {
  it('rejects traversal, absolute, drive-letter and ADS paths', () => {
    for (const bad of ['../x', 'a/../../x', '..\\x', '/etc/passwd', 'C:/Windows/x', 'C:x', '\\\\server\\share', 'a\0b', 'file.txt:stream']) {
      expect(() => normalizeRelativePath(bad), bad).toThrow(PathContainmentError);
    }
    expect(normalizeRelativePath('glyphs/A_.glif')).toBe('glyphs/A_.glif');
    expect(normalizeRelativePath('glyphs\\A_.glif')).toBe('glyphs/A_.glif');
  });

  it('blocks writes outside the workspace root', async () => {
    const dir = makeTempDir();
    try {
      const fs = new ScopedFs(nodeRawFs, dir, pathModule);
      await expect(fs.writeTextAtomic('../escape.txt', 'nope')).rejects.toThrow(PathContainmentError);
      await expect(fs.readText('../../secret')).rejects.toThrow(PathContainmentError);
      expect(() => fs.resolve('/abs/path')).toThrow(PathContainmentError);
      expect(existsSync(join(dir, '..', 'escape.txt'))).toBe(false);

      await fs.writeTextAtomic('glyphs/test.glif', 'hello');
      expect(await fs.readText('glyphs/test.glif')).toBe('hello');
      await fs.writeTextAtomic('glyphs/test.glif', 'updated');
      expect(await fs.readText('glyphs/test.glif')).toBe('updated');
      const entries = await fs.listDir('glyphs');
      // Atomic temp file must be renamed away, leaving no leftovers.
      expect(entries.map((e) => e.name)).toEqual(['test.glif']);
    } finally {
      cleanupDir(dir);
    }
  });
});
