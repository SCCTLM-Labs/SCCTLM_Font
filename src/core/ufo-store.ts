// UFO v3 workspace store.
// Layout (workspace folder, e.g. MyFont.scctlm/):
//   metainfo.plist            { creator, formatVersion: 3 }
//   fontinfo.plist            familyName, styleName, unitsPerEm, metrics, lib
//   layercontents.plist       [["public.default", "glyphs"]]
//   glyphs/contents.plist     { glyphName: fileName.glif }
//   glyphs/<mangled>.glif     GLIF v2
//
// All writes are serialized by an in-process async mutex and each file is written
// temp-then-rename via FileSystem.writeTextAtomic.

import { glyphFileName } from './ufo-filename';
import {
  escapeXmlAttr,
  parsePlist,
  parseXmlTree,
  serializePlist,
  serializePlistValue,
  type PlistValue,
  type XmlElement,
} from './plist';
import type { FileSystem } from '../bridge/node-fs';
import {
  parseGroupsPlistValue,
  parseKerningPlistValue,
  serializeGroupsPlist,
  serializeKerningPlist,
} from './kerning-store';
import type { GroupsMap, KerningMap } from './glyph-layout';
import type { FontComponent, FontContour, FontInfo, FontPoint, GlifPointType, UfoGlyph } from './types';

export class UfoStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UfoStoreError';
  }
}

const DEFAULT_CREATOR = 'com.scctlm.font';
const DEFAULT_LAYER_NAME = 'public.default';
const DEFAULT_LAYER_DIR = 'glyphs';
const ALLOWED_POINT_TYPES = new Set<GlifPointType>(['line', 'curve', 'qcurve', 'move']);

interface UfoState {
  fontInfo: FontInfo;
  layerDir: string;
  glyphFiles: Map<string, string>;
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertSimpleFileName(name: string, what: string): void {
  if (typeof name !== 'string' || name.length === 0) throw new UfoStoreError(`${what} must be a non-empty string`);
  if (name.includes('/') || name.includes('\\') || name.includes(':') || name.includes('\0')) {
    throw new UfoStoreError(`${what} "${name}" must be a single file name without path separators`);
  }
  if (name === '.' || name === '..') throw new UfoStoreError(`${what} "${name}" is not allowed`);
}

function toPlistValue(value: unknown): PlistValue {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new UfoStoreError('Non-finite number in lib');
    return value;
  }
  if (Array.isArray(value)) return value.map(toPlistValue);
  if (isRecord(value)) {
    const out: { [key: string]: PlistValue } = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || v === null) continue;
      out[k] = toPlistValue(v);
    }
    return out;
  }
  throw new UfoStoreError(`Unsupported value in lib: ${String(value)}`);
}

function fromPlistToLib(value: PlistValue | undefined): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  return value as Record<string, unknown>;
}

function buildFontInfoPlist(info: FontInfo): PlistValue {
  if (!Number.isFinite(info.unitsPerEm) || info.unitsPerEm <= 0 || !Number.isInteger(info.unitsPerEm)) {
    throw new UfoStoreError('unitsPerEm must be a positive integer');
  }
  const plist: { [key: string]: PlistValue } = {
    familyName: info.familyName,
    styleName: info.styleName,
    unitsPerEm: info.unitsPerEm,
  };
  if (info.ascender !== undefined) plist.ascender = info.ascender;
  if (info.descender !== undefined) plist.descender = info.descender;
  if (info.xHeight !== undefined) plist.xHeight = info.xHeight;
  if (info.capHeight !== undefined) plist.capHeight = info.capHeight;
  if (info.italicAngle) {
    plist.italicAngle = info.italicAngle;
    // Without these the exporter would mark "Light Italic" as an upright font.
    const weight = info.styleName.replace(/\s*italic\s*/i, ' ').trim();
    const bold = /^bold$/i.test(weight);
    plist.styleMapStyleName = bold ? 'bold italic' : 'italic';
    plist.styleMapFamilyName = bold || !weight || /^regular$/i.test(weight) ? info.familyName : `${info.familyName} ${weight}`;
  }
  if (info.versionMajor !== undefined) plist.versionMajor = info.versionMajor;
  if (info.versionMinor !== undefined) plist.versionMinor = info.versionMinor;
  if (info.copyright !== undefined) plist.copyright = info.copyright;
  if (info.lib !== undefined) plist.lib = toPlistValue(info.lib);
  return plist;
}

function parseFontInfoPlist(raw: PlistValue): FontInfo {
  if (!isRecord(raw)) throw new UfoStoreError('fontinfo.plist root must be a dict');
  const unitsPerEm = raw.unitsPerEm;
  if (typeof unitsPerEm !== 'number' || !Number.isInteger(unitsPerEm) || unitsPerEm <= 0) {
    throw new UfoStoreError('fontinfo.plist: unitsPerEm must be a positive integer');
  }
  const num = (key: string): number | undefined => {
    const v = raw[key];
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new UfoStoreError(`fontinfo.plist: ${key} must be a number`);
    return v;
  };
  const str = (key: string): string | undefined => {
    const v = raw[key];
    if (v === undefined) return undefined;
    if (typeof v !== 'string') throw new UfoStoreError(`fontinfo.plist: ${key} must be a string`);
    return v;
  };
  return {
    familyName: str('familyName') ?? 'Untitled',
    styleName: str('styleName') ?? 'Regular',
    unitsPerEm,
    ascender: num('ascender'),
    descender: num('descender'),
    xHeight: num('xHeight'),
    capHeight: num('capHeight'),
    italicAngle: num('italicAngle'),
    versionMajor: num('versionMajor'),
    versionMinor: num('versionMinor'),
    copyright: str('copyright'),
    lib: fromPlistToLib(raw.lib),
  };
}

function parseLayerContents(raw: PlistValue): { layerName: string; dirName: string }[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new UfoStoreError('layercontents.plist must be a non-empty array');
  const layers: { layerName: string; dirName: string }[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') {
      throw new UfoStoreError('layercontents.plist entries must be [layerName, directoryName] pairs');
    }
    assertSimpleFileName(entry[1], 'Layer directory name');
    assertSimpleFileName(entry[0], 'Layer name');
    layers.push({ layerName: entry[0], dirName: entry[1] });
  }
  return layers;
}

function parseContentsPlist(raw: PlistValue): Map<string, string> {
  if (!isRecord(raw)) throw new UfoStoreError('contents.plist root must be a dict');
  const mapping = new Map<string, string>();
  const seenLower = new Map<string, string>();
  for (const [glyphName, fileName] of Object.entries(raw)) {
    if (glyphName.length === 0) throw new UfoStoreError('contents.plist: empty glyph name');
    if (typeof fileName !== 'string') throw new UfoStoreError(`contents.plist: filename for "${glyphName}" must be a string`);
    assertSimpleFileName(fileName, `Glyph filename for "${glyphName}"`);
    if (!fileName.endsWith('.glif')) throw new UfoStoreError(`contents.plist: "${fileName}" is not a .glif file`);
    const lower = fileName.toLowerCase();
    const clash = seenLower.get(lower);
    if (clash !== undefined && clash !== glyphName) {
      throw new UfoStoreError(`contents.plist: "${glyphName}" and "${clash}" share case-insensitive filename "${fileName}"`);
    }
    seenLower.set(lower, glyphName);
    mapping.set(glyphName, fileName);
  }
  return mapping;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) throw new UfoStoreError(`Non-finite number in glyph: ${value}`);
  return String(value);
}

function parseNumberAttr(el: XmlElement, attr: string, label: string, required: boolean): number | undefined {
  const raw = el.attrs[attr];
  if (raw === undefined) {
    if (required) throw new UfoStoreError(`${label}: missing attribute "${attr}"`);
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    throw new UfoStoreError(`${label}: invalid number for "${attr}": ${raw}`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) throw new UfoStoreError(`${label}: non-finite "${attr}"`);
  return num;
}

function parseGlyphXml(xml: string, expectedName: string, fileName: string): UfoGlyph {
  const root = parseXmlTree(xml, `glyphs/${fileName}`);
  if (root.name !== 'glyph') throw new UfoStoreError(`glyphs/${fileName}: root element is not <glyph>`);
  const name = root.attrs.name;
  if (name !== expectedName) {
    throw new UfoStoreError(`glyphs/${fileName}: glyph name "${name ?? ''}" does not match contents.plist "${expectedName}"`);
  }
  if (root.attrs.format !== '2') {
    throw new UfoStoreError(`glyphs/${fileName}: unsupported GLIF format "${root.attrs.format ?? ''}" (expected 2)`);
  }

  let advanceWidth = 0;
  let hasAdvance = false;
  const unicodes: number[] = [];
  const contours: FontContour[] = [];
  const components: FontComponent[] = [];
  const anchors: { name: string; x: number; y: number }[] = [];
  let lib: Record<string, unknown> | undefined;

  for (const child of root.children) {
    switch (child.name) {
      case 'advance': {
        if (hasAdvance) throw new UfoStoreError(`glyphs/${fileName}: multiple <advance> elements`);
        advanceWidth = parseNumberAttr(child, 'width', `glyphs/${fileName} <advance>`, true)!;
        if (advanceWidth < 0) throw new UfoStoreError(`glyphs/${fileName}: negative advance width`);
        hasAdvance = true;
        break;
      }
      case 'unicode': {
        const hex = child.attrs.hex;
        if (!hex || !/^[0-9A-Fa-f]{4,6}$/.test(hex)) {
          throw new UfoStoreError(`glyphs/${fileName}: invalid unicode hex "${hex ?? ''}"`);
        }
        const cp = parseInt(hex, 16);
        if (cp > 0x10ffff) throw new UfoStoreError(`glyphs/${fileName}: unicode out of range`);
        unicodes.push(cp);
        break;
      }
      case 'outline': {
        for (const outlineChild of child.children) {
          if (outlineChild.name === 'contour') {
            const points: FontPoint[] = [];
            for (const pointEl of outlineChild.children) {
              if (pointEl.name !== 'point') continue;
              const x = parseNumberAttr(pointEl, 'x', `glyphs/${fileName} <point>`, true)!;
              const y = parseNumberAttr(pointEl, 'y', `glyphs/${fileName} <point>`, true)!;
              const typeAttr = pointEl.attrs.type;
              if (typeAttr !== undefined && !ALLOWED_POINT_TYPES.has(typeAttr as GlifPointType)) {
                throw new UfoStoreError(`glyphs/${fileName}: invalid point type "${typeAttr}"`);
              }
              const smoothAttr = pointEl.attrs.smooth;
              const point: FontPoint = { x, y };
              if (typeAttr !== undefined) point.type = typeAttr as GlifPointType;
              if (smoothAttr === 'yes') point.smooth = true;
              points.push(point);
            }
            if (points.length > 0) {
              const contour: FontContour = { points };
              if (outlineChild.attrs.identifier !== undefined) contour.identifier = outlineChild.attrs.identifier;
              contours.push(contour);
            }
          } else if (outlineChild.name === 'component') {
            const base = outlineChild.attrs.base;
            if (!base) throw new UfoStoreError(`glyphs/${fileName}: <component> missing base`);
            const component: FontComponent = { base };
            const xOffset = parseNumberAttr(outlineChild, 'xOffset', `glyphs/${fileName} <component>`, false);
            const yOffset = parseNumberAttr(outlineChild, 'yOffset', `glyphs/${fileName} <component>`, false);
            const xScale = parseNumberAttr(outlineChild, 'xScale', `glyphs/${fileName} <component>`, false);
            const yScale = parseNumberAttr(outlineChild, 'yScale', `glyphs/${fileName} <component>`, false);
            const xyScale = parseNumberAttr(outlineChild, 'xyScale', `glyphs/${fileName} <component>`, false);
            const yxScale = parseNumberAttr(outlineChild, 'yxScale', `glyphs/${fileName} <component>`, false);
            if (xOffset !== undefined) component.xOffset = xOffset;
            if (yOffset !== undefined) component.yOffset = yOffset;
            if (xScale !== undefined) component.xScale = xScale;
            if (yScale !== undefined) component.yScale = yScale;
            if (xyScale !== undefined) component.xyScale = xyScale;
            if (yxScale !== undefined) component.yxScale = yxScale;
            const transformRaw = outlineChild.attrs.transform;
            if (transformRaw !== undefined) {
              const parts = transformRaw.trim().split(/\s+/).map(Number);
              if (parts.length !== 6 || parts.some((n) => !Number.isFinite(n))) {
                throw new UfoStoreError(`glyphs/${fileName}: invalid component transform`);
              }
              component.transform = parts as [number, number, number, number, number, number];
            }
            components.push(component);
          } else {
            throw new UfoStoreError(`glyphs/${fileName}: unsupported <outline> child <${outlineChild.name}>`);
          }
        }
        break;
      }
      case 'anchor': {
        const anchorName = child.attrs.name;
        if (!anchorName) throw new UfoStoreError(`glyphs/${fileName}: <anchor> missing name`);
        const x = parseNumberAttr(child, 'x', `glyphs/${fileName} <anchor>`, true)!;
        const y = parseNumberAttr(child, 'y', `glyphs/${fileName} <anchor>`, true)!;
        anchors.push({ name: anchorName, x, y });
        break;
      }
      case 'lib': {
        if (child.children.length !== 1 || child.children[0].name !== 'dict') {
          throw new UfoStoreError(`glyphs/${fileName}: <lib> must contain a single <dict>`);
        }
        const parsed = parsePlist(
          `<plist version="1.0">${serializeElementSubtree(child.children[0])}</plist>`,
          `glyphs/${fileName} <lib>`,
        );
        lib = fromPlistToLib(parsed);
        break;
      }
      case 'note':
      case 'image':
      case 'guideline':
        break;
      default:
        throw new UfoStoreError(`glyphs/${fileName}: unsupported <glyph> child <${child.name}>`);
    }
  }

  const glyph: UfoGlyph = { name: expectedName, advanceWidth, contours };
  if (unicodes.length > 0) glyph.unicodes = unicodes;
  if (components.length > 0) glyph.components = components;
  if (anchors.length > 0) glyph.anchors = anchors;
  if (lib !== undefined) glyph.lib = lib;
  return glyph;
}

// Re-serializes a parsed XML subtree back to XML text so the plist parser can decode <lib>.
function serializeElementSubtree(el: XmlElement): string {
  const attrs = Object.entries(el.attrs)
    .map(([k, v]) => ` ${k}="${escapeXmlAttr(v)}"`)
    .join('');
  if (el.children.length === 0 && el.text.length === 0) return `<${el.name}${attrs}/>`;
  const inner = el.children.length > 0 ? el.children.map(serializeElementSubtree).join('') : escapeXmlTextLocal(el.text);
  return `<${el.name}${attrs}>${inner}</${el.name}>`;
}

function escapeXmlTextLocal(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function serializeGlyphXml(glyph: UfoGlyph): string {
  if (typeof glyph.name !== 'string' || glyph.name.length === 0) throw new UfoStoreError('Glyph name must be non-empty');
  if (!Number.isFinite(glyph.advanceWidth) || glyph.advanceWidth < 0) {
    throw new UfoStoreError(`Glyph "${glyph.name}": invalid advance width`);
  }
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<glyph name="${escapeXmlAttr(glyph.name)}" format="2">`,
    `  <advance width="${formatNumber(glyph.advanceWidth)}"/>`,
  ];
  for (const cp of glyph.unicodes ?? []) {
    if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) {
      throw new UfoStoreError(`Glyph "${glyph.name}": invalid unicode ${cp}`);
    }
    lines.push(`  <unicode hex="${cp.toString(16).toUpperCase().padStart(4, '0')}"/>`);
  }
  const hasOutline = (glyph.contours && glyph.contours.length > 0) || (glyph.components && glyph.components.length > 0);
  if (hasOutline) {
    lines.push('  <outline>');
    for (const contour of glyph.contours ?? []) {
      const idAttr = contour.identifier !== undefined ? ` identifier="${escapeXmlAttr(contour.identifier)}"` : '';
      lines.push(`    <contour${idAttr}>`);
      for (const point of contour.points) {
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          throw new UfoStoreError(`Glyph "${glyph.name}": non-finite point coordinate`);
        }
        let attrs = ` x="${formatNumber(point.x)}" y="${formatNumber(point.y)}"`;
        if (point.type !== undefined) attrs += ` type="${point.type}"`;
        if (point.smooth === true) attrs += ' smooth="yes"';
        lines.push(`      <point${attrs}/>`);
      }
      lines.push('    </contour>');
    }
    for (const comp of glyph.components ?? []) {
      let attrs = ` base="${escapeXmlAttr(comp.base)}"`;
      if (comp.xOffset !== undefined) attrs += ` xOffset="${formatNumber(comp.xOffset)}"`;
      if (comp.yOffset !== undefined) attrs += ` yOffset="${formatNumber(comp.yOffset)}"`;
      if (comp.xScale !== undefined) attrs += ` xScale="${formatNumber(comp.xScale)}"`;
      if (comp.yScale !== undefined) attrs += ` yScale="${formatNumber(comp.yScale)}"`;
      if (comp.xyScale !== undefined) attrs += ` xyScale="${formatNumber(comp.xyScale)}"`;
      if (comp.yxScale !== undefined) attrs += ` yxScale="${formatNumber(comp.yxScale)}"`;
      if (comp.transform !== undefined) attrs += ` transform="${comp.transform.map(formatNumber).join(' ')}"`;
      lines.push(`    <component${attrs}/>`);
    }
    lines.push('  </outline>');
  }
  for (const anchor of glyph.anchors ?? []) {
    if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
      throw new UfoStoreError(`Glyph "${glyph.name}": non-finite anchor coordinate`);
    }
    lines.push(
      `  <anchor name="${escapeXmlAttr(anchor.name)}" x="${formatNumber(anchor.x)}" y="${formatNumber(anchor.y)}"/>`,
    );
  }
  if (glyph.lib && Object.keys(glyph.lib).length > 0) {
    lines.push('  <lib>');
    lines.push(...serializePlistValue(toPlistValue(glyph.lib), 2));
    lines.push('  </lib>');
  }
  lines.push('</glyph>', '');
  return lines.join('\n');
}

function serializeContentsPlist(glyphFiles: Map<string, string>): string {
  const out: { [key: string]: PlistValue } = {};
  for (const name of [...glyphFiles.keys()].sort()) {
    out[name] = glyphFiles.get(name)!;
  }
  return serializePlist(out);
}

function serializeFontInfoPlist(info: FontInfo): string {
  return serializePlist(buildFontInfoPlist(info));
}

export interface UfoDocument {
  info: FontInfo;
  glyphs: UfoGlyph[];
}

export class UfoStore {
  private readonly fs: FileSystem;
  private readonly mutex = new AsyncMutex();
  private state: UfoState;

  private constructor(fs: FileSystem, state: UfoState) {
    this.fs = fs;
    this.state = state;
  }

  /** Creates a new workspace, writing UFO v3 manifests and all supplied glyphs. */
  static async create(fs: FileSystem, info: FontInfo, glyphs: UfoGlyph[] = []): Promise<UfoStore> {
    const store = new UfoStore(fs, {
      fontInfo: info,
      layerDir: DEFAULT_LAYER_DIR,
      glyphFiles: new Map(),
    });
    // Seed old glyph names so stale .glif files are cleaned up on overwrite, and existing
    // glyphs keep their current filenames. Invalid/incomplete folders are overwritten fresh.
    try {
      store.state = await store.readState();
    } catch {
      // No readable existing workspace.
    }
    await store.mutex.run(async () => {
      await store.writeAllLocked(info, glyphs);
    });
    return store;
  }

  /** Opens and validates an existing UFO v3 workspace. Throws on any malformed or unsafe data. */
  static async open(fs: FileSystem): Promise<UfoStore> {
    const store = new UfoStore(fs, {
      fontInfo: { familyName: 'Untitled', styleName: 'Regular', unitsPerEm: 1000 },
      layerDir: DEFAULT_LAYER_DIR,
      glyphFiles: new Map(),
    });
    store.state = await store.readState();
    return store;
  }

  private async readState(): Promise<UfoState> {
    const readPlist = async (relPath: string): Promise<PlistValue> => {
      let text: string;
      try {
        text = await this.fs.readText(relPath);
      } catch (err) {
        throw new UfoStoreError(`Missing or unreadable ${relPath}: ${err instanceof Error ? err.message : String(err)}`);
      }
      return parsePlist(text, relPath);
    };

    const metainfo = await readPlist('metainfo.plist');
    if (!isRecord(metainfo) || metainfo.formatVersion !== 3) {
      throw new UfoStoreError('metainfo.plist: formatVersion must be 3 (UFO v3)');
    }
    const fontInfo = parseFontInfoPlist(await readPlist('fontinfo.plist'));
    const layers = parseLayerContents(await readPlist('layercontents.plist'));
    const chosen = layers.find((l) => l.layerName === DEFAULT_LAYER_NAME) ?? layers[0];
    const layerDir = chosen.dirName;
    if (!(await this.fs.isDirectory(layerDir))) {
      throw new UfoStoreError(`layercontents.plist: layer directory "${layerDir}" does not exist`);
    }
    const contents = await readPlist(`${layerDir}/contents.plist`);
    const glyphFiles = parseContentsPlist(contents);
    return { fontInfo, layerDir, glyphFiles };
  }

  private async writeAllLocked(info: FontInfo, glyphs: UfoGlyph[]): Promise<void> {
    const layerDir = this.state.layerDir;
    const newFiles = new Map<string, string>();
    for (const glyph of glyphs) {
      if (typeof glyph.name !== 'string' || glyph.name.length === 0) {
        throw new UfoStoreError('Glyph name must be a non-empty string');
      }
      if (newFiles.has(glyph.name)) throw new UfoStoreError(`Duplicate glyph name "${glyph.name}"`);
      const existing = this.state.glyphFiles.get(glyph.name);
      const fileName = existing ?? glyphFileName(glyph.name, [...newFiles.values()]);
      newFiles.set(glyph.name, fileName);
    }

    await this.fs.mkdirp(layerDir);
    await this.fs.writeTextAtomic('metainfo.plist', serializePlist({ creator: DEFAULT_CREATOR, formatVersion: 3 }));
    await this.fs.writeTextAtomic(
      'layercontents.plist',
      serializePlist([[DEFAULT_LAYER_NAME, layerDir]]),
    );
    await this.fs.writeTextAtomic('fontinfo.plist', serializeFontInfoPlist(info));

    for (const glyph of glyphs) {
      const fileName = newFiles.get(glyph.name)!;
      await this.fs.writeTextAtomic(`${layerDir}/${fileName}`, serializeGlyphXml(glyph));
    }
    await this.fs.writeTextAtomic(`${layerDir}/contents.plist`, serializeContentsPlist(newFiles));

    // Remove glif files that are no longer referenced by the new contents.
    const referenced = new Set([...newFiles.values()].map((n) => n.toLowerCase()));
    for (const oldFile of this.state.glyphFiles.values()) {
      if (!referenced.has(oldFile.toLowerCase())) {
        try {
          await this.fs.remove(`${layerDir}/${oldFile}`);
        } catch {
          // Stale file already gone: nothing to clean up.
        }
      }
    }

    this.state = { fontInfo: info, layerDir, glyphFiles: newFiles };
  }

  getFontInfo(): FontInfo {
    return { ...this.state.fontInfo, lib: this.state.fontInfo.lib ? { ...this.state.fontInfo.lib } : undefined };
  }

  listGlyphNames(): string[] {
    return [...this.state.glyphFiles.keys()].sort();
  }

  hasGlyph(name: string): boolean {
    return this.state.glyphFiles.has(name);
  }

  /** Reads a single glyph; returns null when the glyph is not in contents.plist. */
  async loadGlyph(name: string): Promise<UfoGlyph | null> {
    const fileName = this.state.glyphFiles.get(name);
    if (!fileName) return null;
    const xml = await this.fs.readText(`${this.state.layerDir}/${fileName}`);
    return parseGlyphXml(xml, name, fileName);
  }

  /** Reads every glyph listed in contents.plist. */
  async loadAllGlyphs(): Promise<UfoGlyph[]> {
    const glyphs: UfoGlyph[] = [];
    for (const name of this.listGlyphNames()) {
      const glyph = await this.loadGlyph(name);
      if (glyph) glyphs.push(glyph);
    }
    return glyphs;
  }

  /**
   * Writes (or replaces) one glyph and updates contents.plist atomically under the mutex.
   * Returns the allocated .glif filename.
   */
  async saveGlyph(glyph: UfoGlyph): Promise<string> {
    return this.mutex.run(async () => {
      if (typeof glyph.name !== 'string' || glyph.name.length === 0) {
        throw new UfoStoreError('Glyph name must be a non-empty string');
      }
      const layerDir = this.state.layerDir;
      let fileName = this.state.glyphFiles.get(glyph.name);
      if (!fileName) {
        fileName = glyphFileName(glyph.name, [...this.state.glyphFiles.values()]);
      }
      const xml = serializeGlyphXml(glyph);
      await this.fs.writeTextAtomic(`${layerDir}/${fileName}`, xml);
      const updated = new Map(this.state.glyphFiles);
      updated.set(glyph.name, fileName);
      await this.fs.writeTextAtomic(`${layerDir}/contents.plist`, serializeContentsPlist(updated));
      this.state = { ...this.state, glyphFiles: updated };
      return fileName;
    });
  }

  /**
   * Writes (or replaces) multiple glyphs and updates contents.plist in one mutex-serialized
   * batch. Every glyph is validated and serialized before the first file is written.
   */
  async saveGlyphs(glyphs: UfoGlyph[]): Promise<string[]> {
    return this.mutex.run(async () => {
      const layerDir = this.state.layerDir;
      const updated = new Map(this.state.glyphFiles);
      const seenNames = new Set<string>();
      const planned: Array<{ fileName: string; xml: string }> = [];
      for (const glyph of glyphs) {
        if (typeof glyph.name !== 'string' || glyph.name.length === 0) {
          throw new UfoStoreError('Glyph name must be a non-empty string');
        }
        if (seenNames.has(glyph.name)) throw new UfoStoreError(`Duplicate glyph name "${glyph.name}"`);
        seenNames.add(glyph.name);
        let fileName = updated.get(glyph.name);
        if (!fileName) {
          fileName = glyphFileName(glyph.name, [...updated.values()]);
        }
        const xml = serializeGlyphXml(glyph);
        updated.set(glyph.name, fileName);
        planned.push({ fileName, xml });
      }
      for (const item of planned) {
        await this.fs.writeTextAtomic(`${layerDir}/${item.fileName}`, item.xml);
      }
      await this.fs.writeTextAtomic(`${layerDir}/contents.plist`, serializeContentsPlist(updated));
      this.state = { ...this.state, glyphFiles: updated };
      return planned.map((item) => item.fileName);
    });
  }

  /** Removes a glyph from contents.plist and deletes its .glif file. */
  async deleteGlyph(name: string): Promise<boolean> {
    return this.mutex.run(async () => {
      const fileName = this.state.glyphFiles.get(name);
      if (!fileName) return false;
      const updated = new Map(this.state.glyphFiles);
      updated.delete(name);
      await this.fs.writeTextAtomic(`${this.state.layerDir}/contents.plist`, serializeContentsPlist(updated));
      this.state = { ...this.state, glyphFiles: updated };
      try {
        await this.fs.remove(`${this.state.layerDir}/${fileName}`);
      } catch {
        // Missing file is fine; the mapping is already gone.
      }
      return true;
    });
  }

  private async readOptionalPlist(relPath: string): Promise<PlistValue | null> {
    if (!(await this.fs.exists(relPath))) return null;
    const text = await this.fs.readText(relPath);
    return parsePlist(text, relPath);
  }

  /** Reads kerning.plist (UFO v3 nested dict); returns {} when the file is absent. */
  async loadKerning(): Promise<KerningMap> {
    const raw = await this.readOptionalPlist('kerning.plist');
    if (raw === null) return {};
    try {
      return parseKerningPlistValue(raw, 'kerning.plist');
    } catch (err) {
      throw new UfoStoreError(err instanceof Error ? err.message : String(err));
    }
  }

  /** Atomically writes kerning.plist, enforcing UFO v3 group prefixes. */
  async saveKerning(kerning: KerningMap): Promise<void> {
    let xml: string;
    try {
      xml = serializeKerningPlist(kerning);
    } catch (err) {
      throw new UfoStoreError(err instanceof Error ? err.message : String(err));
    }
    await this.mutex.run(async () => {
      await this.fs.writeTextAtomic('kerning.plist', xml);
    });
  }

  /** Reads groups.plist; returns {} when the file is absent. */
  async loadGroups(): Promise<GroupsMap> {
    const raw = await this.readOptionalPlist('groups.plist');
    if (raw === null) return {};
    try {
      return parseGroupsPlistValue(raw, 'groups.plist');
    } catch (err) {
      throw new UfoStoreError(err instanceof Error ? err.message : String(err));
    }
  }

  /** Atomically writes groups.plist, enforcing public.kern1./public.kern2. prefixes. */
  async saveGroups(groups: GroupsMap): Promise<void> {
    let xml: string;
    try {
      xml = serializeGroupsPlist(groups);
    } catch (err) {
      throw new UfoStoreError(err instanceof Error ? err.message : String(err));
    }
    await this.mutex.run(async () => {
      await this.fs.writeTextAtomic('groups.plist', xml);
    });
  }

  /** Reads font-level lib.plist; returns {} when the file is absent. */
  async loadLib(): Promise<Record<string, unknown>> {
    const raw = await this.readOptionalPlist('lib.plist');
    if (raw === null) return {};
    if (!isRecord(raw)) throw new UfoStoreError('lib.plist: root must be a dict');
    return { ...raw };
  }

  /** Atomically writes font-level lib.plist. */
  async saveLib(lib: Record<string, unknown>): Promise<void> {
    const value = toPlistValue(lib);
    if (!isRecord(value)) throw new UfoStoreError('lib.plist: root must be a dict');
    const xml = serializePlist(value);
    await this.mutex.run(async () => {
      await this.fs.writeTextAtomic('lib.plist', xml);
    });
  }

  /** Updates fontinfo.plist under the mutex. */
  async saveFontInfo(info: FontInfo): Promise<void> {
    await this.mutex.run(async () => {
      await this.fs.writeTextAtomic('fontinfo.plist', serializeFontInfoPlist(info));
      this.state = { ...this.state, fontInfo: info };
    });
  }

  /** Rewrites the whole workspace from in-memory data (create/overwrite semantics). */
  async writeDocument(doc: UfoDocument): Promise<void> {
    await this.mutex.run(async () => {
      await this.writeAllLocked(doc.info, doc.glyphs);
    });
  }

  async toDocument(): Promise<UfoDocument> {
    return { info: this.getFontInfo(), glyphs: await this.loadAllGlyphs() };
  }
}

