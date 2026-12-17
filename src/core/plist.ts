// Strict XML/plist parsing and writing for UFO v3.
// - DTDs and entity declarations are rejected (only the standard Apple plist DOCTYPE is allowed).
// - External/general entity references are rejected before parsing; fast-xml-parser runs
//   with processEntities: false, and the five predefined entities plus numeric refs are decoded
//   explicitly after validation.

import { XMLParser, XMLValidator } from 'fast-xml-parser';

export type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

export class XmlSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XmlSecurityError';
  }
}

export class XmlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XmlParseError';
  }
}

const plistDoctype =
  /<!DOCTYPE\s+plist\s+PUBLIC\s+"-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN"\s+"http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd"\s*>/i;
const forbiddenDeclaration = /<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)\b/i;
const entityOrRef = /&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9A-Fa-f]{1,6});/g;

function decodeXmlEntities(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9A-Fa-f]{1,6});/g, (match, body: string) => {
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = body.startsWith('#x') ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) throw new XmlParseError(`Invalid character reference ${match}`);
        try {
          return String.fromCodePoint(code);
        } catch {
          throw new XmlParseError(`Invalid character reference ${match}`);
        }
      }
    }
  });
}

/**
 * Rejects DTD/entity declarations and unknown entity references. The standard Apple
 * plist DOCTYPE (no internal subset) is stripped and accepted for compatibility with
 * plist files written by fontTools/plistlib.
 */
export function assertSafeXml(xml: string, label: string): string {
  if (typeof xml !== 'string' || xml.length === 0) throw new XmlParseError(`${label}: empty XML`);
  let cleaned = xml;
  if (plistDoctype.test(cleaned)) {
    cleaned = cleaned.replace(plistDoctype, '');
  }
  if (forbiddenDeclaration.test(cleaned)) {
    throw new XmlSecurityError(`${label}: DTD/entity declarations are not allowed`);
  }
  const withoutAllowed = cleaned.replace(entityOrRef, '');
  if (withoutAllowed.includes('&')) {
    throw new XmlSecurityError(`${label}: entity reference rejected`);
  }
  return cleaned;
}

interface OrderedNode {
  [key: string]: unknown;
}

function convertXmlNodes(nodes: OrderedNode[]): XmlElement[] {
  const out: XmlElement[] = [];
  for (const node of nodes) {
    const tag = Object.keys(node).find((key) => key !== ':@' && key !== '#text' && !key.startsWith('#') && !key.startsWith('?'));
    if (!tag) continue;
    const rawChildren = node[tag];
    const attrsRaw = node[':@'];
    const attrs: Record<string, string> = {};
    if (attrsRaw && typeof attrsRaw === 'object') {
      for (const [key, val] of Object.entries(attrsRaw as Record<string, unknown>)) {
        if (key.startsWith('@_')) attrs[key.slice(2)] = decodeXmlEntities(String(val));
      }
    }
    let text = '';
    const children: XmlElement[] = [];
    if (Array.isArray(rawChildren)) {
      for (const child of rawChildren) {
        if (!child || typeof child !== 'object') continue;
        const childNode = child as OrderedNode;
        if (typeof childNode['#text'] === 'string') {
          text += decodeXmlEntities(childNode['#text']);
        } else {
          children.push(...convertXmlNodes([childNode]));
        }
      }
    }
    out.push({ name: tag, attrs, children, text });
  }
  return out;
}

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  processEntities: false,
  htmlEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  trimValues: false,
  allowBooleanAttributes: false,
});

/** Parses XML into a single-root element tree after security validation. */
export function parseXmlTree(xml: string, label: string): XmlElement {
  const cleaned = assertSafeXml(xml, label);
  const validation = XMLValidator.validate(cleaned);
  if (validation !== true) {
    let msg = 'invalid XML';
    if (typeof validation === 'object' && validation !== null && 'err' in validation && validation.err) {
      const err = validation.err;
      if (typeof err === 'object' && 'msg' in err && typeof err.msg === 'string') msg = err.msg;
    }
    throw new XmlParseError(`${label}: ${msg}`);
  }
  let parsed: unknown;
  try {
    parsed = parser.parse(cleaned);
  } catch (err) {
    throw new XmlParseError(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(parsed)) throw new XmlParseError(`${label}: XML root missing`);
  const elements = convertXmlNodes(parsed as OrderedNode[]);
  if (elements.length !== 1) throw new XmlParseError(`${label}: expected a single root element`);
  return elements[0];
}

function elementToPlist(el: XmlElement): PlistValue {
  switch (el.name) {
    case 'dict': {
      const dict: { [key: string]: PlistValue } = {};
      const children = el.children;
      for (let i = 0; i < children.length; i += 2) {
        const keyEl = children[i];
        const valueEl = children[i + 1];
        if (!keyEl || keyEl.name !== 'key' || !valueEl) {
          throw new XmlParseError('Malformed plist <dict>: expected <key> followed by a value');
        }
        const key = keyEl.text;
        if (Object.prototype.hasOwnProperty.call(dict, key)) {
          throw new XmlParseError(`Duplicate plist key "${key}"`);
        }
        dict[key] = elementToPlist(valueEl);
      }
      return dict;
    }
    case 'array':
      return el.children.map(elementToPlist);
    case 'string':
      if (el.children.length > 0) throw new XmlParseError('Malformed plist <string>');
      return el.text;
    case 'integer': {
      const trimmed = el.text.trim();
      if (!/^[+-]?\d+$/.test(trimmed)) throw new XmlParseError(`Invalid plist integer "${el.text}"`);
      const num = Number(trimmed);
      if (!Number.isSafeInteger(num)) throw new XmlParseError(`plist integer out of range: ${el.text}`);
      return num;
    }
    case 'real': {
      const num = Number(el.text.trim());
      if (!Number.isFinite(num)) throw new XmlParseError(`Invalid plist real "${el.text}"`);
      return num;
    }
    case 'true':
      return true;
    case 'false':
      return false;
    default:
      throw new XmlParseError(`Unsupported plist element <${el.name}>`);
  }
}

/** Parses an XML plist document. */
export function parsePlist(xml: string, label: string): PlistValue {
  const root = parseXmlTree(xml, label);
  if (root.name !== 'plist') throw new XmlParseError(`${label}: root element is not <plist>`);
  if (root.children.length !== 1) throw new XmlParseError(`${label}: <plist> must contain exactly one value`);
  return elementToPlist(root.children[0]);
}

export function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/\r/g, '&#13;')
    .replace(/\n/g, '&#10;')
    .replace(/\t/g, '&#9;');
}

/** Serializes a plist value as element lines (used both for plist docs and GLIF <lib>). */
export function serializePlistValue(value: PlistValue, depth = 0): string[] {
  const pad = '  '.repeat(depth);
  if (typeof value === 'string') return [`${pad}<string>${escapeXmlText(value)}</string>`];
  if (typeof value === 'boolean') return [`${pad}<${value ? 'true' : 'false'}/>`];
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('plist numbers must be finite');
    return [Number.isInteger(value) ? `${pad}<integer>${value}</integer>` : `${pad}<real>${value}</real>`];
  }
  if (Array.isArray(value)) {
    const lines = [`${pad}<array>`];
    for (const item of value) lines.push(...serializePlistValue(item, depth + 1));
    lines.push(`${pad}</array>`);
    return lines;
  }
  if (typeof value === 'object' && value !== null) {
    const lines = [`${pad}<dict>`];
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || v === null) continue;
      lines.push(`${pad}  <key>${escapeXmlText(k)}</key>`);
      lines.push(...serializePlistValue(v, depth + 1));
    }
    lines.push(`${pad}</dict>`);
    return lines;
  }
  throw new TypeError(`Unsupported plist value: ${String(value)}`);
}

/** Serializes a complete XML plist with the standard Apple DOCTYPE. */
export function serializePlist(value: PlistValue): string {
  const body = serializePlistValue(value, 0);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    ...body,
    '</plist>',
    '',
  ].join('\n');
}
