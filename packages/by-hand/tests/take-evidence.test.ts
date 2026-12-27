import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Address, Hex } from 'viem';
import type { FakeLog } from './payout-chain.js';
import { crossedData, SET, withTake, type TakeWorld } from './take-world.js';

/** The number of the first market a bet makes on the made-up chain. */
const MARKET = 1n;
/** A hash of 32 bytes that is no block's and no log's. */
const ANOTHER_HASH: Hex = `0x${'77'.repeat(32)}`;
/** What the usual stake fills against the usual quote, and what that wins. */
const FILLED = { taker: 9_919n, maker: 10_900n };

const receiptOf = (t: TakeWorld, log: FakeLog): Record<string, unknown> => t.e.chain.receipts.get(log.transactionHash)!;

/** Has the node answer each request for logs as if it had named this contract, with these fields of each log changed. */
function answerLogs(t: TakeWorld, address: Address, changed: object): void {
  const inner = t.e.chain.intercept!;
  t.e.chain.intercept = (method, params) => {
    if (method !== 'eth_getLogs') return inner(method, params);
    const { result } = inner(method, [{ ...(params[0] as object), address }]) as { result: object[] };
    return { result: result.map((log) => ({ ...log, ...changed })) };
  };
}

/** Changes what the chain shows of a Cross as soon as the Cross is made. */
function onCross(t: TakeWorld, change: (t: TakeWorld, log: FakeLog) => void): void {
  const cross = t.cross.bind(t);
  t.cross = (hash, amounts) => {
    cross(hash, amounts);
    change(t, t.fake.logs[0]!);
  };
}

describe('a fill that was seen', () => {
  const SEEN = { oddsTick: 6_000, filled: '5900', wins: 100n };
  const LATER = [
    { name: 'a later final total below it ends nothing, and signs nothing', total: 3_000n, code: 2, state: 'not known', refusal: 'DEADLINE', filled: null },
    { name: 'the same total once its expiry is final is the result, under one signature', total: 5_900n, code: 0, state: 'filled', refusal: null, filled: SEEN.filled },
  ];
  for (const later of LATER) {
    it(later.name, async () => {
      await withTake(async (t) => {
        t.offer(SET.moneyline, 0, 'B', [{ oddsTick: SEEN.oddsTick }]);
        let looks = 0;
        const r = await t.take({}, {
          onSleep: () => {
            looks += 1;
            if (looks !== 2) return;
            t.e.chain.changeFrom(t.e.chain.latest, (state) => void state.filledRisk.set(t.lastHash.toLowerCase(), later.total));
            t.fake.logs[0]!.data = crossedData(MARKET, { taker: later.total, maker: SEEN.wins });
          },
        });
        assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.filled], [later.code, later.state, later.refusal, later.filled], r.stderr);
        assert.equal((await t.record()).orders[0]?.seen?.filled, SEEN.filled);
        const again = await t.take();
        assert.deepEqual([again.result.state, again.result.filled, t.signings.length, t.posted.length], [later.state, later.filled, 1, 1], again.stderr);
      });
    });
  }
});

describe('evidence that does not stand', () => {
  const EVIDENCE: Array<{ name: string; breaks: (t: TakeWorld, log: FakeLog) => void }> = [
    {
      name: "a log whose block hash is not its block's",
      breaks: (t, log) => {
        receiptOf(t, log).blockHash = ANOTHER_HASH;
        answerLogs(t, SET.matching, { blockHash: ANOTHER_HASH });
      },
    },
    {
      name: "a log at another contract's address",
      breaks: (t, log) => {
        log.address = SET.games;
        answerLogs(t, SET.games, {});
      },
    },
    { name: "a receipt that holds another contract's log and not this one", breaks: (t, log) => void (receiptOf(t, log).logs = [{ ...log, address: SET.games }]) },
    { name: 'a receipt that holds a log of another topic and not this one', breaks: (t, log) => void (receiptOf(t, log).logs = [{ ...log, topics: [...log.topics.slice(0, -1), ANOTHER_HASH] }]) },
    { name: 'a receipt that holds a log of other amounts and not this one', breaks: (t, log) => void (receiptOf(t, log).logs = [{ ...log, data: crossedData(MARKET, { ...FILLED, maker: FILLED.maker + 1n }) }]) },
    { name: 'a log range that the node refuses', breaks: (t) => void (t.fake.refuseLogs = () => true) },
  ];
  for (const { name, breaks } of EVIDENCE) {
    it(`${name}: not known, never filled and never nothing, and nothing more is signed`, async () => {
      await withTake(async (t) => {
        onCross(t, breaks);
        for (const r of [await t.take(), await t.take()]) assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.filled], [2, 'not known', 'DEADLINE', null], r.stderr);
        assert.deepEqual((await t.record()).orders.map((entry) => [entry.seen?.filled, entry.outcome]), [[FILLED.taker.toString(), null]]);
        assert.deepEqual([t.signings.length, t.posted.length], [1, 1]);
      });
    });
  }

  it('the same evidence with nothing changed is a bet filled, under one signature', async () => {
    await withTake(async (t) => {
      onCross(t, () => answerLogs(t, SET.matching, {}));
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.filled, r.result.wins, t.signings.length], [0, 'filled', FILLED.taker.toString(), FILLED.maker.toString(), 1], r.stderr);
    });
  });
});
