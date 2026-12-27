import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertNothingSigned, BETTOR, GAME, onePosted, SECOND_MS, SET, withTake } from './take-world.js';

/** The seconds an order lives after the block it is built at. */
const LIFE = 30n;
const TWO_MINUTES = 120n;
/** The bits of a nonce's three numbers in the matching contract, high to low: the account's version, the grant's number and the order's number. */
const NONCE_BITS = { version: 128n, grant: 32n, order: 96n };

describe('the book of its own game', () => {
  const OTHER = { id: 432n, league: 'nhl', home: 'New York Rangers', away: 'New Jersey Devils' };

  it("quotes on another game alone are no quote, and the same quotes on the pick's own game fill it", async () => {
    await withTake(async (t) => {
      const { id, ...names } = OTHER;
      const offers = [{ oddsTick: 191 }];
      t.e.chain.games.set(id, { ...t.e.chain.games.get(GAME)!, ...names });
      t.offer(SET.moneyline, 0, 'B', []);
      t.offer(SET.moneyline, 0, 'B', offers, id);
      await assertNothingSigned(t, await t.take(), 'no quote', null);

      t.offer(SET.moneyline, 0, 'B', offers);
      const r = await t.take();
      assert.deepEqual([r.result.state, r.result.filled, onePosted(t).gameId, t.signings.length], ['filled', '9919', GAME.toString(), 1], r.stderr);
    });
  });
});

describe("the block's time, never the machine's", () => {
  for (const [name, ahead] of [['ahead of', TWO_MINUTES], ['behind', -TWO_MINUTES]] as const) {
    it(`a machine two minutes ${name} the chain: the nonce's time and the expiry are the block's, to the second`, async () => {
      await withTake(async (t) => {
        t.setClock(ahead);
        const built = t.now;
        const r = await t.take();
        const { nonce, expiry } = onePosted(t);
        assert.deepEqual([nonce, expiry], [built.toString(), (built + LIFE).toString()]);
        assert.equal(Date.parse(r.result.times.built!), Number(built + ahead) * SECOND_MS);
        assert.deepEqual([r.result.state, t.signings.length], ['filled', 1], r.stderr);
      });
    });
  }
});

describe('the signed limit', () => {
  const READ = { oddsTick: 400, limit: 133, minFill: '9600' };
  const LISTED = [
    { oddsTick: 404, does: 'is past the limit, 304 x 33 being 10,032, and fills nothing', state: 'not filled', filled: '0', wins: '0' },
    { oddsTick: 403, does: 'is within the limit, 303 x 33 being 9,999, and fills', state: 'filled', filled: '9696', wins: '3200' },
  ];
  for (const listed of LISTED) {
    it(`400 is read, and then ${listed.oddsTick} is listed: it ${listed.does}`, async () => {
      await withTake(async (t) => {
        t.offer(SET.moneyline, 0, 'B', [{ oddsTick: READ.oddsTick }]);
        const r = await t.take({ stake: '0.0098' }, { onTrace: (event) => { if (event === 'post') t.offer(SET.moneyline, 0, 'B', [{ oddsTick: listed.oddsTick }]); } });
        const { oddsTick, minFill, expiry } = onePosted(t);
        assert.deepEqual([oddsTick, minFill], [READ.limit, READ.minFill]);
        assert.deepEqual([r.result.state, r.result.filled, r.result.wins, t.signings.length], [listed.state, listed.filled, listed.wins, 1], r.stderr);
        if (listed.state === 'not filled') assert.ok(BigInt(r.result.final!.time) >= BigInt(String(expiry)));
      });
    });
  }
});

describe("the account's version", () => {
  for (const version of [0n, 3n]) {
    it(`version ${version} in the matching contract is the version of the signed nonce`, async () => {
      await withTake(async (t) => {
        Object.assign(t.e.chain.accounts.get(BETTOR.address.toLowerCase())!, { version });
        const nonce = (version << (NONCE_BITS.grant + NONCE_BITS.order)) + t.now;
        const r = await t.take();
        assert.equal(onePosted(t).nonce, nonce.toString());
        assert.deepEqual([r.result.state, t.signings.length], ['filled', 1], r.stderr);
      });
    });
  }
});
