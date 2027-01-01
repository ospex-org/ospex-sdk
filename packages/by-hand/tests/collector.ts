import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/** How long after one collection of the memory the next one comes. */
const COLLECT_AFTER_MS = 20;

/** An object that only the reference returned here can reach. */
const unheld = (): WeakRef<object> => new WeakRef({});

/** Runs this while the memory is collected again and again, so that whatever is held only weakly is gone. Fails where the runtime collected nothing. */
export async function whileCollecting(body: () => Promise<void>): Promise<void> {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  const probe = unheld();
  const next = setTimeout(() => {
    collect();
    next.refresh();
  }, COLLECT_AFTER_MS);
  try {
    await body();
  } finally {
    clearTimeout(next);
  }
  assert.equal(probe.deref(), undefined, 'the memory was not collected');
}

/** The two ways that a case runs: with the memory left to the runtime, and with it collected. */
export const MEMORY: ReadonlyArray<{ memory: string; during: (body: () => Promise<void>) => Promise<void> }> = [
  { memory: 'the memory left alone', during: (body) => body() },
  { memory: 'the memory collected', during: whileCollecting },
];
