// Notices when the user saves a glyph set .ai file, so the panel can read it by itself.
// The last seen save time of each file is remembered across panel restarts.

import { getCepNode } from './node-fs';

export interface WatchSources {
  /** Save time of a file, or null when it does not exist. */
  mtime(path: string): number | null;
  load(path: string): number | null;
  store(path: string, time: number): void;
}

export function createGlyphWatch(sources: WatchSources) {
  const pending = new Map<string, number>();
  const accept = (path: string): void => {
    pending.delete(path);
    const time = sources.mtime(path);
    if (time !== null) sources.store(path, time);
  };
  return {
    /** Marks the file as up to date: after the panel's own saves, and once a change is read. */
    accept,
    /** Files saved since last accepted. A file is reported only once its time stops moving. */
    poll(paths: readonly string[]): string[] {
      const changed: string[] = [];
      for (const path of paths) {
        const time = sources.mtime(path);
        if (time === null) continue;
        const seen = sources.load(path);
        if (seen === null) sources.store(path, time);
        else if (time === seen) pending.delete(path);
        else if (pending.get(path) === time) changed.push(path);
        else pending.set(path, time);
      }
      return changed;
    },
  };
}

const KEY = 'scctlm.seen.';
const slashes = (path: string) => path.replace(/\\/g, '/').toLowerCase();

export const glyphWatch = createGlyphWatch({
  mtime(path) {
    const fs = getCepNode()?.require('fs') as { statSync(path: string): { mtimeMs: number } } | undefined;
    try {
      return fs ? Math.round(fs.statSync(path).mtimeMs) : null;
    } catch {
      return null;
    }
  },
  load: (path) => Number(globalThis.localStorage?.getItem(KEY + slashes(path))) || null,
  store: (path, time) => globalThis.localStorage?.setItem(KEY + slashes(path), String(time)),
});
