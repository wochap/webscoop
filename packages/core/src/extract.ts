import { defaultAttr, readMode } from './convert';
import { convertValue } from './value';
import type { FieldReport, FrameReport, Row, RunReport } from './events';
import { lookupLoopElement, mergedVars, type ExecScope, type ResolvedList } from './flows/scope';
import { healContext, SnapshotCache } from './healing/context';
import { rankMatches } from './healing/fuzzy';
import { candidatesResolver, firstCandidateResolver, resolveTarget } from './healing/ladder';
import { promote, type Promotion } from './healing/promote';
import type { Viewport } from './healing/score';
import { isHealed, targetName, type HealContext, type HealOutcome, type HealTarget, type Resolution, type Resolver } from './healing/types';
import type { ElementRef, Session } from './ports';
import type { Fingerprint, Frame, ListDef, Recipe, RecipeField, RecipeItem, RecipeTable, SelectorCandidate } from './recipe/schema';
import { paginateOf } from './recipe/sequence';
import { listByName, primaryTableIndex, tablesOf } from './recipe/tables';
import { fillText } from './template';
import type { AnnotatedNode } from './selectors/annotated';
import { normalize, textContent } from './selectors/aria';
import { refForNode } from './selectors/xpath';

export interface Resolved {
  index: number;
  candidate: SelectorCandidate;
  refs: ElementRef[];
}

/** Try candidates in listed order; the first that resolves at least one element wins. */
export async function resolveFirst(
  session: Session,
  candidates: readonly SelectorCandidate[],
  within?: ElementRef,
): Promise<Resolved | null> {
  for (const [index, candidate] of candidates.entries()) {
    const refs = await session.resolve(candidate, within);
    if (refs.length > 0) return { index, candidate, refs };
  }
  return null;
}

/** One table of one page. */
export interface TableExtraction {
  /** Table name; `items` for a shorthand recipe. */
  name: string;
  /** Rows kept after dropping those with a missing required field, `_index` renumbered. */
  rows: Row[];
  /** Containers extracted (one without an item block), before dropping. */
  containerCount: number;
  /** The first extracted row, before dropping, or null when there were none. */
  firstRow: Row | null;
  /** Rows left out because a required field resolved nothing or read empty: container index and the fields that were missing. */
  dropped: DroppedRow[];
  item: RunReport['item'];
  fields: FieldReport[];
  /** Required fields that resolved on no row at all (or the item container, when nothing matched). */
  missingRequired: string[];
  warnings: string[];
  /** Targets that healed, with their new selectors, in the order they were resolved. */
  promotions: Promotion[];
  /** Selectors each target resolved with, for later pages to reuse without the ladder; null for an item table that matched nothing. */
  resolved: ResolvedSelectors | null;
  /** How the table's frame resolved, for a table with `frame`. */
  frame?: FrameReport;
}

/** Every table of one page, in recipe order. */
export interface PageExtraction {
  tables: TableExtraction[];
  /** Targets that healed, across tables, in the order they were resolved. */
  promotions: Promotion[];
  /** Per table, in recipe order: what later pages reuse, or null when the table must still be resolved. */
  resolved: (ResolvedSelectors | null)[];
}

export interface DroppedRow {
  index: number;
  fields: string[];
}

/** The selectors page 1 settled on, so later pages skip the healing ladder. */
export interface ResolvedSelectors {
  /** Item container selectors, or null when the table has no item block or nothing matched. */
  item: SelectorCandidate[] | null;
  /** List parent selectors, or null when the table has no `item.within` or nothing matched. */
  within?: SelectorCandidate[] | null;
  /** Per table field, in table order: the selectors that resolved it, or null when nothing did. */
  fields: (SelectorCandidate[] | null)[];
  /** Frame selectors, for a table with `frame`. */
  frame?: SelectorCandidate[];
}

export interface ExtractOptions {
  pageUrl: string;
  page: number;
  /** Healing ladder. Default: the stored candidates only, in order. */
  ladder?: readonly Resolver[];
  /**
   * Generate fresh selectors for targets resolved by a later stored candidate
   * too, not only for targets found by a snapshot rung. Default false.
   */
  promote?: boolean;
  /** Called once per healed target, before its field report exists. */
  onHealed?: (promotion: Promotion) => void;
  viewport?: Viewport;
  /** Selectors from an earlier page, per table: used as they are, with no healing ladder. A null entry goes through the ladder. */
  resolved?: readonly (ResolvedSelectors | null)[];
  /** Extract only primary table containers from this index on (a page that grew); `_index` restarts at 0. */
  fromIndex?: number;
  /** Move the mouse over the elements of `hover` fields before reading them. Default true; the recorder preview turns it off. */
  hover?: boolean;
  /** How long a table's iframe document may take to load, in ms; the run's navigation timeout. */
  frameTimeoutMs?: number;
  /** Active loop element and index bindings for cross-scope and template value fields. */
  scope?: ExecScope;
  /** Recipe variable values for `value` template fields. */
  vars?: Readonly<Record<string, string>>;
  /** Run-scoped cache of settled selectors for top-level named `lists`. */
  listCache?: Map<string, ResolvedList>;
  /** Starting `_index` offset for `Per extract` tables accumulating rows across loop iterations. */
  indexOffset?: number;
}

export interface TableExtractOptions extends Omit<ExtractOptions, 'resolved'> {
  /** Selectors this table settled on on an earlier page. */
  resolved?: ResolvedSelectors;
  /** Table name to prefix warnings with, for recipes with several tables. */
  label?: string;
}

/** Drop containers that also match one of the exclusion candidates, looked up in `base` (a frame root) or the document. */
export async function excludeContainers(
  session: Session,
  containers: ElementRef[],
  exclude: readonly SelectorCandidate[],
  base?: ElementRef,
): Promise<ElementRef[]> {
  if (exclude.length === 0) return containers;
  const excluded: ElementRef[] = [];
  for (const candidate of exclude) excluded.push(...(await session.resolve(candidate, base)));
  if (excluded.length === 0) return containers;
  const kept: ElementRef[] = [];
  for (const container of containers) {
    let drop = false;
    for (const other of excluded) {
      if (await session.same(container, other)) {
        drop = true;
        break;
      }
    }
    if (!drop) kept.push(container);
  }
  return kept;
}

async function readValue(session: Session, field: RecipeField, ref: ElementRef, pageUrl: string): Promise<unknown> {
  const attr = field.attr ?? defaultAttr(field.type);
  const raw = await session.read(ref, { ...(attr ? { attr } : {}), mode: readMode(field.type) });
  return convertValue(field.type, raw, pageUrl);
}

/**
 * A field's value on one row: found only when an element resolved and its
 * converted value is neither null nor empty. Empty values yield null.
 */
async function fieldValue(session: Session, field: RecipeField, ref: ElementRef | undefined, pageUrl: string): Promise<{ value: unknown; found: boolean }> {
  const value = ref ? await readValue(session, field, ref, pageUrl) : null;
  return value === null || value === '' ? { value: null, found: false } : { value, found: true };
}

/** How a target ended up after the ladder: the selectors rows use, and its promotion when it healed. */
interface Settled {
  resolution: Resolution;
  selectors: SelectorCandidate[];
  promotion: Promotion | null;
}

const UNRESOLVED: HealOutcome = { kind: 'unresolved' };

/** Whether the ladder goes past the stored candidates, so an unresolved target may still be found another way. */
const heals = (ladder: readonly Resolver[]) => ladder.some((rung) => rung !== candidatesResolver && rung !== firstCandidateResolver);

/** Promote when the target healed; item scoped fuzzy matches must hold in at least half the containers. */
const settleWith =
  (target: HealTarget, ctx: HealContext, promoteStored: boolean) =>
  async (resolution: Resolution): Promise<Settled | null> => {
    const { outcome } = resolution;
    if (!isHealed(outcome)) return { resolution, selectors: target.selectors, promotion: null };
    const snapshotRung = outcome.kind !== 'candidate';
    if (!snapshotRung && !promoteStored) {
      return { resolution, selectors: target.selectors.slice(outcome.index), promotion: null };
    }
    const promotion = await promote(target, resolution, ctx);
    const containers = ctx.containers?.length ?? 0;
    const heldBy = promotion.coverage ?? containers;
    if (target.kind === 'field' && target.scope === 'item' && snapshotRung && outcome.kind !== 'user' && heldBy * 2 < containers) {
      return null;
    }
    return { resolution, selectors: promotion.selectors, promotion };
  };

/** Item containers the selectors find (inside the list parent, else `base`), minus the exclusions. */
export async function containersFor(
  session: Session,
  selectors: readonly SelectorCandidate[],
  exclude: readonly SelectorCandidate[],
  within?: ElementRef,
  base?: ElementRef,
): Promise<ElementRef[]> {
  const found = await resolveFirst(session, selectors, within ?? base);
  return found ? excludeContainers(session, found.refs, exclude, base) : [];
}

/**
 * The list parent: the first element the first resolving `within` candidate
 * matches. Undefined for a recipe without `within`; null when nothing resolves.
 */
export async function listParent(session: Session, within: readonly SelectorCandidate[] | undefined | null, base?: ElementRef): Promise<ElementRef | null | undefined> {
  if (!within) return undefined;
  const found = await resolveFirst(session, within, base);
  return found?.refs[0] ?? null;
}

export interface ResolveListOptions {
  /** Dynamic parent element (e.g. from `within: "$company"`). */
  within?: ElementRef;
  /** Shared cache of settled selectors for named lists. */
  listCache?: Map<string, ResolvedList>;
  /** Healing ladder for first-time resolution; defaults to stored candidates only. */
  ladder?: readonly Resolver[];
  promote?: boolean;
  onHealed?: (promotion: Promotion) => void;
  viewport?: Viewport;
  frameTimeoutMs?: number;
}

/**
 * Resolve all elements of a named `ListDef` or inline `RecipeItem`, applying
 * optional static `within`, `frame`, `exclude`, and shared `listCache` healing.
 */
export async function resolveListElements(
  session: Session,
  recipe: Recipe,
  spec: ListDef | RecipeItem,
  opts: ResolveListOptions = {},
): Promise<ElementRef[]> {
  const listName = 'name' in spec ? spec.name : undefined;
  const cached = listName ? opts.listCache?.get(listName) : undefined;
  const frameSpec = 'frame' in spec ? spec.frame : undefined;

  let base: ElementRef | undefined = opts.within;
  let frameSelectors: SelectorCandidate[] | undefined = cached?.frame;
  if (!base && frameSpec) {
    if (cached?.frame) {
      const found = await resolveFirst(session, cached.frame);
      const root = found ? await session.frameRoot(found.refs[0]!, opts.frameTimeoutMs !== undefined ? { timeoutMs: opts.frameTimeoutMs } : undefined) : null;
      if (!root) return [];
      base = root;
    } else {
      const target: HealTarget & { kind: 'frame' } = {
        kind: 'frame',
        of: 'table',
        ...(listName ? { table: listName } : {}),
        selectors: frameSpec.selectors,
        ...(frameSpec.fingerprint ? { fingerprint: frameSpec.fingerprint } : {}),
      };
      const frame = await resolveFrame(session, recipe, target, {
        ...(opts.ladder ? { ladder: opts.ladder } : {}),
        promote: opts.promote ?? false,
        ...(opts.viewport ? { viewport: opts.viewport } : {}),
        ...(opts.frameTimeoutMs !== undefined ? { timeoutMs: opts.frameTimeoutMs } : {}),
      });
      if (frame.promotion) opts.onHealed?.(frame.promotion);
      if (!frame.root) return [];
      base = frame.root;
      frameSelectors = frame.selectors;
    }
  }

  let parent: ElementRef | undefined;
  let withinSelectors: SelectorCandidate[] | null | undefined = cached?.within;
  if (spec.within) {
    const withinCands = cached?.within ?? spec.within;
    const foundParent = await listParent(session, withinCands, base);
    if (foundParent === null) return [];
    parent = foundParent;
    withinSelectors = withinCands;
  }

  let refs: ElementRef[] = [];
  let itemSelectors: SelectorCandidate[] = cached?.selectors ?? spec.selectors;
  if (cached) {
    refs = await containersFor(session, cached.selectors, spec.exclude ?? [], parent, base);
    return refs;
  }

  const ladder = opts.ladder ?? [candidatesResolver];
  if (heals(ladder)) {
    const cache = new SnapshotCache(session);
    const ctx = healContext({
      session,
      cache,
      threshold: recipe.healing.fuzzyThreshold,
      recipe,
      ...(parent ?? base ? { within: parent ?? base } : {}),
      ...(opts.viewport ? { viewport: opts.viewport } : {}),
    });
    const target: HealTarget = {
      kind: 'item',
      ...(listName ? { table: listName } : {}),
      selectors: spec.selectors,
      ...(spec.fingerprint ? { fingerprint: spec.fingerprint } : {}),
    };
    const settled = await resolveTarget(ladder, target, ctx, settleWith(target, ctx, opts.promote ?? false));
    if (settled?.promotion) opts.onHealed?.(settled.promotion);
    if (settled) {
      refs = settled.resolution.refs;
      itemSelectors = settled.selectors;
      if (settled.resolution.outcome.kind !== 'candidate' && settled.selectors[0]) {
        const all = await session.resolve(settled.selectors[0], parent ?? base);
        if (all.length > refs.length) refs = all;
      }
    }
    refs = await excludeContainers(session, refs, spec.exclude ?? [], base);
  } else {
    const found = await resolveFirst(session, spec.selectors, parent ?? base);
    if (found) {
      itemSelectors = spec.selectors.slice(found.index);
      refs = await excludeContainers(session, found.refs, spec.exclude ?? [], base);
    }
  }

  if (listName && refs.length > 0 && opts.listCache) {
    opts.listCache.set(listName, {
      selectors: itemSelectors,
      ...(withinSelectors !== undefined ? { within: withinSelectors } : {}),
      ...(frameSelectors ? { frame: frameSelectors } : {}),
    });
  }
  return refs;
}

/**
 * How many containers of a table the page holds now, with the selectors an
 * earlier page resolved. A table without a list/item block, or no table, counts
 * one per page.
 */
export async function countItems(
  session: Session,
  table: RecipeTable | null,
  resolved: ResolvedSelectors | null | undefined,
  recipe?: Pick<Recipe, 'lists' | 'healing'>,
  listCache?: Map<string, ResolvedList>,
): Promise<number> {
  if (!table) return 1;
  const listDef = table.list && recipe ? listByName(recipe, table.list) : undefined;
  const itemSpec = listDef ?? table.item;
  if (!itemSpec) return 1;
  const cachedList = table.list ? listCache?.get(table.list) : undefined;
  const selectors = resolved?.item ?? cachedList?.selectors ?? itemSpec.selectors;
  if (!selectors || selectors.length === 0) return 0;
  let base: ElementRef | undefined;
  const frameSelectors = resolved?.frame ?? cachedList?.frame ?? listDef?.frame?.selectors ?? table.frame?.selectors;
  if (frameSelectors) {
    const frame = await resolveFirst(session, frameSelectors);
    const root = frame ? await session.frameRoot(frame.refs[0]!) : null;
    if (!root) return 0;
    base = root;
  }
  const withinCands = resolved?.within ?? cachedList?.within ?? itemSpec.within;
  const parent = itemSpec.within ? await listParent(session, withinCands, base) : undefined;
  if (parent === null) return 0;
  return (await containersFor(session, selectors, itemSpec.exclude ?? [], parent, base)).length;
}

export interface TargetResult {
  /** The element to act on, or null when no rung found it. */
  ref: ElementRef | null;
  /** Selectors to reuse on later pages. */
  selectors: SelectorCandidate[];
  outcome: HealOutcome;
  promotion: Promotion | null;
  notes: string[];
}

export type PaginationTargetResult = FramedTargetResult;

export interface TargetOptions {
  ladder?: readonly Resolver[];
  promote?: boolean;
  viewport?: Viewport;
  /** A frame root to resolve in instead of the document. */
  within?: ElementRef;
}

/** Resolve a page scoped target (the pagination target, a step target, a frame) through the healing ladder against the document or a frame root. */
export async function resolveDocumentTarget(session: Session, recipe: Recipe, target: HealTarget, opts: TargetOptions): Promise<TargetResult> {
  const notes: string[] = [];
  const ctx = healContext({
    session,
    cache: new SnapshotCache(session),
    threshold: recipe.healing.fuzzyThreshold,
    recipe,
    ...(opts.within ? { within: opts.within } : {}),
    note: (_, text) => notes.push(text),
    ...(opts.viewport ? { viewport: opts.viewport } : {}),
  });
  const settled = await resolveTarget(opts.ladder ?? [candidatesResolver], target, ctx, settleWith(target, ctx, opts.promote ?? false));
  if (!settled) return { ref: null, selectors: target.selectors, outcome: UNRESOLVED, promotion: null, notes };
  return {
    ref: settled.resolution.refs[0] ?? null,
    selectors: settled.selectors,
    outcome: settled.resolution.outcome,
    promotion: settled.promotion,
    notes,
  };
}

/** A resolved frame: the root of its document to pass as `within`, or null when it is missing or does not load. */
export interface FrameResult extends TargetResult {
  root: ElementRef | null;
  report: FrameReport;
}

export interface FrameOptions extends Omit<TargetOptions, 'within'> {
  /** How long the iframe's document may take to load, in ms. */
  timeoutMs?: number;
  /** Selectors an earlier page settled on: used as they are, with no healing ladder. */
  reuse?: SelectorCandidate[];
}

/**
 * Resolve a frame target in the top document, through the healing ladder or
 * with reused selectors, then wait for its document. The frame target's
 * owner is named by `target`, so a healed frame is written back to it.
 */
export async function resolveFrame(session: Session, recipe: Recipe, target: HealTarget & { kind: 'frame' }, opts: FrameOptions): Promise<FrameResult> {
  let result: TargetResult;
  if (opts.reuse) {
    const found = await resolveFirst(session, opts.reuse);
    result = {
      ref: found?.refs[0] ?? null,
      selectors: opts.reuse,
      outcome: found ? { kind: 'candidate', index: 0 } : UNRESOLVED,
      promotion: null,
      notes: [],
    };
  } else {
    result = await resolveDocumentTarget(session, recipe, target, opts);
  }
  const root = result.ref ? await session.frameRoot(result.ref, opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : undefined) : null;
  const notes = [...result.notes, ...(result.ref && !root ? ['the frame is not a same-origin iframe, or its document did not load in time'] : [])];
  const report: FrameReport = {
    candidateIndex: result.outcome.kind === 'candidate' ? result.outcome.index : null,
    candidate: result.ref ? (result.selectors[0] ?? null) : null,
    outcome: result.outcome,
    ...(notes.length > 0 ? { notes } : {}),
  };
  return { ...result, root, report };
}

/** The heal target for a table's frame. */
export function tableFrameTarget(frame: Frame, table: string): HealTarget & { kind: 'frame' } {
  return { kind: 'frame', of: 'table', table, selectors: frame.selectors, ...(frame.fingerprint ? { fingerprint: frame.fingerprint } : {}) };
}

/** A target resolved through its frame, when it has one. */
export interface FramedTargetResult extends TargetResult {
  /** How the frame resolved, for a target with a frame. */
  frame?: FrameResult;
}

export interface FramedTargetOptions extends Omit<TargetOptions, 'within'> {
  /** How long the iframe's document may take to load, in ms. */
  timeoutMs?: number;
  /** Selectors an earlier page settled on, for the target and its frame: used as they are, with no healing ladder. */
  reuse?: { selectors: SelectorCandidate[]; frame?: SelectorCandidate[] };
}

/**
 * Resolve a target that may sit inside an iframe: the frame first, in the top
 * document, then the target inside the frame's document. A frame that does
 * not resolve or load leaves the target unresolved.
 */
export async function resolveFramedTarget(
  session: Session,
  recipe: Recipe,
  target: HealTarget,
  frame: (HealTarget & { kind: 'frame' }) | null,
  opts: FramedTargetOptions,
): Promise<FramedTargetResult> {
  const { reuse, timeoutMs, ...rest } = opts;
  let framed: FrameResult | undefined;
  if (frame) {
    framed = await resolveFrame(session, recipe, frame, { ...rest, ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(reuse?.frame ? { reuse: reuse.frame } : {}) });
    if (!framed.root) return { ref: null, selectors: target.selectors, outcome: UNRESOLVED, promotion: null, notes: framed.report.notes ?? [], frame: framed };
  }
  const within = framed?.root ?? undefined;
  let result: TargetResult;
  if (reuse) {
    const found = await resolveFirst(session, reuse.selectors, within);
    result = { ref: found?.refs[0] ?? null, selectors: reuse.selectors, outcome: found ? { kind: 'candidate', index: 0 } : UNRESOLVED, promotion: null, notes: [] };
  } else {
    result = await resolveDocumentTarget(session, recipe, target, { ...rest, ...(within ? { within } : {}) });
  }
  return { ...result, ...(framed ? { frame: framed } : {}) };
}

/** Resolve the paginate block's target through the healing ladder, like a page scoped field, inside its frame when it has one. */
export async function resolvePaginationTarget(session: Session, recipe: Recipe, opts: FramedTargetOptions): Promise<FramedTargetResult> {
  const stored = paginateOf(recipe)?.target;
  if (!stored) return { ref: null, selectors: [], outcome: UNRESOLVED, promotion: null, notes: [] };
  const target: HealTarget = { kind: 'pagination', selectors: stored.selectors, ...(stored.fingerprint ? { fingerprint: stored.fingerprint } : {}) };
  const frame: (HealTarget & { kind: 'frame' }) | null = stored.frame
    ? { kind: 'frame', of: 'pagination', selectors: stored.frame.selectors, ...(stored.frame.fingerprint ? { fingerprint: stored.frame.fingerprint } : {}) }
    : null;
  return resolveFramedTarget(session, recipe, target, frame, opts);
}

function fieldTarget(field: RecipeField, index: number, table: string): HealTarget {
  return {
    kind: 'field',
    index,
    table,
    name: field.name,
    scope: field.scope,
    optional: field.optional,
    type: field.type,
    ...(field.attr ? { attr: field.attr } : {}),
    selectors: field.selectors ?? [],
    ...(field.fingerprint ? { fingerprint: field.fingerprint } : {}),
  };
}

/** Share of words two texts have in common (Jaccard over lower-cased whitespace tokens). */
function wordOverlap(a: string, b: string): number {
  const words = (t: string) => new Set(t.toLowerCase().split(/\s+/).filter(Boolean));
  const x = words(a);
  const y = words(b);
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  const all = x.size + y.size - shared;
  return all === 0 ? 0 : shared / all;
}

/**
 * The item container that best matches the item fingerprint: field
 * fingerprints were recorded in that item, so snapshot rungs compare like
 * with like even when the page reordered its items. The first container when
 * the item has no fingerprint or no container stands out.
 *
 * When the item container healed (`shape` differs from `recorded`), the
 * containers no longer look like the recorded one; the one sharing the most
 * words with the recorded item's text is taken instead, since the words
 * (title, price) identify the item whatever its markup.
 */
async function probeContainer(
  session: Session,
  cache: SnapshotCache,
  containers: readonly ElementRef[],
  recorded: Fingerprint | undefined,
  shape: Fingerprint | undefined,
  threshold: number,
  base?: ElementRef,
): Promise<ElementRef | undefined> {
  const first = containers[0];
  const fp = shape ?? recorded;
  if (!fp || containers.length < 2) return first;
  const root = await cache.get(base);
  const matches = rankMatches({ kind: 'item', selectors: [], fingerprint: fp }, root, { outerAncestors: [] }, true);
  let best: AnnotatedNode | undefined;
  if (recorded && shape && shape !== recorded && recorded.textSample) {
    const sample = recorded.textSample;
    best = matches
      .map((m, order) => ({ node: m.node, order, overlap: wordOverlap(sample, normalize(textContent(m.node))) }))
      .sort((a, b) => b.overlap - a.overlap || a.order - b.order)[0]?.node;
  } else if (matches[0] && matches[0].score >= threshold) {
    best = matches[0].node;
  }
  if (!best) return first;
  const ref = await refForNode(session, best, base);
  if (!ref) return first;
  for (const container of containers) if (await session.same(container, ref)) return container;
  return first;
}

/**
 * Extract every row of one table on the current page. Each target (item
 * container, then page fields, then item fields) goes through the healing
 * ladder once: page scoped targets against the document, item scoped fields
 * against the first item container, with the winning selector reused for the
 * other containers.
 */
export async function extractTable(session: Session, recipe: Recipe, table: RecipeTable, opts: TableExtractOptions): Promise<TableExtraction> {
  const ladder = opts.ladder ?? [candidatesResolver];
  const cache = new SnapshotCache(session);
  const threshold = recipe.healing.fuzzyThreshold;
  const promotions: Promotion[] = [];

  const listDef = table.list ? listByName(recipe, table.list) : undefined;
  const itemSpec = listDef ?? table.item;
  const cachedList = table.list ? opts.listCache?.get(table.list) : undefined;
  const effectiveFrame = table.frame ?? listDef?.frame;

  // A framed table resolves everything inside its iframe's document: `base` stands for the document below.
  let base: ElementRef | undefined;
  let frame: FrameResult | undefined;
  if (effectiveFrame) {
    const reuseFrame = opts.resolved?.frame ?? cachedList?.frame;
    frame = await resolveFrame(session, recipe, tableFrameTarget(effectiveFrame, table.name), {
      ladder,
      promote: opts.promote ?? false,
      ...(opts.viewport ? { viewport: opts.viewport } : {}),
      ...(opts.frameTimeoutMs !== undefined ? { timeoutMs: opts.frameTimeoutMs } : {}),
      ...(reuseFrame ? { reuse: reuseFrame } : {}),
    });
    if (frame.promotion) {
      promotions.push(frame.promotion);
      opts.onHealed?.(frame.promotion);
    }
    if (!frame.root) return framelessTable(table, frame, promotions, opts);
    base = frame.root;
  }

  const notes = new Map<string, string[]>();
  const note = (target: HealTarget, text: string) => {
    const name = targetName(target);
    notes.set(name, [...(notes.get(name) ?? []), text]);
  };
  const context = (
    extra: { within?: ElementRef; containers?: readonly ElementRef[]; probe?: () => Promise<ElementRef | undefined>; outerAncestors?: readonly string[] } = {},
  ): HealContext =>
    healContext({ session, cache, threshold, note, recipe, ...(base ? { within: base } : {}), ...extra, ...(opts.viewport ? { viewport: opts.viewport } : {}) });

  const settle = (target: HealTarget, ctx: HealContext) => settleWith(target, ctx, opts.promote ?? false);
  const reused = opts.resolved;
  /** A target settled on page 1, replayed with its selectors and no ladder. */
  const replay = async (selectors: SelectorCandidate[] | null, within?: ElementRef): Promise<Settled | null> => {
    if (!selectors) return null;
    const found = await resolveFirst(session, selectors, within ?? base);
    const selector = found?.candidate ?? selectors[0]!;
    return {
      resolution: { refs: found?.refs ?? [], outcome: found ? { kind: 'candidate', index: found.index } : UNRESOLVED, selector },
      selectors,
      promotion: null,
    };
  };
  const record = (settled: Settled | null) => {
    if (!settled?.promotion) return;
    promotions.push(settled.promotion);
    opts.onHealed?.(settled.promotion);
  };

  // List parent, then the item container inside it.
  let containers: (ElementRef | undefined)[] = [undefined];
  let item: RunReport['item'] = null;
  let itemAncestors: readonly string[] = [];
  let itemFingerprint: Fingerprint | undefined;
  let itemSelectors: SelectorCandidate[] | null = null;
  let withinSelectors: SelectorCandidate[] | null = null;
  let parent: ElementRef | undefined;
  let withinReport: NonNullable<RunReport['item']>['within'];
  /** The list parent resolved nothing: without healing the containers count as unresolved. */
  let withinMissing = false;
  if (itemSpec?.within) {
    const reusedWithin = reused?.within ?? cachedList?.within;
    if (reused || cachedList?.within !== undefined) {
      withinSelectors = reusedWithin ?? null;
      const found = withinSelectors ? await resolveFirst(session, withinSelectors, base) : null;
      parent = found?.refs[0];
      withinReport = {
        candidateIndex: found ? 0 : null,
        candidate: withinSelectors?.[0] ?? null,
        outcome: found ? { kind: 'candidate', index: 0 } : UNRESOLVED,
      };
    } else {
      const target: HealTarget = {
        kind: 'within',
        table: table.name,
        selectors: itemSpec.within,
        ...(itemSpec.withinFingerprint ? { fingerprint: itemSpec.withinFingerprint } : {}),
      };
      const ctx = context();
      const settled = await resolveTarget(ladder, target, ctx, settle(target, ctx));
      record(settled);
      parent = settled?.resolution.refs[0];
      const outcome = settled?.resolution.outcome ?? UNRESOLVED;
      withinSelectors = settled?.selectors ?? null;
      withinReport = {
        candidateIndex: outcome.kind === 'candidate' ? outcome.index : null,
        candidate: settled?.selectors[0] ?? null,
        outcome,
        ...(notes.has('within') ? { notes: notes.get('within')! } : {}),
      };
    }
    // With healing on, a list parent that cannot heal leaves the containers to the document.
    withinMissing = !parent && !heals(ladder);
  }
  const withinPart = withinReport ? { within: withinReport } : {};
  if (itemSpec && withinMissing) {
    containers = [];
    item = {
      candidateIndex: null,
      candidate: null,
      count: 0,
      outcome: UNRESOLVED,
      notes: ['the list parent (item.within) matched no element'],
      ...withinPart,
    };
  } else if (itemSpec && (reused || cachedList)) {
    const selectors = reused?.item ?? cachedList?.selectors ?? null;
    itemSelectors = selectors;
    const kept = selectors ? await containersFor(session, selectors, itemSpec.exclude ?? [], parent, base) : [];
    containers = kept;
    item = {
      candidateIndex: kept.length > 0 ? 0 : null,
      candidate: selectors?.[0] ?? null,
      count: kept.length,
      outcome: kept.length > 0 ? { kind: 'candidate', index: 0 } : UNRESOLVED,
      ...withinPart,
    };
  } else if (itemSpec) {
    const target: HealTarget = {
      kind: 'item',
      table: table.name,
      selectors: itemSpec.selectors,
      ...(itemSpec.fingerprint ? { fingerprint: itemSpec.fingerprint } : {}),
    };
    const ctx = context(parent ? { within: parent } : {});
    const settled = await resolveTarget(ladder, target, ctx, settle(target, ctx));
    record(settled);
    let refs: ElementRef[] = [];
    if (settled) {
      refs = settled.resolution.refs;
      if (settled.resolution.outcome.kind !== 'candidate' && settled.selectors[0]) {
        const all = await session.resolve(settled.selectors[0], parent ?? base);
        if (all.length > refs.length) refs = all;
      }
    }
    const kept = await excludeContainers(session, refs, itemSpec.exclude ?? [], base);
    containers = kept;
    const outcome = settled?.resolution.outcome ?? UNRESOLVED;
    item = {
      candidateIndex: outcome.kind === 'candidate' ? outcome.index : null,
      candidate: settled?.selectors[0] ?? null,
      count: kept.length,
      outcome,
      ...(notes.has('item') ? { notes: notes.get('item')! } : {}),
      ...withinPart,
    };
    itemSelectors = settled?.selectors ?? null;
    itemFingerprint = settled?.promotion?.fingerprint ?? itemSpec.fingerprint;
    itemAncestors = itemFingerprint?.ancestors ?? [];
    if (table.list && itemSelectors && kept.length > 0 && opts.listCache) {
      opts.listCache.set(table.list, {
        selectors: itemSelectors,
        ...(itemSpec.within ? { within: withinSelectors } : {}),
        ...(frame ? { frame: frame.selectors } : {}),
      });
    }
  }

  /** A `hover` field's element gets the real mouse over it right before it is read. */
  const hoverFor = async (field: RecipeField, ref: ElementRef | undefined) => {
    if (field.hover && ref && opts.hover !== false) await session.hover(ref);
  };

  // Fields: resolve each once, then read every row.
  interface FieldState {
    field: RecipeField;
    settled: Settled | null;
    pageValue?: { value: unknown; found: boolean };
    missingRows: number[];
  }
  const states: FieldState[] = [];
  const firstContainer = containers[0];
  const realContainers = containers.filter((c): c is ElementRef => c !== undefined);
  let probed: Promise<ElementRef | undefined> | undefined;
  const probe = () => (probed ??= probeContainer(session, cache, realContainers, itemSpec?.fingerprint, itemFingerprint, threshold, base));
  const varsValues = mergedVars(opts.vars, opts.scope);
  for (const [index, field] of table.fields.entries()) {
    // Recipe fields without `overrideUrl: 'element'` have no DOM target to extract in Phase 1.
    if (field.type === 'recipe' && field.overrideUrl !== 'element') {
      states.push({ field, settled: null, pageValue: { value: null, found: true }, missingRows: [] });
      continue;
    }
    // Template / loop-index value field: interpolate and convert directly without querying the DOM.
    if (field.value !== undefined) {
      const raw = fillText(field.value, recipe.vars, varsValues);
      const converted = convertValue(field.type, raw, opts.pageUrl);
      const found = converted !== null && converted !== '';
      states.push({ field, settled: null, pageValue: { value: found ? converted : null, found }, missingRows: [] });
      continue;
    }
    // Loop-variable scoped field (`scope` is neither `item` nor `page`).
    if (field.scope !== 'item' && field.scope !== 'page') {
      const loopRef = lookupLoopElement(opts.scope, field.scope);
      if (field.self === true) {
        await hoverFor(field, loopRef);
        const pageValue = await fieldValue(session, field, loopRef, opts.pageUrl);
        states.push({ field, settled: null, pageValue, missingRows: [] });
        continue;
      }
      if (!loopRef) {
        states.push({ field, settled: null, pageValue: { value: null, found: false }, missingRows: [] });
        continue;
      }
      const target = fieldTarget(field, index, table.name);
      if (reused) {
        const selectors = reused.fields[index] ?? null;
        const settled = await replay(selectors, loopRef);
        const ref = settled?.resolution.refs[0];
        await hoverFor(field, ref);
        const pageValue = await fieldValue(session, field, ref, opts.pageUrl);
        states.push({ field, settled, pageValue, missingRows: [] });
      } else {
        const ctx = context({ within: loopRef });
        const settled = await resolveTarget(ladder, target, ctx, settle(target, ctx));
        record(settled);
        const ref = settled?.resolution.refs[0];
        await hoverFor(field, ref);
        const pageValue = await fieldValue(session, field, ref, opts.pageUrl);
        states.push({ field, settled, pageValue, missingRows: [] });
      }
      continue;
    }
    const target = fieldTarget(field, index, table.name);
    if (reused) {
      const selectors = reused.fields[index] ?? null;
      if (field.scope === 'page') {
        const settled = await replay(selectors);
        const ref = settled?.resolution.refs[0];
        await hoverFor(field, ref);
        const pageValue = await fieldValue(session, field, ref, opts.pageUrl);
        states.push({ field, settled, pageValue, missingRows: [] });
      } else {
        const outcome: HealOutcome = selectors ? { kind: 'candidate', index: 0 } : UNRESOLVED;
        states.push({
          field,
          settled: selectors ? { resolution: { refs: [], outcome, selector: selectors[0]! }, selectors, promotion: null } : null,
          missingRows: [],
        });
      }
      continue;
    }
    if (field.scope === 'page') {
      const ctx = context();
      const settled = await resolveTarget(ladder, target, ctx, settle(target, ctx));
      record(settled);
      const ref = settled?.resolution.refs[0];
      await hoverFor(field, ref);
      const pageValue = await fieldValue(session, field, ref, opts.pageUrl);
      states.push({ field, settled, pageValue, missingRows: [] });
      continue;
    }
    if (itemSpec && realContainers.length === 0) {
      states.push({ field, settled: null, missingRows: [] });
      continue;
    }
    const ctx = context({
      ...(firstContainer ? { within: firstContainer } : {}),
      ...(realContainers.length > 0 ? { containers: realContainers, probe } : {}),
      outerAncestors: itemAncestors,
    });
    const settled = await resolveTarget(ladder, target, ctx, settle(target, ctx));
    record(settled);
    states.push({ field, settled, missingRows: [] });
  }

  // Per row, an item field uses only its settled primary unless it opts into walking the candidates.
  const rowSelectors = states.map((s) => (s.settled ? (s.field.fallback ? s.settled.selectors : s.settled.selectors.slice(0, 1)) : null));
  const extracted: Row[] = [];
  for (const [index, container] of containers.slice(opts.fromIndex ?? 0).entries()) {
    const row: Row = { _page: opts.page, _index: index };
    for (const [n, state] of states.entries()) {
      let result = state.pageValue;
      if (!result) {
        const selectors = rowSelectors[n];
        const resolved = selectors ? await resolveFirst(session, selectors, container) : null;
        await hoverFor(state.field, resolved?.refs[0]);
        result = await fieldValue(session, state.field, resolved?.refs[0], opts.pageUrl);
      }
      if (!result.found) state.missingRows.push(index);
      row[state.field.name] = result.value;
    }
    extracted.push(row);
  }
  const containerCount = extracted.length;

  // Drop rows on which a required field resolved nothing or read empty.
  const dropped: DroppedRow[] = [];
  const rows: Row[] = [];
  const baseIndex = opts.indexOffset ?? 0;
  for (const [index, row] of extracted.entries()) {
    const fields = states.filter((s) => !s.field.optional && s.missingRows.includes(index)).map((s) => s.field.name);
    if (fields.length > 0) dropped.push({ index, fields });
    else rows.push({ ...row, _index: baseIndex + rows.length });
  }

  const fields: FieldReport[] = states.map(({ field, settled, missingRows }) => {
    const outcome = settled?.resolution.outcome ?? UNRESOLVED;
    const noDom = field.type === 'recipe' && field.overrideUrl !== 'element';
    const status: FieldReport['status'] = noDom
      ? 'ok'
      : containerCount === 0 || missingRows.length === containerCount
        ? 'missing'
        : missingRows.length > 0
          ? 'partial'
          : isHealed(outcome)
            ? 'healed'
            : 'ok';
    return {
      name: field.name,
      type: field.type,
      optional: field.optional,
      candidateIndex: outcome.kind === 'candidate' ? outcome.index : null,
      candidate: settled?.selectors[0] ?? null,
      outcome,
      status,
      missingRows,
      ...(notes.has(field.name) ? { notes: notes.get(field.name)! } : {}),
    };
  });

  const missingRequired: string[] = [];
  const warnings: string[] = [];
  const prefix = opts.label ? `table "${opts.label}": ` : '';
  if (itemSpec && withinReport?.outcome.kind === 'unresolved') {
    if (withinMissing) missingRequired.push('within');
    else warnings.push(`${prefix}list parent (item.within) missing on page ${opts.page}; item containers were found in the whole document`);
  }
  if (itemSpec && containerCount === 0) missingRequired.push('item');
  for (const report of fields) {
    if (report.optional) continue;
    if (report.status === 'missing' && containerCount > 0) missingRequired.push(report.name);
    if (report.status === 'partial') {
      const n = report.missingRows.length;
      warnings.push(
        `${prefix}dropped ${n} row${n > 1 ? 's' : ''} on page ${opts.page}: required field "${report.name}" missing on row${n > 1 ? 's' : ''} ${report.missingRows.join(', ')}`,
      );
    }
  }

  // An item table that matched nothing has nothing to reuse: a later page resolves it afresh.
  const resolved: ResolvedSelectors | null =
    itemSpec && containerCount === 0 && !reused
      ? null
      : {
          item: itemSelectors,
          ...(itemSpec?.within ? { within: withinSelectors } : {}),
          fields: states.map((s) => s.settled?.selectors ?? null),
          ...(frame ? { frame: frame.selectors } : {}),
        };
  return {
    name: table.name,
    rows,
    containerCount,
    firstRow: extracted[0] ?? null,
    dropped,
    item,
    fields,
    missingRequired,
    warnings,
    promotions,
    resolved,
    ...(frame ? { frame: frame.report } : {}),
  };
}

/** A framed table whose frame did not resolve or load: no rows, and every required target missing. */
function framelessTable(table: RecipeTable, frame: FrameResult, promotions: Promotion[], opts: TableExtractOptions): TableExtraction {
  const prefix = opts.label ? `table "${opts.label}": ` : '';
  const fields: FieldReport[] = table.fields.map((field) => ({
    name: field.name,
    type: field.type,
    optional: field.optional,
    candidateIndex: null,
    candidate: null,
    outcome: UNRESOLVED,
    status: 'missing',
    missingRows: [],
    notes: ['the frame did not resolve'],
  }));
  return {
    name: table.name,
    rows: [],
    containerCount: 0,
    firstRow: null,
    dropped: [],
    item: table.item ? { candidateIndex: null, candidate: null, count: 0, outcome: UNRESOLVED, notes: ['the frame did not resolve'] } : null,
    fields,
    missingRequired: ['frame', ...(table.item ? ['item'] : []), ...table.fields.filter((f) => !f.optional).map((f) => f.name)],
    warnings: [`${prefix}frame missing on page ${opts.page}`],
    promotions,
    resolved: null,
    frame: frame.report,
  };
}

/**
 * Extract every table of the recipe on the current page, in recipe order.
 * `fromIndex` applies to the primary table only: other tables are read in
 * full and left to dedup.
 */
export async function extractPage(session: Session, recipe: Recipe, opts: ExtractOptions): Promise<PageExtraction> {
  const tables = tablesOf(recipe);
  const primary = primaryTableIndex(tables);
  const { resolved, fromIndex, ...rest } = opts;
  const out: TableExtraction[] = [];
  for (const [index, table] of tables.entries()) {
    const reused = resolved?.[index];
    out.push(
      await extractTable(session, recipe, table, {
        ...rest,
        ...(reused ? { resolved: reused } : {}),
        ...(fromIndex !== undefined && index === primary ? { fromIndex } : {}),
        ...(tables.length > 1 ? { label: table.name } : {}),
      }),
    );
  }
  return { tables: out, promotions: out.flatMap((t) => t.promotions), resolved: out.map((t) => t.resolved) };
}
