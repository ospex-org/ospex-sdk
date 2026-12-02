// `stop`: takes one of the account's own quotes off this courier's book, signed under the courier's own domain. The
// answer must name the account and exactly the one hash asked for.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getAddress, recoverTypedDataAddress, type Hex } from 'viem';
import * as W from '../src/words.js';
import { BETTOR, MAKER, MAKER_LABEL, PASSWORD, SET, keystoresFlag, type Example } from './example.js';
import { fakeOrderHash } from './fake-chain.js';
import { record, wireOrder } from './fake-courier.js';
import { exampleQuoteHash, exampleQuoteOrder, runWith, signatures, withExample } from './runs.js';
import type { Reply } from './server.js';

const HASH = exampleQuoteHash();
const QUOTE = exampleQuoteOrder() as unknown as Record<string, unknown>;

/** The test's own copy of the stop's type and domain, from the courier's source. */
const STOP = {
  types: { OspexStop: [{ name: 'account', type: 'address' }, { name: 'orderHashes', type: 'bytes32[]' }] },
  domain: { name: 'Ospex Courier', version: '1', chainId: 137, verifyingContract: SET.relay },
} as const;

async function stop(e: Example, options: { record?: Reply[]; answer?: (body: { account: string; orderHashes: Hex[] }) => Reply; typed?: string[]; argv?: string[] } = {}) {
  e.courier.serveRecords(HASH, options.record ?? [{ status: 200, body: record(HASH, 'rest', QUOTE, 'resting') }]);
  if (options.answer !== undefined) e.courier.postStop = options.answer;
  return runWith(e, options.typed ?? [PASSWORD, 'yes'], options.argv ?? ['stop', MAKER_LABEL, HASH, ...keystoresFlag(e)]);
}

const SCREEN_END = [W.T1, W.T2(HASH, 'Portland Trail Blazers', '+149', '0.03', 'Tue 12/1 10:00 PM CST'), W.T3, W.T4, 'yes'].join('\n');

describe('stop', () => {
  it("posts one stop signed by the account under the courier's domain: T5, exit 0", async () => {
    await withExample(async (e) => {
      const { w, code, out } = await stop(e);
      assert.equal(code, 0, out);
      assert.ok(out.endsWith(`${SCREEN_END}\n${W.T5Posted('stopped')}\n`), out);
      assert.deepEqual(w.trace, ['prompt', 'unlock', 'sign', 'post']);
      assert.equal(e.courier.stopPosts.length, 1);
      const body = e.courier.stopPosts[0]!;
      assert.deepEqual(Object.keys(body).sort(), ['account', 'orderHashes', 'signature']);
      assert.equal(body.account, MAKER.address);
      assert.deepEqual(body.orderHashes, [HASH]);
      const signer = await recoverTypedDataAddress({ ...STOP, primaryType: 'OspexStop', message: { account: body.account, orderHashes: body.orderHashes }, signature: body.signature });
      assert.equal(getAddress(signer), MAKER.address);
      assert.equal(e.courier.orderPosts.length, 0);
    });
  });

  it('shows prices in decimal with --odds decimal', async () => {
    await withExample(async (e) => {
      const { out } = await stop(e, { typed: [PASSWORD, 'no'], argv: ['stop', MAKER_LABEL, HASH, '--odds', 'decimal', ...keystoresFlag(e)] });
      assert.ok(out.includes(W.T2(HASH, 'Portland Trail Blazers', '2.492', '0.03', 'Tue 12/1 10:00 PM CST')), out);
    });
  });

  it('already stopped, and a fill already handed off, are said as such', async () => {
    await withExample(async (e) => {
      const { code, out } = await stop(e, { answer: (b) => ({ status: 200, body: { account: b.account, results: [{ orderHash: HASH, status: 'already stopped' }] } }) });
      assert.equal(code, 0);
      assert.ok(out.endsWith(`${W.T5Posted('already stopped')}\n`), out);
    });
    await withExample(async (e) => {
      const { code, out } = await stop(e, {
        answer: (b) => ({ status: 200, body: { account: b.account, results: [{ orderHash: HASH, status: 'stopped', handOff: { txHash: `0x${'77'.repeat(32)}` } }] } }),
      });
      assert.equal(code, 0);
      assert.ok(out.endsWith(`${W.T5Posted('stopped')}\n${W.T5HandOff}\n`), out);
    });
  });

  it('a refusal with a known code is T5Refused, exit 1; an unknown code, or stopped ahead, is X6, exit 2', async () => {
    await withExample(async (e) => {
      const { code, out } = await stop(e, { answer: (b) => ({ status: 200, body: { account: b.account, results: [{ orderHash: HASH, status: 'refused', code: 'NOT_YOUR_ORDER' }] } }) });
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.T5Refused('NOT_YOUR_ORDER')}\n`), out);
    });
    await withExample(async (e) => {
      const { code, out } = await stop(e, { answer: () => ({ status: 400, body: { code: 'BAD_SIGNATURE', error: 'prose' } }) });
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.T5Refused('BAD_SIGNATURE')}\n${W.X10}\n`), out);
    });
    for (const result of [
      { orderHash: HASH, status: 'refused', code: 'SOMETHING_NEW' },
      { orderHash: HASH, status: 'stopped ahead' },
    ]) {
      await withExample(async (e) => {
        const { code, out } = await stop(e, { answer: (b) => ({ status: 200, body: { account: b.account, results: [result] } }) });
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('POST /v1/stops')}\n${W.X6Read(HASH)}\n`), out);
      });
    }
  });

  it('no answer is T7, exit 2, and the stop is not posted again', async () => {
    await withExample(async (e) => {
      const { code, out } = await stop(e, { answer: () => ({ drop: true }) });
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.T7(HASH)}\n`), out);
      assert.equal(e.courier.stopPosts.length, 1);
    });
  });

  it('an answer for another account, another hash or more than one result is X4, exit 2', async () => {
    const answers: Array<(b: { account: string }) => Reply> = [
      () => ({ status: 200, body: { account: BETTOR.address, results: [{ orderHash: HASH, status: 'stopped' }] } }),
      (b) => ({ status: 200, body: { account: b.account, results: [{ orderHash: `0x${'cd'.repeat(32)}`, status: 'stopped' }] } }),
      (b) => ({ status: 200, body: { account: b.account, results: [{ orderHash: HASH, status: 'stopped' }, { orderHash: `0x${'cd'.repeat(32)}`, status: 'stopped' }] } }),
      (b) => ({ status: 200, body: { account: b.account, results: [] } }),
    ];
    for (const answer of answers) {
      await withExample(async (e) => {
        const { code, out } = await stop(e, { answer });
        assert.equal(code, 2, out);
        assert.ok(out.endsWith(`${W.X4(HASH)}\n`), out);
      });
    }
  });

  it("refuses an order that is not this account's quote, before anything is signed: T6, exit 1", async () => {
    for (const bad of [record(HASH, 'take', { ...QUOTE, positionType: 0 }, 'queued', { turn: 'waiting' }), record(HASH, 'rest', { ...QUOTE, account: BETTOR.address }, 'resting')]) {
      await withExample(async (e) => {
        const { w, code, out } = await stop(e, { record: [{ status: 200, body: bad }] });
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.T6(MAKER_LABEL)}\n`), out);
        assert.equal(w.trace.includes('sign'), false);
        assert.equal(e.courier.stopPosts.length, 0);
      });
    }
  });

  /** Serves a record of these fields under a hash, and stops that hash. */
  async function stopAs(e: Example, hash: Hex, fields: Record<string, unknown>, typed: string[] = [PASSWORD, 'yes']) {
    e.courier.serveRecords(hash, [{ status: 200, body: record(hash, 'rest', fields, 'resting') }]);
    return runWith(e, typed, ['stop', MAKER_LABEL, hash, ...keystoresFlag(e)]);
  }

  // Quote B: the same account's other quote, offering the bettor -300 for 1 USDC.
  const QUOTE_B = { ...QUOTE, oddsTick: 400, riskAmount: 1_000_000n, nonce: (QUOTE.nonce as bigint) + 1n };
  const HASH_B = fakeOrderHash(wireOrder(QUOTE_B));

  it("quote A's fields under quote B's hash are X4, exit 2, before anything is shown or signed; each quote under its own hash is shown and stopped", async () => {
    for (const [hash, fields] of [
      [HASH_B, QUOTE],
      [HASH, QUOTE_B],
      [HASH, { ...QUOTE, nonce: (QUOTE.nonce as bigint) + 1n }],
    ] as const) {
      await withExample(async (e) => {
        const { w, code, out } = await stopAs(e, hash, fields);
        assert.equal(w.trace.includes('sign'), false);
        assert.equal(e.courier.stopPosts.length, 0);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X4(hash)}\n`), out);
        assert.equal(out.includes(W.T1), false, out);
      });
    }
    for (const [hash, fields, price, stake] of [
      [HASH, QUOTE, '+149', '0.03'],
      [HASH_B, QUOTE_B, '-300', '1'],
    ] as const) {
      await withExample(async (e) => {
        const { code, out } = await stopAs(e, hash, fields);
        assert.equal(code, 0, out);
        assert.ok(out.includes(W.T2(hash, 'Portland Trail Blazers', price, stake, 'Tue 12/1 10:00 PM CST')), out);
        assert.deepEqual(e.courier.stopPosts.map((p) => p.orderHashes), [[hash]]);
      });
    }
  });

  it('fields the rules refuse, or an end no date can show, are X6 with its read line, exit 2, before anything is shown or signed', async () => {
    const cases: Array<{ hash: Hex; fields: Record<string, unknown> }> = [
      { hash: HASH, fields: { ...QUOTE, oddsTick: 100 } },
      { hash: HASH, fields: { ...QUOTE, oddsTick: 10_101 } },
      { hash: HASH, fields: { ...QUOTE, riskAmount: 0n } },
      { hash: HASH, fields: { ...QUOTE, minFill: (QUOTE.riskAmount as bigint) + 100n } },
    ];
    const far = { ...QUOTE, expiry: 8_640_000_000_001n };
    cases.push({ hash: fakeOrderHash(wireOrder(far)), fields: far });
    for (const c of cases) {
      await withExample(async (e) => {
        const { w, code, out } = await stopAs(e, c.hash, c.fields);
        assert.equal(w.trace.includes('sign'), false);
        assert.equal(e.courier.stopPosts.length, 0);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('GET /v1/orders/{hash}')}\n${W.X6Read(c.hash)}\n`), out);
        assert.equal(out.includes(W.T1), false, out);
      });
    }
  });

  it("this account's quote on another scorer or line, under its own hash, is T8, exit 1, before anything is shown or signed", async () => {
    for (const fields of [
      { ...QUOTE, scorer: SET.spread, lineTicks: -35 },
      { ...QUOTE, scorer: SET.spread },
      { ...QUOTE, scorer: SET.total },
      { ...QUOTE, lineTicks: 5 },
    ]) {
      await withExample(async (e) => {
        const { w, code, out } = await stopAs(e, fakeOrderHash(wireOrder(fields)), fields);
        assert.equal(w.trace.includes('sign'), false);
        assert.equal(e.courier.stopPosts.length, 0);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.T8}\n`), out);
        assert.equal(out.includes(W.T1), false, out);
      });
    }
  });

  it('a hash the courier does not hold is R3; a record naming another hash is X4', async () => {
    await withExample(async (e) => {
      const { code, out } = await stop(e, { record: [{ status: 404, body: { code: 'UNKNOWN_ORDER' } }] });
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.R3(HASH)}\n`), out);
    });
    await withExample(async (e) => {
      const { code, out } = await stop(e, { record: [{ status: 200, body: record(`0x${'cd'.repeat(32)}`, 'rest', QUOTE, 'resting') }] });
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.X4(HASH)}\n`), out);
    });
  });

  it('anything but yes signs nothing and posts nothing', async () => {
    await withExample(async (e) => {
      const { w, code, out } = await stop(e, { typed: [PASSWORD, 'y'] });
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.T4}\ny\n${W.Q11}\n`), out);
      assert.equal(signatures(w), 0);
      assert.equal(e.courier.stopPosts.length, 0);
    });
  });
});
