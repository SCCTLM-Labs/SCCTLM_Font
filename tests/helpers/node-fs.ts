import { mkdtempSync, promises as fsp, rmSync } from 'node:fs';
import * as nodePath from 'node:path';
import * as os from 'node:os';
import type { DirEntry, PathModule, RawFs } from '../../src/bridge/node-fs';

export const pathModule: PathModule = {
  resolve: (...parts) => nodePath.resolve(...parts),
  join: (...parts) => nodePath.join(...parts),
  dirname: (p) => nodePath.dirname(p),
  basename: (p) => nodePath.basename(p),
  sep: nodePath.sep,
};

export const nodeRawFs: RawFs = {
  readFile: (p) => fsp.readFile(p, 'utf8'),
  writeFile: (p, data) => fsp.writeFile(p, data, 'utf8'),
  rename: (from, to) => fsp.rename(from, to),
  mkdirp: async (p) => {
    await fsp.mkdir(p, { recursive: true });
  },
  unlink: (p) => fsp.unlink(p),
  readdir: async (p): Promise<DirEntry[]> => {
    const entries = await fsp.readdir(p, { withFileTypes: true });
    return entries.map((e) => ({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory() }));
  },
  stat: async (p) => {
    try {
      const st = await fsp.stat(p);
      return { isDirectory: st.isDirectory(), isFile: st.isFile() };
    } catch {
      return null;
    }
  },
  realpath: (p) => fsp.realpath(p),
};

export function makeTempDir(prefix = 'scctlm-font-test-'): string {
  return mkdtempSync(nodePath.join(os.tmpdir(), prefix));
}

export function cleanupDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
