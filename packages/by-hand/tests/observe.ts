// Watches the file and child-process doors of this process: every file the run opens or writes, and every attempt to
// start a child process. The functions still work; each call is recorded first. Node's built-in modules are patched
// on their shared objects and the ES module bindings resynchronised, so the tool's own imports see the watch.

import { createRequire, syncBuiltinESMExports } from 'node:module';

// The modules' shared objects, which the ES module bindings follow, not their read-only namespaces.
const require = createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const childProcess = require('node:child_process') as typeof import('node:child_process');

export interface Touch {
  kind: 'read' | 'write' | 'open' | 'child';
  target: string;
}

export const touches: Touch[] = [];

const describe = (v: unknown): string => (typeof v === 'string' ? v : v instanceof URL ? v.pathname : Buffer.isBuffer(v) ? v.toString('utf8') : typeof v === 'number' ? `fd ${v}` : String(v));

type Fn = (...args: unknown[]) => unknown;

function wrap(target: Record<string, unknown>, name: string, kind: Touch['kind']): void {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function (this: unknown, ...args: unknown[]) {
    touches.push({ kind, target: describe(args[0]) });
    return (original as Fn).apply(this, args);
  };
}

const promises = fs.promises as unknown as Record<string, unknown>;
const sync = fs as unknown as Record<string, unknown>;
const child = childProcess as unknown as Record<string, unknown>;

for (const name of ['readFile', 'open', 'opendir', 'readdir']) wrap(promises, name, name === 'readFile' ? 'read' : 'open');
for (const name of ['writeFile', 'appendFile', 'mkdir', 'rm', 'rename', 'copyFile', 'cp', 'unlink']) wrap(promises, name, 'write');
for (const name of ['readFileSync', 'openSync', 'createReadStream', 'readdirSync']) wrap(sync, name, name === 'readFileSync' ? 'read' : 'open');
for (const name of ['writeFileSync', 'appendFileSync', 'createWriteStream', 'writeSync', 'mkdirSync', 'rmSync', 'renameSync', 'unlinkSync']) wrap(sync, name, 'write');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) wrap(child, name, 'child');
syncBuiltinESMExports();

/** The touches since a mark. */
export function since(mark: number): Touch[] {
  return touches.slice(mark);
}
