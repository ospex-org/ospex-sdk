import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTransaction, type Hex } from 'viem';
import { SEND_ENTRIES_EXIT } from '../src/send-result.js';
import { MEMORY } from './collector.js';
import { LATE, NOT_ENDED, orLate } from './or-late.js';
import { rawSends } from './runs.js';
import { states, withSender, type SendWorld, type Written } from './send-world.js';
import type { World } from './world.js';

/** How long a send's answer stands still before Ctrl+C: the memory is collected some times in it. */
const HELD_MS = 150;
/** The most that a case waits for a pass. */
const MOST_WAIT_MS = 30_000;

const feeOf = (raw: Hex): bigint => parseTransaction(raw).maxFeePerGas ?? 0n;

interface Entry {
  w: SendWorld;
  pick: Written;
  onSign: () => void;
  /** How many times the wallet signed. */
  signed: () => number;
}

describe("an entry's send whose answer stands still", () => {
  for (const { memory, during } of MEMORY) {
    /** Runs this with one entry and a node whose answer to a send stands still. */
    const withEntry = (body: (entry: Entry) => Promise<void>): Promise<void> =>
      during(() =>
        withSender(async (w) => {
          w.e.chain.sendAnswer = 'unended';
          let count = 0;
          await body({ w, pick: await w.entry('pick'), onSign: () => void (count += 1), signed: () => count });
        }),
      );

    it(`is looked for on the chain after the time-out, and recorded after one physical send, with ${memory}`, () =>
      withEntry(async ({ w, pick, onSign, signed }) => {
        const r = await orLate(w.send([pick], { onSign }), MOST_WAIT_MS);
        assert.ok(r !== LATE, NOT_ENDED);
        assert.deepEqual([states(r.result), rawSends(w.e), signed()], [[['pick', 'recorded', null]], 1, 1], r.stderr);
      }));

    it(`is still followed by the same call at the same nonce with a higher fee, once it is stuck, with ${memory}`, () =>
      withEntry(async ({ w, pick, onSign, signed }) => {
        const r = await orLate(w.send([pick], { onSign, onSleep: () => w.step(w.sent.length < 2 ? undefined : w.due()) }), MOST_WAIT_MS);
        assert.ok(r !== LATE, NOT_ENDED);
        const [first, second] = w.sent;
        assert.ok(first !== undefined && second !== undefined, r.stderr);
        assert.deepEqual([second.nonce, second.input, second.to], [first.nonce, first.input, first.to]);
        assert.ok(feeOf(second.raw) > feeOf(first.raw), 'its fee is not higher');
        assert.deepEqual([states(r.result), rawSends(w.e), signed()], [[['pick', 'recorded', null]], 2, 2], r.stderr);
        assert.deepEqual(w.kept('ended', pick.id)?.transactions, [first.raw, second.raw]);
      }));

    it(`is saved at Ctrl+C after one physical send, and the next pass sends the same saved bytes again, with ${memory}`, () =>
      withEntry(async ({ w, pick, onSign, signed }) => {
        const onTrace = (event: string, { controller }: World): void => void (event === 'send' && setTimeout(() => controller.abort(), HELD_MS));
        const stopped = await orLate(w.send([pick], { onSign, onTrace }), MOST_WAIT_MS);
        assert.ok(stopped !== LATE, NOT_ENDED);
        const [first] = w.sent;
        assert.ok(first !== undefined, stopped.stderr);
        assert.deepEqual([stopped.code, stopped.result.refusal, states(stopped.result)], [SEND_ENTRIES_EXIT.stopped, 'INTERRUPTED', [['pick', 'sent', 'INTERRUPTED']]]);
        assert.deepEqual([rawSends(w.e), signed(), w.kept('open', pick.id)?.transactions], [1, 1, [first.raw]]);

        w.e.chain.sendAnswer = 'hash';
        const next = await orLate(w.send([pick], { onSign }), MOST_WAIT_MS);
        assert.ok(next !== LATE, NOT_ENDED);
        assert.deepEqual([states(next.result), w.sent.map(({ raw }) => raw), signed()], [[['pick', 'recorded', null]], [first.raw, first.raw], 1], next.stderr);
      }));
  }
});
