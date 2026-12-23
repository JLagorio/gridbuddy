import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SKADIS } from '../src/lib/geometry/skadisOptions';
import { planSkadis } from '../src/lib/geometry/skadis';
import { skadisAreas } from '../src/lib/enclosures';
import { DEFAULT_SETUP } from '../src/lib/layout/plan';
import { boardSettings } from '../src/state/wallPlanner';
import { useStore } from '../src/state/store';
import { count } from '../src/lib/units';

/** Boards sized to a space (project setup, the wall planner) get the same even slots and snap connectors as boards built from tiles. */
describe('new boards sized to a space', () => {
  beforeEach(() => useStore.getState().resetAll());

  it('the wall planner’s first board is continuous with snap connectors; later ones follow the last board', () => {
    expect(boardSettings()).toMatchObject({ join: 'snap', continuous: true });
    useStore.getState().addDrawer(undefined, { skadis: true });
    useStore.getState().setDrawer({ skadis: { ...DEFAULT_SKADIS, join: 'tabs' } });
    expect(boardSettings()).toMatchObject({ join: 'tabs' });
  });

  it('no column of slots is left out at a vertical seam', () => {
    const plan = (continuous: boolean) => planSkadis({ ...DEFAULT_SKADIS, width: 560, height: 560, join: 'snap', continuous }, skadisAreas(DEFAULT_SETUP));
    const even = plan(true);
    expect(even.tiles.length).toBeGreaterThan(1);
    expect(even.slots).toBeGreaterThan(plan(false).slots);
  });

  it('counts one of a thing in the singular', () => {
    expect([count(1, 'tile'), count(2, 'tile'), count(0, 'plate'), count(1, 'entry', 'entries')]).toEqual(['1 tile', '2 tiles', '0 plates', '1 entry']);
  });
});
