/**
 * Adding and taking away a board's tiles (SkadisOptions.tiles, a board built
 * from tiles): one undo step each, through the drawer like the board's other
 * settings. A tile added left of or below the others moves the board's
 * bottom-left corner, which wall coordinates start from, so the attachments
 * and zones move with it and stay on the slots they were on.
 */
import { history, useStore } from './store';
import { planSkadis, sanitizeSkadis, type HexPart, type SkadisCell } from '../lib/geometry/skadis';
import { squareOff } from '../lib/geometry/skadisTiles';
import { skadisAreas } from '../lib/enclosures';
import { setTilesSize } from '../lib/inventory';

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const same = (a: SkadisCell, b: SkadisCell) => a[0] === b[0] && a[1] === b[1];

/** Where tile (0, 0) is on the board (wall coordinates), as planned for the printer. */
function originOf(skadis: unknown): [number, number] | null {
  const s = useStore.getState();
  return planSkadis(sanitizeSkadis(skadis), skadisAreas(s.setup)).grid?.origin ?? null;
}

// The contents list and Find say where on a board a part is: on one built from tiles, as big as they make it.
setTilesSize((skadis) => {
  const o = sanitizeSkadis(skadis);
  if (o.layout !== 'tiles') return null;
  const p = planSkadis(o, skadisAreas(useStore.getState().setup));
  return { w: p.W, h: p.H };
});

/** The active board's tiles: these (`parts`: the hexagons cut to a half or a quarter), its attachments and zones moved with them. */
export function setTiles(tiles: SkadisCell[], parts?: Record<string, HexPart>) {
  const s = useStore.getState();
  const o = sanitizeSkadis(s.drawer.skadis);
  const clean = sanitizeSkadis({ tiles, parts: parts ?? o.parts });
  const next = { ...o, tiles: clean.tiles, parts: clean.parts };
  const cut = (q: typeof o) => q.tiles.map((t) => q.parts?.[String(t)] ?? '').join();
  if (String(next.tiles) === String(o.tiles) && cut(next) === cut(o)) return;
  const a = originOf(o);
  const b = originOf(next);
  const [dx, dy] = a && b ? [b[0] - a[0], b[1] - a[1]] : [0, 0];
  const attachments = s.drawer.attachments?.map((q) => ({ ...q, x: r3(q.x + dx), y: r3(q.y + dy) }));
  // On the wall planner's wall, the board's bottom-left corner moves the other way: its tiles stay where they hang.
  const on = s.wall?.items.some((i) => i.drawerId === s.activeDrawerId);
  const wall =
    on && s.wall ? { ...s.wall, items: s.wall.items.map((i) => (i.drawerId === s.activeDrawerId ? { ...i, x: r3(i.x - dx), y: r3(i.y - dy) } : i)) } : s.wall;
  history.checkpoint();
  useStore.setState({
    drawer: {
      ...s.drawer,
      skadis: { ...next, zones: next.zones.map((z) => ({ ...z, x: r3(z.x + dx), y: r3(z.y + dy) })) },
      ...(attachments ? { attachments } : {}),
    },
    wall,
  });
  history.checkpoint();
}

export function addTile(at: SkadisCell, part?: HexPart) {
  const { tiles, parts } = sanitizeSkadis(useStore.getState().drawer.skadis);
  if (!tiles.some((t) => same(t, at))) setTiles([...tiles, at], part ? { ...parts, [String(at)]: part } : parts);
}

/** Fill a hexagon board's ragged edge out to a rectangle with halves (and quarters in its corners). */
export function squareOffTiles() {
  const next = squareOff(sanitizeSkadis(useStore.getState().drawer.skadis));
  setTiles(next.tiles, next.parts);
}

/** Take a tile away (a board keeps one at least). */
export function removeTile(at: SkadisCell) {
  const tiles = sanitizeSkadis(useStore.getState().drawer.skadis).tiles;
  if (tiles.length > 1) setTiles(tiles.filter((t) => !same(t, at)));
}
