// DesignSpace v5 (.designspace) XML store.
//
// Security model:
// - XML parsing goes through plist.ts (fast-xml-parser with processEntities: false)
//   after assertSafeXml, which rejects every DTD/entity declaration and unknown
//   entity reference (no XXE / billion laughs).
// - Every <source filename="..."> and <instance filename="..."> is validated as a
//   clean project-relative path: rejects `..`, drive letters, UNC paths, absolute
//   paths, ADS colons, trailing dot/space segments and symlinks/junctions whose
//   realpath escapes the project root.

import type { FileSystem } from '../bridge/node-fs';
import { escapeXmlAttr, parseXmlTree, type XmlElement } from './plist';

export const DESIGNSPACE_FILENAME = 'font.designspace';
export const DESIGNSPACE_FORMAT = '5.0';
export const AXIS_TAG_RE = /^[A-Za-z][A-Za-z0-9]{3}$/;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export interface DesignAxis {
  tag: string;
  name: string;
  min: number;
  default: number;
  max: number;
}

export interface DesignSource {
  name: string;
  familyName?: string;
  styleName: string;
  /** User-space location keyed by axis tag. */
  location: Record<string, number>;
  filename: string;
}

export interface DesignInstance {
  name: string;
  familyName?: string;
  styleName: string;
  /** User-space location keyed by axis tag. */
  location: Record<string, number>;
  filename?: string;
}

export interface DesignSpaceDocument {
  formatVersion: string;
  axes: DesignAxis[];
  sources: DesignSource[];
  instances: DesignInstance[];
}

export class DesignSpaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DesignSpaceError';
  }
}

export class DesignSpacePathError extends DesignSpaceError {
  constructor(message: string) {
    super(message);
    this.name = 'DesignSpacePathError';
  }
}

export const DEFAULT_WEIGHT_AXIS: DesignAxis = {
  tag: 'wght',
  name: 'Weight',
  min: 100,
  default: 400,
  max: 900,
};

/**
 * Shrinks every axis to the range the masters really cover, so the slider of the exported variable
 * font stops at the lightest and the heaviest drawing. An axis the masters do not vary on is kept.
 */
export function limitAxesToMasters(
  axes: readonly DesignAxis[],
  masters: readonly { location: Record<string, number> }[],
): DesignAxis[] {
  return axes.map((axis) => {
    const values = masters.map((master) => master.location[axis.tag] ?? axis.default);
    const min = Math.min(...values);
    const max = Math.max(...values);
    if (!(min < max)) return { ...axis };
    return { ...axis, min, default: Math.min(max, Math.max(min, axis.default)), max };
  });
}

export const AXIS_PRESETS: DesignAxis[] = [
  { tag: 'wght', name: 'Weight', min: 100, default: 400, max: 900 },
  { tag: 'wdth', name: 'Width', min: 75, default: 100, max: 125 },
  { tag: 'slnt', name: 'Slant', min: -12, default: 0, max: 0 },
  { tag: 'ital', name: 'Italic', min: 0, default: 0, max: 1 },
];

function isObjectValue(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseFiniteNumber(raw: string | undefined, label: string): number {
  if (raw === undefined || !NUMBER_RE.test(raw.trim())) {
    throw new DesignSpaceError(`${label}: invalid number ${JSON.stringify(raw)}`);
  }
  const value = Number(raw.trim());
  if (!Number.isFinite(value)) throw new DesignSpaceError(`${label}: number must be finite`);
  return value;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) throw new DesignSpaceError(`Non-finite designspace number: ${value}`);
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function validateAxis(axis: DesignAxis, label = 'axis'): void {
  if (!isObjectValue(axis)) throw new DesignSpaceError(`${label}: must be an object`);
  if (typeof axis.tag !== 'string' || !AXIS_TAG_RE.test(axis.tag)) {
    throw new DesignSpaceError(`${label}: tag must be 4 ASCII characters (got ${JSON.stringify(axis.tag)})`);
  }
  if (typeof axis.name !== 'string' || axis.name.trim().length === 0) {
    throw new DesignSpaceError(`${label}: name must be a non-empty string`);
  }
  for (const key of ['min', 'default', 'max'] as const) {
    if (typeof axis[key] !== 'number' || !Number.isFinite(axis[key])) {
      throw new DesignSpaceError(`${label}: ${key} must be a finite number`);
    }
  }
  if (!(axis.min < axis.max)) throw new DesignSpaceError(`${label}: min must be < max`);
  if (axis.default < axis.min || axis.default > axis.max) {
    throw new DesignSpaceError(`${label}: default must lie within min..max`);
  }
}

/**
 * Validates and normalizes a project-relative path from a designspace manifest.
 * Rejects absolute paths, drive letters, UNC paths, ADS colons, `..` traversal
 * and trailing dot/space segments.
 */
export function validateContainedDesignSpacePath(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new DesignSpacePathError(`${label}: filename must be a non-empty string`);
  }
  if (raw.includes('\0')) throw new DesignSpacePathError(`${label}: path contains a NUL byte`);
  if (/^[A-Za-z]:/.test(raw)) {
    throw new DesignSpacePathError(`${label}: drive-letter path is not project-relative: ${JSON.stringify(raw)}`);
  }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new DesignSpacePathError(`${label}: UNC path is not allowed: ${JSON.stringify(raw)}`);
  }
  if (raw.startsWith('/') || raw.startsWith('\\')) {
    throw new DesignSpacePathError(`${label}: absolute path is not project-relative: ${JSON.stringify(raw)}`);
  }
  const segments: string[] = [];
  for (const part of raw.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      throw new DesignSpacePathError(`${label}: path traversal ('..') is not allowed: ${JSON.stringify(raw)}`);
    }
    if (part.includes(':')) {
      throw new DesignSpacePathError(`${label}: colon / alternate data stream is not allowed: ${JSON.stringify(raw)}`);
    }
    if (part.endsWith('.') || part.endsWith(' ')) {
      throw new DesignSpacePathError(`${label}: invalid trailing dot/space segment: ${JSON.stringify(raw)}`);
    }
    segments.push(part);
  }
  if (segments.length === 0) {
    throw new DesignSpacePathError(`${label}: path resolves to the project root: ${JSON.stringify(raw)}`);
  }
  return segments.join('/');
}

function resolveDimensionAxis(name: string, axes: DesignAxis[], label: string): DesignAxis {
  const axis = axes.find((a) => a.name === name || a.tag === name);
  if (!axis) throw new DesignSpaceError(`${label}: dimension ${JSON.stringify(name)} does not match any axis`);
  return axis;
}

function parseLocationElement(
  parent: XmlElement,
  axes: DesignAxis[],
  label: string,
): Record<string, number> {
  const location: Record<string, number> = defaultLocation(axes);
  const locationEl = parent.children.find((child) => child.name === 'location');
  if (!locationEl) return location;
  for (const dim of locationEl.children) {
    if (dim.name !== 'dimension') continue;
    const rawName = dim.attrs.name;
    if (!rawName) throw new DesignSpaceError(`${label}: <dimension> missing name`);
    const axis = resolveDimensionAxis(rawName, axes, label);
    const rawValue = dim.attrs.xvalue ?? dim.attrs.uservalue;
    location[axis.tag] = parseFiniteNumber(rawValue, `${label} dimension ${rawName}`);
  }
  return location;
}

function extractAxes(root: XmlElement): DesignAxis[] {
  const axesEl = root.children.find((child) => child.name === 'axes');
  if (!axesEl) throw new DesignSpaceError('DesignSpace is missing <axes>');
  const axes: DesignAxis[] = [];
  const tags = new Set<string>();
  const names = new Set<string>();
  for (const el of axesEl.children) {
    if (el.name !== 'axis') continue;
    const tag = (el.attrs.tag ?? '').trim();
    const name = (el.attrs.name ?? tag).trim();
    const axis: DesignAxis = {
      tag,
      name,
      min: parseFiniteNumber(el.attrs.minimum, `axis ${tag} minimum`),
      default: parseFiniteNumber(el.attrs.default, `axis ${tag} default`),
      max: parseFiniteNumber(el.attrs.maximum, `axis ${tag} maximum`),
    };
    validateAxis(axis, `axis ${tag || '?'}`);
    const tagKey = tag.toLowerCase();
    if (tags.has(tagKey)) throw new DesignSpaceError(`Duplicate axis tag ${JSON.stringify(tag)}`);
    if (names.has(name)) throw new DesignSpaceError(`Duplicate axis name ${JSON.stringify(name)}`);
    tags.add(tagKey);
    names.add(name);
    axes.push(axis);
  }
  if (axes.length === 0) throw new DesignSpaceError('DesignSpace contains no axes');
  return axes;
}

/** Parses a DesignSpace v5 XML string into a validated document. */
export function parseDesignSpaceXml(xml: string, label = DESIGNSPACE_FILENAME): DesignSpaceDocument {
  const root = parseXmlTree(xml, label);
  if (root.name !== 'designspace') throw new DesignSpaceError(`${label}: root element must be <designspace>`);
  const formatVersion = (root.attrs.format ?? '').trim();
  const major = /^(\d+)\.(\d+)$/.exec(formatVersion);
  if (!major || (major[1] !== '4' && major[1] !== '5')) {
    throw new DesignSpaceError(
      `${label}: unsupported DesignSpace format ${JSON.stringify(formatVersion)} (expected 5.x)`,
    );
  }
  const axes = extractAxes(root);

  const sources: DesignSource[] = [];
  const sourceNames = new Set<string>();
  const sourcesEl = root.children.find((child) => child.name === 'sources');
  if (!sourcesEl) throw new DesignSpaceError(`${label}: DesignSpace is missing <sources>`);
  for (const el of sourcesEl.children) {
    if (el.name !== 'source') continue;
    const filename = validateContainedDesignSpacePath(el.attrs.filename, `${label} source filename`);
    const styleName = (el.attrs.stylename ?? el.attrs.name ?? filename.split('/').pop() ?? 'Regular').trim();
    const rawName = (el.attrs.name ?? styleName).trim() || styleName;
    let name = rawName;
    let counter = 1;
    while (sourceNames.has(name)) {
      counter += 1;
      name = `${rawName}.${counter}`;
    }
    sourceNames.add(name);
    const source: DesignSource = {
      name,
      styleName,
      location: parseLocationElement(el, axes, `${label} source ${JSON.stringify(name)}`),
      filename,
    };
    const familyName = (el.attrs.familyname ?? '').trim();
    if (familyName) source.familyName = familyName;
    sources.push(source);
  }
  if (sources.length === 0) throw new DesignSpaceError(`${label}: DesignSpace contains no sources`);

  const instances: DesignInstance[] = [];
  const instancesEl = root.children.find((child) => child.name === 'instances');
  if (instancesEl) {
    for (const el of instancesEl.children) {
      if (el.name !== 'instance') continue;
      const styleName = (el.attrs.stylename ?? el.attrs.name ?? '').trim();
      if (!styleName) throw new DesignSpaceError(`${label}: <instance> missing stylename/name`);
      const name = (el.attrs.name ?? styleName).trim() || styleName;
      const instance: DesignInstance = {
        name,
        styleName,
        location: parseLocationElement(el, axes, `${label} instance ${JSON.stringify(name)}`),
      };
      const familyName = (el.attrs.familyname ?? '').trim();
      if (familyName) instance.familyName = familyName;
      if (el.attrs.filename !== undefined && el.attrs.filename.trim() !== '') {
        instance.filename = validateContainedDesignSpacePath(
          el.attrs.filename,
          `${label} instance filename`,
        );
      }
      instances.push(instance);
    }
  }

  return { formatVersion: '5.0', axes, sources, instances };
}

function validateLocation(location: Record<string, number> | undefined, axes: DesignAxis[], label: string): Record<string, number> {
  if (location === undefined || !isObjectValue(location)) {
    throw new DesignSpaceError(`${label}: location must be an object`);
  }
  const known = new Set(axes.map((axis) => axis.tag));
  const normalized: Record<string, number> = defaultLocation(axes);
  for (const [key, value] of Object.entries(location)) {
    if (!known.has(key)) {
      const axis = axes.find((a) => a.name === key);
      if (!axis) throw new DesignSpaceError(`${label}: unknown axis ${JSON.stringify(key)} in location`);
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new DesignSpaceError(`${label}: location value for ${key} must be finite`);
      }
      normalized[axis.tag] = value;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new DesignSpaceError(`${label}: location value for ${key} must be finite`);
    }
    normalized[key] = value;
  }
  return normalized;
}

/** Validates axis, source, instance and path invariants before writing. */
export function validateDesignSpaceDocument(doc: DesignSpaceDocument): void {
  if (!isObjectValue(doc)) throw new DesignSpaceError('DesignSpace document must be an object');
  if (!Array.isArray(doc.axes) || doc.axes.length === 0) {
    throw new DesignSpaceError('DesignSpace must define at least one axis');
  }
  const tags = new Set<string>();
  const names = new Set<string>();
  doc.axes.forEach((axis, index) => {
    validateAxis(axis, `axis #${index + 1}`);
    const tagKey = axis.tag.toLowerCase();
    if (tags.has(tagKey)) throw new DesignSpaceError(`Duplicate axis tag ${JSON.stringify(axis.tag)}`);
    if (names.has(axis.name)) throw new DesignSpaceError(`Duplicate axis name ${JSON.stringify(axis.name)}`);
    tags.add(tagKey);
    names.add(axis.name);
  });
  if (!Array.isArray(doc.sources) || doc.sources.length === 0) {
    throw new DesignSpaceError('DesignSpace must define at least one source');
  }
  const sourceNames = new Set<string>();
  doc.sources.forEach((source, index) => {
    const label = `source #${index + 1}`;
    if (!isObjectValue(source)) throw new DesignSpaceError(`${label}: must be an object`);
    if (typeof source.name !== 'string' || source.name.trim().length === 0) {
      throw new DesignSpaceError(`${label}: name must be a non-empty string`);
    }
    if (sourceNames.has(source.name)) throw new DesignSpaceError(`Duplicate source name ${JSON.stringify(source.name)}`);
    sourceNames.add(source.name);
    if (typeof source.styleName !== 'string' || source.styleName.trim().length === 0) {
      throw new DesignSpaceError(`${label}: styleName must be a non-empty string`);
    }
    validateContainedDesignSpacePath(source.filename, `${label} filename`);
    validateLocation(source.location, doc.axes, label);
  });
  if (!Array.isArray(doc.instances)) throw new DesignSpaceError('DesignSpace instances must be an array');
  doc.instances.forEach((instance, index) => {
    const label = `instance #${index + 1}`;
    if (!isObjectValue(instance)) throw new DesignSpaceError(`${label}: must be an object`);
    if (typeof instance.name !== 'string' || instance.name.trim().length === 0) {
      throw new DesignSpaceError(`${label}: name must be a non-empty string`);
    }
    if (typeof instance.styleName !== 'string' || instance.styleName.trim().length === 0) {
      throw new DesignSpaceError(`${label}: styleName must be a non-empty string`);
    }
    if (instance.filename !== undefined) {
      validateContainedDesignSpacePath(instance.filename, `${label} filename`);
    }
    validateLocation(instance.location, doc.axes, label);
  });
}

function locationLines(location: Record<string, number>, axes: DesignAxis[], pad: string): string[] {
  const normalized = validateLocation(location, axes, 'location');
  const lines = [`${pad}<location>`];
  for (const axis of axes) {
    lines.push(
      `${pad}  <dimension name="${escapeXmlAttr(axis.name)}" xvalue="${formatNumber(normalized[axis.tag])}"/>`,
    );
  }
  lines.push(`${pad}</location>`);
  return lines;
}

/** Serializes a validated document as standard DesignSpace v5 XML. */
export function serializeDesignSpaceXml(doc: DesignSpaceDocument): string {
  validateDesignSpaceDocument(doc);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<designspace format="${DESIGNSPACE_FORMAT}">`,
    '  <axes>',
  ];
  for (const axis of doc.axes) {
    lines.push(
      `    <axis tag="${escapeXmlAttr(axis.tag)}" name="${escapeXmlAttr(axis.name)}" ` +
        `minimum="${formatNumber(axis.min)}" default="${formatNumber(axis.default)}" maximum="${formatNumber(axis.max)}"/>`,
    );
  }
  lines.push('  </axes>', '  <sources>');
  for (const source of doc.sources) {
    const familyAttr = source.familyName
      ? ` familyname="${escapeXmlAttr(source.familyName)}"`
      : '';
    lines.push(
      `    <source filename="${escapeXmlAttr(source.filename)}" name="${escapeXmlAttr(source.name)}"${familyAttr} ` +
        `stylename="${escapeXmlAttr(source.styleName)}">`,
    );
    lines.push(...locationLines(source.location, doc.axes, '      '));
    lines.push('    </source>');
  }
  lines.push('  </sources>');
  if (doc.instances.length > 0) {
    lines.push('  <instances>');
    for (const instance of doc.instances) {
      const familyAttr = instance.familyName
        ? ` familyname="${escapeXmlAttr(instance.familyName)}"`
        : '';
      const fileAttr = instance.filename
        ? ` filename="${escapeXmlAttr(instance.filename)}"`
        : '';
      lines.push(
        `    <instance name="${escapeXmlAttr(instance.name)}"${familyAttr} ` +
          `stylename="${escapeXmlAttr(instance.styleName)}"${fileAttr}>`,
      );
      lines.push(...locationLines(instance.location, doc.axes, '      '));
      lines.push('    </instance>');
    }
    lines.push('  </instances>');
  }
  lines.push('</designspace>', '');
  return lines.join('\n');
}

export function defaultLocation(axes: readonly DesignAxis[]): Record<string, number> {
  const location: Record<string, number> = {};
  for (const axis of axes) location[axis.tag] = axis.default;
  return location;
}

export function isLocationAtDefault(location: Record<string, number>, axes: readonly DesignAxis[], eps = 1e-6): boolean {
  return axes.every((axis) => {
    const value = location[axis.tag] ?? location[axis.name] ?? axis.default;
    return Math.abs(value - axis.default) <= eps;
  });
}

export function findSourceAtDefault(doc: DesignSpaceDocument): DesignSource | undefined {
  return doc.sources.find((source) => isLocationAtDefault(source.location, doc.axes));
}

export interface ReadDesignSpaceOptions {
  /** Optional label used in error messages (defaults to relPath). */
  label?: string;
  /** Require source UFO folders to exist on disk (default true). */
  requireSources?: boolean;
}

/** Verifies symlink containment for every manifest path through the FileSystem. */
async function assertManifestPathsContained(fs: FileSystem, doc: DesignSpaceDocument, checkSources: boolean): Promise<void> {
  const paths: Array<{ filename: string; label: string }> = [];
  for (const source of doc.sources) paths.push({ filename: source.filename, label: `source ${source.name}` });
  for (const instance of doc.instances) {
    if (instance.filename) paths.push({ filename: instance.filename, label: `instance ${instance.name}` });
  }
  for (const item of paths) {
    if (typeof fs.assertRealPathContained === 'function') {
      try {
        await fs.assertRealPathContained(item.filename);
      } catch (err) {
        throw new DesignSpacePathError(
          `${item.label} filename ${JSON.stringify(item.filename)} escapes project root: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }
  if (checkSources) {
    for (const source of doc.sources) {
      if (!(await fs.isDirectory(source.filename))) {
        throw new DesignSpaceError(`Source UFO directory not found: ${JSON.stringify(source.filename)}`);
      }
    }
  }
}

/** Reads and validates a project-relative `.designspace` file through a FileSystem. */
export async function readDesignSpace(
  fs: FileSystem,
  relPath = DESIGNSPACE_FILENAME,
  options: ReadDesignSpaceOptions = {},
): Promise<DesignSpaceDocument> {
  const label = options.label ?? relPath;
  if (typeof fs.assertRealPathContained === 'function') {
    try {
      await fs.assertRealPathContained(relPath);
    } catch (err) {
      throw new DesignSpacePathError(
        `DesignSpace file escapes project root: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const xml = await fs.readText(relPath);
  const doc = parseDesignSpaceXml(xml, label);
  await assertManifestPathsContained(fs, doc, options.requireSources !== false);
  return doc;
}

/** Validates and atomically writes a `.designspace` file. */
export async function writeDesignSpace(
  fs: FileSystem,
  relPath: string,
  doc: DesignSpaceDocument,
): Promise<void> {
  checkContainedRelPath(relPath, 'DesignSpace output path');
  const xml = serializeDesignSpaceXml(doc);
  await assertManifestPathsContained(fs, doc, false);
  await fs.writeTextAtomic(relPath, xml);
}

function checkContainedRelPath(relPath: string, label: string): void {
  validateContainedDesignSpacePath(relPath, label);
}

/** Convenience wrapper binding a project FileSystem and manifest path. */
export class DesignSpaceStore {
  private readonly fs: FileSystem;
  private readonly relPath: string;

  constructor(fs: FileSystem, relPath = DESIGNSPACE_FILENAME) {
    this.fs = fs;
    this.relPath = relPath;
  }

  async load(options?: ReadDesignSpaceOptions): Promise<DesignSpaceDocument> {
    return readDesignSpace(this.fs, this.relPath, options);
  }

  async save(doc: DesignSpaceDocument): Promise<void> {
    return writeDesignSpace(this.fs, this.relPath, doc);
  }
}
