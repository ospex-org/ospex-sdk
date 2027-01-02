import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import type { PlatformPath } from 'node:path';

import { CLASSES, CREDITED, equalsBaseline, FAULT, RED_ELSEWHERE, sha256 } from './observe.js';
import type { Case, Expected, Failure, FailureShown, Hook, Observed, Row, RowClass, Site } from './observe.js';
import { fields, list, parsed, text, texts } from './shape.js';

/**
 * The census of the manifest's ninety-six ids, in its order: a row added, dropped, renamed or moved changes it. The
 * battery runs on Node 20, and a fault that Node 20 does not show has no row. That of `stayAwake` in src/request.ts is
 * one: its witness is the suite's run on Node 26.7.0, by the case in tests/node-requests.test.ts of requests that each
 * come after a pause.
 */
export const MANIFEST_IDS_SHA256 = 'dfd78060991c30bbba1042c854bcec671fee2343e2b193fdef6868ebdb6fe040';

const SAFE_ID = /^N[0-9]+(?:-[0-9]+)?$/;
const SAFE_NAME = '[A-Za-z0-9_][A-Za-z0-9._-]*';
const TEST_FILE = new RegExp(`^tests/${SAFE_NAME}\\.test\\.ts$`);
const TEST_FRAME = new RegExp(`^tests/${SAFE_NAME}\\.ts:[1-9][0-9]*$`);
const SOURCE_FILE = new RegExp(`^src/${SAFE_NAME}\\.ts$`);
const SEPARATORS = /[\\/]/;
const DRIVE = /^[A-Za-z]:/;
const UNSAFE_SEGMENTS = ['', '.', '..'];
const SHA256 = /^[0-9a-f]{64}$/;
const MESSAGE_LIMIT = 600;

/** The path rules of one convention: the platform's in a run, posix's or win32's in a check. */
export type PathRules = Pick<PlatformPath, 'relative' | 'isAbsolute' | 'sep'>;

/** The platform's path rules. */
export const PLATFORM_RULES: PathRules = { relative, isAbsolute, sep };

/** Both conventions' path rules, so that a check can hold under each. */
export const CONVENTIONS: readonly PathRules[] = [posix, win32];

/** Whether a path is a root or lies under it, by one convention's rules. Both are taken as they are given: canonical, or joined under a canonical root. */
export function within(root: string, candidate: string, rules: PathRules = PLATFORM_RULES): boolean {
  const rest = rules.relative(root, candidate);
  return rest === '' || (rest !== '..' && !rest.startsWith(`..${rules.sep}`) && !rules.isAbsolute(rest));
}

/**
 * Whether a path relative to a root stays under it by both conventions: split at either separator, it has no empty,
 * `.` or `..` segment, no drive, and it is absolute by neither.
 */
export function stays(path: string): boolean {
  return path.split(SEPARATORS).every((segment) => !UNSAFE_SEGMENTS.includes(segment)) && !DRIVE.test(path) && CONVENTIONS.every((rules) => !rules.isAbsolute(path));
}

function canonicalOf(path: string): string {
  const rest: string[] = [];
  let head = resolve(path);
  while (!existsSync(head) && dirname(head) !== head) {
    rest.unshift(basename(head));
    head = dirname(head);
  }
  return join(realpathSync(head), ...rest);
}

/**
 * Why a work folder cannot hold a battery's tree, or null when it can. The checkout and the work folder are each taken
 * by their canonical path (a part of the work folder not yet made is joined to its nearest existing folder's), and
 * neither may contain the other.
 */
export function scratchFault(checkout: string, work: string): string | null {
  const home = realpathSync(checkout);
  const scratch = canonicalOf(work);
  if (within(home, scratch)) return `the work folder ${scratch} is inside the checkout ${home}`;
  if (within(scratch, home)) return `the checkout ${home} is inside the work folder ${scratch}`;
  return null;
}

/** The ids' census: the sha256 of the ids in manifest order, one to a line. */
export function idsSha256(ids: readonly string[]): string {
  return sha256(ids.join('\n'));
}

function duplicates(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id, at) => ids.indexOf(id) !== at))];
}

function caseOf(value: unknown, what: string): Case {
  const item = fields(value, what);
  return { file: text(item.get('file'), `${what}: file`), test: text(item.get('test'), `${what}: test`) };
}

function failureOf(value: unknown, what: string): Failure {
  const item = fields(value, what);
  return { ...caseOf(value, what), error: text(item.get('error'), `${what}: error`), frame: text(item.get('frame'), `${what}: frame`, true) };
}

function siteOf(value: unknown, what: string): Site {
  const item = fields(value, what);
  const hash = (key: string): string => text(item.get(key), `${what}: ${key}`);
  return { target: hash('target'), beforeSha256: hash('beforeSha256'), afterSha256: hash('afterSha256'), spanBeforeSha256: hash('spanBeforeSha256'), spanAfterSha256: hash('spanAfterSha256') };
}

function hookOf(value: unknown, what: string): Hook {
  const item = fields(value, what);
  return { error: text(item.get('error'), `${what}: error`), frame: text(item.get('frame'), `${what}: frame`), diagnostic: text(item.get('diagnostic'), `${what}: diagnostic`) };
}

function patternFault(pattern: string): string | null {
  try {
    new RegExp(pattern);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The manifest's rows read from its JSON, each row's shape checked; their census and consistency are `manifestFaults`. */
export function manifestOf(json: string): Row[] {
  return list(parsed(json, 'manifest').get('rows'), 'manifest: rows').map((value, at) => {
    const item = fields(value, `manifest: row ${at + 1}`);
    const id = text(item.get('id'), `manifest: row ${at + 1}: id`);
    return {
      id,
      guard: text(item.get('guard'), `${id}: guard`),
      tests: texts(item.get('tests'), `${id}: tests`),
      sites: list(item.get('sites'), `${id}: sites`).map((site, index) => siteOf(site, `${id}: site ${index + 1}`)),
      witness: failureOf(item.get('witness'), `${id}: witness`),
      acceptance: caseOf(item.get('acceptance'), `${id}: acceptance`),
      hooks: list(item.get('hooks'), `${id}: hooks`).map((hook, index) => hookOf(hook, `${id}: hook ${index + 1}`)),
    };
  });
}

/**
 * The manifest's faults: its census, a repeated or unsafe id, and each row's one test file, its sites in the
 * package's source with their hashes, its witness and acceptance in its test file, and its hooks' frames and patterns.
 */
export function manifestFaults(rows: readonly Row[]): string[] {
  const ids = rows.map((row) => row.id);
  const faults: string[] = [];
  const census = idsSha256(ids);
  if (census !== MANIFEST_IDS_SHA256) faults.push(`the manifest's ids are not the frozen census: ${census}`);
  const repeated = duplicates(ids);
  if (repeated.length > 0) faults.push(`repeated ids: ${repeated.join(', ')}`);
  for (const row of rows) {
    if (!SAFE_ID.test(row.id)) faults.push(`${row.id}: not a safe id`);
    if (row.tests.length !== 1 || row.tests.some((file) => !TEST_FILE.test(file))) faults.push(`${row.id}: its tests are not one test file of the package`);
    if (row.sites.length === 0) faults.push(`${row.id}: no site`);
    if (row.sites.some((site) => !SOURCE_FILE.test(site.target))) faults.push(`${row.id}: a site outside the package's source`);
    if (row.sites.some((site) => ![site.beforeSha256, site.afterSha256, site.spanBeforeSha256, site.spanAfterSha256].every((hash) => SHA256.test(hash)))) faults.push(`${row.id}: a site's hash is not a sha256`);
    if (!row.tests.includes(row.witness.file) || !TEST_FRAME.test(row.witness.frame) || !row.witness.frame.startsWith(`${row.witness.file}:`)) faults.push(`${row.id}: its witness is not in its tests`);
    for (const hook of row.hooks) {
      if (!TEST_FRAME.test(hook.frame)) faults.push(`${row.id}: its hook's frame ${hook.frame} is not a line of the package's tests`);
      const bad = patternFault(hook.diagnostic);
      if (bad !== null) faults.push(`${row.id}: its hook's diagnostic is not a pattern: ${bad}`);
    }
    if (!row.tests.includes(row.acceptance.file)) faults.push(`${row.id}: its acceptance case is not in its tests`);
    if (row.acceptance.file === row.witness.file && row.acceptance.test === row.witness.test) faults.push(`${row.id}: its acceptance case is its witness`);
  }
  return faults;
}

function classOf(value: unknown, what: string): RowClass {
  const name = text(value, what);
  const found = CLASSES.find((item) => item === name);
  if (found === undefined) throw new Error(`${what}: ${name} is not one of ${CLASSES.join(', ')}`);
  return found;
}

/**
 * The baseline as read: where its lines were observed, or null while they are expectations that no hosted run has
 * observed and that earn no credit, and its lines.
 */
export interface Baseline {
  observedIn: string | null;
  lines: Expected[];
}

/** The baseline read from its JSON: one line a row, and a first failure with red elsewhere alone. */
export function baselineOf(json: string): Baseline {
  const top = parsed(json, 'baseline');
  const observedIn = top.get('observedIn') === null ? null : text(top.get('observedIn'), 'baseline: observedIn');
  const lines = list(top.get('rows'), 'baseline: rows').map((value, at) => {
    const item = fields(value, `baseline: row ${at + 1}`);
    const id = text(item.get('id'), `baseline: row ${at + 1}: id`);
    const rowClass = classOf(item.get('class'), `${id}: class`);
    return { id, rowClass, first: item.has('first') ? failureOf(item.get('first'), `${id}: first`) : null };
  });
  return { observedIn, lines };
}

/** The baseline's faults against the manifest: a line for every row and no other, none repeated, and a first failure with red elsewhere alone. */
export function baselineFaults(expected: readonly Expected[], rows: readonly Row[]): string[] {
  const faults: string[] = [];
  const repeated = duplicates(expected.map((item) => item.id));
  if (repeated.length > 0) faults.push(`repeated baseline lines: ${repeated.join(', ')}`);
  for (const item of expected) {
    if (!rows.some((row) => row.id === item.id)) faults.push(`${item.id}: a baseline line for no row of the manifest`);
    if ((item.rowClass === RED_ELSEWHERE) !== (item.first !== null)) faults.push(`${item.id}: a first failure goes with red elsewhere alone`);
  }
  for (const row of rows) if (!expected.some((item) => item.id === row.id)) faults.push(`${row.id}: no baseline line`);
  return faults;
}

function occurrences(haystack: Buffer, needle: Buffer): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); needle.length > 0 && at !== -1; at = haystack.indexOf(needle, at + needle.length)) count += 1;
  return count;
}

/** A site with its plant pair's bytes: the bytes it replaces and the bytes it puts in their place. */
export interface Plant {
  site: Site;
  before: Buffer;
  after: Buffer;
}

/**
 * A row's plants applied in order to the committed bytes of their targets. Each plant pair's spans must have the
 * site's span hashes, the site's target must have its declared sha256 as it stands when that site is applied, its
 * before span must occur in it exactly once, and the target with the after span in its place must have the site's
 * after sha256. Nothing is written.
 */
export function applyPlants(committed: ReadonlyMap<string, Buffer>, plants: readonly Plant[]): { planted: Map<string, Buffer>; faults: string[] } {
  const planted = new Map(committed);
  const faults: string[] = [];
  for (const [at, plant] of plants.entries()) {
    const what = `site ${at + 1}, ${plant.site.target}`;
    if (sha256(plant.before) !== plant.site.spanBeforeSha256 || sha256(plant.after) !== plant.site.spanAfterSha256) {
      faults.push(`${FAULT.plantChanged}: ${what}: the plant pair's spans are not the ones the manifest hashes`);
      continue;
    }
    const current = planted.get(plant.site.target);
    if (current === undefined) {
      faults.push(`${FAULT.notApplied}: ${what}: no such target`);
      continue;
    }
    if (sha256(current) !== plant.site.beforeSha256) {
      faults.push(`${FAULT.targetChanged}: ${what}: sha256 ${sha256(current)}, the plant was cut for ${plant.site.beforeSha256}`);
      continue;
    }
    const count = occurrences(current, plant.before);
    if (count !== 1) {
      faults.push(`${FAULT.notApplied}: ${what}: its before bytes occur ${count} times`);
      continue;
    }
    const start = current.indexOf(plant.before);
    const next = Buffer.concat([current.subarray(0, start), plant.after, current.subarray(start + plant.before.length)]);
    if (sha256(next) !== plant.site.afterSha256) faults.push(`${FAULT.notApplied}: ${what}: planted, it has sha256 ${sha256(next)}, not ${plant.site.afterSha256}`);
    planted.set(plant.site.target, next);
  }
  return { planted, faults };
}

/** One row as the run observed it, and whether the committed bytes of its targets were put back. */
export interface RowResult {
  id: string;
  observed: Observed;
  restored: boolean;
}

function shown(failure: FailureShown | null): string {
  if (failure === null) return 'none';
  const message = failure.message.length > MESSAGE_LIMIT ? `${failure.message.slice(0, MESSAGE_LIMIT)}…` : failure.message;
  return JSON.stringify({ ...failure, message });
}

/**
 * What the run prints for a row: its line, which holds only when the row is valid and equals its baseline line, and
 * its observation whole. A row with no baseline line differs, whatever it showed.
 */
export function rowLines(result: RowResult, expected: Expected | undefined): { lines: string[]; holds: boolean; credited: boolean } {
  const o = result.observed;
  const equal = equalsBaseline(o.rowClass, o.first, expected);
  const credited = o.faults.length === 0 && o.rowClass === CREDITED;
  const holds = equal && o.faults.length === 0;
  const first = o.rowClass === RED_ELSEWHERE && o.first !== null ? ` first ${o.first.file} > ${o.first.test} ${o.first.error} at ${o.first.frame}` : '';
  const line = `ROW ${result.id} expected ${expected?.rowClass ?? 'NONE'} observed ${o.rowClass ?? 'INVALID'} credited ${credited ? 'yes' : 'no'} ${equal ? 'equal' : 'DIFFERS'}${first}`;
  const observation = `OBSERVED ${result.id} ${JSON.stringify({ class: o.rowClass, witnessFailedAtItsFrame: o.witness, acceptance: o.acceptance, failed: o.failed, hooks: o.hooks, faults: o.faults })}`;
  const lineOf = o.rowClass === null ? null : { id: result.id, class: o.rowClass, ...(o.rowClass === RED_ELSEWHERE && o.first !== null ? { first: { file: o.first.file, test: o.first.test, error: o.first.error, frame: o.first.frame } } : {}) };
  return { lines: [line, observation, `FIRST ${result.id} ${shown(o.first)}`, `BASELINE LINE ${lineOf === null ? 'none: the row is not valid' : JSON.stringify(lineOf)}`], holds, credited };
}

/** The battery's totals: every row once, valid and equal to its line, and no line without a row. */
export interface Totals {
  rows: number;
  observed: number;
  credited: number;
  missing: string[];
  extra: string[];
  differing: string[];
  invalid: string[];
  classes: Record<string, { expected: number; observed: number }>;
  faults: string[];
}

/** The verdict: it holds only when every row ran once and holds, no baseline line names an id the manifest lacks, and the battery has no fault. */
export function verdict(results: readonly RowResult[], rows: readonly Row[], expected: readonly Expected[], faults: readonly string[]): { totals: Totals; ok: boolean } {
  const ids = rows.map((row) => row.id);
  const seen = results.map((result) => result.id);
  const classes: Record<string, { expected: number; observed: number }> = Object.fromEntries(CLASSES.map((name) => [name, { expected: 0, observed: 0 }]));
  for (const item of expected) {
    const tally = classes[item.rowClass];
    if (tally !== undefined) tally.expected += 1;
  }
  const differing: string[] = [];
  const invalid: string[] = [];
  let credited = 0;
  for (const result of results) {
    const line = rowLines(result, expected.find((item) => item.id === result.id));
    if (!line.holds) differing.push(result.id);
    if (line.credited) credited += 1;
    if (result.observed.rowClass === null) invalid.push(result.id);
    const tally = result.observed.rowClass === null ? undefined : classes[result.observed.rowClass];
    if (tally !== undefined) tally.observed += 1;
  }
  const totals: Totals = {
    rows: ids.length,
    observed: ids.filter((id) => seen.includes(id)).length,
    credited,
    missing: ids.filter((id) => !seen.includes(id)),
    extra: [...expected.map((item) => item.id).filter((id) => !ids.includes(id)), ...seen.filter((id) => !ids.includes(id)), ...duplicates(seen)],
    differing,
    invalid,
    classes,
    faults: [...faults],
  };
  const ok = totals.missing.length === 0 && totals.extra.length === 0 && differing.length === 0 && invalid.length === 0 && faults.length === 0 && totals.observed === ids.length;
  return { totals, ok };
}
