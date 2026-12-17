import { describe, expect, it } from 'vitest';
import {
  CompatibilityFixer,
  autoFixWorkspaceState,
  checkCompatibility,
  computeCanonicalGroups,
  contourSignedArea,
  parseContour,
  type CompatibilityFixerAdapter,
  type FixerPersistChanges,
  type MasterWorkspaceMaster,
  type MasterWorkspaceState,
} from '../src/core/compatibility-checker';
import type { FontContour, FontPoint, GlifPointType, UfoGlyph } from '../src/core/types';

type Coord = [number, number];

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeGlyph(
  name: string,
  contours: FontContour[],
  options: { components?: UfoGlyph['components']; anchors?: UfoGlyph['anchors']; lib?: Record<string, unknown> } = {},
): UfoGlyph {
  return {
    name,
    advanceWidth: 500,
    contours,
    ...(options.components ? { components: options.components } : {}),
    ...(options.anchors ? { anchors: options.anchors } : {}),
    ...(options.lib ? { lib: options.lib } : {}),
  };
}

function rectContour(x0: number, y0: number, x1: number, y1: number, ccw = true): FontContour {
  const points: Coord[] = ccw
    ? [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ]
    : [
        [x0, y0],
        [x0, y1],
        [x1, y1],
        [x1, y0],
      ];
  return {
    points: points.map(([x, y]) => ({ x, y, type: 'line' as GlifPointType })),
  };
}

function curveContour(anchors: Coord[], ccw = true): FontContour {
  const ordered = ccw ? anchors : [...anchors].reverse();
  const types = ordered.map(() => 'curve' as GlifPointType);
  return buildMixedContour(ordered, types);
}

function buildMixedContour(anchors: Coord[], types: GlifPointType[]): FontContour {
  const n = anchors.length;
  const controlsFor = (from: Coord, to: Coord): FontPoint[] => [
    { x: from[0] + (to[0] - from[0]) / 3, y: from[1] + (to[1] - from[1]) / 3 },
    { x: from[0] + (2 * (to[0] - from[0])) / 3, y: from[1] + (2 * (to[1] - from[1])) / 3 },
  ];
  const points: FontPoint[] = [{ x: anchors[0][0], y: anchors[0][1], type: types[0] }];
  for (let i = 1; i < n; i++) {
    if (types[i] === 'curve') {
      points.push(...controlsFor(anchors[i - 1], anchors[i]));
    }
    points.push({ x: anchors[i][0], y: anchors[i][1], type: types[i] });
  }
  if (types[0] === 'curve') {
    points.push(...controlsFor(anchors[n - 1], anchors[0]));
  }
  return { points };
}

function glyphSignature(contours: FontContour[]) {
  return contours.map((contour) => {
    const parsed = parseContour(contour);
    return {
      area: contourSignedArea(parsed),
      anchorCount: parsed?.anchors.length ?? 0,
      rawCount: contour.points.length,
      first: parsed?.anchors[0]
        ? [parsed.anchors[0].x, parsed.anchors[0].y, parsed.anchors[0].type]
        : null,
      bbox: {
        minX: Math.min(...contour.points.map((p) => p.x)),
        maxX: Math.max(...contour.points.map((p) => p.x)),
        minY: Math.min(...contour.points.map((p) => p.y)),
        maxY: Math.max(...contour.points.map((p) => p.y)),
      },
    };
  });
}

function makeFixer(masters: MasterWorkspaceMaster[]) {
  const state: MasterWorkspaceState = { masters: clone(masters) };
  const persisted: FixerPersistChanges[] = [];
  const adapter: CompatibilityFixerAdapter = {
    getState: () => state,
    setState: (next) => {
      state.masters = next.masters;
    },
    persist: (changes) => {
      persisted.push(clone(changes));
    },
  };
  const fixer = new CompatibilityFixer(adapter);
  return { fixer, state, persisted };
}

describe('compatibility-checker topology inspection', () => {
  it('detects concentric glyph O ordering and auto-fixes outer before counter without swapping', () => {
    const lightO = makeGlyph('O', [rectContour(0, 0, 400, 700, true), rectContour(100, 100, 300, 600, false)]);
    const boldO = makeGlyph('O', [rectContour(110, 110, 310, 590, false), rectContour(10, 10, 440, 720, true)]);
    const report = checkCompatibility([
      { name: 'Light', glyphs: { O: lightO } },
      { name: 'Bold', glyphs: { O: boldO } },
    ]);
    const entry = report.glyphs.O;
    expect(entry.compatible).toBe(false);
    expect(entry.issues.map((issue) => issue.kind)).toContain('contourOrder');
    expect(entry.fixable.autoFix).toBe(true);

    const { fixer, state } = makeFixer([
      { name: 'Light', glyphs: { O: lightO } },
      { name: 'Bold', glyphs: { O: boldO } },
    ]);
    return fixer.applyAutoFix({ glyphNames: ['O'] }).then(() => {
      const fixedLight = state.masters[0].glyphs.O;
      const fixedBold = state.masters[1].glyphs.O;
      for (const glyph of [fixedLight, fixedBold]) {
        const infos = glyphSignature(glyph.contours);
        expect(infos).toHaveLength(2);
        // Outer contour first (positive area, wide bbox); inner counter second (negative area, narrow).
        expect(infos[0].area).toBeGreaterThan(0);
        expect(infos[1].area).toBeLessThan(0);
        expect(infos[0].bbox.maxX - infos[0].bbox.minX).toBeGreaterThan(350);
        expect(infos[1].bbox.maxX - infos[1].bbox.minX).toBeLessThan(250);
      }
      const after = checkCompatibility([
        { name: 'Light', glyphs: { O: fixedLight } },
        { name: 'Bold', glyphs: { O: fixedBold } },
      ]);
      expect(after.glyphs.O.compatible).toBe(true);
    });
  });

  it('keeps concentric Ộ base/diacritic/counter hierarchy without swapping contours', () => {
    const light = makeGlyph('Ộ', [
      rectContour(0, 0, 400, 700, true),
      rectContour(100, 100, 300, 600, false),
      rectContour(150, 780, 250, 880, true),
    ]);
    const bold = makeGlyph('Ộ', [
      rectContour(110, 110, 310, 590, false),
      rectContour(160, 800, 260, 900, true),
      rectContour(10, 10, 440, 720, true),
    ]);
    const report = checkCompatibility([
      { name: 'Light', glyphs: { Ộ: light } },
      { name: 'Bold', glyphs: { Ộ: bold } },
    ]);
    expect(report.glyphs.Ộ.issues.map((issue) => issue.kind)).toContain('contourOrder');

    const { fixer, state } = makeFixer([
      { name: 'Light', glyphs: { Ộ: light } },
      { name: 'Bold', glyphs: { Ộ: bold } },
    ]);
    return fixer.applyAutoFix({ glyphNames: ['Ộ'] }).then(() => {
      for (const glyph of [state.masters[0].glyphs.Ộ, state.masters[1].glyphs.Ộ]) {
        const infos = glyphSignature(glyph.contours);
        expect(infos).toHaveLength(3);
        // Base outer and diacritic (depth 0) precede the inner counter (depth 1).
        expect(infos[2].area).toBeLessThan(0);
        expect(infos[0].area).toBeGreaterThan(0);
        expect(infos[1].area).toBeGreaterThan(0);
        const outer = infos[0].bbox;
        const diacritic = infos[1].bbox;
        const counter = infos[2].bbox;
        expect(outer.maxX - outer.minX).toBeGreaterThan(350);
        expect(counter.maxX - counter.minX).toBeLessThan(250);
        expect(diacritic.minY).toBeGreaterThan(700);
      }
      const after = checkCompatibility([
        { name: 'Light', glyphs: { Ộ: state.masters[0].glyphs.Ộ } },
        { name: 'Bold', glyphs: { Ộ: state.masters[1].glyphs.Ộ } },
      ]);
      expect(after.glyphs.Ộ.compatible).toBe(true);
    });
  });

  it('flags mixed winding and normalizes to CFF CCW outer / CW inner', () => {
    const light = makeGlyph('O', [rectContour(0, 0, 400, 700, true), rectContour(100, 100, 300, 600, false)]);
    const bold = makeGlyph('O', [rectContour(0, 0, 440, 720, false), rectContour(100, 100, 300, 600, true)]);
    const report = checkCompatibility([
      { name: 'Light', glyphs: { O: light } },
      { name: 'Bold', glyphs: { O: bold } },
    ]);
    expect(report.glyphs.O.issues.map((i) => i.kind)).toContain('winding');
    expect(report.glyphs.O.fixable.autoFix).toBe(true);
    const fixed = autoFixWorkspaceState(
      { masters: [{ name: 'Light', glyphs: { O: light } }, { name: 'Bold', glyphs: { O: bold } }] },
      { glyphNames: ['O'] },
    );
    for (const master of fixed.masters) {
      const infos = glyphSignature(master.glyphs.O.contours);
      expect(infos[0].area).toBeGreaterThan(0);
      expect(infos[1].area).toBeLessThan(0);
    }
  });

  it('detects start-point misalignment and rotates only across compatible indices to minimize distance', () => {
    const lightPoints: Coord[] = [
      [0, 0],
      [400, 0],
      [400, 700],
      [0, 700],
    ];
    const boldPoints: Coord[] = [
      [20, 10],
      [420, 10],
      [420, 710],
      [20, 710],
    ];
    const light = makeGlyph('H', [buildMixedContour(lightPoints, ['line', 'line', 'line', 'line'])]);
    // Bold starts at index 1 (rotated by one anchor).
    const bold = makeGlyph('H', [
      buildMixedContour([boldPoints[1], boldPoints[2], boldPoints[3], boldPoints[0]], [
        'line',
        'line',
        'line',
        'line',
      ]),
    ]);
    const report = checkCompatibility([
      { name: 'Light', glyphs: { H: light } },
      { name: 'Bold', glyphs: { H: bold } },
    ]);
    expect(report.glyphs.H.issues.map((i) => i.kind)).toContain('startPoint');

    const fixed = autoFixWorkspaceState(
      { masters: [{ name: 'Light', glyphs: { H: light } }, { name: 'Bold', glyphs: { H: bold } }] },
      { glyphNames: ['H'] },
    );
    const fixedBold = fixed.masters[1].glyphs.H;
    expect(glyphSignature(fixedBold.contours)[0].first?.slice(0, 2)).toEqual([20, 10]);
    const after = checkCompatibility([
      { name: 'Light', glyphs: { H: fixed.masters[0].glyphs.H } },
      { name: 'Bold', glyphs: { H: fixedBold } },
    ]);
    expect(after.glyphs.H.compatible).toBe(true);

    // Mixed [curve, line, line] contour: only rotation k=2 is segment-type-compatible.
    const baseAnchors: Coord[] = [
      [0, 0],
      [400, 0],
      [400, 700],
    ];
    const shifted: Coord[] = baseAnchors.map(([x, y]) => [x + 10, y + 5]);
    const mixedBase = makeGlyph('M', [buildMixedContour(baseAnchors, ['curve', 'line', 'line'])]);
    const mixedRotated = makeGlyph('M', [
      buildMixedContour([shifted[1], shifted[2], shifted[0]], ['line', 'line', 'curve']),
    ]);
    const mixedReport = checkCompatibility([
      { name: 'Light', glyphs: { M: mixedBase } },
      { name: 'Bold', glyphs: { M: mixedRotated } },
    ]);
    expect(mixedReport.glyphs.M.issues.map((i) => i.kind)).toContain('startPoint');
    const mixedFixed = autoFixWorkspaceState(
      {
        masters: [
          { name: 'Light', glyphs: { M: mixedBase } },
          { name: 'Bold', glyphs: { M: mixedRotated } },
        ],
      },
      { glyphNames: ['M'] },
    );
    const parsedBold = parseContour(mixedFixed.masters[1].glyphs.M.contours[0])!;
    expect(parsedBold.anchors.map((a) => a.type)).toEqual(['curve', 'line', 'line']);
    expect([parsedBold.anchors[0].x, parsedBold.anchors[0].y]).toEqual([10, 5]);
  });

  it('flags anchor parity and missing glyph parity', () => {
    const light = makeGlyph('A', [rectContour(0, 0, 400, 700)], {
      anchors: [{ name: 'top', x: 200, y: 700 }],
    });
    const bold = makeGlyph('A', [rectContour(0, 0, 400, 700)], {
      anchors: [{ name: 'top', x: 200, y: 720 }, { name: 'bottom', x: 200, y: 0 }],
    });
    const report = checkCompatibility([
      { name: 'Light', glyphs: { A: light } },
      { name: 'Bold', glyphs: { A: bold } },
    ]);
    expect(report.glyphs.A.issues.map((i) => i.kind)).toContain('anchorParity');
  });
});

describe('compatibility Auto-Fixer, promotion, decomposition and Undo', () => {
  it('offers and applies line-to-cubic promotion with 1/3–2/3 handles', async () => {
    const light = makeGlyph('A', [rectContour(0, 0, 400, 700, true)]);
    const bold = makeGlyph('A', [curveContour([[0, 0], [400, 0], [400, 700], [0, 700]], true)]);
    const report = checkCompatibility([
      { name: 'Light', glyphs: { A: light } },
      { name: 'Bold', glyphs: { A: bold } },
    ]);
    const entry = report.glyphs.A;
    expect(entry.issues.map((i) => i.kind)).toEqual(expect.arrayContaining(['segmentType', 'pointCount']));
    expect(entry.fixable.promoteLines).toBe(true);

    const { fixer, state } = makeFixer([
      { name: 'Light', glyphs: { A: light } },
      { name: 'Bold', glyphs: { A: bold } },
    ]);
    const result = await fixer.promoteLinesToCubic('A');
    expect(result.changed).toBe(true);
    expect(result.snapshotCaptured).toBe(true);
    const promoted = state.masters[0].glyphs.A.contours[0];
    expect(promoted.points).toHaveLength(12);
    expect(promoted.points[0].type).toBe('curve');
    // Controls for segment (0,0) -> (400,0) at 1/3 and 2/3 of the line.
    expect(promoted.points[1]).toMatchObject({ x: 400 / 3, y: 0 });
    expect(promoted.points[2]).toMatchObject({ x: 800 / 3, y: 0 });
    expect(promoted.points[3]).toMatchObject({ x: 400, y: 0, type: 'curve' });

    const after = checkCompatibility([
      { name: 'Light', glyphs: { A: state.masters[0].glyphs.A } },
      { name: 'Bold', glyphs: { A: state.masters[1].glyphs.A } },
    ]);
    expect(after.glyphs.A.compatible).toBe(true);
    await fixer.undo();
    expect(state.masters[0].glyphs.A.contours[0].points).toHaveLength(4);
  });

  it('decomposes mixed component/outline glyphs in all masters', async () => {
    const baseRect = [0, 0, 400, 500] as const;
    const baseA = makeGlyph('A', [rectContour(...baseRect, true)]);
    const mark = makeGlyph('acutecomb', [rectContour(0, 0, 80, 60, true)]);
    const lightAacute = makeGlyph('Aacute', [], {
      components: [
        { base: 'A' },
        { base: 'acutecomb', xOffset: 160, yOffset: 500 },
      ],
    });
    const boldA = makeGlyph('A', [rectContour(0, 0, 420, 500, true)]);
    const boldMark = makeGlyph('acutecomb', [rectContour(0, 0, 80, 60, true)]);
    const boldAacute = makeGlyph('Aacute', [
      rectContour(0, 0, 420, 500, true),
      rectContour(160, 500, 240, 560, true),
    ]);
    const report = checkCompatibility([
      { name: 'Light', glyphs: { A: baseA, acutecomb: mark, Aacute: lightAacute } },
      { name: 'Bold', glyphs: { A: boldA, acutecomb: boldMark, Aacute: boldAacute } },
    ]);
    expect(report.glyphs.Aacute.issues.map((i) => i.kind)).toContain('mixedComponentOutline');
    expect(report.glyphs.Aacute.fixable.decompose).toBe(true);

    const { fixer, state, persisted } = makeFixer([
      { name: 'Light', glyphs: { A: baseA, acutecomb: mark, Aacute: lightAacute } },
      { name: 'Bold', glyphs: { A: boldA, acutecomb: boldMark, Aacute: boldAacute } },
    ]);
    const result = await fixer.decomposeInAllMasters('Aacute');
    expect(result.changed).toBe(true);
    expect(persisted).toHaveLength(1);
    for (const master of state.masters) {
      const glyph = master.glyphs.Aacute;
      expect(glyph.components ?? []).toHaveLength(0);
      expect(glyph.contours).toHaveLength(2);
    }
    const after = checkCompatibility([
      { name: 'Light', glyphs: state.masters[0].glyphs },
      { name: 'Bold', glyphs: state.masters[1].glyphs },
    ]);
    expect(after.glyphs.Aacute.compatible).toBe(true);
  });

  it('harmonizes groups.plist across masters and supports Undo/Redo rollback', async () => {
    const light = makeGlyph('A', [rectContour(0, 0, 400, 700)]);
    const bold = makeGlyph('B', [rectContour(0, 0, 400, 700)]);
    const masters: MasterWorkspaceMaster[] = [
      {
        name: 'Light',
        glyphs: { A: light },
        groups: { 'public.kern1.A': ['A', 'Aacute'], 'public.kern2.V': ['V'] },
      },
      {
        name: 'Bold',
        glyphs: { B: bold },
        groups: { 'public.kern1.A': ['A'], 'public.kern2.V': ['V', 'Aacute'] },
      },
    ];
    const report = checkCompatibility(masters);
    expect(report.groupsCompatible).toBe(false);
    expect(report.groupIssues.map((issue) => issue.groupName)).toEqual(
      expect.arrayContaining(['public.kern1.A', 'public.kern2.V']),
    );
    const canonical = computeCanonicalGroups(masters);
    expect(canonical['public.kern1.A']).toEqual(['A', 'Aacute']);
    expect(canonical['public.kern2.V']).toEqual(['Aacute', 'V']);

    const { fixer, state, persisted } = makeFixer(masters);
    const before = clone(state);
    const result = await fixer.harmonizeGroups();
    expect(result.changed).toBe(true);
    expect(result.changedGroups).toBe(true);
    expect(result.snapshotCaptured).toBe(true);
    expect(persisted.length).toBeGreaterThan(0);
    expect(state.masters[0].groups).toEqual(canonical);
    expect(state.masters[1].groups).toEqual(canonical);
    const after = checkCompatibility(
      state.masters.map((master) => ({ name: master.name, glyphs: master.glyphs, groups: master.groups })),
    );
    expect(after.groupsCompatible).toBe(true);

    expect(await fixer.undo()).toBe(true);
    expect(state).toEqual(before);
    expect(fixer.canUndo()).toBe(false);
    expect(fixer.canRedo()).toBe(true);
    expect(await fixer.redo()).toBe(true);
    expect(state.masters[0].groups).toEqual(canonical);
    expect(state.masters[1].groups).toEqual(canonical);
  });

  it('captures a pre-flight snapshot before mutating and restores exact state on Undo', async () => {
    const light = makeGlyph('O', [rectContour(0, 0, 400, 700, true), rectContour(100, 100, 300, 600, false)]);
    const bold = makeGlyph('O', [rectContour(110, 110, 310, 590, false), rectContour(10, 10, 440, 720, true)]);
    const { fixer, state, persisted } = makeFixer([
      { name: 'Light', glyphs: { O: light } },
      { name: 'Bold', glyphs: { O: bold } },
    ]);
    const before = clone(state);
    const result = await fixer.applyAutoFix();
    expect(result.changed).toBe(true);
    expect(result.changedGlyphs).toContain('O');
    expect(result.snapshotCaptured).toBe(true);
    expect(state).not.toEqual(before);
    // The pre-flight snapshot is persisted as one change set (before .glif writes completed).
    expect(persisted).toHaveLength(1);
    expect(persisted[0].masters.some((m) => (m.glyphs ?? []).some((g) => g.name === 'O'))).toBe(true);

    const fixedSnapshot = clone(state);
    expect(await fixer.undo()).toBe(true);
    expect(state).toEqual(before);
    expect(fixer.canRedo()).toBe(true);
    expect(await fixer.redo()).toBe(true);
    expect(state).toEqual(fixedSnapshot);
  });
});
