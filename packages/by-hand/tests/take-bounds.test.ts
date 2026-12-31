import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BOOK, MOST_BYTES, ORDERS, OVER_BYTES, padded, refusedLine, tooLong } from './bounds.js';
import type { Reply } from './server.js';
import { withTake, type TakeRun } from './take-world.js';

const RECORD = 'GET /v1/orders/{hash}';
const MAY_BE = 'The bet may be on record. It is not posted again: what became of it is read from the chain.';

/** Runs the example's decision twice, with this answer to its posts, and gives what each run ended as and what was posted and signed. */
async function twice(crosses: boolean, answer: (honest: Reply) => Reply): Promise<{ first: TakeRun; ends: unknown[]; posted: number; signed: number }> {
  let seen: { first: TakeRun; ends: unknown[]; posted: number; signed: number } | null = null;
  await withTake(async (t) => {
    t.crosses = crosses;
    const honest = t.e.courier.postOrder;
    t.e.courier.postOrder = (body, hash) => answer(honest(body, hash));
    const first = await t.take();
    const [posted, signed] = [t.posted.length, t.signings.length];
    assert.equal(first.result.order?.hash, t.lastHash);
    assert.ok(!first.stderr.includes(t.e.courier.server.origin), first.stderr);
    const second = await t.take();
    seen = { first, ends: [first, second].map((r) => [r.code, r.result.state, r.result.refusal]), posted, signed };
  });
  assert.ok(seen !== null);
  return seen;
}

describe('take and an answer over the bound', () => {
  for (const crosses of [true, false]) {
    it(`a bet that ${crosses ? 'fills' : 'fills nothing'}: posted once, then ended by the chain as where no answer came`, async () => {
      const over = await twice(crosses, tooLong);
      assert.deepEqual([over.posted, over.signed], [1, 1]);
      assert.ok(over.first.stderr.includes(`${refusedLine(ORDERS, OVER_BYTES)}\n${MAY_BE}\n`), over.first.stderr);
      const silent = await twice(crosses, () => ({ drop: true }));
      assert.deepEqual(over.ends, silent.ends);
    });
  }

  it('the record, once the chain has proved that the bet filled nothing: the refusal is said, and the end is as where no answer came', async () => {
    const ends = async (reply: Reply, said: boolean): Promise<unknown[]> => {
      let end: unknown[] = [];
      await withTake(async (t) => {
        t.crosses = false;
        const honest = t.e.courier.postOrder;
        t.e.courier.postOrder = (body, hash) => {
          t.e.courier.serveRecords(hash, [reply]);
          return honest(body, hash);
        };
        const r = await t.take();
        assert.equal(r.stderr.includes(`${refusedLine(RECORD, OVER_BYTES)}\n`), said, r.stderr);
        assert.ok(!r.stderr.includes(t.e.courier.server.origin), r.stderr);
        end = [r.code, r.result.state, r.result.refusal, t.posted.length, t.signings.length];
      });
      return end;
    };
    const silent = await ends({ drop: true }, false);
    assert.deepEqual(silent, [1, 'not filled', null, 1, 1]);
    assert.deepEqual(await ends({ status: 200, raw: padded({}, MOST_BYTES + 1) }, true), silent);
  });

  it('the book, before anything is signed: refused by the name that an unreadable answer has', async () => {
    await withTake(async (t) => {
      const honest = t.e.courier.book;
      t.e.courier.book = (q) => tooLong(honest(q));
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.refusal, t.signings.length], [1, 'refused', 'COURIER_UNREADABLE', 0], r.stderr);
      assert.ok(r.stderr.includes(`${refusedLine(BOOK, OVER_BYTES)}\n`), r.stderr);
    });
  });
});
