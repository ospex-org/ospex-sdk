// Watches the file and child-process doors of this process: every file the run opens or writes, and every attempt to
// start a child process. The functions still work; each call is recorded first. Node's built-in modules are patched
// on their shared objects and the ES module bindings resynchronised, so the tool's own imports see the watch.

import * as moduleApi from 'node:module';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The modules' shared objects, which the ES module bindings follow, not their read-only namespaces.
const require = createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const childProcess = require('node:child_process') as typeof import('node:child_process');

export interface Touch {
  kind: 'read' | 'write' | 'open' | 'child';
  target: string;
}

export const touches: Touch[] = [];

/**
 * The touches not counted: each a read-only open, by the runtime's loader, of the very file it was loading as code at
 * that moment, on this thread. Kept so a check can see that nothing else was left out.
 */
export const excluded: Touch[] = [];

/** The formats in which the loader reads a module as code. A file it loads in any other format, such as JSON, is counted. */
export const CODE_FORMATS: readonly string[] = ['module', 'commonjs', 'module-typescript', 'commonjs-typescript'];

/** The string flags that open a file for reading alone. */
export const READ_ONLY_FLAGS: readonly string[] = ['r', 'rs', 'sr'];

const WRITE_BITS = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND;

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
  if (typeof flags === 'number') return (flags & WRITE_BITS) === 0;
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
  if (target instanceof URL) return target.protocol === 'file:' ? fileURLToPath(target) : null;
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

function wrap(target: Record<string, unknown>, name: string, kind: Touch['kind'], flagsOf?: (args: unknown[]) => unknown): void {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function (this: unknown, ...args: unknown[]) {
    const touch = { kind, target: describe(args[0]) };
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

function moduleFile(url: string): string | null {
  if (!url.startsWith('file:')) return null;
  const path = fileURLToPath(url);
  return canonical(path) === path ? path : null;
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

/**
 * The load hook: for a file URL the loader reaches through no link, it holds the touches the loader makes while it
 * reads that file on this thread, and leaves them out only when the file loaded as code and its import named no type.
 * Anything else is counted, and so is everything held when the load fails.
 */
function watchLoad(url: string, context: unknown, nextLoad: (url: string, context: unknown) => unknown): unknown {
  const file = moduleFile(url);
  if (file === null) return nextLoad(url, context);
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
if (typeof registerHooks === 'function') registerHooks({ load: watchLoad });

/** The touches since a mark. */
export function since(mark: number): Touch[] {
  return touches.slice(mark);
}
