/**
 * A printable top-view drawer map (SVG, mm units, optionally tiled 1:1 over
 * several pages; one per level when bins are stacked), with each bin's label,
 * contents (inventory.ts) and QR code when it has one. Only the map dialog
 * (components/DrawerMapDialog.tsx) draws it, so it stays off the first screen.
 *
 * Everything here is pure (no store, no DOM).
 */
import { BASE_TOP, GRID, WALL } from './geometry/spec';
import { binInnerSize, binLayout, binSize } from './geometry/bin';
import { placedOutline } from './geometry/cutouts';
import type { Compartment, Rect } from './dividers';
import { cellEdge, computeLayout } from './layout/drawer';
import { formatLength, type InchPrecision, type Units } from './units';
import { binCellsAt, type NamedDrawer } from './project';
import { stacksOf } from './stacking';
import { externalKind } from './external';
import { resolveQrText } from './geometry/binQr';
import { qrPayload } from './geometry/qrCode';
import { QR_QUIET, type QrEcc } from './qr';
import { columnName, binEntry, byPosition } from './inventory';

export interface MapOptions {
  units?: Units;
  precision?: InchPrecision;
  /** Which level of stacked bins to draw (stacking.ts): 0 = the floor (default), 1 = the bins on floor bins, … */
  level?: number;
  /**
   * Draw each bin's QR code (geometry/binQr.ts) in its back-right corner with
   * this encoder: the code's size in modules and its dark modules as
   * rectangles from the top-left. The map dialog passes it in, so the encoder
   * stays off the first screen.
   */
  qr?: (text: string, ecc: QrEcc) => { size: number; rects: [number, number, number, number][] } | null;
}

/** Side of a bin's QR code on the map with its quiet zone, mm: a share of the bin, within limits. */
const MAP_QR = { share: 0.42, min: 9, max: 20 };

/** A drawer's map: SVG markup in mm, origin at the top-left corner, back of the drawer at the top. */
export interface DrawerMap {
  id: string;
  name: string;
  /** Size in mm. */
  w: number;
  h: number;
  /** SVG children (everything inside the <svg> element). */
  body: string;
}

const FONT = 'Helvetica, Arial, sans-serif';
const LINE_H = 1.22;
/** Text size (mm) that's still comfortable to read on a printed map. */
const FLAT_READABLE = 3;

/** Helvetica / Arial advance widths (1/1000 em), so text can be fitted without a DOM to measure it in. */
const GLYPH_W: Record<string, number> = (() => {
  const w: Record<string, number> = {};
  const set = (chars: string, v: number) => {
    for (const c of chars) w[c] = v;
  };
  set('abdeghnopqu0123456789#$?_', 556);
  set('ckszvxy', 500);
  set('fjt/:;.,!', 278);
  set('il|', 222);
  set('r-()[]{}`', 333);
  set('mM', 833);
  set('w', 722);
  set('ABEKPSVXY&', 667);
  set('CDHNRUw', 722);
  set('FTZ', 611);
  set('GOQ', 778);
  set('L', 556);
  set('I ', 278);
  set('J', 500);
  set('W', 944);
  set('%', 889);
  set('@', 1015);
  set('+=<>×~', 584);
  set('"', 355);
  set("'", 191);
  set('*', 389);
  set('…', 1000);
  return w;
})();

/** Width of a line of text at a font size (same units), with a little slack for other sans-serif fonts. */
export function textWidth(s: string, size: number, bold = false): number {
  let t = 0;
  for (const ch of s) {
    let v = GLYPH_W[ch];
    if (v === undefined) {
      const base = ch.normalize('NFD')[0];
      v = GLYPH_W[base] ?? (ch.charCodeAt(0) < 0x2e80 ? 600 : 1000);
    }
    t += v;
  }
  return (t / 1000) * size * (bold ? 1.08 : 1) * 1.04;
}
const INK = '#1d2025';
const SOFT = '#6b7380';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const n2 = (v: number) => String(Math.round(v * 100) / 100);

export interface TextLine {
  text: string;
  bold?: boolean;
  dim?: boolean;
  /** Relative size (titles are a little bigger). */
  scale?: number;
}

interface PlacedLine extends TextLine {
  size: number;
}

/**
 * Greedy word wrap so each line measures at most `max` (`measure` defaults to
 * counting characters); words too long for a line are broken with a hyphen.
 */
export function wrapText(text: string, max: number, measure: (s: string) => number = (s) => [...s].length): string[] {
  if (measure(text) <= max) return [text];
  const out: string[] = [];
  let cur = '';
  for (let w of text.split(/\s+/).filter(Boolean)) {
    while (measure(w) > max) {
      if (cur) out.push(cur);
      cur = '';
      const chars = [...w];
      let k = 1;
      while (k < chars.length - 1 && measure(`${chars.slice(0, k + 1).join('')}-`) <= max) k++;
      out.push(`${chars.slice(0, k).join('')}-`);
      w = chars.slice(k).join('');
    }
    if (!cur) cur = w;
    else if (measure(`${cur} ${w}`) <= max) cur += ` ${w}`;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Lines fitted into a w × h box at the largest size from `max` down to `min`
 * where everything fits. Long lines wrap, unless keeping them whole costs
 * little in size (a list reads better one item per line). If nothing fits at
 * `min`, as many lines as fit are kept and the last is cut off with "…".
 */
export function fitLines(lines: TextLine[], w: number, h: number, max = 6, min = 1.6): { lines: PlacedLine[]; fits: boolean } {
  if (!lines.length || w <= 0 || h <= 0) return { lines: [], fits: true };
  const sized = (s: number) => lines.map((l) => ({ ...l, size: s * (l.scale ?? 1) }));
  const wrapped = (s: number) =>
    sized(s).flatMap((l) => wrapText(l.text, w, (t) => textWidth(t, l.size, l.bold)).map((text) => ({ ...l, text })));
  const height = (ls: PlacedLine[]) => ls.reduce((t, l) => t + l.size * LINE_H, 0);
  const flatFits = (s: number) => {
    const ls = sized(s);
    return height(ls) <= h + 1e-9 && ls.every((l) => textWidth(l.text, l.size, l.bold) <= w + 1e-9);
  };
  const top = Math.min(max, h / LINE_H);
  // Lists (3+ lines) stay one item per line while that's still easy to read (3 mm ≈ 8.5 pt).
  const keepFlat = (wrapAt: number) => Math.min(wrapAt * 0.8, lines.length >= 3 ? FLAT_READABLE : Infinity);
  let wrapAt = 0;
  let flatAt = 0;
  for (let s = top; s >= min - 1e-9 && !flatAt; s *= 0.94) {
    if (!wrapAt && height(wrapped(s)) <= h + 1e-9) wrapAt = s;
    if (flatFits(s)) flatAt = s;
    if (wrapAt && s < keepFlat(wrapAt)) break;
  }
  if (flatAt && flatAt >= keepFlat(wrapAt)) return { lines: sized(flatAt), fits: true };
  if (wrapAt) return { lines: wrapped(wrapAt), fits: true };
  // Smallest size: as many lines as fit, the last one marked as cut off.
  const s = Math.max(Math.min(min, top), 0.8);
  const all = wrapped(s);
  const kept: PlacedLine[] = [];
  let used = 0;
  for (const l of all) {
    if (used + l.size * LINE_H > h + 1e-9) break;
    kept.push(l);
    used += l.size * LINE_H;
  }
  if (kept.length && kept.length < all.length) {
    const last = kept[kept.length - 1];
    let text = last.text;
    while (text.length > 1 && textWidth(`${text}…`, last.size, last.bold) > w) text = text.slice(0, -1);
    kept[kept.length - 1] = { ...last, text: `${text.trimEnd()}…` };
  }
  return { lines: kept, fits: false };
}

/** SVG text for lines fitted into a box; short blocks are centered, longer ones read from the top left. */
export function textBlock(lines: TextLine[], x: number, y: number, w: number, h: number, max = 6, min = 1.6): string {
  const { lines: ls, fits } = fitLines(lines, w, h, max, min);
  if (!ls.length) return '';
  const total = ls.reduce((t, l) => t + l.size * LINE_H, 0);
  const center = fits && ls.length <= 3;
  let cy = center ? y + (h - total) / 2 : y;
  const out: string[] = [];
  for (const l of ls) {
    const base = cy + l.size * (LINE_H - 1) * 0.5 + l.size * 0.8;
    cy += l.size * LINE_H;
    const attrs = [
      `x="${n2(center ? x + w / 2 : x)}"`,
      `y="${n2(base)}"`,
      `font-size="${n2(l.size)}"`,
      center ? 'text-anchor="middle"' : '',
      l.bold ? 'font-weight="700"' : '',
      `fill="${l.dim ? SOFT : INK}"`,
    ].filter(Boolean);
    out.push(`<text ${attrs.join(' ')}>${esc(l.text)}</text>`);
  }
  return out.join('');
}

const box = (x: number, y: number, w: number, h: number, extra: string) =>
  `<rect x="${n2(x)}" y="${n2(y)}" width="${n2(Math.max(0, w))}" height="${n2(Math.max(0, h))}" ${extra}/>`;

/** Largest rectangle of a compartment, in cavity mm. */
function mainRect(c: Compartment): Rect {
  return [...c.rects].sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))[0] ?? c.bounds;
}

/**
 * Top view of a drawer: the baseplate grid with column letters (from the left)
 * and row numbers (from the front), every bin outlined where it sits with its
 * compartments or tool outlines, and its label text and contents written in
 * it (sized to fit). Drawn in mm, so it prints at actual size. With stacked
 * bins, `o.level` picks the level drawn; floor bins whose stack doesn't reach
 * it are outlined, and bins with bins on them say so.
 */
export function drawerMap(d: NamedDrawer, o: MapOptions = {}): DrawerMap {
  const units = o.units ?? 'mm';
  const stacks = stacksOf(d.bins);
  const level = Math.max(0, Math.min(Math.floor(o.level ?? 0), stacks.depth - 1));
  const columns = [...stacks.columns.values()];
  const name = level ? `${d.name} · level ${level + 1}` : d.name;
  const fmt = (mm: number) => formatLength(mm, units, { precision: o.precision });
  const L = computeLayout(d.drawer);
  const M = 8;
  const HEAD = 17;
  const GUT = 7;
  const TOP = 5;
  const FOOT = 12;
  const ox = M + GUT;
  const oy = M + HEAD + TOP;
  const W = Math.max(ox + L.plateW + M, 120);
  const H = oy + L.plateD + FOOT + M;
  const X = (x: number) => ox + x;
  const Y = (y: number) => oy + L.plateD - y;
  const s: string[] = [];

  s.push(box(0, 0, W, H, 'fill="#ffffff"'));
  // Header: name, size, and a scale bar to check an actual-size print against.
  const nBins = d.bins.length;
  const titleSize = Math.min(6.5, (6.5 * (W - 2 * M - 60)) / Math.max(1, textWidth(name, 6.5, true)));
  s.push(`<text x="${M}" y="${M + 6}" font-size="${n2(Math.max(3, titleSize))}" font-weight="700" fill="${INK}">${esc(name)}</text>`);
  const sizeText =
    d.drawer.mode === 'drawer'
      ? `Drawer ${fmt(d.drawer.width)} × ${fmt(d.drawer.depth)} · baseplate ${fmt(L.plateW)} × ${fmt(L.plateD)}`
      : `Baseplate ${fmt(L.plateW)} × ${fmt(L.plateD)}`;
  const onLevel = columns.filter((c) => c.length > level).length;
  const sub = level
    ? `${onLevel} bin${onLevel === 1 ? '' : 's'} stacked on level ${level + 1} · outlined: nothing stacked this high`
    : `${sizeText} · ${L.nx} × ${L.ny} grid · ${nBins} bin${nBins === 1 ? '' : 's'}${stacks.depth > 1 ? `, ${nBins - columns.length} stacked (see the level maps)` : ''}`;
  s.push(`<text x="${M}" y="${M + 12.5}" font-size="3.2" fill="${SOFT}">${esc(sub)}</text>`);
  const bar = units === 'in' ? 50.8 : 50;
  const bx1 = W - M;
  const bx0 = bx1 - bar;
  s.push(
    `<g stroke="${INK}" stroke-width="0.4"><line x1="${n2(bx0)}" y1="${M + 9}" x2="${n2(bx1)}" y2="${M + 9}"/>` +
      `<line x1="${n2(bx0)}" y1="${M + 7.5}" x2="${n2(bx0)}" y2="${M + 10.5}"/><line x1="${n2(bx1)}" y1="${M + 7.5}" x2="${n2(bx1)}" y2="${M + 10.5}"/></g>`,
    `<text x="${n2((bx0 + bx1) / 2)}" y="${M + 6.3}" font-size="2.6" text-anchor="middle" fill="${SOFT}">${units === 'in' ? '2″' : '50 mm'}</text>`,
  );

  // Plate and cells.
  s.push(box(X(0), Y(L.plateD), L.plateW, L.plateD, `rx="3" fill="#f7f8fa" stroke="${INK}" stroke-width="0.6"`));
  const blocked = new Set(L.mask ?? []);
  const cells: string[] = [];
  for (let i = 0; i < L.nx; i++) {
    for (let j = 0; j < L.ny; j++) {
      const x0 = X(L.xs[i]);
      const y0 = Y(L.ys[j + 1]);
      const w = L.xs[i + 1] - L.xs[i];
      const h = L.ys[j + 1] - L.ys[j];
      if (blocked.has(`${i},${j}`)) {
        cells.push(
          box(x0, y0, w, h, 'fill="#dfe2e6" stroke="#b9bec6" stroke-width="0.25"'),
          `<path d="M${n2(x0 + 2)} ${n2(y0 + 2)}L${n2(x0 + w - 2)} ${n2(y0 + h - 2)}M${n2(x0 + w - 2)} ${n2(y0 + 2)}L${n2(x0 + 2)} ${n2(y0 + h - 2)}" stroke="#a3a9b2" stroke-width="0.35"/>`,
        );
      } else cells.push(box(x0 + 0.6, y0 + 0.6, w - 1.2, h - 1.2, 'rx="2" fill="none" stroke="#cfd3d9" stroke-width="0.25" stroke-dasharray="1 1"'));
    }
  }
  s.push(`<g>${cells.join('')}</g>`);
  // Column letters along the front, row numbers up the left side.
  const marks: string[] = [];
  for (let i = 0; i < L.nx; i++) {
    marks.push(`<text x="${n2(X((L.xs[i] + L.xs[i + 1]) / 2))}" y="${n2(Y(0) + 4.6)}" font-size="3" text-anchor="middle">${columnName(i)}</text>`);
  }
  for (let j = 0; j < L.ny; j++) {
    marks.push(`<text x="${n2(ox - 2.2)}" y="${n2(Y((L.ys[j] + L.ys[j + 1]) / 2) + 1.05)}" font-size="3" text-anchor="end">${j + 1}</text>`);
  }
  s.push(`<g fill="${SOFT}">${marks.join('')}</g>`);
  s.push(
    `<text x="${n2(X(L.plateW / 2))}" y="${n2(oy - 1.6)}" font-size="2.6" text-anchor="middle" letter-spacing="0.8" fill="${SOFT}">BACK</text>`,
    `<text x="${n2(X(L.plateW / 2))}" y="${n2(Y(0) + 10)}" font-size="2.6" text-anchor="middle" letter-spacing="0.8" fill="${SOFT}">FRONT</text>`,
  );

  // Bins.
  const inset = (GRID - BASE_TOP) / 2;
  // Floor bins with nothing stacked this high: just their outline.
  for (const c of columns) {
    if (c.length > level) continue;
    const b = c[0];
    const { w: bw, d: bd } = binSize(b.opts, binCellsAt(L, b));
    const x0 = cellEdge(L.xs, b.x, L.pitchX) + inset;
    const y0 = cellEdge(L.ys, b.y, L.pitchY) + inset;
    s.push(box(X(x0) + 0.3, Y(y0 + bd) + 0.3, bw - 0.6, bd - 0.6, `rx="3.4" fill="none" stroke="${SOFT}" stroke-width="0.3" stroke-dasharray="1.5 1"`));
  }
  for (const b of byPosition(columns.flatMap((c) => c.slice(level, level + 1)))) {
    const cellsAt = binCellsAt(L, b);
    const e = binEntry(d, b, cellsAt);
    const { w: bw, d: bd } = binSize(b.opts, cellsAt);
    const x0 = cellEdge(L.xs, b.x, L.pitchX) + inset;
    const y0 = cellEdge(L.ys, b.y, L.pitchY) + inset;
    const g: string[] = [];
    // Bins from elsewhere (external.ts): dashed, so the map says which ones Gridfit doesn't print.
    const look = b.external ? `fill="#f6f4ef" stroke="${INK}" stroke-width="0.45" stroke-dasharray="2.2 1.1"` : `fill="#e9ecf0" stroke="${INK}" stroke-width="0.45"`;
    g.push(box(X(x0) + 0.3, Y(y0 + bd) + 0.3, bw - 0.6, bd - 0.6, `rx="3.4" ${look}`));
    const cx = x0 + WALL;
    const cy = y0 + WALL;
    const blocks: { lines: TextLine[]; r: Rect }[] = [];
    const binLines: TextLine[] = [
      ...(e.label ? [{ text: e.label, bold: true, scale: 1.15 }] : []),
      ...e.contents.map((text) => ({ text })),
      ...e.tools.filter((t) => !e.contents.includes(t)).map((text) => ({ text, dim: !!e.contents.length })),
      ...(b.external ? [{ text: externalKind(b), dim: true }] : []),
    ];
    if (e.comps.length) {
      const r = binLayout(b.opts, cellsAt);
      const byKey = new Map(r.compartments.map((c) => [c.key, c]));
      for (const c of r.compartments) {
        for (const rc of c.rects) g.push(box(X(cx + rc.x0), Y(cy + rc.y1), rc.x1 - rc.x0, rc.y1 - rc.y0, 'fill="#ffffff"'));
      }
      const compBlocks = e.comps.map((c) => ({
        c,
        comp: byKey.get(c.key)!,
        lines: [...(c.label ? [{ text: c.label, bold: true, scale: 1.1 }] : []), ...c.contents.map((text) => ({ text }))] as TextLine[],
      }));
      // The bin's own text goes in its largest empty compartment, else on top of the largest one's.
      if (binLines.length) {
        const area = (x: (typeof compBlocks)[number]) => x.comp.area;
        const empty = compBlocks.filter((x) => !x.lines.length).sort((a, b) => area(b) - area(a))[0];
        const target = empty ?? [...compBlocks].sort((a, b) => area(b) - area(a))[0];
        target.lines = [...binLines, ...target.lines];
      }
      for (const x of compBlocks) if (x.lines.length && x.comp) blocks.push({ lines: x.lines, r: mainRect(x.comp) });
    } else {
      const inner = binInnerSize(b.opts, cellsAt);
      if (b.opts.interior === 'cutouts') {
        for (const c of b.opts.cutouts ?? []) {
          const pts = placedOutline(c).map(([px, py]) => `${n2(X(x0 + bw / 2 + px))},${n2(Y(y0 + bd / 2 + py))}`);
          if (pts.length > 2) g.push(`<polygon points="${pts.join(' ')}" fill="#d6dae0" stroke="#9aa1ab" stroke-width="0.3"/>`);
        }
      }
      const lines = binLines.length ? binLines : [{ text: e.size, dim: true }];
      blocks.push({ lines, r: { x0: 0, y0: 0, x1: inner.w, y1: inner.d } });
    }
    // The bin's QR code in its back-right corner; text keeps clear of it.
    const qrText = o.qr && b.opts.qr && b.opts.qr !== 'none' ? qrPayload(resolveQrText(b.opts, b, cellsAt)) : '';
    const code = qrText ? o.qr!(qrText, b.opts.qrEcc) : null;
    if (code) {
      const inner = binInnerSize(b.opts, cellsAt);
      const side = Math.max(MAP_QR.min, Math.min(MAP_QR.max, MAP_QR.share * Math.min(inner.w, inner.d), inner.w, inner.d));
      const q = { x0: inner.w - side, y0: inner.d - side, x1: inner.w, y1: inner.d };
      for (const bl of blocks) {
        const r = bl.r;
        if (r.x1 <= q.x0 || r.x0 >= q.x1 || r.y1 <= q.y0 || r.y0 >= q.y1) continue;
        // Beside the code or under it, whichever leaves more room.
        const beside = (Math.min(r.x1, q.x0 - 0.5) - r.x0) * (r.y1 - r.y0);
        const under = (r.x1 - r.x0) * (Math.min(r.y1, q.y0 - 0.5) - r.y0);
        bl.r = beside >= under ? { ...r, x1: Math.min(r.x1, q.x0 - 0.5) } : { ...r, y1: Math.min(r.y1, q.y0 - 0.5) };
      }
      const m = side / (code.size + 2 * QR_QUIET);
      const qx = X(cx + q.x0);
      const qy = Y(cy + q.y1);
      const d = code.rects.map(([mx, my, mw, mh]) => `M${n2(qx + (mx + QR_QUIET) * m)} ${n2(qy + (my + QR_QUIET) * m)}h${n2(mw * m)}v${n2(mh * m)}h${n2(-mw * m)}z`).join('');
      g.push(box(qx, qy, side, side, 'fill="#ffffff"'), `<path d="${d}" fill="#000000" shape-rendering="crispEdges"/>`);
    }
    for (const bl of blocks) {
      const pad = 1.2;
      const x = X(cx + bl.r.x0) + pad;
      const y = Y(cy + bl.r.y1) + pad;
      const w = bl.r.x1 - bl.r.x0 - 2 * pad;
      const h = bl.r.y1 - bl.r.y0 - 2 * pad;
      g.push(textBlock(bl.lines, x, y, w, h, bl.lines.length === 1 && bl.lines[0].dim ? 3.2 : 6));
    }
    // Bins stacked on it are on the next level's map.
    const above = (stacks.columns.get(stacks.root.get(b.id) ?? b.id)?.length ?? 1) - 1 - level;
    if (above > 0) {
      const t = `+${above} on top`;
      const tw = textWidth(t, 2.4, true) + 2.4;
      g.push(
        box(X(x0 + bw) - tw - 1, Y(y0 + bd) + 1, tw, 3.8, `rx="1.9" fill="${INK}"`),
        `<text x="${n2(X(x0 + bw) - 1 - tw / 2)}" y="${n2(Y(y0 + bd) + 3.75)}" font-size="2.4" font-weight="700" text-anchor="middle" fill="#ffffff">${esc(t)}</text>`,
      );
    }
    s.push(`<g data-bin="${esc(b.id)}">${g.join('')}</g>`);
  }
  return { id: level ? `${d.id}:level${level + 1}` : d.id, name, w: W, h: H, body: s.join('') };
}

/** A drawer's maps: the floor, then one per level of stacked bins. */
export function drawerMaps(d: NamedDrawer, o: Omit<MapOptions, 'level'> = {}): DrawerMap[] {
  return Array.from({ length: stacksOf(d.bins).depth }, (_, level) => drawerMap(d, { ...o, level }));
}

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A standalone SVG document for a map (or one part of it), sized in mm. */
export function mapSvg(m: Pick<DrawerMap, 'w' | 'h' | 'body'>, view?: ViewBox): string {
  const v = view ?? { x: 0, y: 0, w: m.w, h: m.h };
  const vb = `${n2(v.x)} ${n2(v.y)} ${n2(v.w)} ${n2(v.h)}`;
  const edge = view
    ? `<rect x="${n2(v.x + 0.15)}" y="${n2(v.y + 0.15)}" width="${n2(v.w - 0.3)}" height="${n2(v.h - 0.3)}" fill="none" stroke="#9aa1ab" stroke-width="0.3" stroke-dasharray="2 2"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n2(v.w)}mm" height="${n2(v.h)}mm" viewBox="${vb}" font-family="${FONT}">${m.body}${edge}</svg>`;
}

/** Several maps stacked into one SVG document. */
export function combinedMapSvg(maps: DrawerMap[], gap = 12): string {
  let y = 0;
  const parts: string[] = [];
  for (const m of maps) {
    parts.push(`<g transform="translate(0 ${n2(y)})">${m.body}</g>`);
    y += m.h + gap;
  }
  const w = Math.max(1, ...maps.map((m) => m.w));
  return mapSvg({ w, h: Math.max(1, y - gap), body: parts.join('') });
}

export interface Paper {
  id: string;
  name: string;
  /** Portrait size, mm. */
  w: number;
  h: number;
}

export const PAPERS: Paper[] = [
  { id: 'a4', name: 'A4', w: 210, h: 297 },
  { id: 'letter', name: 'Letter', w: 215.9, h: 279.4 },
];

export interface Tile extends ViewBox {
  row: number;
  col: number;
}

/** Overlapping page-sized pieces covering a w × h map (left to right, top to bottom). */
export function mapTiles(w: number, h: number, pageW: number, pageH: number, overlap = 10): Tile[] {
  const axis = (len: number, page: number): [number, number][] => {
    if (len <= page + 1e-6) return [[0, len]];
    const step = Math.max(1, page - overlap);
    const n = Math.ceil((len - overlap) / step);
    return Array.from({ length: n }, (_, k) => [k * step, Math.min(page, len - k * step)] as [number, number]);
  };
  const xs = axis(w, pageW);
  const ys = axis(h, pageH);
  return ys.flatMap(([y, th], row) => xs.map(([x, tw], col) => ({ x, y, w: tw, h: th, row, col })));
}

/**
 * Actual-size printing: the map cut into pages of `paper` (inside `margin` mm,
 * less `header` mm for the page caption), in whichever orientation needs fewer.
 */
export function tilePlan(w: number, h: number, paper: Paper, margin = 10, header = 8, overlap = 10): { landscape: boolean; tiles: Tile[] } {
  const portrait = mapTiles(w, h, paper.w - 2 * margin, paper.h - 2 * margin - header, overlap);
  const landscape = mapTiles(w, h, paper.h - 2 * margin, paper.w - 2 * margin - header, overlap);
  return landscape.length < portrait.length || (landscape.length === portrait.length && w > h)
    ? { landscape: true, tiles: landscape }
    : { landscape: false, tiles: portrait };
}
