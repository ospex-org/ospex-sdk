// Watches the file and child-process doors of this process: every file the run opens or writes, and every attempt to
// start a child process. The functions still work; each call is recorded first. Node's built-in modules are patched
// on their shared objects and the ES module bindings resynchronised, so the tool's own imports see the watch.

import * as moduleApi from 'node:module';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The modules' shared objects, which the ES module bindings follow, not their read-only namespaces.
const require = createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const childProcess = require('node:child_process') as typeof import('node:child_process');

export interface Touch {
  kind: 'read' | 'write' | 'open' | 'child';
  target: string;
  /** Where the file goes, for a write that takes it from `target` to a second path; no other touch has it. */
  to?: string;
}

export const touches: Touch[] = [];

/**
 * The touches not counted: each a read-only read or open, by the runtime's loader, of the very file it was loading as
 * code at that moment, on this thread, where every resolution to that file passed the link checks below. Kept so a
 * check can see that nothing else was left out.
 */
export const excluded: Touch[] = [];

/** The formats in which the loader reads a module as code. A file it loads in any other format, such as JSON, is counted. */
export const CODE_FORMATS: readonly string[] = ['module', 'commonjs', 'module-typescript', 'commonjs-typescript'];

/** The string flags that open a file for reading alone. */
export const READ_ONLY_FLAGS: readonly string[] = ['r', 'rs', 'sr'];

/** The numeric flags that open a file for reading alone: the runtime's values for the string flags above. Any other number is not. */
export const READ_ONLY_NUMBERS: readonly number[] = [fs.constants.O_RDONLY, fs.constants.O_RDONLY | fs.constants.O_SYNC];

/**
 * The extensions the transform loader tries, in order, for a relative name that ends in one of these extensions and is
 * not there.
 */
const LOADER_EXTENSIONS = new Map<string, readonly string[]>([
  ['.js', ['.ts', '.tsx', '.js', '.jsx']],
  ['.jsx', ['.tsx', '.ts', '.jsx', '.js']],
  ['.cjs', ['.cts']],
  ['.mjs', ['.mts']],
]);

const FILE_URL = 'file:';
const RELATIVE = /^\.{1,2}\//;

const describe = (v: unknown): string => (typeof v === 'string' ? v : v instanceof URL ? v.pathname : Buffer.isBuffer(v) ? v.toString('utf8') : typeof v === 'number' ? `fd ${v}` : String(v));

type Fn = (...args: unknown[]) => unknown;

/** A load in progress on this thread: the canonical path of the file the loader is reading, and the touches it made. */
interface Loading {
  file: string;
  held: Touch[];
}

const loads: Loading[] = [];

/** Whether open flags, as a call gives them, open for reading alone. Absent flags are the runtime's default, read alone; anything unrecognised is not. */
export function readOnly(flags: unknown): boolean {
  if (flags === undefined) return true;
  if (typeof flags === 'string') return READ_ONLY_FLAGS.includes(flags);
  if (typeof flags === 'number') return READ_ONLY_NUMBERS.includes(flags);
  return false;
}

/** The open flags of a readFileSync call: its options' flag, or the default when it gives none or an encoding alone. */
export function readFileFlags(options: unknown): unknown {
  if (options === undefined || typeof options === 'string') return undefined;
  if (typeof options === 'object' && options !== null) return Reflect.get(options, 'flag');
  return null;
}

function canonical(path: string): string | null {
  try {
    return fs.realpathSync(path);
  } catch {
    return null;
  }
}

function pathOf(target: unknown): string | null {
  if (typeof target === 'string') return resolve(target);
  if (target instanceof URL) return target.protocol === FILE_URL ? fileURLToPath(target) : null;
  return null;
}

/**
 * Whether a call's target and flags are the loader's own read of the file it is loading: the target names a file by a
 * path or file URL that reaches it through no link, its canonical path is the loading file's, and the flags read alone.
 * A descriptor, a buffer or any other target is not.
 */
export function loaderArtifact(target: unknown, flags: unknown, loading: string): boolean {
  const path = pathOf(target);
  return path !== null && readOnly(flags) && canonical(path) === path && path === loading;
}

/** The watched writes that take a file from one path to another. */
const TWO_PATHS: readonly string[] = ['rename', 'copyFile', 'cp', 'renameSync'];

function wrap(target: Record<string, unknown>, name: string, kind: Touch['kind'], flagsOf?: (args: unknown[]) => unknown): void {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function (this: unknown, ...args: unknown[]) {
    const touch: Touch = { kind, target: describe(args[0]), ...(TWO_PATHS.includes(name) ? { to: describe(args[1]) } : {}) };
    const load = loads.at(-1);
    if (load !== undefined && flagsOf !== undefined && loaderArtifact(args[0], flagsOf(args), load.file)) load.held.push(touch);
    else touches.push(touch);
    return (original as Fn).apply(this, args);
  };
}

const promises = fs.promises as unknown as Record<string, unknown>;
const sync = fs as unknown as Record<string, unknown>;
const child = childProcess as unknown as Record<string, unknown>;

const SYNC_FLAGS: Record<string, (args: unknown[]) => unknown> = { readFileSync: (args) => readFileFlags(args[1]), openSync: (args) => args[1] };

for (const name of ['readFile', 'open', 'opendir', 'readdir']) wrap(promises, name, name === 'readFile' ? 'read' : 'open');
for (const name of ['writeFile', 'appendFile', 'mkdir', 'rm', 'rename', 'copyFile', 'cp', 'unlink']) wrap(promises, name, 'write');
for (const name of ['readFileSync', 'openSync', 'createReadStream', 'readdirSync']) wrap(sync, name, name === 'readFileSync' ? 'read' : 'open', SYNC_FLAGS[name]);
for (const name of ['writeFileSync', 'appendFileSync', 'createWriteStream', 'writeSync', 'mkdirSync', 'rmSync', 'renameSync', 'unlinkSync']) wrap(sync, name, 'write');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) wrap(child, name, 'child');
syncBuiltinESMExports();

function filePath(url: string | URL): string | null {
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

function moduleFile(url: string): string | null {
  if (!url.startsWith(FILE_URL)) return null;
  const path = filePath(url);
  return path !== null && canonical(path) === path ? path : null;
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

/** What a path names, its last part's link not followed: nothing, a link, something else, or a path that cannot be read. */
type Entry = 'missing' | 'link' | 'present' | 'unread';

function entryAt(path: string): Entry {
  try {
    const stats = fs.lstatSync(path, { throwIfNoEntry: false });
    return stats === undefined ? 'missing' : stats.isSymbolicLink() ? 'link' : 'present';
  } catch {
    return 'unread';
  }
}

function linkFree(path: string): boolean {
  const entry = entryAt(path);
  return entry === 'missing' || entry === 'present';
}

/** For each URL the loader resolved on this thread since the watch began: whether every resolution to it passed the link checks. */
const proven = new Map<string, boolean>();

function namedPath(specifier: string, parentURL: unknown): string | null {
  if (specifier.startsWith(FILE_URL)) return filePath(specifier);
  if (RELATIVE.test(specifier)) return typeof parentURL === 'string' && parentURL.startsWith(FILE_URL) ? filePath(new URL(specifier, parentURL)) : null;
  return isAbsolute(specifier) ? resolve(specifier) : null;
}

/**
 * Whether one resolution passed the link checks. The specifier names a path, relative to a parent this watch has not
 * seen fail them, as a file URL, or absolute; that path's folder is canonical and is the resolved file's folder; and
 * the resolved file is canonical. The named file is then the resolved file itself, no link and canonical; or it is not
 * there, and the resolved file is one of the loader's candidates for that name, none of which is a link. A bare name,
 * a folder, a name the loader does not map, or anything else is not. No check here sees a hard link.
 */
export function resolvedThroughNoLink(specifier: string, parentURL: unknown, url: string): boolean {
  if (typeof parentURL === 'string' && proven.get(parentURL) === false) return false;
  const named = namedPath(specifier, parentURL);
  const file = moduleFile(url);
  if (named === null || file === null) return false;
  const folder = dirname(named);
  if (canonical(folder) !== folder || folder !== dirname(file)) return false;
  const entry = entryAt(named);
  if (entry !== 'missing') return entry === 'present' && canonical(named) === named && named === file;
  const { name, ext } = parse(named);
  const candidates = (LOADER_EXTENSIONS.get(ext) ?? []).map((candidate) => join(folder, `${name}${candidate}`));
  return candidates.includes(file) && candidates.every(linkFree);
}

/** The resolve hook: it records, for the URL the loader resolved, whether this resolution and every earlier one passed the link checks. */
function watchResolve(specifier: string, context: unknown, nextResolve: (specifier: string, context: unknown) => unknown): unknown {
  const result = nextResolve(specifier, context);
  const url = fieldOf(result, 'url');
  if (typeof url === 'string') proven.set(url, (proven.get(url) ?? true) && resolvedThroughNoLink(specifier, fieldOf(context, 'parentURL'), url));
  return result;
}

/**
 * The load hook: for a canonical file URL whose every resolution passed the link checks, it holds the touches the
 * loader makes while it reads that file on this thread, and leaves them out only when the file loaded as code and its
 * import named no type. Anything else is counted, a load it cannot prove included, and so is everything held when the
 * load fails.
 */
function watchLoad(url: string, context: unknown, nextLoad: (url: string, context: unknown) => unknown): unknown {
  const file = moduleFile(url);
  if (file === null || proven.get(url) !== true) return nextLoad(url, context);
  const load: Loading = { file, held: [] };
  loads.push(load);
  let result: unknown;
  try {
    result = nextLoad(url, context);
  } catch (error) {
    loads.pop();
    touches.push(...load.held);
    throw error;
  }
  loads.pop();
  const format = fieldOf(result, 'format');
  const code = typeof format === 'string' && CODE_FORMATS.includes(format) && fieldOf(fieldOf(context, 'importAttributes'), 'type') === undefined;
  (code ? excluded : touches).push(...load.held);
  return result;
}

const registerHooks: unknown = Reflect.get(moduleApi, 'registerHooks');

/** Whether the runtime loads modules on this thread through hooks, so the loader's own reads can be told apart; where it does not, they never reach this watch. */
export const LOADER_WATCHED = typeof registerHooks === 'function';
if (typeof registerHooks === 'function') registerHooks({ resolve: watchResolve, load: watchLoad });

/** The touches since a mark. */
export function since(mark: number): Touch[] {
  return touches.slice(mark);
}
