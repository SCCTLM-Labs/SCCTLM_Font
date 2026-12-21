import { describe, expect, it } from 'vitest';
import { createGlyphWatch } from '../src/bridge/glyph-watch';

describe('glyph watch', () => {
  it('reports a save once the file settles, and not again after it is accepted', () => {
    const disk = new Map<string, number>([['a.ai', 1]]);
    const seen = new Map<string, number>();
    const watch = createGlyphWatch({
      mtime: (path) => disk.get(path) ?? null,
      load: (path) => seen.get(path) ?? null,
      store: (path, time) => void seen.set(path, time),
    });
    expect(watch.poll(['a.ai', 'missing.ai'])).toEqual([]);
    disk.set('a.ai', 2);
    expect(watch.poll(['a.ai'])).toEqual([]);
    expect(watch.poll(['a.ai'])).toEqual(['a.ai']);
    watch.accept('a.ai');
    expect(watch.poll(['a.ai'])).toEqual([]);
  });
});
