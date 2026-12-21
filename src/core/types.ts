export type Vec2 = [number, number];

/** Raw geometry read from Illustrator in document coordinates (points, y-up). */
export interface AiPathPoint {
  a: Vec2;
  l: Vec2;
  r: Vec2;
  smooth?: boolean;
}

export interface AiContour {
  closed: boolean;
  points: AiPathPoint[];
}

/** One selected Illustrator object (path, compound path, or group) treated as a single glyph unit. */
export interface AiGlyphUnit {
  kind: 'path' | 'compound' | 'group';
  name?: string;
  contours: AiContour[];
  warnings?: string[];
}

/** A named guide PathItem from the SCCTLM_Guides layer, in Illustrator document coordinates. */
export interface GuideLine {
  name: string;
  from: Vec2;
  to: Vec2;
}

export type GlifPointType = 'line' | 'curve' | 'qcurve' | 'move';

/** Point in GLIF order. Off-curve points have no `type`. */
export interface FontPoint {
  x: number;
  y: number;
  type?: GlifPointType;
  smooth?: boolean;
}

export interface FontContour {
  points: FontPoint[];
  identifier?: string;
}

export interface FontComponent {
  base: string;
  xOffset?: number;
  yOffset?: number;
  xScale?: number;
  yScale?: number;
  xyScale?: number;
  yxScale?: number;
  transform?: [number, number, number, number, number, number];
}

export interface FontAnchor {
  name: string;
  x: number;
  y: number;
}

export interface UfoGlyph {
  name: string;
  advanceWidth: number;
  unicodes?: number[];
  contours: FontContour[];
  components?: FontComponent[];
  anchors?: FontAnchor[];
  lib?: Record<string, unknown>;
}

export interface FontInfo {
  familyName: string;
  styleName: string;
  unitsPerEm: number;
  ascender?: number;
  descender?: number;
  xHeight?: number;
  capHeight?: number;
  /** Counter-clockwise degrees from vertical, so negative for a right-leaning italic. */
  italicAngle?: number;
  versionMajor?: number;
  versionMinor?: number;
  copyright?: string;
  lib?: Record<string, unknown>;
}

export interface DocumentInfo {
  id: string;
  name: string;
}

export interface BridgeResponse<T = unknown> {
  ok: boolean;
  action: string;
  document?: DocumentInfo | null;
  data?: T;
  warnings?: string[];
  error?: { code: string; message: string };
}
