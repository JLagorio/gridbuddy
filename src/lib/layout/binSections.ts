import type { BinCells, BinSection } from '../geometry/bin';
import { stretchOf } from '../geometry/placement';
import { BASE_TOP, GRID } from '../geometry/spec';

const EPS = 1e-6;

/** The body has clearance at the two outside edges only. Every interior
 * boundary lies halfway between feet, even for partial and half cells. */
function edges(pitches: number[], before: number, after: number): number[] {
  const inset = (GRID - BASE_TOP) / 2;
  let x = before - inset;
  const out = [0];
  for (const pitch of pitches) out.push(x += pitch);
  out[pitches.length] += after - inset;
  const half = out[pitches.length] / 2;
  return out.map((v) => v - half);
}

/** Fewest spans, then least variance in their widths. Each prefix only needs
 * its best path. This also handles unequal cells and long stretched edges. */
function partition(edges: number[], limit: number): number[] | undefined {
  const n = edges.length - 1;
  if (edges[n] - edges[0] <= limit + EPS) return [edges[0], edges[n]];
  const count = Array<number>(n + 1).fill(Infinity);
  const cost = Array<number>(n + 1).fill(Infinity);
  const previous: number[] = [];
  count[0] = cost[0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = i - 1; j >= 0; j--) {
      const length = edges[i] - edges[j];
      if (length > limit + EPS) break;
      const c = cost[j] + length ** 2;
      if (count[j] + 1 < count[i] || (count[j] + 1 === count[i] && c < cost[i] - EPS)) {
        previous[i] = j;
        count[i] = count[j] + 1;
        cost[i] = c;
      }
    }
    if (!Number.isFinite(count[i])) return;
  }
  const cuts = [edges[n]];
  for (let i = n; i > 0; i = previous[i]) cuts.push(edges[previous[i]]);
  return cuts.reverse();
}

/** Try both orientations in every available bed rectangle. A rectangular
 * grid always contains its widest column crossed with its deepest row, so
 * one of these rectangles has to accommodate both maximum spans. */
export function planBinSections(cells: BinCells, areas: readonly { w: number; d: number }[], frontRelief = 0): BinSection[] | undefined {
  const st = stretchOf(cells.stretch);
  const x = edges(cells.x, st.left, st.right);
  const y = edges(cells.y, st.front, st.back);
  // Raised text and codes project past the front wall, without moving the feet.
  y[0] -= frontRelief;
  let best: { xs: number[]; ys: number[]; count: number; seam: number } | undefined;
  for (const a of areas) {
    for (const [w, d] of [[a.w, a.d], [a.d, a.w]]) {
      const xs = partition(x, w);
      const ys = partition(y, d);
      if (!xs || !ys) continue;
      const count = (xs.length - 1) * (ys.length - 1);
      if (count === 1) return;
      const seam = (xs.length - 2) * (y.at(-1)! - y[0]) + (ys.length - 2) * (x.at(-1)! - x[0]);
      if (!best || count < best.count || (count === best.count && seam < best.seam)) best = { xs, ys, count, seam };
    }
  }
  if (!best) return;
  const { xs, ys } = best;
  const cols = xs.length - 1;
  const rows = ys.length - 1;
  const sections: BinSection[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      sections.push({
        col, row, cols, rows,
        x: (xs[col] + xs[col + 1]) / 2, y: (ys[row] + ys[row + 1]) / 2,
        w: xs[col + 1] - xs[col], d: ys[row + 1] - ys[row],
      });
    }
  }
  return sections;
}
