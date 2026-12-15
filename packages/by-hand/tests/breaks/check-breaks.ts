import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyPlants, baselineFaults, baselineOf, manifestFaults, manifestOf, rowLines, scratchFault, stays, verdict } from './manifest.js';
import type { Baseline, Plant, RowResult } from './manifest.js';
import { caseIds, FAULT, greenFaults, hasCase, observePlanted, reportOf, sha256, typecheckFaults } from './observe.js';
import type { Ending, Observed, Report, Row } from './observe.js';

const BREAKS_DIR = 'tests/breaks';
const MANIFEST_FILE = `${BREAKS_DIR}/manifest.json`;
const BASELINE_FILE = `${BREAKS_DIR}/baseline.json`;
const PLANTS_DIR = `${BREAKS_DIR}/plants`;
const SELF_CHECK_FILE = `${BREAKS_DIR}/self-check.test.ts`;
const SOURCE_DIR = 'src';
const TESTS_DIR = 'tests';
const REPORTER_FILE = `./${BREAKS_DIR}/reporter.ts`;
const BEFORE_SUFFIX = 'old';
const AFTER_SUFFIX = 'new';
const TYPECHECK_PROJECT = 'tsconfig.tests.json';
const BUILT_DIR = 'dist';
const DEPENDENCIES_DIR = 'node_modules';
const BIN_LINKS_DIR = '.bin';
const MANIFEST_OF_PACKAGE = 'package.json';
const TSX_LOADER = 'tsx';
const TSC_BIN = 'typescript/bin/tsc';
const TEST_LIMIT_MS = 600_000;
const TYPECHECK_LIMIT_MS = 300_000;
const WORK_NAME = 'by-hand-breaks';
const RUN_PREFIX = 'run-';
const QUARANTINE_NAME = 'quarantine';
const WINDOWS_ROOT = 'SystemRoot';
const CHILD_ENV_NAMES = ['PATH', WINDOWS_ROOT, 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'LANG'];
/** Set for every child: the loader keeps no cache, so each phase compiles the bytes it runs. */
const CHILD_FIXED_ENV = { TSX_DISABLE_CACHE: '1' };
const ON_WINDOWS = process.platform === 'win32';
const CHECK_OPTION = '--check';
const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const FILE_MODES = ['100644', '100755'];
const GIT_MAX_BYTES = 1 << 30;
const LF = 0x0a;
const LOG_GROUP = { start: '::group::', end: '::endgroup::' };
const UNCLEAN_SHOWN = 10;
const STOP_TREE = [
  '$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)',
  '$ids = [System.Collections.Generic.List[uint32]]::new(); $ids.Add(ROOT)',
  'for ($i = 0; $i -lt $ids.Count; $i++) { foreach ($p in $all) { if ($p.ParentProcessId -eq $ids[$i] -and -not $ids.Contains($p.ProcessId)) { $ids.Add($p.ProcessId) } } }',
  'Stop-Process -Id $ids -Force -ErrorAction SilentlyContinue',
].join('; ');
const CI = { run: process.env['GITHUB_RUN_ID'] ?? 'local', attempt: process.env['GITHUB_RUN_ATTEMPT'] ?? 'local', sha: process.env['GITHUB_SHA'] ?? 'local' };

interface Ran {
  ending: Ending;
  ms: number;
  output: string;
}

interface Tested extends Ran {
  report: Report | null;
  reportError: string | null;
}

interface Battery {
  pkgDir: string;
  rows: Row[];
  baseline: Baseline;
  applied: Map<string, { planted: Map<string, Buffer>; committed: Map<string, Buffer>; faults: string[] }>;
  faults: string[];
  identity: Record<string, string>;
}

interface Own {
  cases: string[];
  report: Report | null;
  faults: string[];
}

let current: ChildProcess | null = null;
let interrupted: string | null = null;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function childEnv(): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(CHILD_ENV_NAMES.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))), ...CHILD_FIXED_ENV };
}

function git(repo: string, args: string[], input?: string): Buffer {
  const result = spawnSync('git', ['-C', repo, '--no-optional-locks', ...args], { ...(input === undefined ? {} : { input }), maxBuffer: GIT_MAX_BYTES, windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} exited ${result.status}: ${result.stderr.toString()}`);
  return result.stdout;
}

function unclean(repo: string): string[] {
  return git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).toString('utf8').split('\0').filter(Boolean);
}

function census(repo: string): string {
  return [
    `HEAD ${git(repo, ['rev-parse', 'HEAD']).toString().trim()}`,
    `index ${sha256(git(repo, ['ls-files', '--stage', '-z']))}`,
    `status ${unclean(repo).length} entries`,
    `diff ${sha256(git(repo, ['diff', '--no-ext-diff', '--binary', 'HEAD']))}`,
  ].join(', ');
}

function commitFiles(repo: string, commit: string): Map<string, Buffer> {
  const entries = git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode = '', , sha = ''] = line.slice(0, tab).split(' ');
      return { mode, sha, path: line.slice(tab + 1) };
    });
  const odd = entries.filter((entry) => !FILE_MODES.includes(entry.mode));
  if (odd.length > 0) throw new Error(`not a file: ${odd.map((entry) => `${entry.path} (${entry.mode})`).join(', ')}`);
  const out = git(repo, ['cat-file', '--batch'], entries.map((entry) => entry.sha).join('\n') + '\n');
  const files = new Map<string, Buffer>();
  let at = 0;
  for (const entry of entries) {
    const end = out.indexOf(LF, at);
    const [sha, type, size] = out.subarray(at, end).toString('utf8').split(' ');
    const bytes = out.subarray(end + 1, end + 1 + Number(size));
    if (sha !== entry.sha || type !== 'blob' || bytes.length !== Number(size)) throw new Error(`git cat-file gave ${sha} ${type} for ${entry.path}`);
    files.set(entry.path, Buffer.from(bytes));
    at = end + 1 + bytes.length + 1;
  }
  return files;
}

function plantName(id: string, site: number, suffix: string): string {
  return `${PLANTS_DIR}/${id}.${site}.${suffix}`;
}

function batteryOf(files: Map<string, Buffer>, pkgDir: string, commit: string): Battery {
  const read = (path: string): Buffer => {
    const bytes = files.get(`${pkgDir}/${path}`);
    if (bytes === undefined) throw new Error(`${pkgDir}/${path} is not in the commit`);
    return bytes;
  };
  const rows = manifestOf(read(MANIFEST_FILE).toString('utf8'));
  const baseline = baselineOf(read(BASELINE_FILE).toString('utf8'));
  const faults = [...manifestFaults(rows), ...baselineFaults(baseline.lines, rows)];
  const named = new Set(rows.flatMap((row) => row.sites.flatMap((_, at) => [BEFORE_SUFFIX, AFTER_SUFFIX].map((suffix) => `${pkgDir}/${plantName(row.id, at + 1, suffix)}`))));
  const stray = [...files.keys()].filter((path) => path.startsWith(`${pkgDir}/${PLANTS_DIR}/`) && !named.has(path));
  if (stray.length > 0) faults.push(`plant files no row names: ${stray.join(', ')}`);
  const applied = new Map<string, { planted: Map<string, Buffer>; committed: Map<string, Buffer>; faults: string[] }>();
  for (const row of rows) {
    const committed = new Map<string, Buffer>();
    const missing: string[] = [];
    for (const target of new Set(row.sites.map((site) => site.target))) {
      const bytes = files.get(`${pkgDir}/${target}`);
      if (bytes === undefined) missing.push(`${FAULT.notApplied}: no target ${target}`);
      else committed.set(target, bytes);
    }
    const plants: Plant[] = [];
    for (const [at, site] of row.sites.entries()) {
      const before = files.get(`${pkgDir}/${plantName(row.id, at + 1, BEFORE_SUFFIX)}`);
      const after = files.get(`${pkgDir}/${plantName(row.id, at + 1, AFTER_SUFFIX)}`);
      if (before === undefined || after === undefined) missing.push(`${FAULT.notApplied}: site ${at + 1} has no plant pair`);
      else plants.push({ site, before, after });
    }
    const result = missing.length > 0 ? { planted: committed, faults: missing } : applyPlants(committed, plants);
    applied.set(row.id, { ...result, committed });
  }
  const fingerprint = (keep: (path: string) => boolean): string =>
    sha256(
      [...files.entries()]
        .filter(([path]) => keep(path.slice(pkgDir.length + 1)) && path.startsWith(`${pkgDir}/`))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([path, bytes]) => `${path}\0${sha256(bytes)}`)
        .join('\n'),
    );
  const identity = {
    head: commit,
    sha: CI.sha,
    run: CI.run,
    attempt: CI.attempt,
    package: pkgDir,
    candidate: fingerprint((path) => path.startsWith(`${SOURCE_DIR}/`)),
    tests: fingerprint((path) => path.startsWith(`${TESTS_DIR}/`) && !path.startsWith(`${BREAKS_DIR}/`)),
    runner: fingerprint((path) => path.startsWith(`${BREAKS_DIR}/`) && path.endsWith('.ts')),
    manifest: fingerprint((path) => path === MANIFEST_FILE || path.startsWith(`${PLANTS_DIR}/`)),
    baseline: sha256(read(BASELINE_FILE)),
    observedIn: baseline.observedIn ?? 'none: the baseline lines are expectations, not observations, and earn no credit',
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
  };
  return { pkgDir, rows, baseline, applied, faults, identity };
}

function endTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (ON_WINDOWS) {
    const shell = join(process.env[WINDOWS_ROOT] ?? '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', STOP_TREE.replace('ROOT', String(child.pid))], { env: childEnv(), windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    return;
  }
}

function run(argv: string[], cwd: string, log: string, limitMs: number): Promise<Ran> {
  if (interrupted !== null) return Promise.resolve({ ending: { exit: null, signal: null, cutoff: false, spawnError: `${FAULT.notStarted}: ${interrupted}` }, ms: 0, output: '' });
  const [command = '', ...args] = argv;
  const started = Date.now();
  const fd = openSync(log, 'wx');
  return new Promise((resolve) => {
    let cutoff = false;
    let settled = false;
    const child = spawn(command, args, { cwd, env: childEnv(), stdio: ['ignore', fd, fd], detached: !ON_WINDOWS, windowsHide: true });
    current = child;
    const timer = setTimeout(() => {
      cutoff = true;
      endTree(child);
    }, limitMs);
    const done = (exit: number | null, signal: string | null, spawnError: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      current = null;
      closeSync(fd);
      resolve({ ending: { exit, signal, cutoff, spawnError }, ms: Date.now() - started, output: readFileSync(log, 'utf8') });
    };
    child.on('error', (error) => done(null, null, error.message));
    child.on('exit', (exit, signal) => done(exit, signal, null));
  });
}

/**
 * One test file, run in one process with the loader imported first and the battery's reporter beside the spec
 * reporter. Under --test the runner's parent process would load the reporter before any loader.
 */
async function runTests(file: string, pkgTree: string, logs: string, label: string): Promise<Tested> {
  const reportFile = join(logs, `${label}.report.ndjson`);
  const ran = await run([process.execPath, '--import', TSX_LOADER, `--test-reporter=${REPORTER_FILE}`, `--test-reporter-destination=${reportFile}`, '--test-reporter=spec', '--test-reporter-destination=stdout', file], pkgTree, join(logs, `${label}.log`), TEST_LIMIT_MS);
  if (!existsSync(reportFile)) return { ...ran, report: null, reportError: 'no report written' };
  try {
    return { ...ran, report: reportOf(readFileSync(reportFile, 'utf8'), pkgTree), reportError: null };
  } catch (error) {
    return { ...ran, report: null, reportError: message(error) };
  }
}

function ending(ran: Ran): string {
  const how = ran.ending.spawnError ?? (ran.ending.cutoff ? 'cut off at its limit' : ran.ending.signal !== null ? `signal ${ran.ending.signal}` : `exit ${ran.ending.exit}`);
  return `${how}, ${ran.ms} ms`;
}

function showLog(label: string, ran: Ran): void {
  say(`${LOG_GROUP.start}${label}: ${ending(ran)}`);
  process.stdout.write(ran.output === '' || ran.output.endsWith('\n') ? ran.output : `${ran.output}\n`);
  say(LOG_GROUP.end);
}

function buildTree(repo: string, files: Map<string, Buffer>, tree: string, pkgDir: string): void {
  const leaving = [...files.keys()].filter((path) => !stays(path));
  if (leaving.length > 0) throw new Error(`committed paths that would leave the tree: ${leaving.map((path) => JSON.stringify(path)).join(', ')}`);
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), bytes, { flag: 'wx' });
  }
  if (!existsSync(join(repo, DEPENDENCIES_DIR))) throw new Error(`no ${DEPENDENCIES_DIR} in the checkout: install the locked dependencies first`);
  if (!existsSync(join(repo, pkgDir, BUILT_DIR))) throw new Error(`no ${pkgDir}/${BUILT_DIR} in the checkout: build the package first`);
  for (const dir of [DEPENDENCIES_DIR, `${pkgDir}/${DEPENDENCIES_DIR}`]) {
    if (existsSync(join(repo, dir))) cpSync(join(repo, dir), join(tree, dir), { recursive: true, dereference: true, filter: (from) => basename(from) !== BIN_LINKS_DIR });
  }
  cpSync(join(repo, pkgDir, BUILT_DIR), join(tree, pkgDir, BUILT_DIR), { recursive: true });
}

function invalid(faults: string[]): Observed {
  return { rowClass: null, faults, witness: false, acceptance: 'not run', first: null, failed: [], hooks: [] };
}

/**
 * A row: its plants written into the tree, a typecheck and the planted run of its file, the committed bytes put back
 * whatever happens, those bytes checked, then the restored run of its file, which must be green with the own green's
 * cases.
 */
async function runRow(row: Row, battery: Battery, own: Map<string, Own>, tools: { tsc: string }, pkgTree: string, logs: string): Promise<RowResult> {
  const applied = battery.applied.get(row.id);
  const file = row.tests[0] ?? '';
  const mine = own.get(file);
  const ownReport = mine?.report ?? null;
  const ownFaults = mine === undefined ? [`${FAULT.noReport}: no own green of ${file}`] : mine.faults;
  const missingCases = ownReport === null ? [] : [row.witness, row.acceptance].filter((wanted) => !hasCase(ownReport, wanted)).map((wanted) => `${FAULT.noCase}: ${wanted.file} > ${wanted.test}`);
  const leaving = [row.id, ...(applied?.planted.keys() ?? [])].filter((path) => !stays(path)).map((path) => `${FAULT.notApplied}: ${JSON.stringify(path)} would leave the tree`);
  const before = [...leaving, ...(applied?.faults ?? [`${FAULT.notApplied}: no plants`]), ...ownFaults, ...(ownFaults.length > 0 ? [] : missingCases)];
  if (applied === undefined || mine === undefined || before.length > 0) return { id: row.id, observed: invalid(before), restored: true };
  const faults: string[] = [];
  let typecheck: Ran;
  let planted: Tested;
  try {
    for (const [target, bytes] of applied.planted) writeFileSync(join(pkgTree, target), bytes);
    const kept = [...applied.planted].every(([target, bytes]) => readFileSync(join(pkgTree, target)).equals(bytes));
    if (!kept) faults.push(`${FAULT.notApplied}: the planted bytes are not as written`);
    typecheck = await run([process.execPath, tools.tsc, '-p', TYPECHECK_PROJECT], pkgTree, join(logs, `${row.id}.typecheck.log`), TYPECHECK_LIMIT_MS);
    planted = await runTests(file, pkgTree, logs, `${row.id}.planted`);
  } finally {
    for (const [target, bytes] of applied.committed) writeFileSync(join(pkgTree, target), bytes);
  }
  const notRestored = [...applied.committed].filter(([target, bytes]) => !readFileSync(join(pkgTree, target)).equals(bytes)).map(([target]) => target);
  if (notRestored.length > 0) faults.push(`${FAULT.notRestored}: ${notRestored.join(', ')}`);
  const typecheckSeen = typecheckFaults('planted typecheck', typecheck.ending, typecheck.output);
  faults.push(...typecheckSeen);
  if (planted.reportError !== null) faults.push(`${FAULT.noReport}: planted: ${planted.reportError}`);
  const observed = observePlanted(row, planted.ending, planted.report, mine.cases);
  showLog(`${row.id} planted run`, planted);
  if (typecheckSeen.length > 0) showLog(`${row.id} planted typecheck`, typecheck);
  if (notRestored.length === 0) {
    const restored = await runTests(file, pkgTree, logs, `${row.id}.restored`);
    const restoredFaults = [...(restored.reportError === null ? [] : [`${FAULT.noReport}: restored: ${restored.reportError}`]), ...greenFaults('restored', restored.ending, restored.report, file, mine.cases)];
    say(`RESTORED ${row.id} ${file} ${restored.report === null ? 'no report' : `${restored.report.cases.length} cases`}, ${ending(restored)}${restoredFaults.length === 0 ? ', green' : ` ${JSON.stringify(restoredFaults)}`}`);
    if (restoredFaults.length > 0) showLog(`${row.id} restored run`, restored);
    faults.push(...restoredFaults);
  }
  const all = [...faults, ...observed.faults];
  return { id: row.id, observed: { ...observed, rowClass: all.length > 0 ? null : observed.rowClass, faults: all }, restored: notRestored.length === 0 };
}

function checkOnly(battery: Battery): number {
  let ok = battery.faults.length === 0;
  for (const fault of battery.faults) say(`CHECK FAULT ${fault}`);
  for (const row of battery.rows) {
    const faults = battery.applied.get(row.id)?.faults ?? [`${FAULT.notApplied}: no plants`];
    if (faults.length > 0) ok = false;
    say(`CHECK ${row.id} ${faults.length === 0 ? `${row.sites.length} site${row.sites.length === 1 ? '' : 's'}: each target as the plant was cut for, each before once, each result as declared` : JSON.stringify(faults)}`);
  }
  say(`CHECK ${ok ? 'PASS' : 'FAIL'}: the manifest, the plants and the baseline, read statically; no row was run`);
  return ok ? 0 : 1;
}

/** Moves the folders of earlier runs, which a hard stop can leave with a plant in, aside where no run reads them again. */
function quarantine(work: string): void {
  if (!existsSync(work)) return;
  const left = readdirSync(work).filter((name) => name.startsWith(RUN_PREFIX));
  if (left.length === 0) return;
  mkdirSync(join(work, QUARANTINE_NAME), { recursive: true });
  for (const name of left) renameSync(join(work, name), join(work, QUARANTINE_NAME, name));
  say(`QUARANTINED ${left.length} earlier run folder${left.length === 1 ? '' : 's'}, never read again: ${left.join(', ')}`);
}

/** A green phase of one file: run it, and print and return its faults. */
async function green(file: string, phase: string, pkgTree: string, logs: string): Promise<Own> {
  const ran = await runTests(file, pkgTree, logs, `${phase}.${file.replaceAll('/', '_')}`);
  const faults = [...(ran.reportError === null ? [] : [`${FAULT.noReport}: ${phase}: ${ran.reportError}`]), ...greenFaults(phase, ran.ending, ran.report, file, null)];
  say(`${phase.toUpperCase()} ${file} ${ran.report === null ? 'no report' : `${ran.report.cases.length} cases`}, ${ending(ran)}${faults.length === 0 ? ', green' : ` ${JSON.stringify(faults)}`}`);
  if (faults.length > 0) showLog(`${phase} ${file}`, ran);
  return { cases: ran.report === null ? [] : caseIds(ran.report), report: ran.report, faults };
}

async function runAll(repo: string, files: Map<string, Buffer>, battery: Battery, tree: string, logs: string, results: RowResult[], faults: string[]): Promise<void> {
  buildTree(repo, files, tree, battery.pkgDir);
  const pkgTree = join(tree, battery.pkgDir);
  const require = createRequire(join(pkgTree, MANIFEST_OF_PACKAGE));
  const tools = { tsc: require.resolve(TSC_BIN) };
  const pristine = await run([process.execPath, tools.tsc, '-p', TYPECHECK_PROJECT], pkgTree, join(logs, 'pristine.typecheck.log'), TYPECHECK_LIMIT_MS);
  const pristineFaults = typecheckFaults('pristine typecheck', pristine.ending, pristine.output);
  say(`PRISTINE TYPECHECK ${ending(pristine)}${pristineFaults.length === 0 ? '' : ` ${JSON.stringify(pristineFaults)}`}`);
  if (pristineFaults.length > 0) showLog('pristine typecheck', pristine);
  faults.push(...pristineFaults);
  const selfCheck = await green(SELF_CHECK_FILE, 'self-check', pkgTree, logs);
  faults.push(...selfCheck.faults.map((fault) => `${FAULT.selfCheck}: ${fault}`));
  const own = new Map<string, Own>();
  for (const file of [...new Set(battery.rows.flatMap((row) => row.tests))]) own.set(file, await green(file, 'own green', pkgTree, logs));
  for (const row of battery.rows) {
    if (interrupted !== null) break;
    const result = await runRow(row, battery, own, tools, pkgTree, logs);
    results.push(result);
    for (const line of rowLines(result, battery.baseline.lines.find((item) => item.id === row.id)).lines) say(line);
    if (!result.restored) {
      faults.push(`${FAULT.notRestored}: ${row.id}: the tree could not be put back, so no further row ran`);
      break;
    }
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== CHECK_OPTION)) throw new Error(`unknown option among ${args.join(' ')}; the one option is ${CHECK_OPTION}`);
  const here = dirname(fileURLToPath(import.meta.url));
  const repo = git(here, ['rev-parse', '--show-toplevel']).toString().trim();
  const pkgDir = slashed(relative(repo, dirname(dirname(here))));
  const entries = unclean(repo);
  if (entries.length > 0) {
    say(`REFUSED: the checkout is not clean: ${entries.length} entries: ${entries.slice(0, UNCLEAN_SHOWN).join(', ')}`);
    return 1;
  }
  const commit = git(repo, ['rev-parse', 'HEAD']).toString().trim();
  const files = commitFiles(repo, commit);
  const battery = batteryOf(files, pkgDir, commit);
  say(`IDENTITY ${JSON.stringify(battery.identity)}`);
  if (args.includes(CHECK_OPTION)) return checkOnly(battery);
  say(`BASELINE ${battery.baseline.observedIn === null ? 'declared before any hosted run: expectations, not observations; no line earns credit' : `observed in ${battery.baseline.observedIn}`}`);
  const before = census(repo);
  const work = join(tmpdir(), WORK_NAME);
  const unsafe = scratchFault(repo, work);
  if (unsafe !== null) {
    say(`REFUSED: ${unsafe}`);
    return 1;
  }
  quarantine(work);
  const tree = join(work, `${RUN_PREFIX}${Date.now()}-${process.pid}`, 'tree');
  const logs = join(dirname(tree), 'logs');
  mkdirSync(logs, { recursive: true });
  for (const signal of INTERRUPTS) {
    process.on(signal, () => {
      interrupted = signal;
      if (current !== null) endTree(current);
    });
  }
  const results: RowResult[] = [];
  const faults = [...battery.faults];
  try {
    await runAll(repo, files, battery, tree, logs, results, faults);
  } catch (error) {
    faults.push(message(error));
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
  const after = census(repo);
  if (before !== after) faults.push(`the checkout changed: ${before} became ${after}`);
  if (existsSync(tree)) faults.push(`the tree was not removed: ${tree}`);
  if (interrupted !== null) faults.push(`${FAULT.interrupted}: ${interrupted}`);
  say(`CHECKOUT ${JSON.stringify({ before, after, unchanged: before === after, treeRemoved: !existsSync(tree) })}`);
  const { totals, ok } = verdict(results, battery.rows, battery.baseline.lines, faults);
  say(`TOTALS ${JSON.stringify(totals)}`);
  say(`${ok ? 'BATTERY PASS' : 'BATTERY FAIL'}; logs in ${dirname(tree)}`);
  return ok ? 0 : 1;
}

process.exitCode = await main();
