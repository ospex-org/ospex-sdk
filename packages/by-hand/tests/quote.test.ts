// The quote command against the fakes: the game and account checks, the three checks after signing, and each answer
// to the POST. Every refusal sits beside the input that passes.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { packNonce } from '@ospex/rules';
import { toFunctionSelector, type Hex } from 'viem';
import { FAKE_ORDER_TYPE } from './fake-chain.js';
import { record, wireQuote } from './fake-courier.js';
import { MAKER, PASSWORD, SET, START, STRANGER, type Example } from './example.js';
import { exampleQuoteOrder, go, quoteArgs, signatures, withExample } from './runs.js';
import * as W from '../src/words.js';
import { fakeOrderHash } from './fake-chain.js';
import { wireOrder } from './fake-courier.js';

const GET_ORDER_HASH = toFunctionSelector('getOrderHash((address,uint256,address,int32,uint8,uint16,uint256,uint256,uint256,uint256))');

/** The example quote's hash, as the fake contract computes it. */
const exampleHash = (): Hex => fakeOrderHash(wireOrder(exampleQuoteOrder() as unknown as Record<string, unknown>));

/** Runs the example quote with a password and a yes. */
async function runQuote(e: Example, options: Parameters<Example['world']>[1] = {}, typed: Parameters<Example['world']>[0] = [PASSWORD, 'yes']) {
  const w = e.world(typed, options);
  const code = await go(w, quoteArgs(e));
  return { w, code, out: w.screen() };
}

describe('quote', () => {
  it('signs once and posts once: positionType is the other team, the expiry is the start, the nonce is from the latest block', async () => {
    await withExample(async (e) => {
      const { w, code } = await runQuote(e);
      assert.equal(code, 0, w.screen());
      assert.equal(signatures(w), 1);
      assert.equal(e.courier.orderPosts.length, 1);
      const posted = e.courier.orderPosts[0]!;
      assert.equal(posted.role, 'rest');
      assert.deepEqual(posted.order, wireOrder(exampleQuoteOrder() as unknown as Record<string, unknown>));
      assert.equal(posted.order.expiry, START.toString());
    });
  });

  it('takes the larger of the floor and the block time for the order number, and the current version', async () => {
    await withExample(async (e) => {
      e.chain.account(MAKER.address, { pol: 10n ** 17n, coin: 50_000n, allowance: 50_000n, registered: true, floor: 1_796_181_000n, version: 3n });
      const { w, code } = await runQuote(e);
      assert.equal(code, 0, w.screen());
      assert.equal(e.courier.orderPosts[0]!.order.nonce, packNonce(3n, 0, 1_796_181_000n).toString());
      assert.ok(w.screen().includes(`(version 3, grant 0, order number 1796181000)`));
    });
  });

  const checks: Array<{ name: string; line: string; refuse: (e: Example) => void; pass: (e: Example) => void }> = [
    { name: 'a game the games set does not hold', line: W.K1('431'), refuse: (e) => e.chain.games.delete(431n), pass: () => {} },
    { name: 'a game of status 0', line: W.K1('431'), refuse: (e) => (e.chain.games.get(431n)!.status = 0), pass: (e) => (e.chain.games.get(431n)!.status = 3) },
    { name: 'a game with no start yet', line: W.K2('431'), refuse: (e) => (e.chain.games.get(431n)!.status = 1), pass: (e) => (e.chain.games.get(431n)!.status = 2) },
    { name: 'a scored game', line: W.K4('431'), refuse: (e) => (e.chain.games.get(431n)!.status = 4), pass: () => {} },
    { name: 'a voided game', line: W.K4('431'), refuse: (e) => (e.chain.games.get(431n)!.status = 5), pass: () => {} },
    { name: 'a cancelled game', line: W.K4('431'), refuse: (e) => (e.chain.games.get(431n)!.status = 6), pass: () => {} },
    {
      name: 'a start one second after the latest block',
      line: W.K3('431', 'Tue 12/1 10:00 PM CST'),
      refuse: (e) => e.chain.head(98_321_551n, START - 1n),
      pass: (e) => e.chain.head(98_321_551n, START - 2n),
    },
    {
      name: 'an account that has not registered the relay',
      line: W.K5('ospex-test-maker'),
      refuse: (e) => (e.chain.accounts.get(MAKER.address.toLowerCase())!.registered = false),
      pass: () => {},
    },
    {
      name: 'a balance one unit short',
      line: W.K6('ospex-test-maker', '0.029999', '0.05', '0.03'),
      refuse: (e) => (e.chain.accounts.get(MAKER.address.toLowerCase())!.coin = 29_999n),
      pass: (e) => (e.chain.accounts.get(MAKER.address.toLowerCase())!.coin = 30_000n),
    },
    {
      name: 'an allowance one unit short',
      line: W.K6('ospex-test-maker', '0.05', '0.029999', '0.03'),
      refuse: (e) => (e.chain.accounts.get(MAKER.address.toLowerCase())!.allowance = 29_999n),
      pass: (e) => (e.chain.accounts.get(MAKER.address.toLowerCase())!.allowance = 30_000n),
    },
  ];
  for (const c of checks) {
    it(`refuses ${c.name} before the screen, with nothing signed; the passing value posts once`, async () => {
      await withExample(async (e) => {
        c.refuse(e);
        const { w, code, out } = await runQuote(e, {}, [PASSWORD]);
        assert.equal(code, 1, out);
        assert.ok(out.endsWith(`${c.line}\n`), out);
        assert.equal(out.includes(W.Q1), false);
        assert.equal(signatures(w), 0);
        assert.equal(e.courier.orderPosts.length, 0);
      });
      await withExample(async (e) => {
        c.pass(e);
        const { w, code } = await runQuote(e);
        assert.equal(code, 0, w.screen());
        assert.equal(e.courier.orderPosts.length, 1);
      });
    });
  }

  it('anything but yes is Q11, with nothing signed', async () => {
    for (const answer of ['y', 'no', 'YES', '']) {
      await withExample(async (e) => {
        const { w, code, out } = await runQuote(e, {}, [PASSWORD, answer]);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.Q10}\n${answer}\n${W.Q11}\n`), out);
        assert.equal(signatures(w), 0);
        assert.equal(e.courier.orderPosts.length, 0);
      });
    }
  });

  it("a signature that is not the account's is X7, with nothing posted; the account's own posts once", async () => {
    const stranger = await STRANGER.signTypedData({
      domain: { name: 'Ospex', version: '3', chainId: 137, verifyingContract: SET.matching },
      types: FAKE_ORDER_TYPE,
      primaryType: 'OspexOrder',
      message: exampleQuoteOrder(),
    });
    await withExample(async (e) => {
      const { w, code, out } = await runQuote(e, { seams: { afterOrderSignature: () => stranger } });
      assert.equal(e.courier.orderPosts.length, 0);
      assert.equal(signatures(w), 1);
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.X7}\n`), out);
    });
    await withExample(async (e) => {
      const { code } = await runQuote(e, { seams: { afterOrderSignature: (s) => s } });
      assert.equal(code, 0);
      assert.equal(e.courier.orderPosts.length, 1);
    });
  });

  it("a matching contract's hash that is not the tool's is X8, with nothing posted; the same hash posts once", async () => {
    const other = `0x${'9a'.repeat(32)}` as Hex;
    await withExample(async (e) => {
      e.chain.orderHashOverride = other;
      const { code, out } = await runQuote(e);
      assert.equal(e.courier.orderPosts.length, 0);
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.Q12('ospex-test-maker')}\n${W.X8(other, exampleHash())}\n`), out);
    });
    await withExample(async (e) => {
      e.chain.orderHashOverride = exampleHash();
      const { code } = await runQuote(e);
      assert.equal(code, 0);
      assert.equal(e.courier.orderPosts.length, 1);
    });
  });

  it('fields to post that differ from those shown are X9, with nothing posted; unchanged fields post once', async () => {
    await withExample(async (e) => {
      const { code, out } = await runQuote(e, { seams: { afterSerialize: (body) => ({ ...body, positionType: 0 }) } });
      assert.equal(e.courier.orderPosts.length, 0);
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.Q13(exampleHash())}\n${W.X9}\n`), out);
    });
    await withExample(async (e) => {
      const { code } = await runQuote(e, { seams: { afterSerialize: (body) => ({ ...body }) } });
      assert.equal(code, 0);
      assert.equal(e.courier.orderPosts.length, 1);
    });
  });

  it("a node silent after the signature is X3 with the order's read line, and nothing posted", async () => {
    await withExample(async (e) => {
      e.chain.intercept = (method, params) => {
        const call = params[0] as { data?: string } | undefined;
        return method === 'eth_call' && call?.data?.startsWith(GET_ORDER_HASH) === true ? { reply: { drop: true } } : undefined;
      };
      const { code, out } = await runQuote(e);
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.Q12('ospex-test-maker')}\n${W.X3('eth_call')}\n${W.E1Order(exampleHash())}\n`), out);
      assert.equal(e.chain.requests.filter((r) => r.method === 'eth_call' && (r.params[0] as { data: string }).data.startsWith(GET_ORDER_HASH)).length, 2);
      assert.equal(e.courier.orderPosts.length, 0);
    });
  });

  it('a node silent before any signature is X3 alone, after two requests; one answer of two goes on', async () => {
    await withExample(async (e) => {
      e.chain.intercept = (method) => (method === 'eth_chainId' ? { reply: { drop: true } } : undefined);
      const { code, out } = await runQuote(e, {}, []);
      assert.equal(code, 1);
      assert.equal(out, `${W.X3('eth_chainId')}\n`);
      assert.equal(e.chain.requests.filter((r) => r.method === 'eth_chainId').length, 2);
    });
    await withExample(async (e) => {
      let first = true;
      e.chain.intercept = (method) => {
        if (method !== 'eth_chainId' || !first) return undefined;
        first = false;
        return { reply: { status: 502, raw: 'bad gateway' } };
      };
      const { code } = await runQuote(e);
      assert.equal(code, 0);
      assert.equal(e.chain.requests.filter((r) => r.method === 'eth_chainId').length, 2);
    });
  });

  it('a node on another chain is G3, before the set is read', async () => {
    await withExample(async (e) => {
      e.chain.chainId = 80_002n;
      const { code, out } = await runQuote(e, {}, []);
      assert.equal(code, 1);
      assert.equal(out, `${W.G3('80002')}\n`);
      assert.equal(e.chain.requests.length, 1);
    });
  });

  describe('the answers to the POST', () => {
    it('200: the courier had it already: Q15 and Q18, exit 0', async () => {
      await withExample(async (e) => {
        e.courier.postOrder = (body, hash) => ({ status: 200, body: record(hash, 'rest', body.order, 'resting') });
        const { code, out } = await runQuote(e);
        assert.equal(code, 0);
        assert.ok(out.endsWith(`${W.Q15('resting')}\n${W.Q18(exampleHash())}\n`), out);
      });
    });

    it('201 on the book: Q14, Q17 from the page that lists it, Q18', async () => {
      await withExample(async (e) => {
        e.courier.postOrder = (body, hash) => {
          e.courier.quotes.B = [wireQuote({ orderHash: hash, account: MAKER.address, positionType: 1, oddsTick: 167, remaining: 30_000n, payable: 20_000n, recordNumber: 4 })];
          return { status: 201, body: record(hash, 'rest', body.order, 'resting') };
        };
        const { code, out } = await runQuote(e);
        assert.equal(code, 0);
        assert.ok(out.endsWith(`${W.Q14}\n${W.Q17('98,321,581', '0.03', '0.02')}\n${W.Q18(exampleHash())}\n`), out);
      });
    });

    it('201 not on the pages read: Q19 with the last page block', async () => {
      await withExample(async (e) => {
        const { code, out } = await runQuote(e);
        assert.equal(code, 0);
        assert.ok(out.endsWith(`${W.Q14}\n${W.Q19('98,321,581', exampleHash())}\n${W.Q18(exampleHash())}\n`), out);
      });
    });

    it('a refusal with a known code: Q16 and, for its prose, X10; exit 1', async () => {
      await withExample(async (e) => {
        e.courier.postOrder = () => ({ status: 400, body: { code: 'PRICE_OUT_OF_RANGE', error: 'prose the tool never shows' } });
        const { code, out } = await runQuote(e);
        assert.equal(out.includes('prose the tool never shows'), false);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.Q16('PRICE_OUT_OF_RANGE')}\n${W.X10}\n`), out);
      });
    });

    it('a refusal with an unknown code: X6, exit 2', async () => {
      await withExample(async (e) => {
        e.courier.postOrder = () => ({ status: 400, body: { code: 'A_NEW_CODE' } });
        const { code, out } = await runQuote(e);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('POST /v1/orders')}\n${W.X6Read(exampleHash())}\n`), out);
        assert.equal(out.includes('A_NEW_CODE'), false);
      });
    });

    it('no answer: Q20, exit 2, and the POST is not repeated', async () => {
      await withExample(async (e) => {
        e.courier.postOrder = () => ({ drop: true });
        const { code, out } = await runQuote(e);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.Q20(exampleHash())}\n`), out);
        assert.equal(e.courier.orderPosts.length, 1);
      });
    });

    it("a record that is not this order's: X4, exit 2", async () => {
      await withExample(async (e) => {
        e.courier.postOrder = (body, hash) => ({ status: 201, body: record(hash, 'rest', { ...body.order, riskAmount: '20000' }, 'resting') });
        const { code, out } = await runQuote(e);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X4(exampleHash())}\n`), out);
      });
      await withExample(async (e) => {
        e.courier.postOrder = (body) => ({ status: 201, body: record(`0x${'12'.repeat(32)}`, 'rest', body.order, 'resting') });
        const { code, out } = await runQuote(e);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X4(exampleHash())}\n`), out);
      });
    });

    it('201 with a record that is not resting, or a body that is not JSON: X6, exit 2', async () => {
      await withExample(async (e) => {
        e.courier.postOrder = (body, hash) => ({ status: 201, body: record(hash, 'rest', body.order, 'filled') });
        const { code, out } = await runQuote(e);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('POST /v1/orders')}\n${W.X6Read(exampleHash())}\n`), out);
      });
      await withExample(async (e) => {
        e.courier.postOrder = () => ({ status: 201, raw: 'not json' });
        const { code, out } = await runQuote(e);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('POST /v1/orders')}\n${W.X6Read(exampleHash())}\n`), out);
      });
    });
  });
});
