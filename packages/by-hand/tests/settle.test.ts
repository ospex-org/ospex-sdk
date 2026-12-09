import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodeErrorResult, encodeFunctionData, keccak256, parseAbi, toFunctionSelector, type Hex } from 'viem';
import * as W from '../src/words.js';
import { BETTOR, BETTOR_LABEL, PASSWORD, SET, type Example } from './example.js';
import { FAKE_ABI } from './fake-chain.js';
import { MARKET, mining, rawSends, runWith, scoredGame, settleArgs, settled, withExample } from './runs.js';
import { lines } from './world.js';

const GWEI = 1_000_000_000n;

/** settleMarket as the markets contract's source writes it. */
const SETTLE_SIGNATURE = 'settleMarket(uint256)';
const SETTLE_ABI = parseAbi(['function settleMarket(uint256 marketId)']);

/** The calldata of a settle of this market, encoded from the written signature. */
const settleData = (market: bigint): Hex => encodeFunctionData({ abi: SETTLE_ABI, functionName: 'settleMarket', args: [market] });

/** The settle the tool should sign at the example's fees: 61 gwei max, 30 gwei tip, gas 65,730, nonce 0. */
const settleTx = (over: Record<string, unknown> = {}) => ({
  type: 'eip1559' as const,
  chainId: 137,
  to: SET.markets,
  data: settleData(MARKET),
  value: 0n,
  gas: 65_730n,
  nonce: 0,
  maxFeePerGas: 61n * GWEI,
  maxPriorityFeePerGas: 30n * GWEI,
  ...over,
});

const SETTLE_SCREEN = `
SETTLE FROM ospex-test-bettor ({bettor})
At final block 98,321,520: 0.5 POL.
Game 431, NBA: Minnesota Timberwolves (away) at Portland Trail Blazers (home).
Score on the chain: Portland Trail Blazers 118, Minnesota Timberwolves 112.
Market 7, the moneyline on this game: Open (0), outcome None (0).
This closes market 7 from that score. It moves no USDC. This account pays its fee.
Fee: max 61 gwei, priority 30 gwei, gas limit 65,730. The most it can cost: 0.00400953 POL.
Type yes to sign and send it. Anything else stops.
yes
Prepared transaction {tx}. No send has been attempted.
Sent: {tx}. Waiting for it in a final block.
Transaction {tx} is in final block 98,321,562.
Market 7 at that block: Closed (1), outcome Home (2).
Fee paid: 0.002275 POL.
`;

/** The screen from the blank line before the head to its end. */
function fromHead(out: string): string[] {
  const all = lines(out);
  return all.slice(all.indexOf(W.L1(BETTOR_LABEL, BETTOR.address)) - 1);
}

/** Runs the settle, sending and finalizing as a mined chain would; its code, screen and the run. */
async function settleRun(e: Example, typed: string[] = [PASSWORD, 'yes'], argv: string[] = settleArgs(e)) {
  const finalize = mining(e);
  return runWith(e, typed, argv, { onSleep: (w) => finalize(w) });
}

describe('settle', () => {
  it("sends settleMarket(7) once to the verified markets contract, as the bettor, and reads market 7 Closed with outcome Home at the final block: the screen line for line", async () => {
    await withExample(async (e) => {
      scoredGame(e);
      const { w, code, out } = await settleRun(e);
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
      assert.deepEqual(w.trace.filter((t) => t === 'sign' || t === 'send'), ['sign', 'send']);
      const sent = e.chain.sends[0]!;
      assert.equal(sent.to, SET.markets);
      assert.equal(sent.from, BETTOR.address);
      assert.equal(sent.input.slice(0, 10), toFunctionSelector(SETTLE_SIGNATURE));
      assert.equal(sent.input, settleData(7n));
      assert.notEqual(sent.input, settleData(431n));
      const screen = SETTLE_SCREEN.replace(/\{bettor\}/g, BETTOR.address).replace(/\{tx\}/g, sent.hash);
      assert.deepEqual(fromHead(out), lines(screen));
      assert.equal(e.chain.markets.get(MARKET)!.status, 1);
    });
  });

  it('a game not scored is L5, exit 1, with nothing sent; the scored game sends', async () => {
    for (const [status, name] of [
      [2, 'Verified (2)'],
      [3, 'Disputed (3)'],
      [5, 'Voided (5)'],
      [6, 'Released (6)'],
    ] as const) {
      await withExample(async (e) => {
        scoredGame(e);
        e.chain.games.get(431n)!.status = status;
        const { code, out } = await settleRun(e);
        assert.equal(code, 1, out);
        assert.ok(out.endsWith(`${W.L5('431', name)}\n`), out);
        assert.equal(rawSends(e), 0);
      });
    }
    await withExample(async (e) => {
      scoredGame(e);
      const { code, out } = await settleRun(e);
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
    });
  });

  it('a market already closed is L4 with its outcome and the block, exit 0, with nothing sent; the open market sends', async () => {
    await withExample(async (e) => {
      scoredGame(e);
      settled(e, 2);
      const { code, out } = await settleRun(e);
      assert.equal(code, 0, out);
      assert.ok(out.endsWith(`${W.L4('7', '98,321,520', 'Home (2)')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      scoredGame(e);
      const { code, out } = await settleRun(e);
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
    });
  });

  it('a game with no moneyline market is M1, exit 1; a game the games set does not know, or holds at status 0, is K1, exit 1; none sends', async () => {
    await withExample(async (e) => {
      scoredGame(e);
      e.chain.markets.clear();
      const { code, out } = await settleRun(e);
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.M1('431')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      scoredGame(e);
      const { code, out } = await settleRun(e, [PASSWORD, 'yes'], settleArgs(e, '432'));
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.K1('432')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      scoredGame(e);
      e.chain.games.get(431n)!.status = 0;
      const { code, out } = await settleRun(e);
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.K1('431')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
  });

  it('a status or an outcome outside its enum is printed as its number, M5, exit 2, with nothing sent; the last value of each enum is named', async () => {
    const outside: Array<{ set: (e: Example) => void; line: string }> = [
      { set: (e) => (e.chain.games.get(431n)!.status = 7), line: W.M5('The game status', '7') },
      { set: (e) => (e.chain.markets.get(MARKET)!.status = 2), line: W.M5('The market status', '2') },
      { set: (e) => (e.chain.markets.get(MARKET)!.outcome = 7), line: W.M5('The market outcome', '7') },
    ];
    for (const c of outside) {
      await withExample(async (e) => {
        scoredGame(e);
        c.set(e);
        const { code, out } = await settleRun(e);
        assert.equal(code, 2, out);
        assert.ok(out.endsWith(`${c.line}\n`), out);
        assert.equal(rawSends(e), 0);
      });
    }
    await withExample(async (e) => {
      scoredGame(e);
      settled(e, 6);
      const { code, out } = await settleRun(e);
      assert.equal(code, 0, out);
      assert.ok(out.endsWith(`${W.L4('7', '98,321,520', 'Void (6)')}\n`), out);
    });
  });

  it("a settle the markets contract refuses at the anchor is L8 by the error's name, exit 1, or as unreadable, exit 2; nothing is sent", async () => {
    for (const [data, name, code] of [
      [encodeErrorResult({ abi: FAKE_ABI.MARKETS, errorName: 'OspexMarkets__UnknownMarket', args: [MARKET] }), 'OspexMarkets__UnknownMarket', 1],
      ['0xdeadbeef', W.UNREAD_REFUSAL, 2],
    ] as const) {
      await withExample(async (e) => {
        scoredGame(e);
        e.chain.intercept = (method, params) => {
          const call = params[0] as { data?: string } | undefined;
          return method === 'eth_call' && call?.data?.startsWith(toFunctionSelector(SETTLE_SIGNATURE)) === true ? { error: { code: 3, message: 'execution reverted', data } } : undefined;
        };
        const r = await settleRun(e);
        assert.equal(r.code, code, r.out);
        assert.ok(r.out.endsWith(`${W.L8('98,321,520', name)}\n`), r.out);
        assert.equal(rawSends(e), 0);
      });
    }
  });

  it('a final block where the market still reads Open is L7 and the fee paid, exit 1', async () => {
    await withExample(async (e) => {
      scoredGame(e);
      const finalize = mining(e, { after: () => (e.chain.markets.get(MARKET)!.status = 0) });
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], settleArgs(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.L7('7', 'Open (0)')}\n${W.S20('0.002275')}\n`), out);
      assert.equal(rawSends(e), 1);
    });
  });

  it("signed bytes with another destination are S19, with nothing sent; the settle's own bytes send once", async () => {
    const changed = await BETTOR.signTransaction(settleTx({ to: SET.positions }));
    const right = await BETTOR.signTransaction(settleTx());
    await withExample(async (e) => {
      scoredGame(e);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], settleArgs(e), { onSleep: (w) => w.controller.abort() }, { seams: { afterTransactionSignature: () => changed } });
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.S9}\nyes\n${W.S19}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      scoredGame(e);
      const finalize = mining(e);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], settleArgs(e), { onSleep: (w) => finalize(w) }, { seams: { afterTransactionSignature: () => right } });
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
      assert.equal(e.chain.sends[0]!.hash, keccak256(right));
    });
  });
});
