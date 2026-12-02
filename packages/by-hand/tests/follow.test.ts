// Following a bet's record after its POST: a read is at most two requests; a read that fails both, an answer the
// tool cannot read, or a record that is not this order's ends the command with exit 2 and no further request or
// signature. Successful reads go on every two seconds, with no overall timer.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Hex } from 'viem';
import * as W from '../src/words.js';
import { PASSWORD, type Example } from './example.js';
import { record } from './fake-courier.js';
import { betArgs, bookQuote, lastPostedHash, movingHead, recordReads, runWith, scriptBets, signatures, withExample, type Step } from './runs.js';

const TX = `0x${'77'.repeat(32)}` as Hex;
const CONFIRMED: Step = { state: 'confirmed', cross: { state: 'confirmed', handOffs: 1, txHash: TX } };
const ROUTE = 'GET /v1/orders/{hash}';

async function follow(e: Example, steps: Step[], hooks: Parameters<typeof runWith>[3] = {}) {
  bookQuote(e);
  scriptBets(e, () => steps);
  const head = movingHead(e);
  const run = await runWith(e, [PASSWORD, 'yes'], betArgs(e), { onTrace: (w, ev) => head(w, ev), ...hooks });
  const hash = lastPostedHash(e) as Hex;
  return { ...run, hash };
}

describe('following a bet', () => {
  it('a read whose first request fails and second answers goes on', async () => {
    for (const lost of [{ drop: true as const }, { status: 502, raw: 'bad gateway' }, { status: 503, body: { code: 'NOT_READY' } }]) {
      await withExample(async (e) => {
        const { code, out, hash } = await follow(e, [lost, CONFIRMED]);
        assert.equal(code, 0, out);
        assert.ok(out.endsWith(`${W.B12('confirmed')}\n`), out);
        assert.equal(recordReads(e, hash), 2);
      });
    }
  });

  it('a read that fails both requests is X3b with the read line, exit 2: no further request or signature', async () => {
    for (const lost of [{ drop: true as const }, { status: 500, raw: 'oops' }]) {
      await withExample(async (e) => {
        const { w, code, out, hash } = await follow(e, [lost, lost, CONFIRMED]);
        assert.equal(code, 2, out);
        assert.ok(out.endsWith(`${W.X3b(ROUTE)}\n${W.X3bRead(hash)}\n`), out);
        assert.equal(recordReads(e, hash), 2);
        assert.equal(signatures(w), 1);
        assert.equal(e.courier.orderPosts.length, 1);
      });
    }
  });

  it('an answer the tool cannot read is X6 with the read line, exit 2', async () => {
    for (const bad of [
      { status: 200, body: { orderHash: 'not a hash' } },
      { status: 200, raw: '<html>' },
      { status: 418, body: { code: 'NOT_FOUND' } },
    ]) {
      await withExample(async (e) => {
        const { w, code, out, hash } = await follow(e, [bad]);
        assert.equal(code, 2, out);
        assert.ok(out.endsWith(`${W.X6(ROUTE)}\n${W.X6Read(hash)}\n`), out);
        assert.equal(recordReads(e, hash), 1);
        assert.equal(signatures(w), 1);
      });
    }
  });

  it("a record that is not this order's is X4, exit 2; this order's goes on", async () => {
    await withExample(async (e) => {
      bookQuote(e);
      e.courier.postOrder = (body, hash) => {
        e.courier.serveRecords(hash, [{ status: 200, body: record(hash, 'take', { ...body.order, riskAmount: '9900' }, 'sent', { cross: { state: 'sent', handOffs: 1, txHash: TX } }) }]);
        return { status: 202, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) };
      };
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes'], betArgs(e), { onTrace: movingHead(e) });
      const hash = lastPostedHash(e) as Hex;
      assert.equal(code, 2, out);
      assert.ok(out.endsWith(`${W.X4(hash)}\n`), out);
      assert.equal(recordReads(e, hash), 1);
      assert.equal(signatures(w), 1);
    });
    await withExample(async (e) => {
      bookQuote(e);
      e.courier.postOrder = (body, hash) => {
        e.courier.serveRecords(hash, [{ status: 200, body: record(`0x${'ee'.repeat(32)}`, 'take', body.order, 'sent', { cross: { state: 'sent', handOffs: 1, txHash: TX } }) }]);
        return { status: 202, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) };
      };
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], betArgs(e), { onTrace: movingHead(e) });
      assert.equal(code, 2, out);
      assert.ok(out.endsWith(`${W.X4(lastPostedHash(e) as Hex)}\n`), out);
    });
  });

  it('queued, then unknown: the state, then B19, exit 2, one signature, no later read', async () => {
    await withExample(async (e) => {
      const { w, code, out, hash } = await follow(e, [{ state: 'unknown', cross: { state: 'unknown', handOffs: 1 } }, CONFIRMED]);
      assert.equal(code, 2, out);
      assert.ok(out.endsWith(`unknown.\n${W.B19(hash)}\n`), out);
      assert.equal(recordReads(e, hash), 1);
      assert.equal(signatures(w), 1);
    });
  });

  it('prints each change once: a repeated state prints nothing, a new turn prints', async () => {
    await withExample(async (e) => {
      const { code, out } = await follow(e, [
        { state: 'queued', turn: 'waiting' },
        { state: 'queued', turn: 'waiting' },
        { state: 'queued', turn: 'checking' },
        { state: 'queued', turn: 'checking' },
        { state: 'pending', cross: { state: 'pending', handOffs: 1, txHash: TX } },
        CONFIRMED,
      ]);
      assert.equal(code, 0, out);
      const changes = out.split('\n').filter((l) => /^\d{1,2}:\d{2}:\d{2} [AP]M {2}/.test(l));
      assert.deepEqual(
        changes.map((l) => l.replace(/^\S+ [AP]M {2}/, '')),
        ['queued: waiting its turn.', 'queued: being checked.', 'pending.', 'confirmed.'],
      );
    });
  });

  it('the courier losing the record during the follow is E1 with the read line, exit 2', async () => {
    await withExample(async (e) => {
      const { code, out, hash } = await follow(e, [{ status: 404, body: { code: 'UNKNOWN_ORDER' } }]);
      assert.equal(code, 2, out);
      assert.ok(out.endsWith(`${W.E1}\n${W.E1Order(hash)}\n`), out);
    });
  });

  it('Ctrl+C while following is B18, exit 130', async () => {
    await withExample(async (e) => {
      const { code, out, hash } = await follow(e, [{ state: 'queued', turn: 'checking' }], {
        onSleep: (w) => {
          if (recordReads(e, lastPostedHash(e) as Hex) >= 3) w.controller.abort();
        },
      });
      assert.equal(code, 130, out);
      assert.ok(out.endsWith(`${W.B18(hash)}\n`), out);
    });
  });

  it('courier prose in a record is held back: X10 once, the checked state shown', async () => {
    await withExample(async (e) => {
      const { code, out } = await follow(e, [
        { state: 'pending', message: 'courier prose one', cross: { state: 'pending', handOffs: 1, txHash: TX, message: 'cross prose' } },
        { state: 'confirmed', message: 'courier prose two', cross: { state: 'confirmed', handOffs: 1, txHash: TX } },
      ]);
      assert.equal(code, 0, out);
      assert.equal(out.split('\n').filter((l) => l === W.X10).length, 1);
      assert.equal(/prose/.test(out), false);
    });
  });
});
