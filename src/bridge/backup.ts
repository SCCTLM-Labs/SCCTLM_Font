// Copies the project's sources (designspace + UFO masters) into <project>/backups/<time>/
// before they are overwritten. Exported fonts are not copied.

import { getCepNode } from './node-fs';

export interface BackupDeps {
  fs: {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options: { recursive: boolean }): void;
    readdirSync(path: string): string[];
    statSync(path: string): { isDirectory(): boolean };
    copyFileSync(from: string, to: string): void;
    unlinkSync(path: string): void;
    rmdirSync(path: string): void;
  };
  path: { join(...parts: string[]): string };
}

const FOLDER = /^\d{8}-\d{6}-\d{3}$/;
export const BACKUPS_KEPT = 10;

function stamp(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return (
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}-` +
    String(now.getMilliseconds()).padStart(3, '0')
  );
}

function copyTree({ fs, path }: BackupDeps, from: string, to: string): void {
  if (!fs.statSync(from).isDirectory()) return fs.copyFileSync(from, to);
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) copyTree({ fs, path }, path.join(from, name), path.join(to, name));
}

function removeTree({ fs, path }: BackupDeps, target: string): void {
  if (!fs.statSync(target).isDirectory()) return fs.unlinkSync(target);
  for (const name of fs.readdirSync(target)) removeTree({ fs, path }, path.join(target, name));
  fs.rmdirSync(target);
}

function cepDeps(): BackupDeps | null {
  const node = getCepNode();
  return node ? { fs: node.require('fs') as BackupDeps['fs'], path: node.require('path') as BackupDeps['path'] } : null;
}

/** Returns the backup folder, or null when there is no saved project to copy. */
export function backupProject(root: string, deps: BackupDeps | null = cepDeps(), now = new Date()): string | null {
  if (!deps) return null;
  const { fs, path } = deps;
  if (!fs.existsSync(path.join(root, 'font.designspace'))) return null;
  const backups = path.join(root, 'backups');
  const target = path.join(backups, stamp(now));
  fs.mkdirSync(path.join(target, 'masters'), { recursive: true });
  fs.copyFileSync(path.join(root, 'font.designspace'), path.join(target, 'font.designspace'));
  const masters = path.join(root, 'masters');
  if (fs.existsSync(masters)) {
    for (const name of fs.readdirSync(masters)) {
      if (name.toLowerCase().endsWith('.ufo')) copyTree(deps, path.join(masters, name), path.join(target, 'masters', name));
    }
  }
  const drawings = path.join(root, 'artboards');
  if (fs.existsSync(drawings)) copyTree(deps, drawings, path.join(target, 'artboards'));
  const old = fs.readdirSync(backups).filter((name) => FOLDER.test(name)).sort().slice(0, -BACKUPS_KEPT);
  for (const name of old) removeTree(deps, path.join(backups, name));
  return target;
}
