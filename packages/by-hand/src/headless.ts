import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { Unexpected } from './chain.js';
import type { HeldLock, Locker } from './context.js';
import type { Protected } from './render.js';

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

/** Whether a folder is there. */
export async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
