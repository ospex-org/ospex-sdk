// The betting set, read from the signpost's entry 2 at one block, and the courier's set compared with it. Every
// refusal comes before the password prompt and sits beside the set that passes.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getAddress, keccak256, toBytes, toHex, type Address } from 'viem';
import * as W from '../src/words.js';
import { PASSWORD, SET, type Example } from './example.js';
import { statusSet } from './fake-courier.js';
import { quoteArgs, runWith, signatures, withExample } from './runs.js';

/** Runs the example quote up to its yes, which is declined. */
async function open(e: Example, typed = [PASSWORD, 'no']) {
  return runWith(e, typed, quoteArgs(e));
}

const other = getAddress(`0x${'0'.repeat(32)}c0551fff`);

/** Gives a contract new code, keeping the entry's hash: its code no longer matches. */
const recode = (e: Example, a: Address): void => void e.chain.code.set(a.toLowerCase(), toHex(toBytes('other code')));

describe('the betting set', () => {
  it('a coin whose decimals are not 6 is X1, before the password, even where the courier agrees; 6 passes', async () => {
    for (const decimals of [2, 18]) {
      await withExample(async (e) => {
        e.chain.coinDecimals = decimals;
        e.courier.status = () => ({ status: 200, body: { run: null, set: { ...statusSet(), coinDecimals: decimals } } });
        const { w, code, out } = await open(e);
        assert.equal(w.trace.includes('prompt'), false);
        assert.equal(w.terminal.hiddenReads, 0);
        assert.equal(e.courier.orderPosts.length, 0);
        assert.equal(code, 1);
        assert.equal(out, `${W.X1('coin.decimals')}\n`);
      });
    }
    await withExample(async (e) => {
      const { w, out } = await open(e);
      assert.equal(e.chain.coinDecimals, 6);
      assert.ok(out.startsWith(`${W.G1('building', '98,321,550')}\n${W.G2}\n`), out);
      assert.equal(w.terminal.hiddenReads, 1);
    });
  });

  it('the example set passes: G1 and G2, then the prompt', async () => {
    await withExample(async (e) => {
      const { w, out } = await open(e);
      assert.ok(out.startsWith(`${W.G1('building', '98,321,550')}\n${W.G2}\n${W.U1('ospex-test-maker')}\n`), out);
      assert.equal(w.terminal.hiddenReads, 1);
    });
    await withExample(async (e) => {
      e.chain.entry.status = 1;
      const { out } = await open(e);
      assert.ok(out.startsWith(`${W.G1('live', '98,321,550')}\n`), out);
    });
  });

  const refusals: Array<{ name: string; check: string; change: (e: Example) => void }> = [
    { name: 'a signpost with no entry 2', check: 'entryCount', change: (e) => (e.chain.entryCount = 2n) },
    { name: 'an entry of another kind', check: 'getEntry(2).kind', change: (e) => (e.chain.entry.kind = 2) },
    { name: 'a retired entry', check: 'getEntry(2).status', change: (e) => (e.chain.entry.status = 2) },
    { name: 'seven contracts', check: 'getEntry(2).contracts', change: (e) => (e.chain.entry.contracts = e.chain.entry.contracts.slice(0, 7)) },
    { name: 'seven code hashes', check: 'getEntry(2).codeHashes', change: (e) => (e.chain.entry.codeHashes = e.chain.entry.codeHashes.slice(0, 7)) },
    {
      name: 'a contract listed twice',
      check: 'getEntry(2).contracts',
      change: (e) => {
        e.chain.entry.contracts[6] = e.chain.entry.contracts[5] as Address;
        e.chain.entry.codeHashes[6] = e.chain.entry.codeHashes[5] as `0x${string}`;
      },
    },
    { name: 'a contract whose code is not the entry’s', check: 'codeHashes[3]', change: (e) => recode(e, SET.matching) },
    {
      name: 'two code hashes swapped',
      check: 'codeHashes[1]',
      change: (e) => {
        const h = e.chain.entry.codeHashes;
        [h[1], h[2]] = [h[2] as `0x${string}`, h[1] as `0x${string}`];
      },
    },
    { name: 'a contract with no code', check: 'eth_getCode(contracts[5])', change: (e) => e.chain.code.set(SET.spread.toLowerCase(), '0x') },
    { name: 'a coin with no code', check: 'eth_getCode(coin)', change: (e) => e.chain.code.set(SET.coin.toLowerCase(), '0x') },
    { name: 'a core not finalized', check: 'core.s_finalized', change: (e) => (e.chain.coreFinalized = false) },
    { name: "a core whose token is not the entry's coin", check: 'core.i_token', change: (e) => (e.chain.coreToken = other) },
    { name: 'a games contract with no code', check: 'core.i_games', change: (e) => e.chain.code.set(SET.games.toLowerCase(), '0x') },
    { name: 'a module not in the entry', check: 'core.getModule(spread)', change: (e) => (e.chain.modules.SPREAD_SCORER_MODULE = other) },
    { name: 'a module that is the core', check: 'core.getModule(total)', change: (e) => (e.chain.modules.TOTAL_SCORER_MODULE = SET.core) },
    { name: 'two modules at one address', check: 'core.getModule(total)', change: (e) => (e.chain.modules.TOTAL_SCORER_MODULE = SET.spread) },
    { name: "a relay that names another matching contract", check: 'relay.i_matching', change: (e) => (e.chain.relayMatching = other) },
    { name: "a relay under another timelock", check: 'relay.i_timelock', change: (e) => (e.chain.relayTimelock = other) },
    {
      name: 'the core moved from first place',
      // The contract now first does not answer the core's read: the step that failed is named.
      check: 's_finalized',
      change: (e) => {
        const c = e.chain.entry.contracts;
        const h = e.chain.entry.codeHashes;
        [c[0], c[1]] = [c[1] as Address, c[0] as Address];
        [h[0], h[1]] = [h[1] as `0x${string}`, h[0] as `0x${string}`];
      },
    },
  ];
  for (const r of refusals) {
    it(`${r.name} is X1, before the password, with nothing signed`, async () => {
      await withExample(async (e) => {
        r.change(e);
        const { w, code, out } = await open(e, []);
        assert.equal(code, 1, out);
        assert.equal(out, `${W.X1(r.check)}\n`);
        assert.equal(w.terminal.hiddenReads, 0);
        assert.equal(signatures(w), 0);
        assert.equal(e.courier.received.length, 0);
      });
    });
  }

  it('the non-core contracts in another order are the same set', async () => {
    await withExample(async (e) => {
      const c = e.chain.entry.contracts;
      const h = e.chain.entry.codeHashes;
      const order = [0, 7, 3, 1, 6, 2, 5, 4];
      e.chain.entry.contracts = order.map((i) => c[i] as Address);
      e.chain.entry.codeHashes = order.map((i) => h[i] as `0x${string}`);
      const { code, out } = await open(e, [PASSWORD, 'yes']);
      assert.equal(code, 0, out);
      assert.equal(e.courier.orderPosts.length, 1);
    });
  });

  it("a block whose hash changes under the read is read once more; a second change is X1", async () => {
    await withExample(async (e) => {
      let reads = 0;
      e.chain.intercept = (method, params) => {
        if (method === 'eth_getBlockByNumber' && params[0] === toHex(98_321_550n) && reads++ === 0) e.chain.reorg(98_321_550n);
        return undefined;
      };
      const { code, out } = await open(e, [PASSWORD, 'yes']);
      assert.equal(code, 0, out);
      assert.equal(e.chain.requests.filter((r) => r.method === 'eth_call' && (r.params[0] as { to: string }).to.toLowerCase() === SET.signpost.toLowerCase()).length, 4);
    });
    await withExample(async (e) => {
      e.chain.intercept = (method, params) => {
        if (method === 'eth_getBlockByNumber' && params[0] === toHex(98_321_550n)) e.chain.reorg(98_321_550n);
        return undefined;
      };
      const { code, out } = await open(e, []);
      assert.equal(code, 1);
      assert.equal(out, `${W.X1('eth_getBlockByNumber(B).hash')}\n`);
    });
  });

  describe("the courier's set", () => {
    const fields = ['signpost', 'core', 'markets', 'positions', 'matching', 'moneyline', 'spread', 'total', 'relay', 'coin', 'games', 'timelock'] as const;
    for (const field of fields) {
      it(`a courier set whose ${field} differs is X2, before the password, with nothing posted`, async () => {
        await withExample(async (e) => {
          e.courier.status = () => ({ status: 200, body: { run: null, set: { ...statusSet(), [field]: other } } });
          const { w, code, out } = await open(e, []);
          assert.equal(w.trace.includes('prompt'), false);
          assert.equal(w.terminal.hiddenReads, 0);
          assert.equal(e.courier.orderPosts.length, 0);
          assert.equal(code, 1);
          const ours = field === 'signpost' ? SET.signpost : SET[field];
          assert.equal(out, `${W.G1('building', '98,321,550')}\n${W.X2(field, other, ours)}\n`);
        });
      });
    }
    for (const [field, value, theirs, ours] of [
      ['chainId', '80002', '80002', '137'],
      ['entryId', '3', '3', '2'],
      ['coinDecimals', 18, '18', '6'],
    ] as const) {
      it(`a courier set whose ${field} differs is X2`, async () => {
        await withExample(async (e) => {
          e.courier.status = () => ({ status: 200, body: { run: null, set: { ...statusSet(), [field]: value } } });
          const { code, out } = await open(e, []);
          assert.equal(code, 1);
          assert.ok(out.endsWith(`${W.X2(field, theirs, ours)}\n`), out);
        });
      });
    }

    it('a courier set in lower case, with its keys in another order, is the same set', async () => {
      await withExample(async (e) => {
        const set = statusSet();
        const lowered = Object.fromEntries(
          Object.entries(set)
            .reverse()
            .map(([k, v]) => [k, typeof v === 'string' && v.startsWith('0x') && v.length === 42 ? v.toLowerCase() : v]),
        );
        e.courier.status = () => ({ status: 200, body: { set: lowered, run: null } });
        const { code, out } = await open(e, [PASSWORD, 'yes']);
        assert.equal(code, 0, out);
      });
    });

    it('a status the tool cannot read is X6; a silent courier is X3b; neither reaches the password', async () => {
      await withExample(async (e) => {
        e.courier.status = () => ({ status: 200, body: { run: null, set: { ...statusSet(), chainId: 137 } } });
        const { w, code, out } = await open(e, []);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('GET /v1/status')}\n`), out);
        assert.equal(w.terminal.hiddenReads, 0);
      });
      await withExample(async (e) => {
        e.courier.status = () => ({ drop: true });
        const { w, code, out } = await open(e, []);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X3b('GET /v1/status')}\n`), out);
        assert.equal(e.courier.received.length, 2);
        assert.equal(w.terminal.hiddenReads, 0);
      });
    });
  });

  it("keccak256 of each contract's code is what the entry lists", async () => {
    await withExample(async (e) => {
      e.chain.entry.contracts.forEach((a, i) => assert.equal(keccak256(e.chain.code.get(a.toLowerCase()) as `0x${string}`), e.chain.entry.codeHashes[i]));
    });
  });
});
