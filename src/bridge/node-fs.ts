// Isolated Node adapter for the CEP panel. All filesystem access funnels through
// ScopedFs, which rejects absolute paths, `..` segments, drive letters, backslashes
// and NTFS alternate data streams, then verifies the resolved path stays under root.
// Writes are atomic: temp file in the same directory, then rename.

export interface DirEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
}

export interface RawFs {
  readFile(absPath: string): Promise<string>;
  writeFile(absPath: string, data: string): Promise<void>;
  rename(fromAbs: string, toAbs: string): Promise<void>;
  mkdirp(absPath: string): Promise<void>;
  unlink(absPath: string): Promise<void>;
  readdir(absPath: string): Promise<DirEntry[]>;
  stat(absPath: string): Promise<{ isDirectory: boolean; isFile: boolean } | null>;
  /** Optional symlink-resolving canonical path (Node fs.promises.realpath). */
  realpath?(absPath: string): Promise<string>;
}

export interface PathModule {
  resolve(...parts: string[]): string;
  join(...parts: string[]): string;
  dirname(p: string): string;
  basename(p: string): string;
  readonly sep: string;
}

export interface FileSystem {
  readonly rootDir: string;
  resolve(relPath: string): string;
  readText(relPath: string): Promise<string>;
  writeTextAtomic(relPath: string, content: string): Promise<void>;
  exists(relPath: string): Promise<boolean>;
  isDirectory(relPath: string): Promise<boolean>;
  listDir(relPath: string): Promise<DirEntry[]>;
  mkdirp(relPath: string): Promise<void>;
  remove(relPath: string): Promise<void>;
  /**
   * Symlink-aware containment check. Optional for lightweight in-memory FileSystem
   * implementations; ScopedFs resolves every existing path segment via realpath.
   */
  assertRealPathContained?(relPath: string): Promise<void>;
}

export class PathContainmentError extends Error {
  constructor(relPath: string) {
    super(`Path escapes project root or is not a clean relative path: ${JSON.stringify(relPath)}`);
    this.name = 'PathContainmentError';
  }
}

/**
 * Normalizes a project-relative path to forward slashes. Rejects anything that
 * could escape the root on Windows or POSIX filesystems.
 */
export function normalizeRelativePath(relPath: string, allowEmpty = false): string {
  if (typeof relPath !== 'string') throw new PathContainmentError(String(relPath));
  if (relPath.includes('\0')) throw new PathContainmentError(relPath);
  if (/^[A-Za-z]:/.test(relPath)) throw new PathContainmentError(relPath);
  if (relPath.startsWith('/') || relPath.startsWith('\\')) throw new PathContainmentError(relPath);

  const segments: string[] = [];
  for (const part of relPath.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw new PathContainmentError(relPath);
    if (part.includes(':')) throw new PathContainmentError(relPath);
    segments.push(part);
  }
  if (segments.length === 0) {
    if (allowEmpty && (relPath === '' || relPath === '.')) return '';
    throw new PathContainmentError(relPath);
  }
  return segments.join('/');
}

function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null || !('code' in err)) return '';
  return typeof err.code === 'string' ? err.code : '';
}

let tempCounter = 0;

export class ScopedFs implements FileSystem {
  readonly rootDir: string;
  private readonly raw: RawFs;
  private readonly path: PathModule;

  constructor(raw: RawFs, rootDir: string, path: PathModule) {
    this.raw = raw;
    this.path = path;
    this.rootDir = path.resolve(rootDir);
  }

  private isInsideRoot(canonicalRoot: string, canonicalTarget: string): boolean {
    const caseInsensitive = this.path.sep === '\\';
    const root = caseInsensitive ? canonicalRoot.toLowerCase() : canonicalRoot;
    const target = caseInsensitive ? canonicalTarget.toLowerCase() : canonicalTarget;
    const rootWithSep = root.endsWith(this.path.sep) ? root : root + this.path.sep;
    return target === root || target.startsWith(rootWithSep);
  }

  /**
   * Rejects symlinks/junctions that resolve outside ``rootDir`` at any existing
   * path component. No-op when the backing RawFs cannot resolve symlinks.
   */
  async assertRealPathContained(relPath: string): Promise<void> {
    const norm = normalizeRelativePath(relPath);
    const realpath = this.raw.realpath;
    if (!realpath) return;
    let canonicalRoot = this.rootDir;
    try {
      canonicalRoot = await realpath(this.rootDir);
    } catch {
      // Root does not exist yet: lexical containment is all we can verify.
      return;
    }
    const segments = norm.split('/');
    let current = this.rootDir;
    for (const segment of segments) {
      current = this.path.join(current, segment);
      let real: string;
      try {
        real = await realpath(current);
      } catch {
        // Non-existent component: no symlink can exist here yet.
        return;
      }
      if (!this.isInsideRoot(canonicalRoot, real)) {
        throw new PathContainmentError(`Symlink escapes project root: ${JSON.stringify(relPath)}`);
      }
    }
  }

  resolve(relPath: string): string {
    const norm = normalizeRelativePath(relPath);
    const full = this.path.resolve(this.rootDir, ...norm.split('/'));
    const rootWithSep = this.rootDir.endsWith(this.path.sep) ? this.rootDir : this.rootDir + this.path.sep;
    if (full !== this.rootDir && !full.startsWith(rootWithSep)) {
      throw new PathContainmentError(relPath);
    }
    return full;
  }

  async readText(relPath: string): Promise<string> {
    return this.raw.readFile(this.resolve(relPath));
  }

  async exists(relPath: string): Promise<boolean> {
    return (await this.raw.stat(this.resolve(relPath))) !== null;
  }

  async isDirectory(relPath: string): Promise<boolean> {
    const st = await this.raw.stat(this.resolve(relPath));
    return st !== null && st.isDirectory;
  }

  async listDir(relPath: string): Promise<DirEntry[]> {
    const norm = normalizeRelativePath(relPath, true);
    const full = norm === '' ? this.rootDir : this.resolve(norm);
    return this.raw.readdir(full);
  }

  async mkdirp(relPath: string): Promise<void> {
    const norm = normalizeRelativePath(relPath, true);
    const full = norm === '' ? this.rootDir : this.resolve(norm);
    await this.raw.mkdirp(full);
  }

  async remove(relPath: string): Promise<void> {
    await this.raw.unlink(this.resolve(relPath));
  }

  async writeTextAtomic(relPath: string, content: string): Promise<void> {
    const target = this.resolve(relPath);
    const dir = this.path.dirname(target);
    await this.raw.mkdirp(dir);
    const base = this.path.basename(target);
    tempCounter += 1;
    const tmp = this.path.join(
      dir,
      `.${base}.${Date.now().toString(36)}.${tempCounter}.${Math.random().toString(36).slice(2, 8)}.tmp`,
    );
    try {
      await this.raw.writeFile(tmp, content);
      // Windows antivirus/indexers can hold a transient lock on rename.
      for (let attempt = 0; ; attempt++) {
        try {
          await this.raw.rename(tmp, target);
          break;
        } catch (err) {
          const code = errorCode(err);
          if (attempt >= 4 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw err;
          await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
        }
      }
    } catch (err) {
      await this.raw.unlink(tmp).catch(() => undefined);
      throw err;
    }
  }
}

export interface CepNodeModule {
  require(moduleName: string): unknown;
}

export function getCepNode(): CepNodeModule | null {
  const g = globalThis as typeof globalThis & { cep_node?: CepNodeModule };
  if (g.cep_node && typeof g.cep_node.require === 'function') return g.cep_node;
  return null;
}

/** Builds a RawFs backed by Node `fs` obtained through `window.cep_node.require`. */
export function createCepRawFs(): RawFs {
  const node = getCepNode();
  if (!node) throw new Error('CEP Node runtime (window.cep_node) is unavailable');
  const fs = node.require('fs') as {
    promises: {
      readFile(p: string, enc: string): Promise<string>;
      writeFile(p: string, data: string, enc: string): Promise<void>;
      rename(from: string, to: string): Promise<void>;
      mkdir(p: string, opts: { recursive: boolean }): Promise<unknown>;
      unlink(p: string): Promise<void>;
      readdir(p: string, opts: { withFileTypes: true }): Promise<Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>>;
      stat(p: string): Promise<{ isDirectory(): boolean; isFile(): boolean }>;
      realpath(p: string): Promise<string>;
    };
  };

  return {
    readFile: (p) => fs.promises.readFile(p, 'utf8'),
    writeFile: (p, data) => fs.promises.writeFile(p, data, 'utf8'),
    rename: (from, to) => fs.promises.rename(from, to),
    mkdirp: async (p) => {
      await fs.promises.mkdir(p, { recursive: true });
    },
    unlink: (p) => fs.promises.unlink(p),
    readdir: async (p) => {
      const entries = await fs.promises.readdir(p, { withFileTypes: true });
      return entries.map((e) => ({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory() }));
    },
    stat: async (p) => {
      try {
        const st = await fs.promises.stat(p);
        return { isDirectory: st.isDirectory(), isFile: st.isFile() };
      } catch (err) {
        if (errorCode(err) === 'ENOENT') return null;
        throw err;
      }
    },
    realpath: (p) => fs.promises.realpath(p),
  };
}

export function createCepPathModule(): PathModule {
  const node = getCepNode();
  if (!node) throw new Error('CEP Node runtime (window.cep_node) is unavailable');
  return node.require('path') as PathModule;
}

export function createCepFs(rootDir: string): ScopedFs {
  return new ScopedFs(createCepRawFs(), rootDir, createCepPathModule());
}
