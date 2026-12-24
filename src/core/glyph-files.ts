// Glyph drawings live in Illustrator files, one per character set and master:
// <project>/artboards/<master>/<set>-<master>.ai

import { getPresetByGlyphName, type UnicodeCategoryId } from '../data/unicode-presets';
import { alternateOf } from './alternates';

const SET_FILES: Record<UnicodeCategoryId, string> = {
  'basic-latin': 'Latin',
  vietnamese: 'TiengViet',
  dau: 'Dau',
  'digits-punctuation': 'So-DauCau',
  symbols: 'KyHieu',
  custom: 'Khac',
};

export const ALL_SET_FILES: readonly string[] = Object.values(SET_FILES);

export function setFileOf(glyphName: string): string {
  // An alternate is drawn beside its character, in the same file.
  const name = alternateOf(glyphName)?.base ?? glyphName;
  return SET_FILES[getPresetByGlyphName(name)?.category ?? 'custom'];
}

export function masterFolderName(master: string): string {
  return master.replace(/[\\/:*?"<>|]/g, '_').trim() || 'Master';
}

function masterFolder(root: string, master: string): { folder: string; name: string } {
  const name = masterFolderName(master);
  return { folder: `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/artboards/${name}`, name };
}

/** The master is part of the file name too, so open tabs in Illustrator can be told apart. */
export function glyphFilePath(root: string, master: string, set: string): string {
  const { folder, name } = masterFolder(root, master);
  return `${folder}/${set}-${name}.ai`;
}

/** Name used before the master was added to it. */
export function legacyGlyphFilePath(root: string, master: string, set: string): string {
  return `${masterFolder(root, master).folder}/${set}.ai`;
}
export function groupBySetFile<T>(items: readonly T[], nameOf: (item: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const set = setFileOf(nameOf(item));
    groups.set(set, [...(groups.get(set) ?? []), item]);
  }
  return [...groups];
}
