import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { applyPlants, baselineFaults, baselineOf, idsSha256, MANIFEST_IDS_SHA256, manifestFaults, manifestOf, scratchFault, stays, verdict, within } from './manifest.js';
import type { Plant, RowResult } from './manifest.js';
import { CASE_SEPARATOR, caseIds, CREDITED, FAILURE_TYPE, FAULT, framesOf, greenFaults, observePlanted, RED_ELSEWHERE, reportOf, sha256, SURVIVED, typecheckFaults } from './observe.js';
import type { Ending, Expected, Hook, Mark, Observed, Row, Site } from './observe.js';
import { REPORT_END_KEY } from './reporter.js';
import type { ErrorJson, EventJson } from './reporter.js';

const ROOT = '/work/tree/packages/by-hand';
const FILE = 'tests/payout.test.ts';
const HELPER = 'tests/payout-world.ts';
const SUITE = 'one guard';
const DECIDING = 'the deciding case';
const ACCEPTING = 'acceptance: the right input goes through';
const OTHER = 'another case';
const WITNESS_LINE = 20;
const HOOK_LINE = 168;
const ASSERTION = 'AssertionError';
const HOOK: Hook = { error: ASSERTION, frame: `${HELPER}:${HOOK_LINE}`, diagnostic: '[0-9]+ sends of one sender were in flight at once' };
const ROW: Row = {
  id: 'N6',
  guard: SUITE,
  tests: [FILE],
  sites: [],
  witness: { file: FILE, test: [SUITE, DECIDING].join(CASE_SEPARATOR), error: ASSERTION, frame: `${FILE}:${WITNESS_LINE}` },
  acceptance: { file: FILE, test: [SUITE, ACCEPTING].join(CASE_SEPARATOR) },
  hooks: [HOOK],
};
const RUNTIME_FRAME = '    at async Test.run (node:internal/test_runner/test:980:9)';
const DEPENDENCY_FRAME = `    at deepEqual (${ROOT}/node_modules/some-dependency/index.js:10:3)`;

function frame(file: string, line: number): string {
  return `    at TestContext.<anonymous> (${ROOT}/${file}:${line}:7)`;
}

function thrownError(name: string, message: string, frames: readonly string[]): ErrorJson {
  return { name, message, stack: [`${name} [ERR_THROWN]: ${message}`, ...frames].join('\n'), failureType: '', cause: null };
}

function runnerError(failureType: string, cause: ErrorJson): ErrorJson {
  return { name: 'Error', message: cause.message, stack: `Error [ERR_TEST_FAILURE]: ${cause.message}`, failureType, cause };
}

function thrownAt(name: string, file: string, line: number, message = 'Expected values to be strictly equal'): ErrorJson {
  return runnerError(FAILURE_TYPE.caseCode, thrownError(name, message, [DEPENDENCY_FRAME, frame(file, line), frame(HELPER, 50), RUNTIME_FRAME]));
}

function hookAt(line: number, message: string): ErrorJson {
  return runnerError(FAILURE_TYPE.hook, thrownError(ASSERTION, message, [frame(HELPER, line), RUNTIME_FRAME]));
}

function passed(name: string): EventJson {
  return { passed: true, path: [SUITE, name], file: `${ROOT}/${FILE}`, suite: false, skip: false, todo: false, expectFailure: false, error: null };
}

function failed(name: string, error: ErrorJson): EventJson {
  return { ...passed(name), passed: false, error };
}

function outside(error: ErrorJson): EventJson {
  return { ...passed(''), passed: false, path: null, error };
}

function suiteFailed(error: ErrorJson): EventJson {
  return { ...passed(''), passed: false, path: [SUITE], suite: true, error };
}

function suiteRecord(mark: Mark | null): EventJson {
  return { ...passed(''), path: [SUITE], suite: true, skip: mark === 'skip', todo: mark === 'todo', expectFailure: mark === 'expectFailure' };
}

function fileRecord(mark: Mark): EventJson {
  return { ...suiteRecord(mark), path: null, suite: false };
}

function reportText(events: readonly EventJson[], ended = true): string {
  return [...events.map((item) => JSON.stringify(item)), ...(ended ? [JSON.stringify({ [REPORT_END_KEY]: true })] : [])].join('\n');
}

function exited(exit: number): Ending {
  return { exit, signal: null, cutoff: false, spawnError: null };
}

const GREEN: EventJson[] = [passed(DECIDING), passed(ACCEPTING), passed(OTHER)];
const OWN = caseIds(reportOf(reportText(GREEN), ROOT));
const DECLARED_HOOK = outside(hookAt(HOOK_LINE, '2 sends of one sender were in flight at once'));

function only<T>(value: T | undefined): T {
  assert.ok(value !== undefined);
  return value;
}

describe('the report, as the battery reads it', () => {
  it("a failed case gives its thrown error's name and its innermost frame in the package, past a dependency's frames and the runtime's", () => {
    const report = reportOf(reportText([failed(DECIDING, thrownAt(ASSERTION, FILE, WITNESS_LINE)), passed(ACCEPTING)]), ROOT);
    const seen = only(report.cases[0]);
    assert.equal(seen.state, 'failed');
    assert.equal(seen.failureType, FAILURE_TYPE.caseCode);
    assert.deepEqual(seen.error && { error: seen.error.error, frame: seen.error.frame, test: seen.error.test }, { error: ASSERTION, frame: `${FILE}:${WITNESS_LINE}`, test: ROW.witness.test });
    assert.equal(only(report.cases[1]).state, 'passed');
    assert.equal(report.ended, true);
  });

  it('a frame given as a file URL and one given as a Windows path are read as the same file and line', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    assert.deepEqual(framesOf(`    at f (${pathToFileURL(join(here, FILE)).href}:${WITNESS_LINE}:3)`, here), [`${FILE}:${WITNESS_LINE}`]);
    assert.deepEqual(framesOf('    at f (C:\\work\\pkg\\tests\\a.test.ts:3:9)\n    at g (C:\\work\\pkg\\src\\b.ts:4:1)', 'C:\\work\\pkg'), ['tests/a.test.ts:3', 'src/b.ts:4']);
  });

  it("a frame outside the package's root, in its dependencies or in the runtime is no frame of it", () => {
    assert.deepEqual(framesOf([DEPENDENCY_FRAME, '    at f (/work/elsewhere/tests/a.test.ts:1:1)', RUNTIME_FRAME].join('\n'), ROOT), []);
  });

  it('a report cut off before its end line has not ended, and the run is TRUNCATED; with the line it has ended', () => {
    const cut = reportOf(reportText(GREEN, false), ROOT);
    assert.equal(cut.ended, false);
    assert.ok(greenFaults('green', exited(0), cut, FILE, OWN).some((fault) => fault.startsWith(`${FAULT.truncated}: `)));
    assert.deepEqual(greenFaults('green', exited(0), reportOf(reportText(GREEN), ROOT), FILE, OWN), []);
  });

  it('a line after the end line, a line that is not JSON, and a file outside the tree are refused', () => {
    assert.throws(() => reportOf(`${reportText(GREEN)}\n${JSON.stringify(passed(OTHER))}`, ROOT), /after the report's end/);
    assert.throws(() => reportOf(`${reportText(GREEN)}{`, ROOT), /not JSON/);
    assert.throws(() => reportOf(reportText([{ ...passed(OTHER), file: '/work/elsewhere/tests/a.test.ts' }]), ROOT), /not a file of the tree/);
    assert.equal(reportOf(reportText(GREEN), ROOT).cases.length, GREEN.length);
  });

  it("a suite failed only by its cases is no failure outside a case; a suite's hook that failed is one", () => {
    const byCases = reportOf(reportText([failed(OTHER, thrownAt(ASSERTION, FILE, 30)), suiteFailed(runnerError(FAILURE_TYPE.subtests, thrownError('Error', '1 subtest failed', [])))]), ROOT);
    assert.deepEqual(byCases.outside, []);
    const byHook = reportOf(reportText([...GREEN, suiteFailed(hookAt(99, 'a suite hook'))]), ROOT);
    assert.deepEqual(byHook.outside.map((item) => [item.failureType, item.test, item.frame]), [[FAILURE_TYPE.hook, SUITE, `${HELPER}:99`]]);
  });

  it('a suite or the file marked to skip, to do or to fail keeps its mark beside the cases; the same suite unmarked has none', () => {
    const report = reportOf(reportText([...GREEN, suiteRecord('skip'), suiteRecord('todo'), suiteRecord('expectFailure'), fileRecord('skip')]), ROOT);
    assert.deepEqual(report.marked.map((item) => [item.file, item.test, item.mark]), [[FILE, SUITE, 'skip'], [FILE, SUITE, 'todo'], [FILE, SUITE, 'expectFailure'], [FILE, '', 'skip']]);
    assert.equal(report.cases.length, GREEN.length);
    assert.deepEqual(reportOf(reportText([...GREEN, suiteRecord(null)]), ROOT).marked, []);
  });
});

describe('a green phase: the own green, the self-check and each restored run', () => {
  it('acceptance: every case passed, the report ended, exit 0, the own green cases: no fault', () => {
    assert.deepEqual(greenFaults('green', exited(0), reportOf(reportText(GREEN), ROOT), FILE, OWN), []);
  });

  it('acceptance: a suite unmarked beside cases that all passed: no fault', () => {
    assert.deepEqual(greenFaults('green', exited(0), reportOf(reportText([...GREEN, suiteRecord(null)]), ROOT), FILE, OWN), []);
  });

  const refusals: Array<{ name: string; fault: string; events?: EventJson[]; ending?: Ending; ended?: boolean }> = [
    { name: 'a case skipped', fault: FAULT.skipped, events: [passed(DECIDING), passed(ACCEPTING), { ...passed(OTHER), skip: true }] },
    { name: 'a case left to do', fault: FAULT.todo, events: [passed(DECIDING), passed(ACCEPTING), { ...passed(OTHER), todo: true }] },
    { name: 'a case marked to fail', fault: FAULT.expectedFailure, events: [passed(DECIDING), passed(ACCEPTING), { ...passed(OTHER), expectFailure: true }] },
    { name: 'a suite skipped', fault: FAULT.skipped, events: [...GREEN, suiteRecord('skip')] },
    { name: 'a suite left to do', fault: FAULT.todo, events: [...GREEN, suiteRecord('todo')] },
    { name: 'a suite marked to fail', fault: FAULT.expectedFailure, events: [...GREEN, suiteRecord('expectFailure')] },
    { name: 'the file skipped', fault: FAULT.skipped, events: [...GREEN, fileRecord('skip')] },
    { name: 'a case cancelled', fault: FAULT.cancelled, events: [passed(DECIDING), passed(ACCEPTING), failed(OTHER, runnerError(FAILURE_TYPE.cancelled, thrownError('Error', 'cancelled', [])))] },
    { name: 'a case timed out', fault: FAULT.timedOut, events: [passed(DECIDING), passed(ACCEPTING), failed(OTHER, runnerError(FAILURE_TYPE.timeout, thrownError('Error', 'timed out', [])))] },
    { name: "a case's own hook failed", fault: FAULT.hook, events: [passed(DECIDING), passed(ACCEPTING), failed(OTHER, hookAt(12, 'before each'))] },
    { name: 'an error thrown after its case ended', fault: FAULT.notCaseCode, events: [passed(DECIDING), passed(ACCEPTING), failed(OTHER, runnerError('uncaughtException', thrownError('Error', 'late', [])))] },
    { name: 'a hook of the file failed', fault: FAULT.hook, events: [...GREEN, DECLARED_HOOK] },
    { name: "a suite's hook failed", fault: FAULT.hook, events: [...GREEN, suiteFailed(hookAt(99, 'a suite hook'))] },
    { name: 'a case failed', fault: FAULT.notPassed, events: [passed(DECIDING), passed(ACCEPTING), failed(OTHER, thrownAt(ASSERTION, FILE, 30))] },
    { name: 'every case passed and the exit is 1', fault: FAULT.exit, ending: exited(1) },
    { name: 'no case ran', fault: FAULT.noTests, events: [] },
    { name: 'the report cut off', fault: FAULT.truncated, ended: false },
    { name: 'a case of another file', fault: FAULT.cases, events: [passed(DECIDING), passed(ACCEPTING), { ...passed(OTHER), file: `${ROOT}/tests/other.test.ts` }] },
    { name: "not the own green's cases", fault: FAULT.cases, events: [passed(DECIDING), passed(ACCEPTING)] },
    { name: 'cut off at its limit', fault: FAULT.hung, ending: { exit: null, signal: 'SIGKILL', cutoff: true, spawnError: null } },
    { name: 'ended by a signal', fault: FAULT.signal, ending: { exit: null, signal: 'SIGTERM', cutoff: false, spawnError: null } },
    { name: 'never started', fault: FAULT.spawn, ending: { exit: null, signal: null, cutoff: false, spawnError: 'spawn ENOENT' } },
  ];
  for (const refusal of refusals) {
    it(`refused: ${refusal.name}: ${refusal.fault}`, () => {
      const faults = greenFaults('green', refusal.ending ?? exited(0), reportOf(reportText(refusal.events ?? GREEN, refusal.ended ?? true), ROOT), FILE, OWN);
      assert.ok(faults.some((fault) => fault.startsWith(`${refusal.fault}: `)), JSON.stringify(faults));
    });
  }
});

describe('the planted phase, classified', () => {
  const planted = (events: readonly EventJson[], exit: number): Observed => observePlanted(ROW, exited(exit), reportOf(reportText(events), ROOT), OWN);
  const witnessFailed = failed(DECIDING, thrownAt(ASSERTION, FILE, WITNESS_LINE));

  it('red: the deciding case failed with its error at its line, and the acceptance case passed', () => {
    const o = planted([witnessFailed, passed(ACCEPTING), passed(OTHER)], 1);
    assert.deepEqual([o.rowClass, o.witness, o.acceptance, o.faults], [CREDITED, true, 'passed', []]);
  });

  it('red, beside a suite unmarked: the class is the witness', () => {
    const o = planted([witnessFailed, passed(ACCEPTING), passed(OTHER), suiteRecord(null)], 1);
    assert.deepEqual([o.rowClass, o.faults], [CREDITED, []]);
  });

  it('red, with the declared hook failed too: the hook is shown and the class is the witness', () => {
    const o = planted([witnessFailed, passed(ACCEPTING), passed(OTHER), DECLARED_HOOK], 1);
    assert.deepEqual([o.rowClass, o.faults, o.hooks.length], [CREDITED, [], 1]);
  });

  it('red elsewhere: the declared hook alone failed; it is never the witness', () => {
    const o = planted([...GREEN, DECLARED_HOOK], 1);
    assert.deepEqual([o.rowClass, o.witness, o.first?.frame, o.faults], [RED_ELSEWHERE, false, `${HELPER}:${HOOK_LINE}`, []]);
  });

  it('red elsewhere: the deciding case failed at another line', () => {
    const o = planted([failed(DECIDING, thrownAt(ASSERTION, FILE, WITNESS_LINE + 1)), passed(ACCEPTING), passed(OTHER)], 1);
    assert.deepEqual([o.rowClass, o.witness, o.first?.frame], [RED_ELSEWHERE, false, `${FILE}:${WITNESS_LINE + 1}`]);
  });

  it('red elsewhere: the deciding case failed at its line with another error', () => {
    const o = planted([failed(DECIDING, thrownAt('TypeError', FILE, WITNESS_LINE)), passed(ACCEPTING), passed(OTHER)], 1);
    assert.deepEqual([o.rowClass, o.witness, o.first?.error], [RED_ELSEWHERE, false, 'TypeError']);
  });

  it('red elsewhere: the deciding case failed at its line, and the acceptance case failed too', () => {
    const o = planted([witnessFailed, failed(ACCEPTING, thrownAt(ASSERTION, FILE, 40)), passed(OTHER)], 1);
    assert.deepEqual([o.rowClass, o.witness, o.acceptance], [RED_ELSEWHERE, true, 'failed']);
  });

  it('red elsewhere: another case failed first and the deciding case passed', () => {
    const o = planted([failed(OTHER, thrownAt(ASSERTION, FILE, 30)), passed(DECIDING), passed(ACCEPTING)], 1);
    assert.deepEqual([o.rowClass, o.first?.test], [RED_ELSEWHERE, [SUITE, OTHER].join(CASE_SEPARATOR)]);
  });

  it('survived: every case passed, exit 0', () => {
    const o = planted(GREEN, 0);
    assert.deepEqual([o.rowClass, o.faults], [SURVIVED, []]);
  });

  const refusals: Array<{ name: string; fault: string; events: EventJson[]; exit: number }> = [
    { name: 'a hook of the file that the row does not declare failed', fault: FAULT.hook, events: [witnessFailed, passed(ACCEPTING), passed(OTHER), outside(hookAt(99, '2 sends of one sender were in flight at once'))], exit: 1 },
    { name: "the declared hook's line failed with another message", fault: FAULT.hook, events: [witnessFailed, passed(ACCEPTING), passed(OTHER), outside(hookAt(HOOK_LINE, 'something else'))], exit: 1 },
    { name: 'a suite skipped beside a red witness', fault: FAULT.skipped, events: [witnessFailed, passed(ACCEPTING), passed(OTHER), suiteRecord('skip')], exit: 1 },
    { name: 'a suite left to do beside a red witness and the declared hook', fault: FAULT.todo, events: [witnessFailed, passed(ACCEPTING), passed(OTHER), DECLARED_HOOK, suiteRecord('todo')], exit: 1 },
    { name: 'a case failed and the exit is 0', fault: FAULT.exit, events: [witnessFailed, passed(ACCEPTING), passed(OTHER)], exit: 0 },
    { name: 'every case passed and the exit is 1', fault: FAULT.exit, events: GREEN, exit: 1 },
    { name: 'the deciding case cancelled', fault: FAULT.cancelled, events: [failed(DECIDING, runnerError(FAILURE_TYPE.cancelled, thrownError('Error', 'cancelled', []))), passed(ACCEPTING), passed(OTHER)], exit: 1 },
    { name: "not the own green's cases", fault: FAULT.cases, events: [witnessFailed, passed(ACCEPTING)], exit: 1 },
  ];
  for (const refusal of refusals) {
    it(`refused: ${refusal.name}: ${refusal.fault}, and no class`, () => {
      const o = planted(refusal.events, refusal.exit);
      assert.equal(o.rowClass, null);
      assert.ok(o.faults.some((fault) => fault.startsWith(`${refusal.fault}: `)), JSON.stringify(o.faults));
    });
  }
});

describe('a typecheck', () => {
  it('acceptance: exit 0 and no error printed: no fault', () => {
    assert.deepEqual(typecheckFaults('typecheck', exited(0), ''), []);
  });

  it('refused: an error printed, by its code, file and line', () => {
    assert.deepEqual(typecheckFaults('typecheck', exited(2), 'src/payout.ts(12,5): error TS2322: Type "a" is not "b".'), [`${FAULT.typecheck}: typecheck: TS2322 src/payout.ts:12`]);
  });

  it('refused: a failing exit with no error printed, and a typecheck cut off at its limit', () => {
    assert.deepEqual(typecheckFaults('typecheck', exited(2), ''), [`${FAULT.typecheck}: typecheck: exit 2 with no error printed`]);
    assert.deepEqual(typecheckFaults('typecheck', { exit: null, signal: 'SIGKILL', cutoff: true, spawnError: null }, ''), [`${FAULT.typecheck}: ${FAULT.hung}: typecheck`]);
  });
});

function siteFor(target: string, text: string, before: string, after: string): Site {
  return { target, beforeSha256: sha256(text), afterSha256: sha256(text.replace(before, after)), spanBeforeSha256: sha256(before), spanAfterSha256: sha256(after) };
}

function plantOf(site: Site, before: string, after: string): Plant {
  return { site, before: Buffer.from(before), after: Buffer.from(after) };
}

describe('the plants', () => {
  const target = 'src/a.ts';
  const text = 'one two three\n';
  const first = plantOf(siteFor(target, text, 'two', 'TWO'), 'two', 'TWO');
  const second = plantOf(siteFor(target, 'one TWO three\n', 'three', '3'), 'three', '3');
  const apply = (bytes: string, plants: readonly Plant[]): { planted: Map<string, Buffer>; faults: string[] } => applyPlants(new Map([[target, Buffer.from(bytes)]]), plants);

  it('acceptance: two sites in one target, applied in order, give the declared bytes', () => {
    const result = apply(text, [first, second]);
    assert.deepEqual(result.faults, []);
    assert.equal(result.planted.get(target)?.toString(), 'one TWO 3\n');
  });

  it("refused: a target that is not the bytes the plant was cut for: TARGET-CHANGED", () => {
    assert.ok(only(apply('one two three!\n', [first]).faults[0]).startsWith(`${FAULT.targetChanged}: `));
  });

  it('refused: a before span that occurs twice: NOT-APPLIED', () => {
    const twice = 'two two\n';
    assert.ok(only(apply(twice, [plantOf(siteFor(target, twice, 'two', 'TWO'), 'two', 'TWO')]).faults[0]).startsWith(`${FAULT.notApplied}: `));
  });

  it("refused: a plant pair's span that is not the one the manifest hashes: PLANT-CHANGED", () => {
    assert.ok(only(apply(text, [{ ...first, before: Buffer.from('tw') }]).faults[0]).startsWith(`${FAULT.plantChanged}: `));
  });

  it('refused: a planted target that is not the declared result: NOT-APPLIED', () => {
    assert.ok(only(apply(text, [{ ...first, site: { ...first.site, afterSha256: sha256('other') } }]).faults[0]).startsWith(`${FAULT.notApplied}: `));
  });
});

const COMMITTED_ROWS = manifestOf(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const COMMITTED_BASELINE = baselineOf(readFileSync(new URL('./baseline.json', import.meta.url), 'utf8'));

function withRow(change: (row: Row) => Row): Row[] {
  return COMMITTED_ROWS.map((row, at) => (at === 0 ? change(row) : row));
}

describe('the manifest and the baseline, as committed', () => {
  it('acceptance: seventy-seven rows, their ids the frozen census, no fault, and a baseline line for each', () => {
    assert.equal(COMMITTED_ROWS.length, 77);
    assert.equal(idsSha256(COMMITTED_ROWS.map((row) => row.id)), MANIFEST_IDS_SHA256);
    assert.deepEqual(manifestFaults(COMMITTED_ROWS), []);
    assert.deepEqual(baselineFaults(COMMITTED_BASELINE.lines, COMMITTED_ROWS), []);
  });

  const refusals: Array<{ name: string; rows: Row[]; fault: RegExp }> = [
    { name: 'a row repeated', rows: [...COMMITTED_ROWS, only(COMMITTED_ROWS[0])], fault: /repeated ids/ },
    { name: 'a row dropped', rows: COMMITTED_ROWS.slice(1), fault: /frozen census/ },
    { name: 'an id that is not safe in a path', rows: withRow((row) => ({ ...row, id: '../N1' })), fault: /not a safe id/ },
    { name: "a site outside the package's source", rows: withRow((row) => ({ ...row, sites: row.sites.map((site) => ({ ...site, target: 'tests/x.ts' })) })), fault: /outside the package's source/ },
    { name: 'a hash that is not a sha256', rows: withRow((row) => ({ ...row, sites: row.sites.map((site) => ({ ...site, spanAfterSha256: 'x' })) })), fault: /not a sha256/ },
    { name: 'a witness in another file', rows: withRow((row) => ({ ...row, witness: { ...row.witness, frame: 'tests/other.test.ts:1' } })), fault: /witness is not in its tests/ },
    { name: 'the acceptance case is the witness', rows: withRow((row) => ({ ...row, acceptance: { file: row.witness.file, test: row.witness.test } })), fault: /acceptance case is its witness/ },
    { name: "a hook's frame outside the tests", rows: withRow((row) => ({ ...row, hooks: [{ ...HOOK, frame: 'src/payout.ts:1' }] })), fault: /not a line of the package's tests/ },
    { name: "a hook's diagnostic that is not a pattern", rows: withRow((row) => ({ ...row, hooks: [{ ...HOOK, diagnostic: '(' }] })), fault: /not a pattern/ },
    { name: 'a site whose name climbs out by the other separator', rows: withRow((row) => ({ ...row, sites: row.sites.map((site) => ({ ...site, target: 'src/..\\..\\x.ts' })) })), fault: /outside the package's source/ },
    { name: 'a site whose name holds a separator', rows: withRow((row) => ({ ...row, sites: row.sites.map((site) => ({ ...site, target: 'src/a\\b.ts' })) })), fault: /outside the package's source/ },
    { name: 'a test file whose name climbs out', rows: withRow((row) => ({ ...row, tests: ['tests/..\\x.test.ts'] })), fault: /not one test file of the package/ },
    { name: "a hook's frame whose name climbs out", rows: withRow((row) => ({ ...row, hooks: [{ ...HOOK, frame: 'tests/..\\x.ts:1' }] })), fault: /not a line of the package's tests/ },
  ];
  for (const refusal of refusals) {
    it(`refused: ${refusal.name}`, () => {
      assert.ok(manifestFaults(refusal.rows).some((fault) => refusal.fault.test(fault)), JSON.stringify(manifestFaults(refusal.rows)));
    });
  }

  it('refused: a baseline missing a row, a line for no row, and a red elsewhere with no first failure', () => {
    const lines = COMMITTED_BASELINE.lines;
    assert.ok(baselineFaults(lines.slice(1), COMMITTED_ROWS).some((fault) => /no baseline line/.test(fault)));
    assert.ok(baselineFaults([...lines, { id: 'N99', rowClass: SURVIVED, first: null }], COMMITTED_ROWS).some((fault) => /for no row/.test(fault)));
    assert.ok(baselineFaults([{ id: only(lines[0]).id, rowClass: RED_ELSEWHERE, first: null }, ...lines.slice(1)], COMMITTED_ROWS).some((fault) => /red elsewhere alone/.test(fault)));
  });

  it('a baseline is where a hosted run observed its lines, or null while they are expectations; anything else is refused', () => {
    assert.equal(baselineOf('{"observedIn":null,"rows":[]}').observedIn, null);
    assert.equal(baselineOf('{"observedIn":"run 1 attempt 1","rows":[]}').observedIn, 'run 1 attempt 1');
    assert.throws(() => baselineOf('{"observedIn":1,"rows":[]}'), /observedIn/);
  });
});

function resultOf(line: Expected): RowResult {
  const first = line.first === null ? null : { ...line.first, message: '' };
  return { id: line.id, observed: { rowClass: line.rowClass, faults: [], witness: line.rowClass === CREDITED, acceptance: 'passed', first, failed: [], hooks: [] }, restored: true };
}

describe('the verdict', () => {
  const lines = COMMITTED_BASELINE.lines;
  const results = lines.map(resultOf);
  const firstId = only(lines[0]).id;

  it('acceptance: every row once, valid and equal to its line, and no fault', () => {
    const { totals, ok } = verdict(results, COMMITTED_ROWS, lines, []);
    assert.deepEqual([ok, totals.observed, totals.missing, totals.extra, totals.differing, totals.invalid], [true, 77, [], [], [], []]);
  });

  it('refused: a row missing, a row twice, a row differing, a row not valid, and a fault of the battery', () => {
    assert.deepEqual(verdict(results.slice(1), COMMITTED_ROWS, lines, []).totals.missing, [firstId]);
    assert.ok(verdict([...results, only(results[0])], COMMITTED_ROWS, lines, []).totals.extra.includes(firstId));
    const other = only(results[0]).observed.rowClass === SURVIVED ? CREDITED : SURVIVED;
    const differing = results.map((result, at) => (at === 0 ? { ...result, observed: { ...result.observed, rowClass: other, first: null } } : result));
    assert.deepEqual(verdict(differing, COMMITTED_ROWS, lines, []).totals.differing, [firstId]);
    const notValid = results.map((result, at) => (at === 0 ? { ...result, observed: { ...result.observed, rowClass: null, faults: [`${FAULT.hung}: planted`] } } : result));
    assert.deepEqual(verdict(notValid, COMMITTED_ROWS, lines, []).totals.invalid, [firstId]);
    assert.equal(verdict(results, COMMITTED_ROWS, lines, ['a fault']).ok, false);
    for (const changed of [results.slice(1), [...results, only(results[0])], differing, notValid]) assert.equal(verdict(changed, COMMITTED_ROWS, lines, []).ok, false);
  });
});

describe('where the battery may write', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'by-hand-scratch-')));
  const checkout = join(root, 'checkout');
  const ignored = join(checkout, 'ignored');
  const elsewhere = join(root, 'elsewhere');
  const link = join(root, 'link');
  mkdirSync(ignored, { recursive: true });
  mkdirSync(elsewhere);
  symlinkSync(checkout, link, 'junction');

  after(() => rmSync(root, { recursive: true, force: true }));

  it('a path at or under a root lies within it, by the posix and the win32 rules; a sibling, a parent and another drive do not', () => {
    assert.deepEqual(
      [within('/repo', '/repo', posix), within('/repo', '/repo/tmp/w', posix), within('/repo', '/repo/..w', posix), within('/repo', '/repo2/w', posix), within('/repo', '/', posix), within('/repo', '/repo/../w', posix)],
      [true, true, true, false, false, false],
    );
    assert.deepEqual(
      [within('C:\\repo', 'c:\\REPO\\tmp', win32), within('C:\\repo', 'C:\\repo2\\w', win32), within('C:\\repo', 'D:\\repo\\w', win32), within('C:\\repo', 'C:\\repo\\..\\w', win32)],
      [true, false, false, false],
    );
  });

  it('a relative path stays under its root by both conventions only with no empty, . or .. segment, no drive and nothing absolute', () => {
    assert.deepEqual(['src/payout.ts', 'packages/by-hand/tests/breaks/plants/N1-1.1.old', '.github/workflows/ci.yml'].map(stays), [true, true, true]);
    assert.deepEqual(['src/..\\..\\x.ts', '../x', 'src/./a.ts', 'src//a.ts', '/etc/x', '\\\\host\\share\\x', 'C:\\x', 'C:x', ''].map(stays), [false, false, false, false, false, false, false, false, false]);
  });

  it('acceptance: a work folder outside the checkout, made or not yet made, is no fault', () => {
    assert.equal(scratchFault(checkout, join(elsewhere, 'by-hand-breaks')), null);
    assert.equal(scratchFault(checkout, join(elsewhere, 'not-yet', 'by-hand-breaks')), null);
  });

  it('refused: a work folder inside the checkout, inside an ignored folder of it, or reached through a link into it; and a work folder that holds the checkout', () => {
    assert.match(scratchFault(checkout, join(checkout, 'by-hand-breaks')) ?? '', /inside the checkout/);
    assert.match(scratchFault(checkout, join(ignored, 'by-hand-breaks')) ?? '', /inside the checkout/);
    assert.match(scratchFault(checkout, join(link, 'tmp', 'by-hand-breaks')) ?? '', /inside the checkout/);
    assert.match(scratchFault(checkout, root) ?? '', /inside the work folder/);
  });
});
