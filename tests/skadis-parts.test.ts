import { beforeAll, describe, expect, it } from 'vitest';
import Module from 'manifold-3d';
import type { MeshData, Wasm } from '../src/lib/geometry/kernel';
import { checkPart } from '../src/lib/geometry/printcheck';
import {
  HEX_PARTS,
  NEW_SKADIS,
  SKADIS,
  boardSlots,
  buildSkadisSnap,
  buildSkadisTile,
  patternSlot,
  planSkadis,
  plannedSkadis,
  sanitizeSkadis,
  skadisSnapPart,
  skadisTileSpecs,
  tileBounds,
  type SkadisCell,
  type SkadisOptions,
} from '../src/lib/geometry/skadis';
import { squareOff } from '../src/lib/geometry/skadisTiles';
import { useStore } from '../src/state/store';
import { addTile, removeTile, squareOffTiles } from '../src/state/skadisTiles';

let w: Wasm;
beforeAll(async () => {
  w = await Module();
  w.setup();
});
const BED = [{ w: 236, d: 236 }];
const opts = (o: Partial<SkadisOptions> = {}) => plannedSkadis(sanitizeSkadis({ ...NEW_SKADIS, join: 'snap', shape: 'hex', ...o }));
const THREE: SkadisCell[] = [[0, 0], [1, 0], [0, 1]];
const squared = (o: Partial<SkadisOptions> = {}, tiles = THREE) => opts({ ...o, ...squareOff({ tiles }) });
const solid = (m: MeshData) => w.Manifold.ofMesh(new w.Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices }));
const area = (p: [number, number][]) => Math.abs(p.reduce((s, a, i) => s + a[0] * p[(i + 1) % p.length][1] - a[1] * p[(i + 1) % p.length][0], 0)) / 2;

describe('even snap connectors', () => {
  const block: SkadisCell[] = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c): SkadisCell => [c, r]));
  it('are 40 mm apart along every seam, through every crossing, at any tile size and pattern', () => {
    for (const pattern of ['skadis', 'square'] as const)
      for (const [tileSize, tileHeight] of [[0, 0], [80, 0], [100, 0], [100, 80], [120, 160], [200, 0]]) {
        const o = opts({ shape: 'rect', pattern, tileSize, tileHeight, tiles: block });
        const p = planSkadis(o, BED);
        for (const axis of [0, 1] as const)
          for (const at of axis ? p.seamsY : p.seamsX) {
            const on = p.joints.filter((j) => (axis ? j.y : j.x) === at).map((j) => (axis ? j.x : j.y)).sort((a, b) => a - b);
            expect(new Set(on.slice(1).map((v, i) => v - on[i])), `${pattern} ${tileSize}×${tileHeight} seam at ${at}`).toEqual(new Set([40]));
          }
      }
  });

  it('are at the same places on every inside tile, so any fits anywhere', () => {
    const five: SkadisCell[] = Array.from({ length: 25 }, (_, k) => [k % 5, Math.floor(k / 5)]);
    for (const o of [opts({ shape: 'rect', tileSize: 100, numbers: false, tiles: five }), opts({ numbers: false, tiles: five })]) {
      const p = planSkadis(o, BED);
      const inside = skadisTileSpecs(p, o).filter((_, i) => five[i].every((v) => v > 0 && v < 4));
      expect(inside).toHaveLength(9);
      const kinds = inside.map((s) => JSON.stringify([s.outline, [...s.slots].sort(), [...s.pockets].sort(), s.mounts]));
      expect(new Set(kinds).size).toBe(1);
    }
  });

  it('hold every side two hexagons share, two on an upright one and one on a slanted one', () => {
    const p = planSkadis(opts({ tiles: [[0, 0], [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]], tileSize: 160 }), BED);
    expect(p.hex).toMatchObject({ w: 160, h: 160 });
    expect(p.joints.filter((j) => j.seam === 'x')).toHaveLength(4 * 2);
    expect(p.joints.filter((j) => j.seam === 'y')).toHaveLength(8);
    expect(p.warnings).toEqual([]);
  });
});

describe('half hexagons', () => {
  it('square off any shape into a whole rectangle', () => {
    for (const tiles of [[[0, 0]], THREE, [[0, 0], [0, 1], [-1, 2], [2, 0]], [[0, 0], [1, 1]]] as SkadisCell[][]) {
      const o = squared({}, tiles);
      const p = planSkadis(o, BED);
      expect(p.hex!.polys!.reduce((s, q) => s + area(q), 0)).toBeCloseTo(p.W * p.H, 0);
      for (const t of tiles) expect(o.tiles).toContainEqual(t);
      // Again changes nothing.
      expect(squareOff(o)).toEqual({ tiles: o.tiles, parts: o.parts });
    }
  });

  it('keep the slots even right across the board: only its border and its screws take any', () => {
    for (const standoff of ['posts', 'none'] as const) {
      const o = squared({ standoff });
      const p = planSkadis(o, BED);
      const have = new Set(boardSlots(p, o).map((s) => s.map(Math.round).join()));
      const [ox, oy] = p.grid!.origin;
      let missing = 0;
      for (let i = -20; i < 40; i++)
        for (let j = -20; j < 40; j++) {
          const [x, y] = [ox + 20 * i, oy + 20 * j];
          if (!patternSlot('skadis', i, j) || x < 12.6 || x > p.W - 12.6 || y < 17.7 || y > p.H - 17.7) continue;
          if (!have.has([x, y].map(Math.round).join())) missing++;
        }
      expect(missing).toBe(0);
    }
  });

  it('build as printable solids their connectors fit, with every slot open and every piece held', () => {
    for (const o of [squared(), squared({ pattern: 'square', standoff: 'spacers' }, [[0, 0], [0, 1]])]) {
      const p = planSkadis(o, BED);
      const specs = skadisTileSpecs(p, o);
      const tiles = specs.map((s, i) => {
        // Straight, as its coordinates are: the bed's turn is tests/skadis-tilt.test.ts's.
        const mesh = buildSkadisTile(w, { ...s, tilt: undefined });
        expect(checkPart(w, mesh).issues.filter((q) => q.severity === 'error')).toEqual([]);
        expect(solid(mesh).decompose()).toHaveLength(1);
        expect(s.mounts.some((m) => m.screw), `screw in ${o.parts?.[String(o.tiles[i])] ?? 'whole'}`).toBe(true);
        expect(s.pockets.length).toBeGreaterThan(0);
        for (const m of s.mounts) for (const [x, y] of s.pockets) expect(Math.max(Math.abs(m.x - x), Math.abs(m.y - y))).toBeGreaterThan(10 + 5);
        const b = tileBounds(s);
        return solid(mesh).mirror([1, 0, 0]).translate([p.tiles[i].x0 + b.x0 + b.w, p.tiles[i].y0 + b.y0, 0]);
      });
      for (let i = 0; i < tiles.length; i++) for (let j = 0; j < i; j++) expect(tiles[i].intersect(tiles[j]).volume()).toBeLessThan(0.05);
      const board = w.Manifold.union(tiles);
      const snap = solid(buildSkadisSnap(w, skadisSnapPart()));
      for (const j of p.joints) expect(board.intersect(snap.translate([j.x - 9.95, j.y - 9.95, o.thickness - SKADIS.snap.t])).volume()).toBeLessThan(0.01);
      // Every slot goes right through, across the tiles it's on.
      const peg = w.Manifold.cube([5, 10, 9], true);
      const open = boardSlots(p, o).map(([x, y]) => peg.translate([x, y, 2.5]));
      expect(board.intersect(w.Manifold.union(open)).volume()).toBeLessThan(0.01);
    }
  });

  it('every part has a screw and prints, on its own beside a whole one', () => {
    for (const part of HEX_PARTS) {
      const at: SkadisCell = part.endsWith('left') ? [1, 0] : part.endsWith('right') ? [-1, 0] : [1, 0];
      const o = opts({ tiles: [[0, 0], at], parts: { [String(at)]: part } });
      const spec = skadisTileSpecs(planSkadis(o, BED), o)[1];
      expect(spec.mounts.some((m) => m.screw), part).toBe(true);
      expect(checkPart(w, buildSkadisTile(w, spec)).issues.filter((q) => q.severity === 'error'), part).toEqual([]);
    }
  });

  it('only cut hexagons that meet, and drop parts with no tile', () => {
    expect(sanitizeSkadis({ tiles: [[0, 0]], parts: { '0,0': 'left', '4,4': 'left', '0,1': 'nonsense' } }).parts).toEqual({ '0,0': 'left' });
    expect(plannedSkadis(sanitizeSkadis({ ...NEW_SKADIS, parts: { '0,0': 'left' } })).parts).toBeUndefined();
  });

  it('are added, squared off and taken away in the editor, attachments staying on their slots', () => {
    const s = () => useStore.getState();
    s().resetAll();
    s().addDrawer(undefined, { skadis: true });
    s().setDrawer({ skadis: { ...s().drawer.skadis, shape: 'hex' }, attachments: [{ id: 'a', type: 'hook', x: 80, y: 80 } as never] });
    const spot = () => {
      const p = planSkadis(plannedSkadis(sanitizeSkadis(s().drawer.skadis)), BED);
      const a = s().drawer.attachments![0];
      return [a.x - p.grid!.origin[0], a.y - p.grid!.origin[1]];
    };
    const before = spot();
    addTile([-1, 0], 'right');
    expect(sanitizeSkadis(s().drawer.skadis).parts).toEqual({ '-1,0': 'right' });
    expect(spot()).toEqual(before);
    squareOffTiles();
    expect(spot()).toEqual(before);
    removeTile([-1, 0]);
    expect(sanitizeSkadis(s().drawer.skadis).parts).not.toHaveProperty('-1,0');
    expect(spot()).toEqual(before);
  });
});
