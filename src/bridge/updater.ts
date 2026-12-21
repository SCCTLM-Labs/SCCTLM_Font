// Updates the installed panel from the latest GitHub release of the configured repository:
// download SCCTLM_Font.zip (a zipped dist/), unpack it, replace the extension files.

import { getCepNode } from './node-fs';

export const ASSET_NAME = 'SCCTLM_Font.zip';

export interface Release {
  version: string;
  url: string;
}

/** True when ``latest`` is a higher dotted version than ``current`` ("v" prefix ignored). */
export function isNewer(latest: string, current: string): boolean {
  const parts = (v: string) => v.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const a = parts(latest);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/** Reads GitHub's "latest release" answer. */
export function parseRelease(json: unknown): Release {
  const data = json as { tag_name?: string; assets?: { name?: string; browser_download_url?: string }[] };
  const url = data.assets?.find((asset) => asset.name === ASSET_NAME)?.browser_download_url;
  if (!data.tag_name || !url) throw new Error(`Bản phát hành mới nhất chưa có file ${ASSET_NAME}.`);
  return { version: data.tag_name.replace(/^v/i, ''), url };
}

interface Stream {
  statusCode?: number;
  headers: { location?: string };
  resume(): void;
  on(event: string, listener: (chunk?: unknown) => void): void;
}
interface Https {
  get(url: string, options: object, cb: (res: Stream) => void): { on(e: string, cb: (err: Error) => void): void };
}
interface Fs {
  mkdtempSync(prefix: string): string;
  mkdirSync(path: string, options: { recursive: boolean }): void;
  readdirSync(path: string, options: { withFileTypes: true }): {
    name: string;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }[];
  readlinkSync(path: string): string;
  symlinkSync(target: string, path: string): void;
  copyFileSync(from: string, to: string): void;
  writeFileSync(path: string, data: unknown): void;
  existsSync(path: string): boolean;
  rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
}
type Path = { join(...parts: string[]): string };

function nodeModules() {
  const node = getCepNode();
  if (!node) throw new Error('Chỉ cập nhật được khi chạy trong Illustrator.');
  return {
    node,
    process: node.require('process') as { platform: string; env: Record<string, string | undefined> },
    fs: node.require('fs') as Fs,
    path: node.require('path') as Path,
    os: node.require('os') as { tmpdir(): string },
    https: node.require('https') as Https,
    child: node.require('child_process') as {
      execFile(file: string, args: string[], options: object, cb: (err: Error | null) => void): void;
    },
  };
}

function download(url: string, redirects = 5): Promise<unknown[]> {
  const { https } = nodeModules();
  return new Promise((resolve, reject) => {
    if (!url.startsWith('https://')) return reject(new Error('Địa chỉ tải không an toàn.'));
    https
      .get(url, { headers: { 'User-Agent': 'scctlm-font-updater' } }, (res) => {
        const { statusCode = 0, headers } = res;
        if (statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
          res.resume();
          download(headers.location, redirects - 1).then(resolve, reject);
          return;
        }
        if (statusCode !== 200) {
          res.resume();
          reject(new Error(statusCode === 404 ? 'Không thấy bản phát hành trên GitHub (kho đang riêng tư hoặc chưa phát hành).' : `GitHub trả về lỗi ${statusCode}.`));
          return;
        }
        const chunks: unknown[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(chunks));
        res.on('error', () => reject(new Error('Tải xuống bị gián đoạn.')));
      })
      .on('error', reject);
  });
}

export async function latestRelease(repo: string): Promise<Release> {
  const chunks = await download(`https://api.github.com/repos/${repo}/releases/latest`);
  return parseRelease(JSON.parse(chunks.map(String).join('')));
}

function copyTree(from: string, to: string): void {
  const { fs, path } = nodeModules();
  fs.mkdirSync(to, { recursive: true });
  // index.html goes last, so a half-finished copy never points at missing files.
  const entries = fs
    .readdirSync(from, { withFileTypes: true })
    .sort((a, b) => Number(a.name === 'index.html') - Number(b.name === 'index.html'));
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isSymbolicLink()) {
      fs.rmSync(target, { recursive: true, force: true });
      fs.symlinkSync(fs.readlinkSync(source), target);
    } else if (entry.isDirectory()) copyTree(source, target);
    else fs.copyFileSync(source, target);
  }
}

function unzip(zip: string, target: string): Promise<void> {
  const { process, child } = nodeModules();
  const windows = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    child.execFile(
      windows ? 'powershell.exe' : 'ditto',
      windows
        ? ['-NoProfile', '-Command', 'Expand-Archive -LiteralPath $env:SC_ZIP -DestinationPath $env:SC_OUT']
        : ['-x', '-k', zip, target],
      { env: { ...process.env, SC_ZIP: zip, SC_OUT: target } },
      (error) => (error ? reject(new Error(`Không giải nén được: ${error.message}`)) : resolve()),
    );
  });
}

/** Replaces the extension's files with the release. The old files are restored if copying fails. */
export async function installRelease(release: Release, extensionRoot: string): Promise<void> {
  const { fs, path, os, node } = nodeModules();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'scctlm-update-'));
  const zip = path.join(work, ASSET_NAME);
  const fresh = path.join(work, 'new');
  const buffer = (node.require('buffer') as { Buffer: { concat(chunks: unknown[]): unknown } }).Buffer;
  fs.writeFileSync(zip, buffer.concat(await download(release.url)));
  await unzip(zip, fresh);
  for (const needed of [['index.html'], ['assets', 'app.js'], ['CSXS', 'manifest.xml']]) {
    if (!fs.existsSync(path.join(fresh, ...needed))) throw new Error('File cập nhật không đúng cấu trúc.');
  }
  const old = path.join(work, 'old');
  copyTree(extensionRoot, old);
  try {
    copyTree(fresh, extensionRoot);
  } catch (error) {
    copyTree(old, extensionRoot);
    throw error;
  }
  fs.rmSync(work, { recursive: true, force: true });
}
