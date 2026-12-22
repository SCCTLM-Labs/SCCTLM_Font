type Pt = readonly [number, number];

const TOLERANCE = 1;

function distanceToSegment([px, py]: Pt, [ax, ay]: Pt, [bx, by]: Pt): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/**
 * True when `inner` lies completely inside `outer`, i.e. it is a counter (or an island in one).
 * Shapes that only overlap are not nested: each keeps the outer direction, so the overlap stays
 * black and is merged on export. Touching the boundary is allowed.
 */
export function isNestedIn(inner: readonly Pt[], outer: readonly Pt[]): boolean {
  let strictlyInside = false;
  for (let i = 0; i < inner.length; i++) {
    const a = inner[i]!;
    const b = inner[(i + 1) % inner.length]!;
    // Sample along the edges too: an edge can leave the shape while both its ends are inside.
    for (let s = 0; s < 8; s++) {
      const p: Pt = [a[0] + ((b[0] - a[0]) * s) / 8, a[1] + ((b[1] - a[1]) * s) / 8];
      let inside = false;
      let onEdge = false;
      for (let k = 0, j = outer.length - 1; k < outer.length; j = k++) {
        const u = outer[k]!;
        const v = outer[j]!;
        if (distanceToSegment(p, u, v) <= TOLERANCE) onEdge = true;
        if (u[1] > p[1] !== v[1] > p[1] && p[0] < ((v[0] - u[0]) * (p[1] - u[1])) / (v[1] - u[1]) + u[0]) inside = !inside;
      }
      if (onEdge) continue;
      if (!inside) return false;
      strictlyInside = true;
    }
  }
  return strictlyInside;
}
