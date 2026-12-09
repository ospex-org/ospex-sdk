import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeErrorResult, encodeErrorResult, encodeFunctionData, keccak256, parseAbi, toFunctionSelector, type Hex } from 'viem';
import { claimCall } from '../src/claim.js';
import { OUTCOME, SIDE } from '../src/market.js';
import { POSITIONS_ABI } from '../src/set.js';
import * as W from '../src/words.js';
import { BETTOR, BETTOR_LABEL, PASSWORD, SET, type Example } from './example.js';
import { FAKE_ABI, NO_PAYOUT_SELECTOR, positionKey } from './fake-chain.js';
import { MARKET, claimArgs, mining, rawSends, runWith, scoredGame, settled, withExample, type Mining } from './runs.js';
import { lines } from './world.js';

const GWEI = 1_000_000_000n;

/** claimPosition as the positions contract's source writes it. */
const CLAIM_SIGNATURE = 'claimPosition(uint256,uint8)';
const CLAIM_ABI = parseAbi(['function claimPosition(uint256 marketId, uint8 side) returns (uint256 payout)']);

/** The calldata of a claim of this market and side, encoded from the written signature. */
const claimData = (market: bigint, side: number): Hex => encodeFunctionData({ abi: CLAIM_ABI, functionName: 'claimPosition', args: [market, side] });

/** The claim the tool should sign at the example's fees: 61 gwei max, 30 gwei tip, gas 126,465, nonce 0. */
const claimTx = (over: Record<string, unknown> = {}) => ({
  type: 'eip1559' as const,
  chainId: 137,
  to: SET.positions,
  data: claimData(MARKET, 0),
  value: 0n,
  gas: 126_465n,
  nonce: 0,
  maxFeePerGas: 61n * GWEI,
  maxPriorityFeePerGas: 30n * GWEI,
  ...over,
});

const CLAIM_SCREEN = `
CLAIM FOR ospex-test-bettor ({bettor})
At final block 98,321,520: 0.5 POL, 0.05 USDC.
Game 431, NBA: Minnesota Timberwolves (away) at Portland Trail Blazers (home).
Score on the chain: Portland Trail Blazers 118, Minnesota Timberwolves 112.
Market 7, the moneyline on this game: Closed (1), outcome Home (2).
ospex-test-bettor's position on Portland Trail Blazers (home): risk 0.01 USDC, profit 0.01 USDC, not claimed.
The positions contract's own answer at block 98,321,520: this claim pays 0.02 USDC.
The positions contract, {positions}, pays 0.02 USDC to this account.
Fee: max 61 gwei, priority 30 gwei, gas limit 126,465. The most it can cost: 0.007714365 POL.
Type yes to sign and send it. Anything else stops.
yes
Prepared transaction {tx}. No send has been attempted.
Sent: {tx}. Waiting for it in a final block.
Transaction {tx} is in final block 98,321,562.
In its receipt: the positions contract sent 0.02 USDC to this account.
At that block the position reads claimed.
This account at that block: 0.07 USDC.
Fee paid: 0.002275 POL.
`;

/** The screen from the blank line before the head to its end. */
function fromHead(out: string): string[] {
  const all = lines(out);
  return all.slice(all.indexOf(W.C1(BETTOR_LABEL, BETTOR.address)) - 1);
}

/** Game 431 scored, market 7 closed Home: the bettor's home position pays 20000. */
function claimable(e: Example): void {
  scoredGame(e);
  settled(e, 2);
}

/** Runs the claim, sending and finalizing as a mined chain would; its code, screen and the run. */
async function claimRun(e: Example, team: 'home' | 'away' = 'home', m: Mining = {}, argv: string[] = claimArgs(e, team)) {
  const finalize = mining(e, m);
  return runWith(e, [PASSWORD, 'yes'], argv, { onSleep: (w) => finalize(w) });
}

describe('claim', () => {
  it('the enums, the side and the refusal are the source\'s numbers: Closed 1, Home 2, Void 6, home 0, away 1, NoPayout 0x7c35fae3', () => {
    assert.equal(OUTCOME.indexOf('Home'), 2);
    assert.equal(OUTCOME.indexOf('Away'), 1);
    assert.equal(OUTCOME.indexOf('Void'), 6);
    assert.deepEqual(SIDE, { home: 0, away: 1 });
    assert.equal(toFunctionSelector('OspexPositions__NoPayout()'), '0x7c35fae3');
    assert.equal(decodeErrorResult({ abi: POSITIONS_ABI, data: NO_PAYOUT_SELECTOR }).errorName, 'OspexPositions__NoPayout');
    assert.equal(toFunctionSelector(CLAIM_SIGNATURE), claimData(1n, 0).slice(0, 10));
  });

  it('the claim calldata is the written signature\'s encoding for each side, for market numbers other than the game\'s', () => {
    for (const [market, side] of [
      [7n, 0],
      [7n, 1],
      [12_345n, 0],
      [12_345n, 1],
    ] as const) {
      const call = claimCall(SET, market, side);
      assert.equal(call.to, SET.positions);
      assert.equal(call.data, claimData(market, side));
      assert.equal(call.isThisCall(claimData(market, side)), true);
      assert.equal(call.isThisCall(claimData(market, 1 - side)), false);
      assert.equal(call.isThisCall(claimData(431n, side)), false);
    }
  });

  it('pays the home position: claimPosition(7, 0) sent once to the verified positions contract as the bettor; the payout is the contract\'s answer, 20000; the screen line for line', async () => {
    await withExample(async (e) => {
      claimable(e);
      const { w, code, out } = await claimRun(e);
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
      assert.deepEqual(w.trace.filter((t) => t === 'sign' || t === 'send'), ['sign', 'send']);
      const sent = e.chain.sends[0]!;
      assert.equal(sent.to, SET.positions);
      assert.equal(sent.from, BETTOR.address);
      assert.equal(sent.input, claimData(7n, 0));
      assert.notEqual(sent.input, claimData(431n, 0));
      const screen = CLAIM_SCREEN.replace(/\{bettor\}/g, BETTOR.address).replace(/\{positions\}/g, SET.positions).replace(/\{tx\}/g, sent.hash);
      assert.deepEqual(fromHead(out), lines(screen));
      assert.equal(e.chain.positions.get(positionKey(MARKET, BETTOR.address, 0))!.claimed, true);
    });
  });

  it('pays the away position: claimPosition(7, 1), with the payout the contract answers, not risk plus profit', async () => {
    await withExample(async (e) => {
      scoredGame(e);
      settled(e, 1);
      e.chain.positions.set(positionKey(MARKET, BETTOR.address, 1), { risk: 10_000n, profit: 14_900n, side: 1, claimed: false, payout: 24_899n });
      const { code, out } = await claimRun(e, 'away');
      assert.equal(code, 0, out);
      assert.equal(e.chain.sends[0]!.input, claimData(7n, 1));
      assert.ok(out.includes(`${W.C3(BETTOR_LABEL, 'Minnesota Timberwolves', 'away', '0.01', '0.0149')}\n`), out);
      assert.ok(out.includes(`${W.C4('98,321,520', '0.024899')}\n`), out);
      assert.ok(out.includes(`${W.C11('0.024899')}\n`), out);
    });
  });

  it('a market not closed is C6, exit 1, with nothing sent; the closed market sends', async () => {
    await withExample(async (e) => {
      scoredGame(e);
      const { code, out } = await claimRun(e);
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.C6('7', BETTOR_LABEL, '431')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await claimRun(e);
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
    });
  });

  it('no position on the team is C7, exit 1, with nothing sent; the held side sends', async () => {
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await claimRun(e, 'away');
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.C7(BETTOR_LABEL, 'Minnesota Timberwolves', 'away', '7')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await claimRun(e, 'home');
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
    });
  });

  it('a position already claimed is C8, exit 0, with nothing sent; the unclaimed one sends', async () => {
    await withExample(async (e) => {
      claimable(e);
      e.chain.positions.get(positionKey(MARKET, BETTOR.address, 0))!.claimed = true;
      const { code, out } = await claimRun(e);
      assert.equal(code, 0, out);
      assert.ok(out.endsWith(`${W.C8(BETTOR_LABEL, 'Portland Trail Blazers', 'home', '7')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await claimRun(e);
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
    });
  });

  it('a losing position, refused NoPayout at the anchor, is C9 with the outcome, exit 1, with nothing sent; the winning one sends', async () => {
    await withExample(async (e) => {
      scoredGame(e);
      settled(e, 1);
      e.chain.positions.get(positionKey(MARKET, BETTOR.address, 0))!.payout = 0n;
      const { code, out } = await claimRun(e);
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.C9('Portland Trail Blazers', 'home', 'Away (1)')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await claimRun(e);
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
    });
  });

  it("another refusal at the anchor is C10 by the error's name, exit 1, or as unreadable, exit 2; nothing is sent", async () => {
    for (const [data, name, code] of [
      [encodeErrorResult({ abi: FAKE_ABI.POSITIONS, errorName: 'OspexPositions__MarketShort', args: [MARKET, 20_000n, 10_000n] }), 'OspexPositions__MarketShort', 1],
      ['0xdeadbeef', W.UNREAD_REFUSAL, 2],
    ] as const) {
      await withExample(async (e) => {
        claimable(e);
        e.chain.claimRefusal = data;
        const r = await claimRun(e);
        assert.equal(r.code, code, r.out);
        assert.ok(r.out.endsWith(`${W.C10('98,321,520', name)}\n`), r.out);
        assert.equal(rawSends(e), 0);
      });
    }
  });

  it('a market status or outcome outside its enum is printed as its number, M5, exit 2, with nothing sent', async () => {
    for (const [status, outcome, line] of [
      [2, 2, W.M5('The market status', '2')],
      [1, 9, W.M5('The market outcome', '9')],
    ] as const) {
      await withExample(async (e) => {
        claimable(e);
        const m = e.chain.markets.get(MARKET)!;
        m.status = status;
        m.outcome = outcome;
        const r = await claimRun(e);
        assert.equal(r.code, 2, r.out);
        assert.ok(r.out.endsWith(`${line}\n`), r.out);
        assert.equal(rawSends(e), 0);
      });
    }
  });

  it('a receipt without the one payment is C12, exit 1; a final block where the position does not read claimed is C14, exit 1', async () => {
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await claimRun(e, 'home', { after: (tx) => (e.chain.receipts.get(tx.hash)!.logs = []) });
      assert.equal(code, 1, out);
      assert.ok(out.includes(`${W.C12('0.02')}\n${W.C13}\n`), out);
      assert.ok(out.endsWith(`${W.S20('0.002275')}\n`), out);
      assert.equal(rawSends(e), 1);
    });
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await claimRun(e, 'home', { after: () => (e.chain.positions.get(positionKey(MARKET, BETTOR.address, 0))!.claimed = false) });
      assert.equal(code, 1, out);
      assert.ok(out.includes(`${W.C11('0.02')}\n${W.C14}\n`), out);
      assert.equal(rawSends(e), 1);
    });
  });

  it("signed bytes with another destination are S19, with nothing sent; the claim's own bytes send once", async () => {
    const changed = await BETTOR.signTransaction(claimTx({ to: SET.markets }));
    const right = await BETTOR.signTransaction(claimTx());
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], claimArgs(e), { onSleep: (w) => w.controller.abort() }, { seams: { afterTransactionSignature: () => changed } });
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.S9}\nyes\n${W.S19}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      claimable(e);
      const finalize = mining(e);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], claimArgs(e), { onSleep: (w) => finalize(w) }, { seams: { afterTransactionSignature: () => right } });
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
      assert.equal(e.chain.sends[0]!.hash, keccak256(right));
    });
  });

  it('an answer other than yes sends nothing, Q11, exit 1', async () => {
    await withExample(async (e) => {
      claimable(e);
      const { code, out } = await runWith(e, [PASSWORD, 'no'], claimArgs(e), { onSleep: (w) => w.controller.abort() });
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.S9}\nno\n${W.Q11}\n`), out);
      assert.equal(rawSends(e), 0);
    });
  });
});
