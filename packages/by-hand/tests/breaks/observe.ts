import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPORT_END_KEY } from './reporter.js';
import type { ErrorJson } from './reporter.js';
import { fields, flag, parsed, text, texts } from './shape.js';

/** The classes a row can have, in the order the totals print them. Credit goes with the first class alone. */
export const CLASSES = ['red', 'red-elsewhere', 'survived'] as const;
export type RowClass = (typeof CLASSES)[number];
export const CREDITED: RowClass = 'red';
/** The class of a row caught first at another assertion or case: the one class whose baseline line names its first failure. */
export const RED_ELSEWHERE: RowClass = 'red-elsewhere';
/** The class of a row whose plant no case caught. */
export const SURVIVED: RowClass = 'survived';

/** The faults that make a phase or a row invalid. Each refusal names one, so a check can tell them apart. */
export const FAULT = {
  notStarted: 'NOT-STARTED',
  spawn: 'SPAWN-FAILED',
  hung: 'HUNG',
  signal: 'SIGNAL',
  noReport: 'NO-REPORT',
  truncated: 'TRUNCATED',
  interrupted: 'INTERRUPTED',
  skipped: 'SKIPPED',
  todo: 'TODO',
  expectedFailure: 'EXPECTED-FAILURE',
  cancelled: 'CANCELLED',
  timedOut: 'TIMED-OUT',
  hook: 'HOOK',
  notCaseCode: 'NOT-CASE-CODE',
  notPassed: 'NOT-PASSED',
  noTests: 'NO-TESTS',
  exit: 'EXIT',
  cases: 'CASES-DIFFER',
  noCase: 'NO-SUCH-CASE',
  targetChanged: 'TARGET-CHANGED',
  plantChanged: 'PLANT-CHANGED',
  notApplied: 'NOT-APPLIED',
  typecheck: 'TYPECHECK',
  notRestored: 'NOT-RESTORED',
  selfCheck: 'SELF-CHECK',
} as const;

/** The test runner's failure types, as its events name them. */
export const FAILURE_TYPE = {
  caseCode: 'testCodeFailure',
  subtests: 'subtestsFailed',
  hook: 'hookFailed',
  cancelled: 'cancelledByParent',
  timeout: 'testTimeoutFailure',
} as const;

/** The states a case of a report can have. */
export const STATE = { passed: 'passed', failed: 'failed', skipped: 'skipped', todo: 'todo' } as const;

/** The marks a report's record can carry that keep what it holds from running as a case would, each with the fault it is. */
export const MARK_FAULT = { skip: FAULT.skipped, todo: FAULT.todo, expectFailure: FAULT.expectedFailure } as const;

/** One of the marks a report's record can carry. */
export type Mark = keyof typeof MARK_FAULT;

const MARKS: readonly Mark[] = ['skip', 'todo', 'expectFailure'];
const FILE_URL = 'file:';
const NODE_MODULES = 'node_modules';
const FRAME = /^\s+at (?:.*? \()?(.+?):(\d+):\d+\)?$/;
const LEADING_NAME = /^([A-Za-z_$][\w$]*)/;
const TYPECHECK_ERROR = /^(.+?)\((\d+),\d+\): error (TS\d+):/;
const COMPILER_ERROR = /\berror TS\d+:/;
/** How the names of a case's suites and its own name are joined into its full name. */
export const CASE_SEPARATOR = ' > ';
const PASS_EXIT = 0;
const FAIL_EXIT = 1;

/** How a child process ended: its exit code or signal, whether the phase limit cut it off, or why it never started. */
export interface Ending {
  exit: number | null;
  signal: string | null;
  cutoff: boolean;
  spawnError: string | null;
}

/** A case of a test file, by its file and its full name. */
export interface Case {
  file: string;
  test: string;
}

/**
 * A failed case and its first error, by the fields a baseline compares: the file, the case's full name, the error's
 * name and its innermost frame in the package, as `file:line`. A witness is written the same way.
 */
export interface Failure extends Case {
  error: string;
  frame: string;
}

/** A failure as a row prints it: the fields a baseline compares, and its message, which is never compared. */
export interface FailureShown extends Failure {
  message: string;
}

/**
 * A plant's site: the target, the sha256 of the whole target before and after the plant, and the sha256 of the
 * plant pair's two spans, the bytes taken out and the bytes put in.
 */
export interface Site {
  target: string;
  beforeSha256: string;
  afterSha256: string;
  spanBeforeSha256: string;
  spanAfterSha256: string;
}

/**
 * A hook of the test file that a row's plant may fail, declared with the row: its error's name, its frame, and a
 * pattern its whole message matches. It is allowed, it is shown, and it never stands for the witness.
 */
export interface Hook {
  error: string;
  frame: string;
  diagnostic: string;
}

/**
 * A row of the manifest: the guard it tests, its one test file, its plant's sites, its witness, its acceptance case
 * and the hooks its plant may fail.
 */
export interface Row {
  id: string;
  guard: string;
  tests: string[];
  sites: Site[];
  witness: Failure;
  acceptance: Case;
  hooks: Hook[];
}

/** A baseline line: the class the row is expected to have and, for a red elsewhere, the first failed case it shows. */
export interface Expected {
  id: string;
  rowClass: RowClass;
  first: Failure | null;
}

/** A case of a report: its state, the failure type the runner gave a failure, and its first error. */
export interface CaseSeen extends Case {
  state: string;
  expectFailure: boolean;
  failureType: string;
  error: FailureShown | null;
}

/** A failure the runner reports outside every case: a hook of the file or of a suite, or a suite's own error. */
export interface OutsideSeen extends FailureShown {
  failureType: string;
}

/** A suite, or the file itself, that the report marks: its name (empty for the file) and the mark. */
export interface MarkedSeen {
  file: string;
  test: string;
  mark: Mark;
}

/**
 * A run's report as the battery reads it: its cases in the order they ended, the failures outside every case, each
 * mark on a suite or on the file, and whether it ended.
 */
export interface Report {
  cases: CaseSeen[];
  outside: OutsideSeen[];
  marked: MarkedSeen[];
  ended: boolean;
}

/** The planted phase as classified: its class (null when the run is not valid), its faults and what it showed. */
export interface Observed {
  rowClass: RowClass | null;
  faults: string[];
  witness: boolean;
  acceptance: string;
  first: FailureShown | null;
  failed: string[];
  hooks: string[];
}

export function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

/** A path under the root, relative and with forward slashes, or null when it is outside the root or in its dependencies. */
export function inRoot(path: string, root: string): string | null {
  const full = posix.normalize(slashed(path.startsWith(FILE_URL) ? fileURLToPath(path) : path));
  const base = posix.normalize(slashed(root)).replace(/\/$/, '');
  if (!full.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null;
  const relative = full.slice(base.length + 1);
  return relative.split('/').includes(NODE_MODULES) ? null : relative;
}

/** The frames of a stack that are files of the package, innermost first, each as `file:line`. */
export function framesOf(stack: string, root: string): string[] {
  return stack.split('\n').flatMap((line) => {
    const match = FRAME.exec(line);
    if (match === null) return [];
    const file = inRoot(match[1] ?? '', root);
    return file === null ? [] : [`${file}:${match[2] ?? ''}`];
  });
}

function errorJsonOf(value: unknown, what: string): ErrorJson | null {
  if (value === null) return null;
  const item = fields(value, what);
  return {
    name: text(item.get('name'), `${what}: name`, true),
    message: text(item.get('message'), `${what}: message`, true),
    stack: text(item.get('stack'), `${what}: stack`, true),
    failureType: text(item.get('failureType'), `${what}: failureType`, true),
    cause: errorJsonOf(item.get('cause'), `${what}: cause`),
  };
}

/** The error a case threw: the test runner's own error carries it as its cause, and stands for it when it has none. */
function thrown(error: ErrorJson): ErrorJson {
  return error.failureType !== '' && error.cause !== null && error.cause.stack !== '' ? error.cause : error;
}

function failureOf(file: string, test: string, error: ErrorJson | null, root: string): FailureShown {
  if (error === null) return { file, test, error: '', frame: '', message: '' };
  const cause = thrown(error);
  const name = LEADING_NAME.exec(cause.stack)?.[1] ?? (cause.name === '' ? error.failureType : cause.name);
  return { file, test, error: name, frame: framesOf(cause.stack, root)[0] ?? '', message: cause.message };
}

/**
 * The reporter's file, read against the package's root in the tree. A file outside the root, a line after the end
 * line, or a line that is not the reporter's is refused. A suite that failed for a reason other than its cases is a
 * failure outside every case, and each mark of a suite or of the file is kept.
 */
export function reportOf(lines: string, root: string): Report {
  const cases: CaseSeen[] = [];
  const outside: OutsideSeen[] = [];
  const marked: MarkedSeen[] = [];
  let ended = false;
  for (const [at, line] of lines.split('\n').entries()) {
    if (line.trim() === '') continue;
    const what = `report line ${at + 1}`;
    if (ended) throw new Error(`${what}: a line after the report's end`);
    const item = parsed(line, what);
    if (item.has(REPORT_END_KEY)) {
      ended = flag(item.get(REPORT_END_KEY), `${what}: ${REPORT_END_KEY}`);
      continue;
    }
    const where = text(item.get('file'), `${what}: file`);
    const file = inRoot(where, root);
    if (file === null) throw new Error(`${what}: ${where} is not a file of the tree`);
    const passed = flag(item.get('passed'), `${what}: passed`);
    const path = item.get('path') === null ? null : texts(item.get('path'), `${what}: path`);
    const error = errorJsonOf(item.get('error'), `${what}: error`);
    const failureType = passed ? '' : (error?.failureType ?? '');
    const test = path === null ? '' : path.join(CASE_SEPARATOR);
    const suite = flag(item.get('suite'), `${what}: suite`);
    if (path === null || suite) {
      for (const mark of MARKS) if (flag(item.get(mark), `${what}: ${mark}`)) marked.push({ file, test, mark });
      if (!passed && !(suite && failureType === FAILURE_TYPE.subtests)) outside.push({ ...failureOf(file, test, error, root), failureType });
      continue;
    }
    const state = flag(item.get('todo'), `${what}: todo`) ? STATE.todo : flag(item.get('skip'), `${what}: skip`) ? STATE.skipped : passed ? STATE.passed : STATE.failed;
    const expectFailure = flag(item.get('expectFailure'), `${what}: expectFailure`);
    cases.push({ file, test, state, expectFailure, failureType, error: state === STATE.failed ? failureOf(file, test, error, root) : null });
  }
  return { cases, outside, marked, ended };
}

/** The errors tsc printed, each as `code file:line`, sorted. The exit code is not read. */
export function typecheckErrors(output: string): string[] {
  return output
    .split('\n')
    .flatMap((line) => {
      const match = TYPECHECK_ERROR.exec(line.trim());
      return match === null ? [] : [`${match[3] ?? ''} ${slashed(match[1] ?? '')}:${match[2] ?? ''}`];
    })
    .sort();
}

function stoppedFaults(phase: string, ending: Ending): string[] {
  if (ending.spawnError !== null) return [`${ending.spawnError.startsWith(FAULT.notStarted) ? FAULT.notStarted : FAULT.spawn}: ${phase}: ${ending.spawnError}`];
  if (ending.cutoff) return [`${FAULT.hung}: ${phase}`];
  if (ending.signal !== null) return [`${FAULT.signal}: ${phase}: ${ending.signal}`];
  return [];
}

/** The faults of a typecheck: it ended by itself, it printed no error, every error line is one this battery reads, and it exited 0. */
export function typecheckFaults(phase: string, ending: Ending, output: string): string[] {
  const stopped = stoppedFaults(phase, ending);
  if (stopped.length > 0) return stopped.map((fault) => `${FAULT.typecheck}: ${fault}`);
  const errors = typecheckErrors(output);
  const unread = output.split('\n').filter((line) => COMPILER_ERROR.test(line) && !TYPECHECK_ERROR.test(line.trim()));
  const faults = [...errors, ...unread].map((error) => `${FAULT.typecheck}: ${phase}: ${error}`);
  if (faults.length === 0 && ending.exit !== PASS_EXIT) faults.push(`${FAULT.typecheck}: ${phase}: exit ${ending.exit} with no error printed`);
  return faults;
}

/** Every case of a report as `file > full name`, sorted, to compare what ran in one phase with what ran in another. */
export function caseIds(report: Report): string[] {
  return report.cases.map((item) => `${item.file}${CASE_SEPARATOR}${item.test}`).sort();
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, at) => item === b[at]);
}

/** Whether two failures are the same by the fields a baseline compares. */
export function sameFailure(a: Failure | null, b: Failure | null): boolean {
  if (a === null || b === null) return a === b;
  return a.file === b.file && a.test === b.test && a.error === b.error && a.frame === b.frame;
}

/** Whether a failure outside every case is the declared hook: a hook's failure, with the hook's error and frame, and a message the hook's pattern matches whole. */
export function isHook(failure: OutsideSeen, hook: Hook): boolean {
  return failure.failureType === FAILURE_TYPE.hook && failure.error === hook.error && failure.frame === hook.frame && new RegExp(`^(?:${hook.diagnostic})$`).test(failure.message);
}

function failureTypeFault(failureType: string): string {
  if (failureType === FAILURE_TYPE.cancelled) return FAULT.cancelled;
  if (failureType === FAILURE_TYPE.timeout) return FAULT.timedOut;
  if (failureType === FAILURE_TYPE.hook) return FAULT.hook;
  return FAULT.notCaseCode;
}

/**
 * The faults of a completed run, whatever its phase: it ended by itself, its report is whole, it ran cases of its one
 * file alone, no case, suite or file is skipped, left to do or marked to fail, and no case failed by anything but its
 * own code. A failure outside every case is a fault unless it is one of the hooks given. When the own green's cases
 * are given, the run must have run exactly those.
 */
export function completedFaults(phase: string, ending: Ending, report: Report | null, file: string, ownCases: readonly string[] | null, hooks: readonly Hook[]): string[] {
  const stopped = stoppedFaults(phase, ending);
  if (stopped.length > 0) return stopped;
  if (report === null) return [`${FAULT.noReport}: ${phase}: exit ${ending.exit}`];
  const faults: string[] = [];
  if (!report.ended) faults.push(`${FAULT.truncated}: ${phase}: the report has no end line`);
  if (report.cases.length === 0) faults.push(`${FAULT.noTests}: ${phase}`);
  for (const item of report.cases) {
    const id = `${item.file}${CASE_SEPARATOR}${item.test}`;
    if (item.file !== file) faults.push(`${FAULT.cases}: ${phase}: ${item.file} is not the row's file`);
    if (item.state === STATE.skipped) faults.push(`${FAULT.skipped}: ${phase}: ${id}`);
    if (item.state === STATE.todo) faults.push(`${FAULT.todo}: ${phase}: ${id}`);
    if (item.expectFailure) faults.push(`${FAULT.expectedFailure}: ${phase}: ${id}`);
    if (item.state === STATE.failed && item.failureType !== FAILURE_TYPE.caseCode) faults.push(`${failureTypeFault(item.failureType)}: ${phase}: ${id}: ${item.failureType}`);
  }
  for (const item of report.marked) faults.push(`${MARK_FAULT[item.mark]}: ${phase}: ${item.test === '' ? `the file ${item.file}` : `the suite ${item.file}${CASE_SEPARATOR}${item.test}`}`);
  for (const failure of report.outside) {
    if (hooks.some((hook) => isHook(failure, hook))) continue;
    faults.push(`${failure.failureType === FAILURE_TYPE.hook ? FAULT.hook : FAULT.notCaseCode}: ${phase}: outside every case${failure.test === '' ? '' : ` in ${failure.test}`}: ${failure.failureType} ${failure.error} at ${failure.frame}`);
  }
  if (ownCases !== null && !sameList(caseIds(report), ownCases)) faults.push(`${FAULT.cases}: ${phase}: not the own green's cases`);
  return faults;
}

/**
 * The faults of a green phase: a completed run whose every case passed, with no failure outside a case, and exit 0.
 * With the own green's cases given, as for a run with the committed bytes put back, it ran exactly those.
 */
export function greenFaults(phase: string, ending: Ending, report: Report | null, file: string, ownCases: readonly string[] | null): string[] {
  const faults = completedFaults(phase, ending, report, file, ownCases, []);
  if (report === null || faults.length > 0) return faults;
  const failed = report.cases.filter((item) => item.state !== STATE.passed);
  if (failed.length > 0) faults.push(`${FAULT.notPassed}: ${phase}: ${failed.map((item) => item.test).join('; ')}`);
  if (faults.length === 0 && ending.exit !== PASS_EXIT) faults.push(`${FAULT.exit}: ${phase}: exit ${ending.exit} with every case passed`);
  return faults;
}

/** Whether a report holds the case, in its file, by its full name. */
export function hasCase(report: Report, wanted: Case): boolean {
  return report.cases.some((item) => item.file === wanted.file && item.test === wanted.test);
}

/**
 * The planted phase, classified. A valid planted run completed with the own green's cases, failed outside a case
 * only at the row's declared hooks, and its exit agrees with its cases. Its class is survived when nothing failed;
 * red when the witness case failed with the witness's error at the witness's frame and the acceptance case passed;
 * red elsewhere otherwise. A declared hook that failed is shown and never counts as the witness.
 */
export function observePlanted(row: Row, ending: Ending, report: Report | null, ownCases: readonly string[]): Observed {
  const file = row.tests[0] ?? '';
  const faults = completedFaults('planted', ending, report, file, ownCases, row.hooks);
  if (report === null || faults.length > 0) return { rowClass: null, faults, witness: false, acceptance: 'not run', first: null, failed: [], hooks: [] };
  const failed = report.cases.filter((item) => item.state === STATE.failed);
  const allPassed = failed.length === 0 && report.outside.length === 0;
  if (ending.exit !== (allPassed ? PASS_EXIT : FAIL_EXIT)) faults.push(`${FAULT.exit}: planted: exit ${ending.exit}, its cases want ${allPassed ? PASS_EXIT : FAIL_EXIT}`);
  const witnessCase = report.cases.find((item) => item.file === row.witness.file && item.test === row.witness.test);
  const witness = witnessCase?.state === STATE.failed && sameFailure(witnessCase.error, row.witness);
  const acceptance = report.cases.find((item) => item.file === row.acceptance.file && item.test === row.acceptance.test)?.state ?? 'missing';
  const first = failed[0]?.error ?? report.outside[0] ?? null;
  const hooks = report.outside.map((item) => `${item.error} at ${item.frame}: ${item.message}`);
  const seen = { faults, witness, acceptance, first, failed: failed.map((item) => item.test), hooks };
  if (faults.length > 0) return { rowClass: null, ...seen };
  if (allPassed) return { rowClass: SURVIVED, ...seen };
  return { rowClass: witness && acceptance === STATE.passed ? CREDITED : RED_ELSEWHERE, ...seen };
}

/** Whether an observed class and first failure equal the baseline line: the class, and for a red elsewhere its first failure. */
export function equalsBaseline(rowClass: RowClass | null, first: Failure | null, expected: Expected | undefined): boolean {
  if (expected === undefined || rowClass === null || rowClass !== expected.rowClass) return false;
  return rowClass !== RED_ELSEWHERE || sameFailure(first, expected.first);
}
