/** Continuous hexagons too tall for the bed straight print turned on it (geometry/skadis.ts tiltToFit). */
import { beforeAll, describe, expect, it } from 'vitest';
import Module from 'manifold-3d';
import type { Manifold } from 'manifold-3d';
import { meshBounds, type MeshData, type Vec3, type Wasm } from '../src/lib/geometry/kernel';
import { NEW_SKADIS, buildSkadisTile, planSkadis, sanitizeSkadis, skadisTileSpecs, tileBounds, tiltToFit, type SkadisCell, type SkadisOptions } from '../src/lib/geometry/skadis';
import { squareOff } from '../src/lib/geometry/skadisTiles';
import { DEFAULT_BASEPLATE } from '../src/lib/geometry/baseplate';
import { checkPart } from '../src/lib/geometry/printcheck';
import { DEFAULT_DRAWER } from '../src/lib/layout/drawer';
import { DEFAULT_SETUP } from '../src/lib/layout/plan';
import { buildMesh, planPrint } from '../src/lib/project';
import { fingerprint } from '../src/lib/printed';
import '../src/lib/skadisBoardPlan';

let w: Wasm;
beforeAll(async () => { w = await Module(); w.setup(); });
const BED = [{ w: 236, d: 236 }];
const THREE: SkadisCell[] = [[0, 0], [1, 0], [0, 1]];
const opts = (o: Partial<SkadisOptions> = {}) => sanitizeSkadis({ ...NEW_SKADIS, shape: 'hex', continuous: true, tiles: THREE, ...o });
const solid = (m: MeshData): Manifold => w.Manifold.ofMesh(new w.Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices }));
const jobOf = (skadis: SkadisOptions, plateMargin = 10) =>
  planPrint([{ id: 'b', name: 'Board', drawer: { ...DEFAULT_DRAWER, enclosure: 'skadis', skadis }, baseplate: DEFAULT_BASEPLATE, bins: [] }], { ...DEFAULT_SETUP, plateMargin }, { baseplate: true, bins: true });

describe('hexagons turned to fit the bed', () => {
  it('turns a polygon only when it has to', () => {
    const bar = [[0, 0], [240, 0], [240, 20], [0, 20]] as [number, number][];
    expect(tiltToFit(bar, [{ w: 240, d: 40 }])).toBe(0);
    expect(tiltToFit(bar, [{ w: 40, d: 240 }])).toBe(0);
    expect(tiltToFit(bar, [{ w: 200, d: 200 }])).toBe(45);
    expect(tiltToFit(bar, [{ w: 150, d: 150 }])).toBeNull();
  });

  it('gives a 256 mm bed near-regular 200 × 240 mm hexagons at the default margin, however they join', () => {
    for (const join of ['plates', 'snap', 'none'] as const) {
      const p = planSkadis(opts({ join }), BED);
      expect([p.hex!.w, p.hex!.h], join).toEqual([200, 240]);
      expect(p.hex!.h / p.hex!.w / (2 / Math.sqrt(3))).toBeCloseTo(1.04, 2);
    }
  });

  it('prints inside the margin, and stands upright in its place in the view, halves and quarters too', () => {
    for (const o of [opts({ join: 'plates' }), opts({ join: 'snap', ...squareOff({ tiles: THREE }) })]) {
      const job = jobOf(o);
      expect(job.warnings).toEqual([]);
      const enc = job.drawers[0].enclosure!;
      const plan = planSkadis(o, BED);
      const specs = skadisTileSpecs(plan, o);
      expect(specs.some((s) => s.tilt)).toBe(true);
      for (const [i, p] of job.plan.pieces.entries()) {
        const part = job.parts[`piece:${p.id}`];
        const mesh = buildMesh(w, job.meshes[part.meshKey]);
        const b = meshBounds(mesh);
        expect(Math.max(part.w, part.d)).toBeLessThanOrEqual(236);
        for (const k of [0, 1] as const) {
          expect(b.min[k]).toBeGreaterThan(-0.01);
          expect(b.max[k]).toBeLessThan([part.w, part.d][k] + 0.01);
        }
        expect(checkPart(w, mesh).issues.filter((q) => q.severity === 'error')).toEqual([]);
        // As the 3D view places it: by its planned box, turned.
        const turn = (enc.pieceTurns?.[p.id] ?? enc.pieceTurn) as Vec3;
        const corner = w.Manifold.cube([part.w, part.d, part.h]).rotate(turn).boundingBox().min;
        const shown = solid(mesh).rotate(turn).translate(enc.pieceAt[p.id].map((v, k) => v - corner[k]) as Vec3);
        // The same tile built straight, turned over in its place on the wall.
        const at = tileBounds(specs[i]);
        const straight = solid(buildSkadisTile(w, { ...specs[i], tilt: undefined })).rotate([0, 180, 0]).translate([plan.tiles[i].x0 + at.x0 + at.w, plan.tiles[i].y0 + at.y0, at.h + enc.pieceAt[p.id][2]]);
        expect(shown.subtract(straight).volume(), part.name).toBeLessThan(5);
        expect(straight.subtract(shown).volume(), part.name).toBeLessThan(5);
      }
      const placed = job.plates.flatMap((p) => p.placements.map((q) => q.key));
      for (const k of Object.keys(job.parts)) expect(placed).toContain(k);
    }
  });

  it('is the same print straight or turned', () => {
    const [turned, straight] = [10, 8].map((m) => { const j = jobOf(opts(), m); return j.parts['piece:1'].meshKey; });
    expect(turned).not.toBe(straight);
    expect(fingerprint(turned)).toBe(fingerprint(straight));
  });
});
