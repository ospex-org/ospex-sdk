import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Address } from 'viem';
import { fakeOrderHash } from './fake-chain.js';
import { assertNothingSigned, BETTOR, DECISION, GAME, onePosted, SET, STAKE, withTake, type Asked, type Offer, type TakeWorld } from './take-world.js';

/** The seconds an order lives after the block it is built at. */
const LIFE = 30n;

interface PickCase {
  name: string;
  asked: Asked;
  scorer: Address;
  line: number;
  positionType: 0 | 1;
  offer: Offer;
  oddsTick: number;
  minFill: bigint;
  wins: bigint;
  odds: string;
}

const PICKS: PickCase[] = [
  { name: 'a home moneyline', asked: {}, scorer: SET.moneyline, line: 0, positionType: 0, offer: { oddsTick: 191 }, oddsTick: 209, minFill: 9_919n, wins: 10_900n, odds: '2.098' },
  { name: 'an away spread at +3.5, the home team at -35 tenths', asked: { market: 'spread', side: 'away', line: -35 }, scorer: SET.spread, line: -35, positionType: 1, offer: { oddsTick: 210 }, oddsTick: 190, minFill: 9_900n, wins: 9_000n, odds: '1.909' },
  { name: 'an over at 221.5', asked: { market: 'total', side: 'over', line: 2215 }, scorer: SET.total, line: 2215, positionType: 0, offer: { oddsTick: 195 }, oddsTick: 205, minFill: 9_975n, wins: 10_500n, odds: '2.052' },
  { name: 'an under at 221.5', asked: { market: 'total', side: 'under', line: 2215 }, scorer: SET.total, line: 2215, positionType: 1, offer: { oddsTick: 187 }, oddsTick: 214, minFill: 9_918n, wins: 11_400n, odds: '2.149' },
];

describe('a pick becomes its order', () => {
  for (const p of PICKS) {
    it(`${p.name}: ten fields, the contract's hash, and the bet filled`, async () => {
      await withTake(async (t) => {
        t.offer(p.scorer, p.line, p.positionType === 0 ? 'B' : 'A', [p.offer, { oddsTick: p.offer.oddsTick + 5 }]);
        const built = t.now;
        const r = await t.take(p.asked);
        assert.equal(r.result.state, 'filled', r.stderr);
        const expected = {
          account: BETTOR.address,
          gameId: GAME.toString(),
          scorer: p.scorer,
          lineTicks: p.line,
          positionType: p.positionType,
          oddsTick: p.oddsTick,
          riskAmount: STAKE.toString(),
          nonce: built.toString(),
          expiry: (built + LIFE).toString(),
          minFill: p.minFill.toString(),
        };
        assert.deepEqual(onePosted(t), expected);
        const domain = { name: 'Ospex', version: '3', chainId: 137, verifyingContract: SET.matching };
        assert.deepEqual((await t.record()).orders.map((o) => [o.order, o.domain, o.markets]), [[expected, domain, SET.markets]]);
        assert.equal(r.code, 0, r.stderr);
        const { result } = r;
        assert.equal(result.order?.hash, fakeOrderHash(expected).toLowerCase());
        const amounts = { filled: p.minFill.toString(), wins: p.wins.toString() };
        assert.deepEqual([result.state, result.refusal, result.filled, result.wins, result.odds], ['filled', null, amounts.filled, amounts.wins, p.odds]);
        const log = t.fake.logs[0]!;
        const block = t.e.chain.blocks.get(log.blockNumber)!;
        assert.deepEqual(result.crosses, [{ transaction: log.transactionHash, block: { number: block.number.toString(), hash: block.hash, time: block.timestamp.toString() }, ...amounts }]);
        assert.deepEqual([result.decision, result.account, result.game, result.market, result.side, result.lineTicks, result.stake], [DECISION, BETTOR.address, GAME.toString(), p.asked.market ?? 'moneyline', p.asked.side ?? 'home', p.line, STAKE.toString()]);
        assert.deepEqual([result.order?.oddsTick, result.quote?.oddsTick, result.quote?.block, result.start], [p.oddsTick, p.offer.oddsTick, t.e.courier.bookBlock, t.e.chain.games.get(GAME)!.start.toString()]);
        for (const step of ['asked', 'book', 'built', 'saved', 'signed', 'answered', 'proved', 'ended']) assert.match(result.times[step] ?? '', /^\d{4}-\d\d-\d\dT[\d:.]+Z$/, step);
        assert.equal(t.signings.length, 1);
      });
    });
  }

  it('a nonce floor above the block time is the nonce, and a floor below it is not', async () => {
    for (const [floor, above] of [[1_796_190_000n, true], [5n, false]] as const) {
      await withTake(async (t) => {
        t.e.chain.accounts.get(BETTOR.address.toLowerCase())!.floor = floor;
        const built = t.now;
        await t.take();
        assert.equal(onePosted(t).nonce, (above ? floor : built).toString());
      });
    }
  });

  for (const p of PICKS) {
    it(`${p.name}: its nonce is the floor of its own market and line, and no other's`, async () => {
      await withTake(async (t) => {
        const own = 1_796_190_000n;
        t.offer(p.scorer, p.line, p.positionType === 0 ? 'B' : 'A', [p.offer]);
        t.floorOf = (asked) => (asked.join() === [BETTOR.address, GAME, p.scorer, p.line].join() ? own : own + 1_000n);
        const r = await t.take(p.asked);
        assert.deepEqual([r.result.state, onePosted(t).nonce], ['filled', own.toString()], r.stderr);
      });
    });
  }
});

describe('whole or nothing', () => {
  for (const [oddsTick, minFill, limit] of [[199, 9_999n, 201], [200, 10_000n, 200], [201, 9_999n, 199], [351, 9_789n, 139]] as const) {
    it(`against a quote at ${oddsTick} the minimum is ${minFill}, and it fills`, async () => {
      await withTake(async (t) => {
        t.offer(SET.moneyline, 0, 'B', [{ oddsTick }]);
        const r = await t.take();
        assert.deepEqual([onePosted(t).minFill, onePosted(t).oddsTick], [minFill.toString(), limit]);
        assert.deepEqual([r.result.state, r.result.filled], ['filled', minFill.toString()]);
      });
    });
  }

  it('a quote that can pay less than the stake needs fills nothing, and that is proved', async () => {
    await withTake(async (t) => {
      t.offer(SET.moneyline, 0, 'B', [{ oddsTick: 191, payable: 5_000n }]);
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.filled, r.result.wins, r.result.quote?.payable], [1, 'not filled', '0', '0', '5000'], r.stderr);
      assert.ok(BigInt(r.result.final!.time) >= BigInt(r.result.order!.expiry));
      assert.equal(onePosted(t).minFill, '9919');
      assert.equal(t.signings.length, 1);
    });
  });

  const CHANGED = [
    { name: 'at 187 after 191 was read fills 9,918 and leaves less than a lot, so it passes under the minimum', read: 191, crossed: 187, minFill: '9919', state: 'filled', filled: '9918', wins: '11400' },
    { name: 'at 399 after 400 was read would fill 9,867 and leave more than a lot, so it reverts', read: 400, crossed: 399, minFill: '9900', state: 'not filled', filled: '0', wins: '0' },
    { name: 'at 401 after 400 was read meets the limit and fills more', read: 400, crossed: 401, minFill: '9900', state: 'filled', filled: '9933', wins: '3300' },
  ];
  for (const c of CHANGED) {
    it(`a Cross ${c.name}`, async () => {
      await withTake(async (t) => {
        t.offer(SET.moneyline, 0, 'B', [{ oddsTick: c.read }]);
        const r = await t.take({}, { onTrace: (event) => { if (event === 'post') t.offer(SET.moneyline, 0, 'B', [{ oddsTick: c.crossed }]); } });
        assert.deepEqual([r.result.quote?.oddsTick, r.result.order?.minFill], [c.read, c.minFill]);
        assert.deepEqual([r.result.state, r.result.filled, r.result.wins], [c.state, c.filled, c.wins], r.stderr);
      });
    });
  }

  it("a stake under one lot's price is refused by the contract's name, and one at it is a bet", async () => {
    await withTake(async (t) => {
      t.offer(SET.moneyline, 0, 'B', [{ oddsTick: 10_100 }]);
      await assertNothingSigned(t, await t.take({ stake: '0.0099' }), 'refused', 'NothingFits');
      const r = await t.take({ stake: '0.01' });
      assert.deepEqual([r.result.state, r.result.filled, r.result.wins], ['filled', '10000', '100']);
    });
  });
});

describe('the line or nothing', () => {
  const asked = { market: 'spread', side: 'away', line: -35 };

  it('quotes at another line alone are no quote, and the same book fills a pick at that line', async () => {
    await withTake(async (t) => {
      t.offer(SET.spread, -25, 'A', [{ oddsTick: 210 }]);
      t.offer(SET.spread, 0, 'A', [{ oddsTick: 210 }]);
      const r = await t.take(asked);
      assert.deepEqual([r.code, r.result.state, t.signings.length], [1, 'no quote', 0]);
      await assertNothingSigned(t, r, 'no quote', null);
      assert.equal((await t.take({ ...asked, line: -25, decision: 'at-25' })).result.state, 'filled');
    });
  });

  it("quotes on the bettor's own side alone are no quote", async () => {
    await withTake(async (t) => {
      t.offer(SET.spread, -35, 'B', [{ oddsTick: 210 }]);
      await assertNothingSigned(t, await t.take(asked), 'no quote', null);
    });
  });

  it('quotes in another market at the same line are no quote', async () => {
    await withTake(async (t) => {
      t.offer(SET.total, 35, 'B', [{ oddsTick: 210 }]);
      await assertNothingSigned(t, await t.take({ market: 'spread', side: 'home', line: 35 }), 'no quote', null);
    });
  });
});

describe('pregame', () => {
  const startIn = (t: TakeWorld, seconds: bigint): bigint => (t.e.chain.games.get(GAME)!.start = t.now + seconds);

  for (const [seconds, expected, next] of [[31n, 30n, 2n], [30n, 30n, 2n], [29n, 29n, 2n], [10n, 10n, 2n], [2n, 2n, 1n]] as const) {
    it(`a start ${seconds} s after the block gives an expiry ${expected} s after it, and the order is signed`, async () => {
      await withTake(async (t) => {
        const built = t.now;
        const start = startIn(t, seconds);
        t.blockTime = next;
        const r = await t.take();
        assert.equal(onePosted(t).expiry, (built + expected).toString());
        assert.deepEqual([r.result.state, r.result.start], ['filled', start.toString()]);
      });
    });
  }

  it('a start 2 s after the block, and the next block at that start: the order is signed, and it fills nothing at its expiry', async () => {
    await withTake(async (t) => {
      const start = startIn(t, 2n);
      const r = await t.take();
      assert.equal(onePosted(t).expiry, start.toString());
      assert.deepEqual([r.code, r.result.state, r.result.filled, t.signings.length], [1, 'not filled', '0', 1], r.stderr);
    });
  });

  for (const seconds of [1n, 0n, -1n, -7_200n]) {
    it(`a start ${seconds} s from the block's time is started, and nothing is signed`, async () => {
      await withTake(async (t) => {
        startIn(t, seconds);
        const r = await t.take();
        assert.equal(r.code, 1);
        await assertNothingSigned(t, r, 'started', null);
      });
    });
  }

  it('a game that reaches its start between the checks and the build is started', async () => {
    await withTake(async (t) => {
      startIn(t, 5n);
      const r = await t.take({}, { onTrace: (event) => event === 'build' && t.advance() });
      await assertNothingSigned(t, r, 'started', null);
      assert.notEqual(r.result.quote, null);
    });
  });

  it('a game that is over is started', async () => {
    await withTake(async (t) => {
      startIn(t, -9_000n);
      t.e.chain.games.get(GAME)!.status = 4;
      await assertNothingSigned(t, await t.take(), 'started', null);
    });
  });
});
