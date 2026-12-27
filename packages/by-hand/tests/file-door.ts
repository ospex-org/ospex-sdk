import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

type Doors = Pick<typeof files, 'open' | 'readFile'>;
type Open = typeof files.open;

/** Runs a body with some of the functions the package opens and reads its files with replaced, and puts them back. */
async function withDoors<T>(replaced: Partial<Doors>, body: () => Promise<T>): Promise<T> {
  const kept: Doors = { open: files.open, readFile: files.readFile };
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
