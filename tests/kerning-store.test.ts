import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScopedFs } from '../src/bridge/node-fs';
import {
  KerningStore,
  KerningStoreError,
  METRIC_LOCK_KEY,
  parseGroupsPlist,
  parseKerningPlist,
  serializeGroupsPlist,
  serializeKerningPlist,
  validateKerningMap,
  type KerningState,
} from '../src/core/kerning-store';
import { parsePlist, XmlSecurityError } from '../src/core/plist';
import { UfoStore } from '../src/core/ufo-store';
import type { FontInfo, UfoGlyph } from '../src/core/types';
import { cleanupDir, makeTempDir, nodeRawFs, pathModule } from './helpers/node-fs';

function rectGlyph(name: string, advance: number, xMin: number, xMax: number, unicode?: number): UfoGlyph {
  return {
    name,
    advanceWidth: advance,
    ...(unicode !== undefined ? { unicodes: [unicode] } : {}),
    contours: [
      {
        points: [
          { x: xMin, y: 0, type: 'line' },
          { x: xMax, y: 0, type: 'line' },
          { x: xMax, y: 700, type: 'line' },
          { x: xMin, y: 700, type: 'line' },
        ],
      },
    ],
  };
}

function vietnameseGlyphs(): Record<string, UfoGlyph> {
  const a: UfoGlyph = {
    ...rectGlyph('a', 500, 50, 450, 0x61),
    anchors: [
      { name: 'top', x: 250, y: 500 },
      { name: 'bottom', x: 250, y: 0 },
    ],
  };
  const acutecomb: UfoGlyph = {
    name: 'acutecomb',
    advanceWidth: 0,
    contours: rectGlyph('acutecomb', 0, -20, 20).contours,
    anchors: [{ name: '_top', x: 0, y: 0 }],
  };
  const circumflexcomb: UfoGlyph = {
    name: 'circumflexcomb',
    advanceWidth: 0,
    contours: rectGlyph('circumflexcomb', 0, -25, 25).contours,
    anchors: [{ name: '_top', x: 0, y: 0 }],
  };
  const aacute: UfoGlyph = {
    name: 'aacute',
    advanceWidth: 500,
    unicodes: [0xe1],
    contours: [],
    components: [
      { base: 'a' },
      { base: 'acutecomb', xOffset: 250, yOffset: 520 },
    ],
    anchors: [{ name: 'top', x: 250, y: 560 }],
  };
  const acircumflex: UfoGlyph = {
    name: 'acircumflex',
    advanceWidth: 500,
    unicodes: [0xe2],
    contours: [],
    components: [
      { base: 'a' },
      { base: 'circumflexcomb', xOffset: 240, yOffset: 480 },
    ],
  };
  const acircumflexacute: UfoGlyph = {
    name: 'acircumflexacute',
    advanceWidth: 500,
    unicodes: [0x1ea5],
    contours: [],
    components: [
      { base: 'a' },
      { base: 'circumflexcomb', xOffset: 240, yOffset: 480 },
      { base: 'acutecomb', xOffset: 330, yOffset: 660 },
    ],
  };
  return { a, acutecomb, circumflexcomb, aacute, acircumflex, acircumflexacute };
}

const fontInfo: FontInfo = {
  familyName: 'SCCTLM Test',
  styleName: 'Regular',
  unitsPerEm: 1000,
  ascender: 800,
  descender: -200,
};

describe('KerningStore undo/redo and batch history', () => {
  it('undoes and redoes kerning edits and clears redo on new edits', () => {
    const store = new KerningStore({ glyphs: { A: rectGlyph('A', 600, 0, 600), V: rectGlyph('V', 620, 0, 620) } });
    expect(store.setPairKern('A', 'V', -40)).toBe(true);
    expect(store.lookup('A', 'V')).toMatchObject({ value: -40, source: 'exact' });
    expect(store.canUndo()).toBe(true);
    expect(store.canRedo()).toBe(false);

    expect(store.undo()).toBe(true);
    expect(store.lookup('A', 'V')).toMatchObject({ value: 0, source: 'none' });
    expect(store.canRedo()).toBe(true);

    expect(store.redo()).toBe(true);
    expect(store.lookup('A', 'V').value).toBe(-40);

    store.setPairKern('A', 'V', -25);
    store.undo();
    expect(store.lookup('A', 'V').value).toBe(-40);
    store.setPairKern('A', 'V', -10);
    expect(store.canRedo()).toBe(false);
    expect(store.lookup('A', 'V').value).toBe(-10);
  });

  it('coalesces drag batches into one undo step', () => {
    const store = new KerningStore({ glyphs: { A: rectGlyph('A', 600, 0, 600), V: rectGlyph('V', 620, 0, 620) } });
    store.beginBatch();
    expect(store.setPairKern('A', 'V', -10)).toBe(true);
    expect(store.setPairKern('A', 'V', -20)).toBe(true);
    expect(store.setPairKern('A', 'V', -30)).toBe(true);
    expect(store.endBatch()).toBe(true);
    expect(store.lookup('A', 'V').value).toBe(-30);

    expect(store.undo()).toBe(true);
    expect(store.lookup('A', 'V')).toMatchObject({ value: 0, source: 'none' });
    expect(store.undo()).toBe(false);
  });

  it('notifies subscribers and exposes immutable snapshots', () => {
    const store = new KerningStore({ glyphs: { A: rectGlyph('A', 600, 0, 600), V: rectGlyph('V', 620, 0, 620) } });
    const before = store.getState();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });
    store.setPairKern('A', 'V', -40);
    expect(notifications).toBe(1);
    expect(before.kerning).toEqual({});
    expect(store.getState().kerning).toEqual({ A: { V: -40 } });
    unsubscribe();
    store.setPairKern('A', 'V', -30);
    expect(notifications).toBe(1);
  });
});

describe('KerningStore groups and exact exceptions', () => {
  const baseGlyphs = (): Record<string, UfoGlyph> => ({
    V: rectGlyph('V', 620, 0, 620),
    a: rectGlyph('a', 500, 0, 500),
    á: rectGlyph('á', 500, 0, 500),
    ấ: rectGlyph('ấ', 500, 0, 500),
  });

  it('creates an exact exception V + ấ without breaking the V + public.kern2.a group', () => {
    const store = new KerningStore({ glyphs: baseGlyphs() });
    store.setGroup('public.kern1.V', ['V']);
    store.setGroup('public.kern2.a', ['a', 'á', 'ấ']);
    store.setPairKern('public.kern1.V', 'public.kern2.a', -60);

    expect(store.lookup('V', 'a')).toMatchObject({ value: -60, source: 'group-group' });
    expect(store.lookup('V', 'á')).toMatchObject({ value: -60, source: 'group-group' });
    expect(store.lookup('V', 'ấ')).toMatchObject({ value: -60, source: 'group-group' });

    store.setPairKern('V', 'ấ', -45);
    expect(store.lookup('V', 'ấ')).toMatchObject({ value: -45, source: 'exact' });
    expect(store.lookup('V', 'á')).toMatchObject({ value: -60, source: 'group-group' });
    expect(store.getState().kerning['public.kern1.V']['public.kern2.a']).toBe(-60);
    expect(store.getState().kerning.V).toEqual({ ấ: -45 });

    store.removePairKern('V', 'ấ');
    expect(store.lookup('V', 'ấ')).toMatchObject({ value: -60, source: 'group-group' });
  });

  it('adjusts a group-backed pair into an exact exception', () => {
    const store = new KerningStore({ glyphs: baseGlyphs() });
    store.setGroup('public.kern1.V', ['V']);
    store.setGroup('public.kern2.a', ['a', 'á']);
    store.setPairKern('public.kern1.V', 'public.kern2.a', -60);
    expect(store.adjustPairKern('V', 'á', 5)).toBe(-55);
    expect(store.lookup('V', 'á')).toMatchObject({ value: -55, source: 'exact' });
    expect(store.lookup('V', 'a')).toMatchObject({ value: -60, source: 'group-group' });
  });

  it('enforces public.kern1./public.kern2. prefixes on groups and pair keys', () => {
    const store = new KerningStore({ glyphs: baseGlyphs() });
    expect(() => store.setGroup('kern1_bad', ['a'])).toThrow(KerningStoreError);
    expect(() => store.setGroup('@kern1_a', ['a'])).toThrow(/public\.kern1\./);
    expect(() => store.setPairKern('public.kern2.a', 'a', -10)).toThrow(/public\.kern1\./);
    expect(() => store.setPairKern('V', 'public.kern1.a', -10)).toThrow(/public\.kern2\./);
    expect(() => store.assignGlyphToGroup(1, 'a', 'public.kern2.a')).toThrow(KerningStoreError);
    expect(() => store.setPairKern('public.kern1.missing', 'a', -10)).toThrow(/does not exist/);
  });

  it('keeps a glyph in one group per side and prunes kerning when groups disappear', () => {
    const store = new KerningStore({ glyphs: baseGlyphs() });
    expect(store.assignGlyphToGroup(1, 'V', 'public.kern1.V')).toBe(true);
    expect(store.groupForGlyph(1, 'V')).toBe('public.kern1.V');
    expect(store.assignGlyphToGroup(1, 'V', 'public.kern1.Left')).toBe(true);
    expect(store.groupForGlyph(1, 'V')).toBe('public.kern1.Left');
    expect(store.getState().groups['public.kern1.V']).toBeUndefined();

    store.setGroup('public.kern2.a', ['a']);
    store.setPairKern('public.kern1.Left', 'public.kern2.a', -70);
    store.deleteGroup('public.kern1.Left');
    expect(store.getState().groups['public.kern1.Left']).toBeUndefined();
    expect(store.getState().kerning).toEqual({});
    expect(store.assignGlyphToGroup(1, 'V', null)).toBe(false);
  });
});

describe('KerningStore base -> composed metric propagation', () => {
  it('shifts base contours/anchors and cascades LSB + advance to composed glyphs', () => {
    const glyphs = vietnameseGlyphs();
    const store = new KerningStore({ glyphs });
    const before = store.getState().glyphs;

    expect(store.setMetric('a', 'lsb', 80)).toBe(true);
    const after = store.getState().glyphs;

    const a = after.a;
    expect(a.advanceWidth).toBe(530);
    expect(a.contours[0].points[0].x).toBe(80);
    expect(a.anchors).toEqual([
      { name: 'top', x: 280, y: 500 },
      { name: 'bottom', x: 280, y: 0 },
    ]);

    for (const name of ['aacute', 'acircumflex', 'acircumflexacute']) {
      expect(after[name].advanceWidth, name).toBe(530);
      expect(after[name].components?.[0]).toMatchObject({ base: 'a' });
      expect(after[name].components?.[0].xOffset ?? 0, name).toBe(0);
    }
    expect(after.aacute.components?.[1].xOffset).toBe(280);
    expect(after.aacute.anchors?.[0].x).toBe(280);
    expect(after.acircumflex.components?.[1].xOffset).toBe(270);
    expect(after.acircumflexacute.components?.[1].xOffset).toBe(270);
    expect(after.acircumflexacute.components?.[2].xOffset).toBe(360);

    // Original snapshot is untouched.
    expect(before.a.advanceWidth).toBe(500);
    expect(before.aacute.components?.[1].xOffset).toBe(250);

    // Undo/redo rolls the whole cascade back and forward.
    expect(store.undo()).toBe(true);
    const undone = store.getState().glyphs;
    expect(undone.a.advanceWidth).toBe(500);
    expect(undone.a.contours[0].points[0].x).toBe(50);
    expect(undone.a.anchors?.[0].x).toBe(250);
    expect(undone.aacute.advanceWidth).toBe(500);
    expect(undone.aacute.components?.[1].xOffset).toBe(250);
    expect(undone.acircumflexacute.components?.[2].xOffset).toBe(330);

    expect(store.redo()).toBe(true);
    expect(store.getState().glyphs.a.advanceWidth).toBe(530);
    expect(store.getState().glyphs.acircumflexacute.components?.[2].xOffset).toBe(360);
  });

  it('propagates advance width edits without shifting outlines or diacritics', () => {
    const store = new KerningStore({ glyphs: vietnameseGlyphs() });
    expect(store.setMetric('a', 'width', 620)).toBe(true);
    const after = store.getState().glyphs;
    expect(after.a.advanceWidth).toBe(620);
    expect(after.a.contours[0].points[0].x).toBe(50);
    expect(after.a.anchors?.[0].x).toBe(250);
    expect(after.aacute.advanceWidth).toBe(620);
    expect(after.aacute.components?.[1].xOffset).toBe(250);
    expect(after.acircumflexacute.advanceWidth).toBe(620);
    expect(after.acircumflexacute.components?.[2].xOffset).toBe(330);
  });

  it('adjusts advance width from RSB edits while keeping the outline fixed', () => {
    const store = new KerningStore({ glyphs: vietnameseGlyphs() });
    // Base a: advance 500, xMax 450 => RSB 50. Set RSB 120 => advance 570.
    expect(store.setMetric('a', 'rsb', 120)).toBe(true);
    const after = store.getState().glyphs;
    expect(after.a.advanceWidth).toBe(570);
    expect(after.a.contours[0].points[0].x).toBe(50);
    expect(after.aacute.advanceWidth).toBe(570);
    expect(after.aacute.components?.[1].xOffset).toBe(250);
  });

  it('respects the per-glyph metric lock flag during propagation', () => {
    const store = new KerningStore({ glyphs: vietnameseGlyphs() });
    expect(store.setMetricLock('aacute', true)).toBe(true);
    expect(store.getState().glyphs.aacute.lib?.[METRIC_LOCK_KEY]).toBe(true);

    store.setMetric('a', 'lsb', 80);
    const after = store.getState().glyphs;
    expect(after.aacute.advanceWidth).toBe(500);
    expect(after.aacute.components?.[1].xOffset).toBe(250);
    expect(after.acircumflex.advanceWidth).toBe(530);
    expect(after.acircumflexacute.advanceWidth).toBe(530);

    expect(store.undo()).toBe(true); // undo metric edit
    expect(store.undo()).toBe(true); // undo lock
    expect(store.getState().glyphs.aacute.lib?.[METRIC_LOCK_KEY]).toBeUndefined();
  });

  it('does not loop on cyclic component graphs', () => {
    const A: UfoGlyph = {
      name: 'A',
      advanceWidth: 600,
      contours: rectGlyph('A', 600, 0, 600).contours,
      components: [{ base: 'B' }],
    };
    const B: UfoGlyph = {
      name: 'B',
      advanceWidth: 600,
      contours: [],
      components: [{ base: 'A' }],
    };
    const store = new KerningStore({ glyphs: { A, B } });
    expect(store.setMetric('A', 'lsb', 30)).toBe(true);
    const after = store.getState().glyphs;
    expect(after.A.advanceWidth).toBe(630);
    expect(after.B.advanceWidth).toBe(630);
    expect(after.A.contours[0].points[0].x).toBe(30);
  });
});

describe('kerning/groups plist validation and round-trip', () => {
  it('round-trips groups.plist preserving public.kern prefixes', () => {
    const groups = {
      'public.kern1.A': ['A', 'Á'],
      'public.kern2.a': ['a', 'á', 'ấ'],
    };
    const xml = serializeGroupsPlist(groups);
    expect(xml).toContain('<key>public.kern1.A</key>');
    expect(xml).toContain('<key>public.kern2.a</key>');
    expect(parseGroupsPlist(xml)).toEqual(groups);
  });

  it('round-trips kerning.plist including zero exceptions and sorted keys', () => {
    const groups = {
      'public.kern1.V': ['V'],
      'public.kern2.a': ['a', 'á', 'ấ'],
    };
    const kerning = {
      V: { 'public.kern2.a': -60, ấ: 0 },
      'public.kern1.V': { 'public.kern2.a': -50 },
    };
    const xml = serializeKerningPlist(kerning, groups);
    expect(xml).toContain('<key>public.kern1.V</key>');
    expect(xml).toContain('<integer>0</integer>');
    expect(parseKerningPlist(xml)).toEqual({
      V: { 'public.kern2.a': -60, ấ: 0 },
      'public.kern1.V': { 'public.kern2.a': -50 },
    });
  });

  it('rejects malformed prefixes and values on serialize/parse', () => {
    expect(() => serializeGroupsPlist({ 'kern1_bad': ['a'] })).toThrow(KerningStoreError);
    expect(() => serializeGroupsPlist({ 'public.kern2.a': ['a'], 'public.kern1.A': ['A'] })).not.toThrow();
    expect(() => serializeKerningPlist({ 'public.kern2.a': { a: -10 } })).toThrow(/public\.kern1\./);
    expect(() => serializeKerningPlist({ V: { 'public.kern1.a': -10 } })).toThrow(/public\.kern2\./);
    expect(() => serializeKerningPlist({ V: { a: Number.NaN } })).toThrow(/finite/);
    expect(() => validateKerningMap({ 'public.kern1.V': { a: -10 } }, { 'public.kern2.a': ['a'] })).toThrow(/not defined/);
    expect(() => parseGroupsPlist('<plist version="1.0"><dict><key>bad</key><array><string>a</string></array></dict></plist>')).toThrow(
      KerningStoreError,
    );
  });

  it('rejects DTD/entity declarations in kerning and groups plists', () => {
    const malicious =
      '<?xml version="1.0"?><!DOCTYPE plist [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><plist version="1.0"><dict/></plist>';
    expect(() => parseKerningPlist(malicious)).toThrow(XmlSecurityError);
    expect(() => parseGroupsPlist(malicious)).toThrow(XmlSecurityError);
  });
});

describe('KerningStore UFO v3 persistence', () => {
  let dir: string;
  let fs: ScopedFs;

  beforeEach(() => {
    dir = makeTempDir();
    fs = new ScopedFs(nodeRawFs, dir, pathModule);
  });

  afterEach(() => {
    cleanupDir(dir);
  });

  it('writes kerning.plist, groups.plist and lib.plist atomically and reloads state', async () => {
    const glyphs = vietnameseGlyphs();
    const ufo = await UfoStore.create(fs, fontInfo, Object.values(glyphs));
    await ufo.saveLib({ 'com.scctlm.font': { note: 'keep me' } });

    const store = new KerningStore({ glyphs });
    store.setGroup('public.kern1.V', ['V']);
    store.setGroup('public.kern2.a', ['a', 'á', 'ấ']);
    store.setPairKern('public.kern1.V', 'public.kern2.a', -60);
    store.setPairKern('V', 'ấ', -45);
    store.addProofingString('Tiếng Việt dấu sắc huyền hỏi ngã nặng');
    store.setMetric('a', 'lsb', 80);
    await store.saveToUfo(ufo);

    for (const file of ['kerning.plist', 'groups.plist', 'lib.plist']) {
      expect(existsSync(join(dir, file)), file).toBe(true);
    }
    const entries = await fs.listDir('');
    expect(entries.filter((entry) => entry.name.endsWith('.tmp'))).toEqual([]);

    const groupsRaw = parsePlist(readFileSync(join(dir, 'groups.plist'), 'utf8'), 'groups') as Record<string, unknown>;
    expect(groupsRaw['public.kern1.V']).toEqual(['V']);
    expect(groupsRaw['public.kern2.a']).toEqual(['a', 'á', 'ấ']);
    const kerningRaw = parsePlist(readFileSync(join(dir, 'kerning.plist'), 'utf8'), 'kerning') as Record<string, unknown>;
    expect(kerningRaw.V).toEqual({ ấ: -45 });
    expect(kerningRaw['public.kern1.V']).toEqual({ 'public.kern2.a': -60 });
    const libRaw = parsePlist(readFileSync(join(dir, 'lib.plist'), 'utf8'), 'lib') as Record<string, unknown>;
    expect(libRaw['com.scctlm.font']).toEqual({ note: 'keep me' });
    expect(libRaw['com.scctlm.proofingStrings']).toEqual(['Tiếng Việt dấu sắc huyền hỏi ngã nặng']);

    const reopened = await UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule));
    const loaded = new KerningStore();
    await loaded.loadFromUfo(reopened);
    const state: KerningState = loaded.getState();
    expect(state.groups).toEqual({
      'public.kern1.V': ['V'],
      'public.kern2.a': ['a', 'á', 'ấ'],
    });
    expect(state.kerning).toEqual({
      V: { ấ: -45 },
      'public.kern1.V': { 'public.kern2.a': -60 },
    });
    expect(state.proofingStrings).toEqual(['Tiếng Việt dấu sắc huyền hỏi ngã nặng']);
    expect(state.glyphs.a.advanceWidth).toBe(530);
    expect(state.glyphs.a.contours[0].points[0].x).toBe(80);
    expect(state.glyphs.aacute.advanceWidth).toBe(530);
    expect(state.glyphs.aacute.components?.[1].xOffset).toBe(280);
    expect(loaded.lookup('V', 'ấ')).toMatchObject({ value: -45, source: 'exact' });
    expect(loaded.lookup('V', 'á')).toMatchObject({ value: -60, source: 'group-group' });
  });

  it('refuses to save kerning that references an undefined group', async () => {
    const ufo = await UfoStore.create(fs, fontInfo, [rectGlyph('V', 620, 0, 620)]);
    const store = new KerningStore({
      glyphs: { V: rectGlyph('V', 620, 0, 620) },
      kerning: { 'public.kern1.missing': { a: -10 } },
    });
    await expect(store.saveToUfo(ufo)).rejects.toThrow(/not defined/);
    expect(existsSync(join(dir, 'kerning.plist'))).toBe(false);
  });

  it('loads missing optional plists as empty maps', async () => {
    const ufo = await UfoStore.create(fs, fontInfo, [rectGlyph('A', 600, 0, 600)]);
    expect(await ufo.loadKerning()).toEqual({});
    expect(await ufo.loadGroups()).toEqual({});
    expect(await ufo.loadLib()).toEqual({});
    const store = new KerningStore();
    await store.loadFromUfo(ufo);
    expect(store.getState().glyphs.A.advanceWidth).toBe(600);
    expect(store.getState().kerning).toEqual({});
    expect(store.getState().groups).toEqual({});
    expect(store.getState().proofingStrings).toEqual([]);
  });
});
