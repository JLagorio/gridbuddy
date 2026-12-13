import { describe, expect, it } from 'vitest';
import { bedOvershoot, bedProblem, binSections, usableBeds } from '../src/lib/bedfit';
import { DEFAULT_BIN, type BinOptions } from '../src/lib/geometry/bin';
import { DEFAULT_SETUP, cleanSetup } from '../src/lib/layout/plan';
import { assemblyMaps, baseSpec, DEFAULT_PROJECT, planJob, type ProjectState } from '../src/lib/project';
import { drawerAssemblies } from '../src/lib/export/step';
import { partId } from '../src/lib/printed';

const setup = { ...DEFAULT_SETUP, printerId: 'custom', bedW: 356, bedD: 356, splitBins: true };
const bin = (unitsX = 14, unitsY = 14): BinOptions => ({ ...DEFAULT_BIN, unitsX, unitsY });
const project: ProjectState = {
  ...DEFAULT_PROJECT,
  setup,
  drawer: { ...DEFAULT_PROJECT.drawer, mode: 'grid', gridX: 14, gridY: 14, haveBaseplate: true },
  bins: [{ id: 'wide', x: 0, y: 0, opts: bin() }],
  include: { baseplate: false, bins: true },
};

describe('split oversized bins', () => {
  it('keeps one editable 14 × 14 bin and packs four equal, individually downloadable sections on an 8 × 8 bed', () => {
    const job = planJob(project);
    expect(job.warnings).toEqual([]);
    expect(job.plates).toHaveLength(4);
    const keys = job.plates.flatMap((pl) => pl.placements.map((p) => p.key));
    expect(new Set(keys).size).toBe(4);
    expect(new Set(keys.map((k) => job.parts[k].meshKey)).size).toBe(4);
    for (const k of keys) {
      const part = job.parts[k];
      expect(part).toMatchObject({ kind: 'bin', bin: 'wide', w: 293.75, d: 293.75 });
      const spec = baseSpec(job.meshes[part.meshKey]);
      expect(spec).toMatchObject({ kind: 'bin', opts: { unitsX: 14, unitsY: 14 }, section: { cols: 2, rows: 2 } });
      expect(planJob(project, { onlyParts: [partId(part)] }).plates.flatMap((pl) => pl.placements.map((p) => p.key))).toEqual([k]);
    }
    const [assembly] = drawerAssemblies(job, [{ ...project, name: 'Bins', id: '' }]);
    expect(assembly.items.map((p) => p.transform.slice(9, 11))).toEqual([[0.25, 0.25], [294, 0.25], [0.25, 294], [294, 294]]);
    const map = Object.values(assemblyMaps(job)).join('');
    for (const k of keys) expect(map).toContain(job.parts[k].name);
    expect(map).toContain('Plate 4');
  });

  it('uses the fewest even cell groups and the full 42 mm pitch between interior seams', () => {
    const sections = binSections(bin(17, 2), null, usableBeds(setup))!;
    expect(sections).toHaveLength(3);
    expect(sections.map((s) => Math.round(s.w / 42)).sort()).toEqual([5, 6, 6]);
    expect(sections.map((s) => s.w).reduce((a, b) => a + b)).toBe(17 * 42 - 0.5);
    expect(sections[1].w % 42).toBe(0);
    for (const [i, s] of sections.entries()) {
      if (i) expect(s.x - s.w / 2).toBe(sections[i - 1].x + sections[i - 1].w / 2);
      expect(s.d).toBe(83.5);
    }
  });

  it('keeps the one-piece workflow unless enabled and still checks height, separate lids and containers', () => {
    const beds = usableBeds(cleanSetup(setup));
    expect(bedOvershoot(bin(), null, beds)).toBe(0);
    expect(bedProblem(bin(), null, beds)).toBeNull();
    expect(bedOvershoot(bin(), null, usableBeds({ ...setup, splitBins: false }))).toBeGreaterThan(0);
    expect(binSections(bin(8, 8), null, beds)).toBeUndefined();
    expect(bedOvershoot({ ...bin(), heightUnits: 20 }, null, usableBeds({ ...setup, maxH: 100 }))).toBeGreaterThan(0);
    expect(bedProblem({ ...bin(), lid: true }, null, beds)).toMatch(/lid/);
    expect(binSections({ ...bin(), container: 'vase' }, null, beds)).toBeUndefined();
    expect(binSections(bin(), null, [{ w: 40, d: 40, h: 250, splitBins: true }])).toBeUndefined();
  });

  it('uses rotation, partial and half cells, stretch and a taller printer when necessary', () => {
    const cells = { x: [21, 21, 21, 21, 14], y: [21], half: true, stretch: { left: 4, front: 0, right: 0, back: 0 } };
    const beds = usableBeds({ ...setup, bedW: 55, bedD: 85, printers: [{ ...setup, maxH: 10 }] });
    const sections = binSections(bin(5, 1), cells, beds)!;
    expect(sections.map((s) => s.w)).toEqual([45.75, 55.75]);
    expect(sections[0].d).toBe(20.5);
    expect(binSections(bin(5, 1), cells, usableBeds({ ...setup, bedW: 55, bedD: 85, printers: [setup] }))).toBeUndefined();
  });
});
