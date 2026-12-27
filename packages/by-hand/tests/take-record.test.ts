import './guard.js';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { Interrupted } from '../src/context.js';
import type { TakeEntry } from '../src/take-record.js';
import { fakeOrderHash } from './fake-chain.js';
import { BETTOR_KEY, STRANGER } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { PASSWORD, SET, withTake, type TakeWorld } from './take-world.js';

/** An away spread with the home team at -3.5: a pick whose every field can be another. */
const PICK = { market: 'spread', side: 'away', line: -35 };
const OTHER_LINE = -25;

/** Lists one quote that meets the pick, and one like it at the other line. */
function offerBoth(t: TakeWorld): void {
  for (const line of [PICK.line, OTHER_LINE]) t.offer(SET.spread, line, 'A', [{ oddsTick: 210 }]);
}

/** An entry with fields of its order changed, and its hash made the changed order's. */
function reordered(entry: TakeEntry, fields: object): TakeEntry {
  const order = { ...entry.order, ...fields };
  return { ...entry, order, hash: fakeOrderHash(order).toLowerCase() };
}

/** An entry with fields of its domain changed. */
const redomained = (entry: TakeEntry, fields: object): TakeEntry => ({ ...entry, domain: { ...entry.domain, ...fields } });

describe('a name is one line', () => {
  for (const crosses of [true, false]) {
    it(`a known name with the same market and another line is refused, its first order ${crosses ? 'filled' : 'proved unfilled'}`, async () => {
      await withTake(async (t) => {
        offerBoth(t);
        t.crosses = crosses;
        const first = await t.take(PICK);
        assert.equal(first.result.state, crosses ? 'filled' : 'not filled', first.stderr);
        const before = await t.record();
        t.crosses = true;

        const r = await t.take({ ...PICK, line: OTHER_LINE });
        assert.deepEqual([r.code, r.result.state, r.result.refusal], [1, 'refused', 'ANOTHER_PICK'], r.stderr);
        assert.deepEqual([t.signings.length, t.posted.length], [1, 1]);
        assert.deepEqual(await t.record(), before);

        const other = await t.take({ ...PICK, line: OTHER_LINE, decision: 'the-other-line' });
        assert.deepEqual([other.result.state, t.signings.length], ['filled', 2], other.stderr);
        const same = await t.take(PICK);
        assert.deepEqual([same.result.state, t.signings.length], ['filled', crosses ? 2 : 3], same.stderr);
      });
    });
  }
});

describe('a recorded order is its pick, under its own domain', () => {
  const CHANGES: Array<{ name: string; change: (entry: TakeEntry, fields: object) => TakeEntry; fields: object }> = [
    { name: "an order for another stake, under that order's hash", change: reordered, fields: { riskAmount: '9900' } },
    { name: "an order on the other side, under that order's hash", change: reordered, fields: { positionType: 0 } },
    { name: "an order at another line, under that order's hash", change: reordered, fields: { lineTicks: OTHER_LINE } },
    { name: "an order on another game, under that order's hash", change: reordered, fields: { gameId: '432' } },
    { name: "an order of another account, under that order's hash", change: reordered, fields: { account: STRANGER.address } },
    { name: 'a domain of another name', change: redomained, fields: { name: 'Ospex2' } },
    { name: 'a domain of another version', change: redomained, fields: { version: '2' } },
    { name: 'a domain on another chain', change: redomained, fields: { chainId: 1 } },
  ];
  for (const { name, change, fields } of CHANGES) {
    it(`${name} is not known, and nothing is signed; the order as it was saved is settled, and one is signed after it`, async () => {
      await withTake(async (t) => {
        offerBoth(t);
        await t.take(PICK, { seams: { afterDurable: () => { throw new Interrupted(); } } });
        const held = await t.record();
        const entry = held.orders[0]!;
        const save = (saved: TakeEntry): Promise<void> => writeFile(t.recordPath(), JSON.stringify({ ...held, orders: [saved] }));

        await save(change(entry, fields));
        const r = await t.take(PICK);
        assert.deepEqual([r.code, r.result.state, r.result.refusal, t.signings.length, t.posted.length], [2, 'not known', 'RECORD_UNREADABLE', 0, 0], r.stderr);

        await save(change(entry, {}));
        const next = await t.take(PICK);
        assert.deepEqual([next.result.state, t.signings.length, t.posted.length], ['filled', 1, 1], next.stderr);
        assert.deepEqual((await t.record()).orders.map((o) => o.outcome?.state), ['unfilled', 'filled']);
      });
    });
  }
});

describe('an account is one account', () => {
  it('another keystore of the same account, after an order proved unfilled, signs exactly one more', async () => {
    await withTake(async (t) => {
      t.crosses = false;
      const first = await t.take();
      assert.deepEqual([first.result.state, t.signings.length], ['not filled', 1], first.stderr);

      await t.e.keystores.write('an-alias', keystoreText(BETTOR_KEY, PASSWORD));
      t.crosses = true;
      for (const asked of [{ label: 'an-alias' }, { label: 'an-alias' }, {}]) {
        const r = await t.take(asked);
        assert.deepEqual([r.result.state, t.signings.length, t.posted.length], ['filled', 2, 2], r.stderr);
      }
      assert.deepEqual((await t.record()).orders.map((o) => o.outcome?.state), ['unfilled', 'filled']);
    });
  });
});
