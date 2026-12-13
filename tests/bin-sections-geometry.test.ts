import { beforeAll, describe, expect, it } from 'vitest';
import Module from 'manifold-3d';
import { buildBin, binTotalHeight, DEFAULT_BIN, type BinOptions, type BinSection } from '../src/lib/geometry/bin';
import { BASE_HEIGHT } from '../src/lib/geometry/spec';
import { meshBounds, translateMesh, type Wasm } from '../src/lib/geometry/kernel';
import { meshVolume } from '../src/lib/geometry/volume';
import { meshTopology } from '../src/lib/geometry/printcheck';
import { splitByRoles } from '../src/lib/geometry/colourRegions';

let w: Wasm;
beforeAll(async () => {
  w = await Module();
  w.setup();
});

describe('printable sections of one open bin', () => {
  it('makes a closed 7×7 print at the corner of a 14×14 bin', () => {
    const opts = { ...DEFAULT_BIN, unitsX: 14, unitsY: 14 };
    const side = 7 * 42 - 0.25;
    const mesh = buildBin(w, opts, null, { x: -side / 2, y: -side / 2, w: side, d: side, col: 0, row: 0, cols: 2, rows: 2 });
    const t = meshTopology(mesh);
    expect(t).toMatchObject({ finite: true, openEdges: 0, badEdges: 0, degenerate: 0 });
    expect(t.components).toHaveLength(1);
    expect(t.bounds.min).toEqual([-side / 2, -side / 2, 0]);
    expect(t.bounds.max).toEqual([side / 2, side / 2, binTotalHeight(opts)]);
  });

  it('preserves the entire volume across four prints, with both interior edges open', () => {
    const opts = { ...DEFAULT_BIN, unitsX: 4, unitsY: 4 };
    const side = 2 * 42 - 0.25;
    let total = 0;
    for (const row of [0, 1]) for (const col of [0, 1]) {
      const x = (col - 0.5) * side;
      const y = (row - 0.5) * side;
      const mesh = buildBin(w, opts, null, { x, y, w: side, d: side, col, row, cols: 2, rows: 2 });
      const t = meshTopology(mesh);
      expect(t).toMatchObject({ finite: true, openEdges: 0, badEdges: 0, degenerate: 0 });
      expect(t.components).toHaveLength(1);
      // Above the floor, all vertices are confined to the assembled perimeter.
      const p = mesh.positions;
      let nearest = Infinity;
      for (let i = 0; i < p.length; i += 3) {
        if (p[i + 2] > BASE_HEIGHT + 0.01) nearest = Math.min(nearest, Math.max(Math.abs(p[i] + x), Math.abs(p[i + 1] + y)));
      }
      expect(nearest).toBeGreaterThan(side - 6);
      total += t.volume;
    }
    expect(total / meshVolume(buildBin(w, opts))).toBeCloseTo(1, 5);
  });

  it('leaves an interior section with only the floor and feet, even when printing by feature', () => {
    const opts = { ...DEFAULT_BIN, unitsX: 3, unitsY: 3 };
    const section = { x: 0, y: 0, w: 42, d: 42, col: 1, row: 1, cols: 3, rows: 3 };
    const part = translateMesh(buildBin(w, opts, null, section), 21, 21, 0);
    expect(meshBounds(part)).toEqual({ min: [0, 0, 0], max: [42, 42, BASE_HEIGHT] });
    const split = splitByRoles(w, part, { kind: 'bin', key: 'center', opts, section });
    expect([split.role, ...split.overlays!.map((o) => o.role)].sort()).toEqual(['binFeet', 'binFloor']);
    expect(meshVolume(split)).toBeCloseTo(meshVolume(part), 1);
  });

  it('retains the original corner magnet holes, divider and stretched hollow feet', () => {
    const opts: BinOptions = { ...DEFAULT_BIN, unitsX: 3, unitsY: 1, holes: 'magnets', holeCorners: true, divX: 2, base: 'lite' };
    const cells = { x: [42, 42, 25], y: [42], stretch: { left: 5, right: 0, front: 0, back: 0 } };
    const left = 5 + 42 - 0.25;
    const right = 42 + 25 - 0.25;
    const row = { row: 0, rows: 1, cols: 2, y: 0, d: 41.5 };
    const a = buildBin(w, opts, cells, { ...row, x: -right / 2, w: left, col: 0 });
    const b = buildBin(w, opts, cells, { ...row, x: left / 2, w: right, col: 1 });
    expect(meshBounds(a).max[0]).toBeCloseTo(left / 2);
    expect(meshBounds(b).min[0]).toBeCloseTo(-right / 2);
    expect(meshVolume(a) + meshVolume(b)).toBeCloseTo(meshVolume(buildBin(w, opts, cells)), 1);
  });

  it('cuts shadow inlays with the body and moves them to section coordinates', () => {
    const opts: BinOptions = {
      ...DEFAULT_BIN, unitsX: 2, interior: 'cutouts', shadowFloor: true,
      cutouts: [{ toolId: 't', name: 'Tool', x: 0, y: 0, rotation: 0, depth: 8, clearance: 0, notches: [],
        outline: [[-10, -5], [10, -5], [10, 5], [-10, 5]] }],
    };
    const whole = buildBin(w, opts);
    for (const col of [0, 1]) {
      const section: BinSection = { x: (col - 0.5) * 41.75, y: 0, w: 41.75, d: 41.5, col, row: 0, cols: 2, rows: 1 };
      const mesh = buildBin(w, opts, null, section);
      expect(mesh.overlays).toHaveLength(1);
      const overlay = mesh.overlays![0];
      expect(overlay.role).toBe('shadow');
      expect(meshVolume(overlay) * 2).toBeCloseTo(meshVolume(whole.overlays![0]), 3);
      const b = meshBounds(overlay);
      expect(b.min[0] + section.x).toBeCloseTo(col ? 0 : -10);
      expect(b.max[0] + section.x).toBeCloseTo(col ? 10 : 0);
    }
  });
});
