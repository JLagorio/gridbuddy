/**
 * What's in every bin, and where it is.
 *
 * - Contents: free text per bin (`PlacedBin.contents`, one item per line) and
 *   per compartment (`PlacedBin.compContents`, keyed by compartment key). They
 *   live next to `opts`, never in it, so they're not part of any mesh key and
 *   editing them never rebuilds geometry.
 * - Search across every drawer: contents, bin and compartment label text, tool
 *   cutout names and drawer names; case- and accent-insensitive, every word
 *   must match, with a little typo tolerance. A Skådis board's attachments are
 *   searched too: their names, labels and contents (PlacedAttachment.contents).
 * - A CSV inventory. The printable drawer map is in drawerMap.ts, which only
 *   the map dialog loads.
 *
 * Everything here is pure (no store, no DOM).
 */
import { binInnerSize, binLabel, binLayout, type BinCells, type BinOptions } from './geometry/bin';
import { labelLines } from './geometry/labels';
import { labelPlainText } from './geometry/labelIcons';
import { labelCaptionText } from './geometry/labelContents';
import { compartmentAt, resolveLayout, uniformLayout, type Compartment, type DividerLayout } from './dividers';
import { computeLayout } from './layout/drawer';
import { binCellsAt, type NamedDrawer, type PlacedBin } from './project';
import { stacksOf } from './stacking';
import { externalLabel } from './external';
import { attachmentDef, attachmentLabel, type PlacedAttachment } from './wall/registry';

// ---------------------------------------------------------------------------
// Contents
// ---------------------------------------------------------------------------

export const CONTENTS_MAX_CHARS = 4000;
export const CONTENTS_MAX_LINES = 200;
const MAX_COMP_KEYS = 256;

/**
 * Clean contents text from user input or a file: no control characters (new
 * lines stay), no trailing spaces, no blank lines at the start or end, at most
 * CONTENTS_MAX_LINES lines and CONTENTS_MAX_CHARS characters. '' = nothing.
 */
export function sanitizeContents(v: unknown): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '');
  const lines = t.split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return [...lines.slice(0, CONTENTS_MAX_LINES).join('\n')].slice(0, CONTENTS_MAX_CHARS).join('');
}

/** The items in contents text: trimmed, non-blank lines, list bullets dropped. */
export function contentLines(text: string | undefined | null): string[] {
  return (text ?? '')
    .split('\n')
    .map((l) => l.trim().replace(/^[-*•·–]\s+/, '').trim())
    .filter(Boolean);
}

/** Per-compartment contents from saved data; undefined when there are none. */
export function cleanCompContents(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, t] of Object.entries(v as Record<string, unknown>)) {
    if (n >= MAX_COMP_KEYS) break;
    const text = sanitizeContents(t);
    if (!k || k.length > 500 || !text) continue;
    out[k] = text;
    n++;
  }
  return n ? out : undefined;
}

/** A saved bin's contents fields, only those that are set (so bins without contents load unchanged). */
export function cleanBinContents(b: unknown): Pick<PlacedBin, 'contents' | 'compContents'> {
  const r = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
  const out: Pick<PlacedBin, 'contents' | 'compContents'> = {};
  const contents = sanitizeContents(r.contents);
  if (contents) out.contents = contents;
  const comp = cleanCompContents(r.compContents);
  if (comp) out.compContents = comp;
  return out;
}

/** The bin with new contents (the field is left out when empty). */
export function withContents(b: PlacedBin, text: string): PlacedBin {
  const out = { ...b };
  const clean = sanitizeContents(text);
  if (clean) out.contents = clean;
  else delete out.contents;
  return out;
}

/** The bin with new contents for one compartment. */
export function withCompContents(b: PlacedBin, key: string, text: string): PlacedBin {
  const comp = { ...b.compContents };
  const clean = sanitizeContents(text);
  if (clean) comp[key] = clean;
  else delete comp[key];
  const out: PlacedBin = { ...b, compContents: comp };
  if (!Object.keys(comp).length) delete out.compContents;
  return out;
}

/** The divider layout a bin's compartments come from: its own, or the divX × divY split. */
function layoutOf(o: BinOptions): DividerLayout {
  return o.layout ?? uniformLayout(o.divX, o.divY);
}

function joinTexts(texts: string[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const t of texts) {
    for (const l of t.split('\n')) {
      const k = l.trim().toLowerCase();
      if (k && seen.has(k)) continue;
      if (k) seen.add(k);
      lines.push(l);
    }
  }
  return sanitizeContents(lines.join('\n'));
}

/**
 * Keep per-compartment contents with their compartments when the bin's walls
 * change to `next`: keys that still exist keep theirs; a compartment that's
 * gone hands its contents to the new compartment covering its spot (merged
 * compartments get both lists); whatever has nowhere to go (and everything,
 * once the bin has fewer than two compartments) joins the bin's own contents,
 * so nothing is lost. Returns the bin with `next` as its options.
 */
export function carryContents(b: PlacedBin, next: BinOptions): PlacedBin {
  const out: PlacedBin = { ...b, opts: next };
  const comp = b.compContents;
  if (!comp || !Object.keys(comp).length || next === b.opts) return out;
  const s0 = binInnerSize(b.opts);
  const s1 = binInnerSize(next);
  const r1 = resolveLayout(layoutOf(next), s1.w, s1.d);
  const live = new Set(r1.compartments.map((c) => c.key));
  const many = r1.compartments.length > 1;
  if (many && Object.keys(comp).every((k) => live.has(k))) return out;
  const r0 = resolveLayout(layoutOf(b.opts), s0.w, s0.d);
  const moved: Record<string, string[]> = {};
  const spill: string[] = [];
  for (const [k, t] of Object.entries(comp)) {
    if (!many) spill.push(t);
    else if (live.has(k)) (moved[k] ??= []).unshift(t);
  }
  if (many) {
    for (const [k, t] of Object.entries(comp)) {
      if (live.has(k)) continue;
      const oc = r0.compartments.find((c) => c.key === k);
      // The old compartment's middle, scaled into the new cavity (the bin may have been resized too).
      const nc = oc && compartmentAt(r1, (oc.point[0] * s1.w) / (s0.w || 1), (oc.point[1] * s1.d) / (s0.d || 1));
      if (nc) (moved[nc.key] ??= []).push(t);
      else spill.push(t);
    }
  }
  const nextComp: Record<string, string> = {};
  for (const [k, texts] of Object.entries(moved)) {
    const t = joinTexts(texts);
    if (t) nextComp[k] = t;
  }
  if (Object.keys(nextComp).length) out.compContents = nextComp;
  else delete out.compContents;
  if (spill.length) {
    const t = joinTexts([b.contents ?? '', ...spill]);
    if (t) out.contents = t;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Inventory entries
// ---------------------------------------------------------------------------

/** Spreadsheet-style column name: 0 → A, 25 → Z, 26 → AA. */
export function columnName(i: number): string {
  let n = Math.max(0, Math.floor(i));
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Grid reference of a cell: column letter from the left, row number from the front ("B3"). */
export function cellName(x: number, y: number): string {
  return `${columnName(x)}${Math.max(0, Math.floor(y)) + 1}`;
}

export interface CompEntry {
  key: string;
  /** Where it is in the bin: "front left", "back", "middle 2". */
  name: string;
  /** Its own label text ('' when it uses the bin's), lines joined with " / ". */
  label: string;
  contents: string[];
}

export interface BinEntry {
  drawerId: string;
  drawerName: string;
  bin: PlacedBin;
  /** Footprint, "2×1". */
  size: string;
  /** "2×1×3u 4 compartments". */
  desc: string;
  /** Grid reference of the bin's front-left cell, "B3" ("B3 · level 2" for a stacked bin). */
  pos: string;
  /** 0 = on the floor, 1 = stacked on a floor bin, … (stacking.ts). */
  level: number;
  /** Bin label text, lines joined with " / " ('' = none). */
  label: string;
  /** The bin's own items, plus any left over from compartments it no longer has. */
  contents: string[];
  /** Its compartments (reading order: back to front, left to right), when it has two or more. */
  comps: CompEntry[];
  /** Names of its tool cutouts. */
  tools: string[];
}

// Label text as printed: icons by name (labelIcons.ts).
const oneLine = (text: string | undefined | null) => labelPlainText(labelLines(text)).split('\n').filter(Boolean).join(' / ');

/** Back to front, then left to right: the order you read the map in. */
const readingOrder = (a: Compartment, b: Compartment) => b.bounds.y1 - a.bounds.y1 || a.bounds.x0 - b.bounds.x0;

/** Names compartments by where they sit in the bin; repeated names are numbered in reading order. */
function placeNames(comps: Compartment[], W: number, D: number): string[] {
  const third = (lo: number, hi: number, size: number, a: string, b: string) => {
    if (!(size > 0) || (hi - lo) / size > 0.7) return '';
    const m = (lo + hi) / 2 / size;
    return m < 0.4 ? a : m > 0.6 ? b : 'middle';
  };
  const raw = comps.map((c) => {
    const row = third(c.bounds.y0, c.bounds.y1, D, 'front', 'back');
    const col = third(c.bounds.x0, c.bounds.x1, W, 'left', 'right');
    if (row === 'middle' && col === 'middle') return 'center';
    return [row, col].filter(Boolean).join(' ') || 'whole bin';
  });
  const count = new Map<string, number>();
  for (const n of raw) count.set(n, (count.get(n) ?? 0) + 1);
  const seen = new Map<string, number>();
  return raw.map((n) => {
    if ((count.get(n) ?? 0) < 2) return n;
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    return `${n} ${k}`;
  });
}

/** One bin's inventory. `cells`: its partial edge cells, as for binLayout; `level`: where it is in its stack. */
export function binEntry(d: Pick<NamedDrawer, 'id' | 'name'>, b: PlacedBin, cells?: Partial<BinCells> | null, level = 0): BinEntry {
  const o = b.opts;
  const own = b.compContents ?? {};
  const contents = contentLines(b.contents);
  const comps: CompEntry[] = [];
  const used = new Set<string>();
  if (o.interior === 'compartments') {
    const r = binLayout(o, cells);
    if (r.compartments.length > 1) {
      const sorted = [...r.compartments].sort(readingOrder);
      const names = placeNames(sorted, r.innerW, r.innerD);
      sorted.forEach((c, i) => {
        used.add(c.key);
        comps.push({ key: c.key, name: names[i], label: oneLine(o.layout?.comps?.[c.key]?.labelText), contents: contentLines(own[c.key]) });
      });
    }
  }
  // Contents of compartments the bin doesn't have (any more) stay with the bin.
  for (const [k, t] of Object.entries(own)) if (!used.has(k)) contents.push(...contentLines(t));
  const tools = o.interior === 'cutouts' ? (o.cutouts ?? []).map((c) => c.name.trim()).filter(Boolean) : [];
  return {
    drawerId: d.id,
    drawerName: d.name,
    bin: b,
    size: `${o.unitsX}×${o.unitsY}`,
    desc: b.external ? externalLabel(b, !!cells?.half) : binLabel(o),
    pos: level ? `${cellName(b.x, b.y)} · level ${level + 1}` : cellName(b.x, b.y),
    level,
    label: oneLine(labelCaptionText(b)),
    contents,
    comps,
    tools,
  };
}

/** Bins front row first, left to right. */
export function byPosition(bins: PlacedBin[]): PlacedBin[] {
  return [...bins].sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Every bin of every drawer, drawer by drawer, front row first; a stack bottom up. */
export function binEntries(drawers: NamedDrawer[]): BinEntry[] {
  const out: BinEntry[] = [];
  for (const d of drawers) {
    const layout = computeLayout(d.drawer);
    const { level } = stacksOf(d.bins);
    const lv = (b: PlacedBin) => level.get(b.id) ?? 0;
    for (const b of [...d.bins].sort((a, c) => a.y - c.y || a.x - c.x || lv(a) - lv(c))) out.push(binEntry(d, b, binCellsAt(layout, b), lv(b)));
  }
  return out;
}

/** True when the bin has anything to show: label text, contents or named tools. */
export function hasInventory(e: BinEntry): boolean {
  return !!e.label || e.contents.length > 0 || e.tools.length > 0 || e.comps.some((c) => c.label || c.contents.length);
}

/** "2×1 “Screws”". */
export function binTitle(e: Pick<BinEntry, 'size' | 'label'>): string {
  return e.label ? `${e.size} “${e.label}”` : e.size;
}

// ---------------------------------------------------------------------------
// A board's attachments (lib/wall): what's in them, and where
// ---------------------------------------------------------------------------

export interface AttachmentEntry {
  drawerId: string;
  drawerName: string;
  attachment: PlacedAttachment;
  /** Its kind and size ("Bin 80 × 50 × 60"); just its kind until the kinds have loaded. */
  desc: string;
  /** Its own name, else `desc`. */
  title: string;
  /** Where it is on the board: "top left", "middle", "bottom". */
  pos: string;
  /** The text on its label ('' = none). */
  label: string;
  contents: string[];
}

/** Where a point is on a board `w` × `h` (y up): "top left", "left", "middle", "bottom right", … */
export function boardPlace(x: number, y: number, w: number, h: number): string {
  const col = x < w / 3 ? 'left' : x > (2 * w) / 3 ? 'right' : '';
  const row = y > (2 * h) / 3 ? 'top' : y < h / 3 ? 'bottom' : '';
  return [row, col].filter(Boolean).join(' ') || 'middle';
}

/** A board built from tiles' size as it plans for the printer (state/skadisTiles.ts sets it as it loads); till then, or not built from tiles: its space's. */
let tilesSize: ((skadis: unknown) => { w: number; h: number } | null) | undefined;
export const setTilesSize = (f: typeof tilesSize) => (tilesSize = f);

/** Every Skådis board's attachments, board by board, top to bottom and left to right. */
export function attachmentEntries(drawers: NamedDrawer[]): AttachmentEntry[] {
  const out: AttachmentEntry[] = [];
  for (const d of drawers) {
    if (d.drawer.enclosure !== 'skadis') continue;
    const t = tilesSize?.(d.drawer.skadis);
    const w = t?.w ?? (Number(d.drawer.skadis?.width) || 560);
    const h = t?.h ?? (Number(d.drawer.skadis?.height) || 560);
    for (const a of [...(d.drawer.attachments ?? [])].sort((p, q) => q.y - p.y || p.x - q.x)) {
      const def = attachmentDef(a.type);
      // "spoolRack" → "Spool rack" until its kind has loaded.
      const kind = a.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
      const desc = def ? def.summary(def.sanitize(a.opts) as never) : kind.charAt(0).toUpperCase() + kind.slice(1);
      const label = attachmentLabel(a);
      out.push({
        drawerId: d.id,
        drawerName: d.name,
        attachment: a,
        desc,
        title: a.name?.trim() || desc,
        pos: boardPlace(a.x, a.y, w, h),
        label,
        contents: contentLines(a.contents),
      });
    }
  }
  return out;
}

/** "Hex keys", "Bin 60 × 40 × 40 “Nozzles”". */
export function attachmentTitle(e: Pick<AttachmentEntry, 'title' | 'label'>): string {
  return e.label && e.label !== e.title ? `${e.title} “${e.label}”` : e.title;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** 'part': a board attachment's own name. */
export type FindKind = 'label' | 'contents' | 'tool' | 'drawer' | 'part';

export interface FindResult {
  /** Unique per drawer / bin / compartment. */
  key: string;
  kind: FindKind;
  drawerId: string;
  drawerName: string;
  binId?: string;
  compKey?: string;
  /** A board attachment (lib/wall), when it's one of those. */
  attachmentId?: string;
  /** "2×1 “Screws”" (an attachment: its name or kind, "Hex keys"). */
  bin?: string;
  /** Grid reference, "B3". */
  pos?: string;
  /** Compartment: its label, else where it is ("front left"). */
  comp?: string;
  /** The best matching line. */
  text: string;
  /** Matched character ranges in `text` ([start, end)), for highlighting. */
  marks: [number, number][];
  /** Further matching lines in the same bin (or compartment). */
  more: number;
  score: number;
}

interface Folded {
  text: string;
  /** Original index of each folded character (plus the original length at the end). */
  map: number[];
}

/** Lower case, accents dropped, × read as x; keeps a map back to the original string. */
function fold(s: string): Folded {
  let text = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of s) {
    const f = ch === '×' ? 'x' : ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    for (let k = 0; k < f.length; k++) map.push(i);
    text += f;
    i += ch.length;
  }
  map.push(s.length);
  return { text, map };
}

const ALNUM = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;
const isAlnum = (c: string | undefined) => !!c && ALNUM.test(c);
const isDigit = (c: string | undefined) => !!c && DIGIT.test(c);

/** A word starts here: after a non-letter, or where letters turn into digits (M|3) and back. */
function wordStart(t: string, i: number): boolean {
  return i === 0 || !isAlnum(t[i - 1]) || isDigit(t[i - 1]) !== isDigit(t[i]);
}

function wordEnd(t: string, j: number): boolean {
  return j >= t.length || !isAlnum(t[j]) || isDigit(t[j - 1]) !== isDigit(t[j]);
}

/** Optimal string alignment distance (one swap of neighbours counts as one edit). */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  let prev2: number[] = [];
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[n];
}

interface TokenMatch {
  score: number;
  start: number;
  end: number;
}

/**
 * How well one query word matches folded text: 4 = a whole word, 3 = the start
 * of a word, 2 = inside a word (2+ letters), 1.5 / 1.2 = one typo off a word or
 * its start (4+ letters).
 */
function matchToken(f: Folded, tok: string): TokenMatch | null {
  let best: TokenMatch | null = null;
  for (let i = f.text.indexOf(tok); i >= 0; i = f.text.indexOf(tok, i + 1)) {
    const ws = wordStart(f.text, i);
    const s = ws && wordEnd(f.text, i + tok.length) ? 4 : ws ? 3 : tok.length >= 2 ? 2 : 0;
    if (s > (best?.score ?? 0)) best = { score: s, start: i, end: i + tok.length };
    if (s === 4) break;
  }
  if (best || tok.length < 4) return best;
  for (const m of f.text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    const at = m.index ?? 0;
    if (Math.abs(w.length - tok.length) <= 1 && editDistance(tok, w) <= 1) return { score: 1.5, start: at, end: at + w.length };
    if (tok.length >= 5 && w.length > tok.length && editDistance(tok, w.slice(0, tok.length)) <= 1) {
      best ??= { score: 1.2, start: at, end: at + tok.length };
    }
  }
  return best;
}

/** Query words, folded and deduplicated. */
export function queryTokens(q: string): string[] {
  return [...new Set(fold(q).text.split(/\s+/).filter(Boolean))];
}

const KIND_WEIGHT: Record<FindKind, number> = { label: 1.2, contents: 1, tool: 1, drawer: 0.9, part: 1.2 };
const KIND_ORDER: Record<FindKind, number> = { label: 0, contents: 1, tool: 2, drawer: 3, part: 0 };

interface Candidate {
  kind: FindKind;
  drawer: NamedDrawer;
  order: number;
  entry?: BinEntry;
  comp?: CompEntry;
  att?: AttachmentEntry;
  text: string;
  /** Other text the bin is known by: words found only here count, at a lower score. */
  ctx: string[];
}

function mergeRanges(r: [number, number][]): [number, number][] {
  const s = [...r].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push([x[0], x[1]]);
  }
  return out;
}

function candidates(drawers: NamedDrawer[]): Candidate[] {
  const out: Candidate[] = [];
  let order = 0;
  const entries = binEntries(drawers);
  const atts = attachmentEntries(drawers);
  for (const d of drawers) {
    out.push({ kind: 'drawer', drawer: d, order: order++, text: d.name, ctx: [] });
    for (const e of atts) {
      if (e.drawerId !== d.id) continue;
      const base = { drawer: d, att: e };
      const name = e.attachment.name?.trim() ?? '';
      if (name) out.push({ ...base, kind: 'part', order: order++, text: name, ctx: [d.name, e.desc] });
      if (e.label && e.label !== name) out.push({ ...base, kind: 'label', order: order++, text: e.label, ctx: [d.name, e.title] });
      for (const line of e.contents) out.push({ ...base, kind: 'contents', order: order++, text: line, ctx: [d.name, e.title, e.label, e.desc] });
    }
    for (const e of entries) {
      if (e.drawerId !== d.id) continue;
      const base = { drawer: d, entry: e };
      if (e.label) out.push({ ...base, kind: 'label', order: order++, text: e.label, ctx: [d.name] });
      for (const line of e.contents) out.push({ ...base, kind: 'contents', order: order++, text: line, ctx: [d.name, e.label] });
      for (const t of e.tools) out.push({ ...base, kind: 'tool', order: order++, text: t, ctx: [d.name, e.label] });
      for (const c of e.comps) {
        const cb = { ...base, comp: c };
        if (c.label) out.push({ ...cb, kind: 'label', order: order++, text: c.label, ctx: [d.name, e.label] });
        for (const line of c.contents) out.push({ ...cb, kind: 'contents', order: order++, text: line, ctx: [d.name, e.label, c.label || e.label] });
      }
    }
  }
  return out;
}

/**
 * Search every drawer. Every query word must match: in the line itself, or
 * (at a lower score) in what it belongs to (drawer name, bin label), as long as
 * at least one word matches the line. Results are grouped per bin (or
 * compartment), best first; ties go to the active drawer, then workspace order.
 */
export function searchInventory(
  drawers: NamedDrawer[],
  query: string,
  o: { activeDrawerId?: string; limit?: number } = {},
): FindResult[] {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const whole = tokens.join(' ');
  const hits: (FindResult & { order: number; kindOrder: number })[] = [];
  for (const c of candidates(drawers)) {
    const f = fold(c.text);
    const ctx = c.ctx.filter(Boolean).map(fold);
    let total = 0;
    let own = 0;
    const marks: [number, number][] = [];
    let ok = true;
    for (const tok of tokens) {
      const m = matchToken(f, tok);
      if (m) {
        total += m.score;
        own++;
        marks.push([f.map[m.start], f.map[m.end]]);
      } else if (ctx.some((x) => matchToken(x, tok))) total += 0.75;
      else {
        ok = false;
        break;
      }
    }
    if (!ok || !own) continue;
    const exact = f.text.trim().replace(/\s+/g, ' ') === whole ? 1 : 0;
    const score =
      (total / tokens.length) * KIND_WEIGHT[c.kind] + exact - Math.min(c.text.length, 80) / 1000 + (c.drawer.id === o.activeDrawerId ? 0.01 : 0);
    const e = c.entry;
    const a = c.att;
    hits.push({
      key: [c.drawer.id, e?.bin.id ?? (a ? `att:${a.attachment.id}` : ''), c.comp?.key ?? ''].join('|'),
      kind: c.kind,
      drawerId: c.drawer.id,
      drawerName: c.drawer.name,
      binId: e?.bin.id,
      compKey: c.comp?.key,
      ...(a ? { attachmentId: a.attachment.id } : {}),
      bin: e ? binTitle(e) : a ? attachmentTitle(a) : undefined,
      pos: e?.pos ?? a?.pos,
      comp: c.comp ? c.comp.label || c.comp.name : undefined,
      text: c.text,
      marks: mergeRanges(marks),
      more: 0,
      score: Math.round(score * 1000) / 1000,
      order: c.order,
      kindOrder: KIND_ORDER[c.kind],
    });
  }
  hits.sort((a, b) => b.score - a.score || a.kindOrder - b.kindOrder || a.order - b.order);
  const byKey = new Map<string, FindResult>();
  const out: FindResult[] = [];
  for (const h of hits) {
    const seen = byKey.get(h.key);
    if (seen) {
      seen.more++;
      continue;
    }
    const { order: _o, kindOrder: _k, ...r } = h;
    void _o;
    void _k;
    byKey.set(h.key, r);
    out.push(r);
  }
  return out.slice(0, o.limit ?? 50);
}

// ---------------------------------------------------------------------------
// CSV inventory
// ---------------------------------------------------------------------------

/** One cell; quoted when needed. Text a spreadsheet would run as a formula gets a leading apostrophe. */
function csvCell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Header plus one row per item (a bin with nothing in it still gets a row). */
export function inventoryRows(drawers: NamedDrawer[]): string[][] {
  const rows = [['Drawer', 'Position', 'Bin', 'Label', 'Compartment', 'Item']];
  for (const e of binEntries(drawers)) {
    const base = [e.drawerName, e.pos, e.desc, e.label];
    const before = rows.length;
    for (const item of e.contents) rows.push([...base, '', item]);
    for (const c of e.comps) {
      const where = c.label ? `${c.name} (${c.label})` : c.name;
      for (const item of c.contents) rows.push([...base, where, item]);
    }
    for (const t of e.tools) rows.push([...base, 'Tool pocket', t]);
    if (rows.length === before) rows.push([...base, '', '']);
  }
  // Boards' attachments: the board, where on it, what it is.
  for (const e of attachmentEntries(drawers)) {
    const base = [e.drawerName, e.pos, e.title === e.desc ? e.desc : `${e.title} (${e.desc})`, e.label, ''];
    if (!e.contents.length) rows.push([...base, '']);
    for (const item of e.contents) rows.push([...base, item]);
  }
  return rows;
}

export function inventoryCsv(drawers: NamedDrawer[]): string {
  return inventoryRows(drawers)
    .map((r) => r.map(csvCell).join(','))
    .join('\r\n')
    .concat('\r\n');
}
