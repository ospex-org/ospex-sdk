import fs from 'node:fs';
import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

type Doors = Pick<typeof files, 'open' | 'readFile' | 'rename' | 'rm'>;
type Open = typeof files.open;

/** Runs a body with some of the functions the package opens and reads its files with replaced, and puts them back. */
async function withDoors<T>(replaced: Partial<Doors>, body: () => Promise<T>): Promise<T> {
  const kept: Doors = { open: files.open, readFile: files.readFile, rename: files.rename, rm: files.rm };
  Object.assign(files, replaced);
  syncBuiltinESMExports();
  try {
    return await body();
  } finally {
    Object.assign(files, kept);
    syncBuiltinESMExports();
  }
}

/** Runs a body and counts its reads of one file's content. */
export async function readsOf(path: string, body: () => Promise<void>): Promise<number> {
  const inner = files.readFile;
  let reads = 0;
  const counted = (...asked: Parameters<typeof inner>): ReturnType<typeof inner> => {
    if (asked[0] === path) reads += 1;
    return inner(...asked);
  };
  await withDoors({ readFile: counted as typeof inner }, body);
  return reads;
}

/** Runs a body and keeps each text it writes to a file it opened, by the file's path. A write to `failing` fails, with an error that holds the text. */
export async function writesOf<T>(failing: string | null, body: () => Promise<T>): Promise<{ result: T; written: Map<string, string> }> {
  const inner = files.open;
  const written = new Map<string, string>();
  const open = async (...asked: Parameters<Open>): ReturnType<Open> => {
    const handle = await inner(...asked);
    const write = handle.writeFile.bind(handle);
    handle.writeFile = async (...given) => {
      const text = String(given[0]);
      written.set(String(asked[0]), text);
      if (asked[0] === failing) throw new Error(`this text could not be written: ${text}`);
      return write(...given);
    };
    return handle;
  };
  return { result: await withDoors({ open }, body), written };
}

/** Runs a body in which the write to one file puts the text's first `length` characters there, and then fails. */
export async function cutShort<T>(path: string, length: number, body: () => Promise<T>): Promise<T> {
  const inner = files.open;
  const open = async (...asked: Parameters<Open>): ReturnType<Open> => {
    const handle = await inner(...asked);
    if (asked[0] !== path) return handle;
    const write = handle.writeFile.bind(handle);
    handle.writeFile = async (...given) => {
      await write(String(given[0]).slice(0, length));
      throw new Error('the write was cut short');
    };
    return handle;
  };
  return withDoors({ open }, body);
}

/**
 * Runs a body in which each write to one open file takes at most `most` bytes of what it is given, as a disk may that
 * runs full. Once `room` bytes are there a write fails, or, where the file is silent, takes nothing.
 */
export async function withRoom<T>(fd: number, { most, room, isSilent }: { most: number; room: number; isSilent: boolean }, body: () => Promise<T>): Promise<T> {
  const inner = fs.writeSync;
  let left = room;
  const writeSync = (to: number, bytes: Uint8Array): number => {
    if (to !== fd) return inner(to, bytes);
    if (left === 0 && !isSilent) throw new Error('the disk is full');
    const taken = inner(to, bytes.subarray(0, Math.min(most, left)));
    left -= taken;
    return taken;
  };
  Object.assign(fs, { writeSync });
  syncBuiltinESMExports();
  try {
    return await body();
  } finally {
    Object.assign(fs, { writeSync: inner });
    syncBuiltinESMExports();
  }
}

/** Runs a body in which no rename can put a file at this path. */
export async function withNoRenameTo<T>(path: string, body: () => Promise<T>): Promise<T> {
  const inner = files.rename;
  const rename: typeof inner = async (from, to) => {
    if (to === path) throw new Error('the file could not be put in place');
    await inner(from, to);
  };
  return withDoors({ rename }, body);
}

/** Runs a body in which nothing can take the file at this path away. */
export async function withNoRemovalOf<T>(path: string, body: () => Promise<T>): Promise<T> {
  const inner = files.rm;
  const rm: typeof inner = async (asked, options) => {
    if (asked === path) throw new Error('the file could not be taken away');
    await inner(asked, options);
  };
  return withDoors({ rm }, body);
}

/** One thing done to a file or a folder: by a handle that was opened on its path, a rename that took its text to its path, or its removal. Or a send, which has no path. */
export interface Step {
  path: string;
  did: 'open' | 'write' | 'flush' | 'close' | 'rename' | 'remove' | 'send';
}

/** Runs a body and keeps what it does to each file and folder that it opens or removes, in the order in which each thing was done. The body is given the call that puts a send among them. */
export async function stepsOf<T>(body: (send: () => void) => Promise<T>): Promise<{ result: T; steps: Step[] }> {
  const inner = { open: files.open, rename: files.rename, rm: files.rm };
  const steps: Step[] = [];
  const open = async (...asked: Parameters<Open>): ReturnType<Open> => {
    const handle = await inner.open(...asked);
    const path = String(asked[0]);
    const keeping =
      <A extends unknown[]>(did: Step['did'], act: (...given: A) => Promise<void>) =>
      async (...given: A): Promise<void> => {
        await act.apply(handle, given);
        steps.push({ path, did });
      };
    steps.push({ path, did: 'open' });
    handle.writeFile = keeping('write', handle.writeFile);
    handle.sync = keeping('flush', handle.sync);
    handle.datasync = keeping('flush', handle.datasync);
    handle.close = keeping('close', handle.close);
    return handle;
  };
  const rename: typeof files.rename = async (from, to) => {
    await inner.rename(from, to);
    steps.push({ path: String(to), did: 'rename' });
  };
  const rm: typeof files.rm = async (path, options) => {
    await inner.rm(path, options);
    steps.push({ path: String(path), did: 'remove' });
  };
  return { result: await withDoors({ open, rename, rm }, () => body(() => void steps.push({ path: '', did: 'send' }))), steps };
}

/** Runs a body in which the first `count` opens of one file wait for each other, so that all of them come before any is done. */
export async function openedAtOnce<T>(path: string, count: number, body: () => Promise<T>): Promise<T> {
  const inner = files.open;
  const waiting: Array<() => void> = [];
  const open = async (...asked: Parameters<Open>): ReturnType<Open> => {
    if (asked[0] === path) {
      await new Promise<void>((go) => {
        waiting.push(go);
        if (waiting.length >= count) for (const each of waiting) each();
      });
    }
    return inner(...asked);
  };
  return withDoors({ open }, body);
}
