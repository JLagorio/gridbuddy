import { beforeAll, describe, expect, it } from 'vitest';
import Module from 'manifold-3d';
import type { MeshData, Wasm } from '../src/lib/geometry/kernel';
import { meshBounds } from '../src/lib/geometry/kernel';
import { DEFAULT_BASEPLATE } from '../src/lib/geometry/baseplate';
import { DEFAULT_DRAWER } from '../src/lib/layout/drawer';
import { DEFAULT_SETUP } from '../src/lib/layout/plan';
import { assemblyMaps, buildMesh, planPrint, plateContents, type NamedDrawer } from '../src/lib/project';
import { billOfMaterials } from '../src/lib/bom';
import { checkPart } from '../src/lib/geometry/printcheck';
import {
  DEFAULT_SKADIS,
  NEW_SKADIS,
  SKADIS,
  buildSkadisSnap,
  buildSkadisTile,
  planSkadis,
  plannedSkadis,
  sanitizeSkadis,
  skadisSnapPart,
  skadisTileSpecs,
  snapOutline,
  tileBounds,
  type SkadisOptions,
} from '../src/lib/geometry/skadis';
import '../src/lib/geometry/skadisTiles';

let w: Wasm;
beforeAll(async () => {
  w = await Module();
  w.setup();
});

const BED = [{ w: 236, d: 236 }];
const opts = (o: Partial<SkadisOptions> = {}) => sanitizeSkadis({ ...DEFAULT_SKADIS, join: 'snap', ...o });
/** 2 × 2 tiles of 120 mm, slots running on across the seams. */
const FOUR = opts({ ...NEW_SKADIS, join: 'snap', tileSize: 120, tiles: [[0, 0], [1, 0], [0, 1], [1, 1]] });
/** Hexagons as large as a 256 mm bed takes with an 8 mm margin, one on each kind of side. */
const BED_8 = [{ w: 240, d: 240 }];
const BIG_HEX = opts({ ...NEW_SKADIS, join: 'snap', shape: 'hex', tileSize: 0, tiles: [[0, 0], [1, 0], [0, 1]] });
const solid = (m: MeshData) => w.Manifold.ofMesh(new w.Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices }));
const drawer = (skadis: SkadisOptions): NamedDrawer => ({
  id: 'b',
  name: 'Board',
  drawer: { ...DEFAULT_DRAWER, enclosure: 'skadis', skadis } as NamedDrawer['drawer'],
  baseplate: DEFAULT_BASEPLATE,
  bins: [],
});

describe('Skådis snap connectors', () => {
  it('are the measured clover: 20 mm, 3.5 thick, 5 mm bites and lobes with 2.5 mm corners', () => {
    const pts = snapOutline(10, 10);
    expect(pts).toHaveLength(88);
    const has = (x: number, y: number) => expect(pts.some((p) => Math.hypot(p[0] - x, p[1] - y) < 1e-3)).toBe(true);
    for (const [x, y] of [[7.5, 0], [12.5, 0], [10, 5], [15, 10], [17.5, 0], [20, 2.5], [19.2678, 0.7322], [8.2322, 4.2678], [0, 7.5], [5, 10]]) has(x, y);
    // As printed: 0.05 mm smaller round the outside, the hole 0.1 mm larger on the radius.
    const b = meshBounds(buildSkadisSnap(w, skadisSnapPart()));
    expect(b.max[0] - b.min[0]).toBeCloseTo(19.9, 3);
    expect(b.max[1] - b.min[1]).toBeCloseTo(19.9, 3);
    expect(b.max[2] - b.min[2]).toBeCloseTo(3.5, 3);
  });

  it('go every 40 mm along the seams of a standard board, clear of the slots', () => {
    const plan = planSkadis(FOUR, BED);
    expect(plan.warnings).toEqual([]);
    expect(plan.joints.every((j) => j.kind === 'plate')).toBe(true);
    const up = plan.joints.filter((j) => j.seam === 'x').map((j) => j.y).sort((a, b) => a - b);
    expect(up).toEqual([20, 60, 100, 140, 180, 220]);
    expect(plan.joints).toHaveLength(12);
  });

  it('fit the pocket the tiles make together, touching nothing', () => {
    for (const o of [FOUR, opts({ width: 400, height: 300 }), opts({ ...NEW_SKADIS, join: 'snap', shape: 'hex', tileSize: 150, tiles: [[0, 0], [1, 0]] }), BIG_HEX]) {
      const plan = planSkadis(o, o === BIG_HEX ? BED_8 : BED);
      const specs = skadisTileSpecs(plan, o);
      expect(plan.joints.length).toBeGreaterThan(0);
      // Tiles as they lie face down on the wall's axes: the build mirrors x.
      const tiles = specs.map((spec, i) => {
        const m = solid(buildSkadisTile(w, spec)).mirror([1, 0, 0]);
        // By its outline, as built: a slot can cut away the very tip of a corner.
        const at = tileBounds(spec);
        return m.translate([plan.tiles[i].x0 + at.x0 + at.w, plan.tiles[i].y0 + at.y0, 0]);
      });
      const board = w.Manifold.union(tiles);
      const snap = solid(buildSkadisSnap(w, skadisSnapPart()));
      const nominal = w.Manifold.extrude([snapOutline(0, 0)], SKADIS.snap.t).volume();
      for (const j of plan.joints) {
        const at = snap.translate([j.x - 9.95, j.y - 9.95, o.thickness - SKADIS.snap.t]);
        expect(board.intersect(at).volume()).toBeLessThan(0.01);
        // The post stands in its middle, and all four lugs: the pocket's square less the clover is solid (but its corners' rounding and any seam).
        const box = w.Manifold.cube([20, 20, SKADIS.snap.t]).translate([j.x - 10, j.y - 10, o.thickness - SKADIS.snap.t]);
        const post = SKADIS.snap.t * 12 * 2.5 ** 2 * Math.sin(Math.PI / 12);
        expect(board.intersect(box).volume()).toBeCloseTo(400 * SKADIS.snap.t - nominal + post, 1);
      }
    }
  });

  it('hold 200 × 240 mm hexagons on all six sides, clear of every slot, halves too', () => {
    const plan = planSkadis(BIG_HEX, BED_8);
    expect([plan.hex!.w, plan.hex!.h]).toEqual([200, 240]);
    expect(plan.warnings).toEqual([]);
    // Three on the upright side, two on each slanted one.
    expect(plan.joints).toHaveLength(7);
    // As large with the default 10 mm margin, turned on the plate.
    expect(plan.hex!.tilts?.some(Boolean) ?? false).toBe(false);
    expect(planSkadis(BIG_HEX, BED).hex).toMatchObject({ h: 240, tilts: [45, 45, 45] });
    const { slotW, slotL, chamfer } = plannedSkadis(BIG_HEX);
    for (const j of plan.joints)
      for (const [x, y] of plan.hex!.usable!) {
        const gap = Math.hypot(Math.max(0, Math.abs(x - j.x) - 10), Math.max(0, Math.abs(y - j.y) - 10 - (slotL - slotW) / 2)) - slotW / 2;
        expect(gap).toBeGreaterThanOrEqual(chamfer + 1.1 - 0.01);
      }
    const cut = opts({ ...BIG_HEX, tiles: [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]], parts: { '-1,0': 'right', '0,-1': 'top' } });
    const halves = planSkadis(cut, BED_8);
    expect(halves.warnings).toEqual([]);
    for (const t of [4, 5]) expect(halves.hex!.tilePockets![t - 1].length).toBeGreaterThan(0);
    for (const spec of skadisTileSpecs(halves, cut)) expect(solid(buildSkadisTile(w, spec)).decompose()).toHaveLength(1);
    const job = planPrint([drawer(BIG_HEX)], { ...DEFAULT_SETUP, plateMargin: 8 }, { baseplate: true, bins: true });
    expect(job.warnings).toEqual([]);
    for (const p of Object.values(job.parts)) expect(checkPart(w, buildMesh(w, job.meshes[p.meshKey])).issues.filter((i) => i.severity === 'error'), p.name).toEqual([]);
  });

  it('never overlap each other or a slot, whatever the pattern, and tiles stay printable', () => {
    for (const continuous of [false, true])
      for (const pattern of ['skadis', 'square', 'dense'] as const)
        for (const pitch of [20, 28, 40]) {
          const o = plannedSkadis(opts({ ...FOUR, continuous, pattern, pitch, tileSize: 160 }));
          const { joints } = planSkadis(o, BED);
          joints.forEach((a, i) => joints.slice(i + 1).forEach((b) => expect(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))).toBeGreaterThanOrEqual(20)));
        }
    for (const s of skadisTileSpecs(planSkadis(FOUR, BED), FOUR)) expect(solid(buildSkadisTile(w, s)).decompose()).toHaveLength(1);
  });

  it('print with the board, in the parts list and the assembly steps', () => {
    const job = planPrint([drawer(FOUR)], DEFAULT_SETUP, { baseplate: true, bins: true });
    const snaps = Object.values(job.parts).filter((p) => p.key.startsWith('snapconnector:'));
    expect(snaps).toHaveLength(12);
    expect(billOfMaterials(job, () => undefined).parts.enclosure).toMatchObject({ skadisSnap: 12 });
    expect(JSON.stringify(assemblyMaps(job))).toMatch(/12 snap connectors/);
    for (const p of Object.values(job.parts)) expect(checkPart(w, buildMesh(w, job.meshes[p.meshKey])).issues.filter((i) => i.severity === 'error'), p.name).toEqual([]);
  });

  it('give way to plates where they cannot go, and leave other boards as they were', () => {
    expect(plannedSkadis(opts({ thickness: 4 })).join).toBe('plates');
    expect(plannedSkadis(opts({ thickness: 4.7 })).join).toBe('snap');
    const old = opts({ join: 'both', width: 400, height: 300 });
    for (const s of skadisTileSpecs(planSkadis(old, BED), old)) expect(s).not.toHaveProperty('snap');
  });

  it('are the only joints hexagons have: saved ones with plates or tabs snap too, or are not joined, and it says why', () => {
    for (const join of ['both', 'tabs', 'plates', 'snap'] as const) {
      const job = planPrint([drawer({ ...BIG_HEX, join })], DEFAULT_SETUP, { baseplate: true, bins: true });
      expect(Object.keys(job.parts).filter((k) => k.startsWith('snapconnector:'))).toHaveLength(7);
      expect(Object.keys(job.parts).filter((k) => k.startsWith('jointplate:'))).toEqual([]);
      expect(job.warnings).toEqual([]);
    }
    for (const [o, why] of [[{ thickness: 4 }, /too thin for snap/], [{ pattern: 'dense' }, /dense pattern/]] as [Partial<SkadisOptions>, RegExp][]) {
      const warned = (join: SkadisOptions['join']) => planPrint([drawer(opts({ ...BIG_HEX, ...o, join }))], DEFAULT_SETUP, { baseplate: true, bins: true }).warnings.join();
      expect(plannedSkadis(opts({ ...BIG_HEX, ...o })).join).toBe('none');
      expect(warned('plates')).toMatch(why);
      expect(warned('none')).toBe('');
    }
  });

  it('are listed once with their number on the plate, not one by one', () => {
    const job = planPrint([drawer(FOUR)], DEFAULT_SETUP, { baseplate: true, bins: true });
    const n = Object.keys(job.parts).filter((k) => k.includes('snapconnector:')).length;
    expect(n).toBeGreaterThan(1);
    expect(job.plates.flatMap((p) => plateContents(job, p))).toContain(`${n} × Snap connector`);
  });
});
