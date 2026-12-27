import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { Unexpected } from './chain.js';
import type { HeldLock, Locker } from './context.js';
import type { Protected } from './render.js';
import type { Environment } from './settings.js';
import { A1, PAYOUT_SCREEN } from './words.js';

/** One second and one minute, in milliseconds. */
export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
/** The most blocks one eth_getLogs request covers. */
export const LOG_SPAN = 2000n;
/** How long a pass has for all that it reads and waits for, from its first final header on. The next pass has its own. */
export const FINAL_WAIT = 10 * MINUTE_MS;
/** How long a pass started by hand, --show, --clear and --init wait for the lock. */
export const LOCK_WAIT = 15 * MINUTE_MS;
/** The largest password file read: 1 KiB. */
export const PASSWORD_LIMIT = 1024;
/** The bits of a file's mode that let its group or others read it. */
const READ_BY_OTHERS = 0o044;

/** Refuses a record line that holds a protected value, before the line reaches any file. */
export function guardLine(secrets: Protected, line: string): void {
  if (secrets.heldIn(line)) throw new Unexpected('record');
}

/**
 * The exclusive lock on a file through the system's flock: a helper process takes it and holds it until its input
 * closes, which it does when this process releases it or ends. Null when it was still taken after `waitMs`.
 */
export const flockLocker: Locker = (path, waitMs) =>
  new Promise((resolve, reject) => {
    const wait = waitMs > 0 ? ['--wait', String(Math.ceil(waitMs / SECOND_MS))] : ['--nonblock'];
    const child = spawn('flock', ['--exclusive', ...wait, path, '-c', 'echo held; exec cat > /dev/null'], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } });
    let held = false;
    child.on('error', () => reject(new Unexpected('flock')));
    child.stdout.on('data', (chunk: Buffer) => {
      if (held || !chunk.toString('utf8').includes('held')) return;
      held = true;
      const lock: HeldLock = {
        release: () =>
          new Promise((done) => {
            child.on('close', () => done());
            child.stdin.end();
          }),
      };
      resolve(lock);
    });
    child.on('close', (code) => {
      if (held) return;
      if (code === 1) resolve(null);
      else reject(new Unexpected('flock'));
    });
  });

/** The password file: at most 1 KiB, with one trailing newline dropped. */
export async function readPassword(path: string): Promise<string> {
  const info = await stat(path);
  if (info.size > PASSWORD_LIMIT) throw new Unexpected('password file');
  const text = await readFile(path, 'utf8');
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

/** The settings that are paths, in order: each one's value, or the line of the first that is missing or not absolute. */
export function readPaths(env: Environment, names: readonly string[]): string[] | string {
  const paths: string[] = [];
  for (const name of names) {
    const value = env[name];
    if (value === undefined || value === '') return A1(name);
    if (!isAbsolute(value)) return PAYOUT_SCREEN.path(name);
    paths.push(value);
  }
  return paths;
}

/** Whether a folder is there. */
export async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Whether a path is a regular file that, where the system has file modes, neither its group nor others can read. */
export async function isOwnFile(path: string): Promise<boolean> {
  const info = await stat(path);
  return info.isFile() && (process.platform === 'win32' || (info.mode & READ_BY_OTHERS) === 0);
}

/** The password in a file that `isOwnFile` passes and `readPassword` takes; null for any other, or for none. */
export async function ownPassword(path: string): Promise<string | null> {
  try {
    return (await isOwnFile(path)) ? await readPassword(path) : null;
  } catch {
    return null;
  }
}
