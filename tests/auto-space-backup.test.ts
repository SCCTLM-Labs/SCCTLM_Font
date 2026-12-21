import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BACKUPS_KEPT, backupProject } from '../src/bridge/backup';
import { autoSpace } from '../src/core/auto-space';
import { findPresetByChar } from '../src/data/unicode-presets';
import type { FontContour, UfoGlyph } from '../src/core/types';

const box = (x: number, y: number, w: number, h: number): FontContour => ({
  points: [
    { x, y, type: 'line' },
    { x: x + w, y, type: 'line' },
    { x: x + w, y: y + h, type: 'line' },
    { x, y: y + h, type: 'line' },
  ],
});

describe('auto spacing', () => {
  it('spaces accented letters like their base, linked or not', () => {
    const glyphs: Record<string, UfoGlyph> = {
      a: { name: 'a', advanceWidth: 700, contours: [box(100, 0, 400, 400)] },
      // Linked: accent + component. Direct: accent overhangs the letter and is ignored for the gaps.
      aacute: { name: 'aacute', advanceWidth: 700, contours: [box(250, 500, 50, 80)], components: [{ base: 'a' }] },
      agrave: { name: 'agrave', advanceWidth: 700, contours: [box(0, 500, 50, 80), box(100, 0, 400, 400)] },
    };
    const out = Object.fromEntries(autoSpace(glyphs, 100).map((g) => [g.name, g]));
    // "a": other on the left (60), straight on the right (100).
    expect(out.a.advanceWidth).toBe(560);
    expect(out.a.contours[0].points[0].x).toBe(60);
    expect(out.aacute.advanceWidth).toBe(560);
    expect(out.aacute.contours[0].points[0].x).toBe(210);
    expect(out.aacute.components?.[0].xOffset).toBe(0);
    expect(out.agrave.advanceWidth).toBe(560);
    expect(out.agrave.contours[1].points[0].x).toBe(60);
  });

  it('knows the symbol presets', () => {
    for (const char of ['“', '—', '€', '₫', '©']) expect(findPresetByChar(char)?.category).toBe('symbols');
  });
});

describe('project backup', () => {
  it('copies the sources and keeps only the newest copies', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scctlm-bk-'));
    fs.mkdirSync(path.join(root, 'masters', 'Bold.ufo', 'glyphs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'masters', 'Bold.ufo', 'glyphs', 'a.glif'), 'a');
    fs.writeFileSync(path.join(root, 'masters', 'out.otf'), 'x');
    expect(backupProject(root, { fs, path })).toBeNull();
    fs.writeFileSync(path.join(root, 'font.designspace'), 'ds');
    let last = '';
    for (let i = 0; i < BACKUPS_KEPT + 3; i++) {
      last = backupProject(root, { fs, path }, new Date(2026, 0, 1, 0, 0, i))!;
    }
    expect(fs.readdirSync(path.join(root, 'backups'))).toHaveLength(BACKUPS_KEPT);
    expect(fs.readFileSync(path.join(last, 'masters', 'Bold.ufo', 'glyphs', 'a.glif'), 'utf-8')).toBe('a');
    expect(fs.existsSync(path.join(last, 'masters', 'out.otf'))).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
