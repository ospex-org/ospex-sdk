import './guard.js';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { describe, it } from 'node:test';
import type { Hex } from 'viem';
import type { TakeRecord } from '../src/take-record.js';
import { fakeOrderHash } from './fake-chain.js';
import { onePosted, withTake, type TakeOptions, type TakeRun, type TakeWorld } from './take-world.js';

/** A signature with its last byte, 27 or 28, turned to the other: it is still in the chain's form, and does not recover its signer. */
const turned = (signature: Hex): Hex => `${signature.slice(0, -2)}${signature.endsWith('1b') ? '1c' : '1b'}` as Hex;

/** What the record holds of each order: how it ended, and the name of what refused it. */
const endings = async (t: TakeWorld): Promise<Array<[string | undefined, string | null]>> => (await t.record()).orders.map((entry) => [entry.outcome?.state, entry.refusal]);

describe('at the signer', () => {
  it('the order is on the disk, whole, when the signer is called', async () => {
    await withTake(async (t) => {
      const held: Array<string | null> = [];
      const r = await t.take({}, { onSigning: () => void held.push(existsSync(t.recordPath()) ? readFileSync(t.recordPath(), 'utf8') : null) });
      assert.equal(held.length, 1);
      assert.notEqual(held[0], null, 'the record is on the disk when the signer is called');
      const { orders } = JSON.parse(String(held[0])) as TakeRecord;
      const posted = onePosted(t);
      assert.deepEqual(orders.map((entry) => [entry.order, entry.hash, entry.outcome]), [[posted, fakeOrderHash(posted).toLowerCase(), null]]);
      assert.equal(r.result.state, 'filled', r.stderr);
    });
  });

  it('there is one trace line for each call of the signer: over a run that fills, one that fills nothing, and the run after it', async () => {
    await withTake(async (t) => {
      const seen: Array<[string, number, number]> = [];
      const runs = [{ decision: 'first', crosses: true }, { decision: 'second', crosses: false }, { decision: 'second', crosses: true }];
      for (const { decision, crosses } of runs) {
        t.crosses = crosses;
        const r = await t.take({ decision });
        seen.push([r.result.state, t.signLines, t.signings.length]);
      }
      assert.deepEqual(seen, [['filled', 1, 1], ['not filled', 2, 2], ['filled', 3, 3]]);
    });
  });
});

describe('refused before the signer', () => {
  const REFUSED: Array<{ name: string; ends: [number, string, string]; run: (t: TakeWorld) => Promise<TakeRun> }> = [
    {
      name: 'a state folder that is not there',
      ends: [2, 'not known', 'STATE_FOLDER'],
      run: async (t) => {
        await rm(t.state, { recursive: true });
        const r = await t.take();
        await mkdir(t.state);
        return r;
      },
    },
    { name: 'an argument that is not one', ends: [1, 'refused', 'ARGUMENTS'], run: (t) => t.take({ market: 'runline' }) },
    { name: 'a setting that is missing', ends: [1, 'refused', 'SETTINGS'], run: (t) => t.take({}, { settings: { OSPEX_COURIER_URL: undefined } }) },
  ];
  for (const { name, ends, run } of REFUSED) {
    it(`${name}: the signer is not called and nothing is posted, and with it right there is one signature`, async () => {
      await withTake(async (t) => {
        const r = await run(t);
        assert.deepEqual([r.code, r.result.state, r.result.refusal, t.signings.length, t.posted.length], [...ends, 0, 0], r.stderr);
        const next = await t.take();
        assert.deepEqual([next.result.state, t.signings.length, t.posted.length], ['filled', 1, 1], next.stderr);
      });
    });
  }
});

describe("the order's checks after its signature", () => {
  const CHECKS: Array<{ name: string; refusal: string; broken: (t: TakeWorld) => TakeOptions }> = [
    { name: 'a signature that does not recover the account', refusal: 'SIGNATURE_DIFFERS', broken: () => ({ seams: { afterOrderSignature: turned } }) },
    {
      name: "a contract's hash that differs",
      refusal: 'HASH_DIFFERS',
      broken: (t) => {
        t.e.chain.orderHashOverride = `0x${'9a'.repeat(32)}`;
        return {};
      },
    },
  ];
  for (const { name, refusal, broken } of CHECKS) {
    it(`${name}: told by the check's own name, with nothing posted, and the next run signs exactly one more`, async () => {
      await withTake(async (t) => {
        const r = await t.take({}, broken(t));
        assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.filled], [1, 'not filled', refusal, '0'], r.stderr);
        assert.deepEqual([t.signings.length, t.posted.length], [1, 0]);
        assert.deepEqual(await endings(t), [['unfilled', refusal]]);

        t.e.chain.orderHashOverride = null;
        const next = await t.take();
        assert.deepEqual([next.result.state, t.signings.length, t.posted.length], ['filled', 2, 1], next.stderr);
        assert.deepEqual(await endings(t), [['unfilled', refusal], ['filled', null]]);
      });
    });

    it(`${name}: nothing more is signed until that order is proved unfilled, and then exactly one more`, async () => {
      await withTake(async (t) => {
        t.finalizes = false;
        const first = await t.take({}, broken(t));
        const { hash, expiry } = first.result.order!;
        t.e.chain.orderHashOverride = null;
        const held = await t.take();
        for (const r of [first, held]) assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.order?.hash], [2, 'not known', 'DEADLINE', hash], r.stderr);
        assert.deepEqual([t.signings.length, t.posted.length], [1, 0]);
        assert.deepEqual(await endings(t), [[undefined, refusal]]);

        t.finalizes = true;
        const next = await t.take();
        assert.deepEqual([next.result.state, t.signings.length, t.posted.length], ['filled', 2, 1], next.stderr);
        assert.ok(t.signings.at(-1)! >= BigInt(expiry), 'the second signature is after the final block that proves the first unfilled');
      });
    });
  }
});
