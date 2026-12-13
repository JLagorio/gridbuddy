import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { BinGridEditor } from '../src/components/BinGridEditor';
import { maxUnitsAlong, rectFitsBed, usableBeds } from '../src/lib/bedfit';
import { fitResize, resizeTarget } from '../src/lib/binLayout';
import { MAX_CELLS } from '../src/lib/geometry/placement';
import { computeLayout } from '../src/lib/layout/drawer';
import { binsInCells } from '../src/lib/myBins';
import { configureStandalone } from '../src/state/standalone';
import { projectFile, useStore } from '../src/state/store';

const state = () => useStore.getState();

// The drag-and-drop overlay subscribes to a browser-only store.
vi.mock('../src/components/gridLayers', () => ({ useGridLayers: () => [] }));

beforeEach(() => {
  state().resetAll();
  state().setSetup({ printerId: 'custom', bedW: 356, bedD: 356, plateMargin: 10, splitBins: true });
});

it('draws an oversized bin, preserves its footprint in My bins and reloads the project with splitting enabled', () => {
  state().setDrawer({ mode: 'grid', gridX: 14, gridY: 14 });
  const id = state().addBin(0, 0, 14, 14);
  const saved = JSON.parse(JSON.stringify(projectFile(state())));
  state().resetAll();
  state().loadProject(saved);
  expect(state().setup.splitBins).toBe(true);
  expect(state().bins).toMatchObject([{ id, opts: { unitsX: 14, unitsY: 14 } }]);
  const opts = state().bins[0].opts;
  const entry = binsInCells({ bins: [{ dx: 0, dy: 0, opts }] }, false);
  expect(entry.rounded).toEqual([false]);
  expect(entry.bins[0].opts).toEqual(opts);
  state().updateBin(id, { opts: { container: 'vase' } });
  expect(state().bins[0].opts.container).toBeUndefined();
});

it('resizes one standalone starter past twelve units and shows its four sections and both seams', () => {
  configureStandalone('gridfinity');
  state().setDrawer({ gridX: 14, gridY: 14 });
  const bin = state().bins[0];
  const bed = usableBeds(state().setup);
  const layout = computeLayout(state().drawer);
  const from = { x: 0, y: 0, w: bin.opts.unitsX, d: bin.opts.unitsY };
  const target = resizeTarget(from, 'ne', 14, 14, MAX_CELLS);
  const r = fitResize([], from, target, 14, 14, (rect) => rectFitsBed(layout, bin, rect, bed));
  expect(r).toEqual({ x: 0, y: 0, w: 14, d: 14 });
  expect(maxUnitsAlong(layout, bin, 'x', bed, MAX_CELLS)).toBeGreaterThanOrEqual(14);
  state().updateBin(bin.id, { opts: { unitsX: r.w, unitsY: r.d } });
  const noop = () => {};
  const grid = renderToStaticMarkup(createElement(BinGridEditor, {
    layout, bins: state().bins, bed, selectedIds: [bin.id],
    onSelect: noop, onCreate: noop, onMoveBins: noop, onResize: noop,
  }));
  expect(grid).toContain('Print seams for 4 sections');
  expect(grid.match(/<path d="M[^"]+"/g)).toHaveLength(2);
});
