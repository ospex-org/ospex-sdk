import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, getAddress, parseAbi, type Address, type Hex } from 'viem';
import * as W from '../src/words.js';
import { STRANGER } from './keys.js';
import { answerAtLatest, BETTOR, MAKER, market, nextHead, PAYOUT, PAYOUT_DEPLOY, payoutMining, payoutSends, SET, tuesday, withPayout, type PayoutWorld } from './payout-world.js';

/** settleMarket and claimPositionFor as the contracts' sources write them: the only two calls the payout key makes. */
const SENT_ABI = parseAbi(['function settleMarket(uint256 marketId)', 'function claimPositionFor(uint256 marketId, address account, uint8 side) returns (uint256 payout)']);

/** What the fake received from the payout key, decoded: the contract, the function and its arguments. */
function decoded(pw: PayoutWorld): Array<{ to: Address; fn: string; args: readonly unknown[] }> {
  return payoutSends(pw).map((s) => {
    const c = decodeFunctionData({ abi: SENT_ABI, data: s.input });
    return { to: s.to, fn: c.functionName, args: c.args ?? [] };
  });
}

const settleOf = (m: bigint) => ({ to: SET.markets, fn: 'settleMarket', args: [m] });
const claimOf = (m: bigint, owner: Address, side: number) => ({ to: SET.positions, fn: 'claimPositionFor', args: [m, getAddress(owner), side] });

/** No abbreviations: every 0x value in a told sentence or a record line is a whole address or a whole hash. */
async function assertWhole(pw: PayoutWorld): Promise<void> {
  const texts = [...pw.told.map((t) => t.input), ...(await pw.record())];
  for (const text of texts) {
    assert.doesNotMatch(text, /…/, text);
    for (const m of text.matchAll(/0x[0-9a-fA-F]*/g)) assert.ok(m[0].length === 42 || m[0].length === 66, `${m[0]} in ${text}`);
  }
}

/** The record without its times. */
const untimed = (lines: string[]): string[] => lines.map((l) => l.slice(20));

describe('payout: one pass of the fixture of Tue 12/8', () => {
  it('settles market 1, then pays the bettor its 20,000 units, and writes R1 to R4', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.deepEqual(decoded(pw), [settleOf(1n), claimOf(1n, BETTOR.address, 0)]);
      assert.equal(pw.e.chain.positions.get(`1:${BETTOR.address.toLowerCase()}:0`)?.claimed, true);
      const lines = untimed(await pw.record());
      assert.equal(lines.length, 4, lines.join('\n'));
      assert.match(lines[0]!, /^settle market 1 \(game 431\): sent 0x[0-9a-f]{64}, nonce 0, at most 0\.00400953 POL$/);
      assert.match(lines[1]!, /^settle market 1 \(game 431\): final at block 98,?321,?\d+: Closed \(1\), outcome Home \(2\); fee 0\.002275 POL$/);
      assert.match(lines[2]!, new RegExp(`^claim market 1, ${BETTOR.address} side A: sent 0x[0-9a-f]{64}, nonce 1, at most 0\\.00915 POL$`));
      assert.match(lines[3]!, new RegExp(`^claim market 1, ${BETTOR.address} side A: final at block .*: paid 0\\.02 USDC to its owner; fee 0\\.002275 POL$`));
      assert.deepEqual(pw.told, []);
      const state = await pw.readState();
      assert.equal(state.nonce, 2);
      assert.equal(state.inFlight, null);
      assert.deepEqual(refused, []);
    });
  });

  it('a second pass with nothing owed sends nothing, writes no record line and tells nothing', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const mine = payoutMining(pw);
      await pw.payout([], { onSleep: mine });
      const before = await pw.record();
      const r = await pw.payout([], { onSleep: mine });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 2);
      assert.deepEqual(await pw.record(), before);
      assert.deepEqual(pw.told, []);
    });
  });
});

describe('a payout reaches its owner and no one else', () => {
  it('three fills, three owners: every claim names the owner its fill names, and the owed set is exactly theirs', async () => {
    await withPayout(async (pw) => {
      market(pw, 1n);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { taker: 20_000n });
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2n, MAKER.address, 1, STRANGER.address, 0, { taker: 30_000n });
      pw.fake.fill(1n, PAYOUT_DEPLOY + 3n, STRANGER.address, 1, BETTOR.address, 0, { taker: 20_000n });
      pw.fake.position(1n, BETTOR.address, 0, 40_000n);
      pw.fake.held.set(1n, 70_000n);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      const claims = decoded(pw).filter((d) => d.fn === 'claimPositionFor');
      assert.deepEqual(new Set(claims.map((c) => `${c.args[1]}:${c.args[2]}`)), new Set([`${BETTOR.address}:0`, `${STRANGER.address}:0`]));
      assert.equal(claims.length, 2);
      for (const c of claims) assert.notEqual(c.args[1], PAYOUT.address);
      assert.equal(pw.e.chain.accounts.get(BETTOR.address.toLowerCase())?.coin, 50_000n + 40_000n);
      assert.equal(pw.e.chain.accounts.get(STRANGER.address.toLowerCase())?.coin, 50_000n + 30_000n);
    });
  });

  it('a claim whose receipt carries a second transfer out of the positions contract halts with P7; nothing follows', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2n, MAKER.address, 1, STRANGER.address, 0, { taker: 5_000n });
      pw.fake.held.set(1n, 25_000n);
      const r = await pw.payout([], { onSleep: payoutMining(pw, { extraTransfer: STRANGER.address }) });
      assert.equal(r.code, 0, r.screen);
      const sent = decoded(pw);
      assert.equal(sent.filter((d) => d.fn === 'claimPositionFor').length, 1);
      const state = await pw.readState();
      assert.notEqual(state.halted, null);
      assert.equal(pw.told.length, 1);
      assert.match(pw.told[0]!.input, /^\[ACTION\] Payouts stopped: the claim 0x[0-9a-f]{64} is final, but its receipt does not show /);
      const r2 = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r2.code, 0);
      assert.equal(payoutSends(pw).length, sent.length);
    });
  });

  it('acceptance: a receipt with the one right transfer is R4, and the pass goes on to the next claim', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2n, MAKER.address, 1, STRANGER.address, 0, { taker: 5_000n });
      pw.fake.held.set(1n, 25_000n);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(decoded(pw).filter((d) => d.fn === 'claimPositionFor').length, 2);
      assert.equal((await pw.record()).filter((l) => / final at block .*: paid /.test(l)).length, 2);
      assert.equal((await pw.readState()).halted, null);
    });
  });
});

describe('a claim is never sent for a side with no payout', () => {
  for (const answer of [0n, 'NoPayout', 'AlreadyClaimed', 'NotSettled', 'MarketShort'] as const) {
    it(`the loser's claim answers ${String(answer)}: it is not owed and never signed or sent; the winner is paid`, async () => {
      await withPayout(async (pw) => {
        tuesday(pw);
        pw.fake.claimAnswers.set(`1:${MAKER.address.toLowerCase()}:1`, answer);
        const r = await pw.payout([], { onSleep: payoutMining(pw) });
        assert.equal(r.code, 0, r.screen);
        assert.deepEqual(decoded(pw), [settleOf(1n), claimOf(1n, BETTOR.address, 0)]);
      });
    });
  }

  for (const payout of [1n, 20_000n]) {
    it(`acceptance: a payout of ${payout} units is sent`, async () => {
      await withPayout(async (pw) => {
        market(pw, 1n);
        pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { taker: payout });
        pw.fake.held.set(1n, payout);
        const r = await pw.payout([], { onSleep: payoutMining(pw) });
        assert.equal(r.code, 0, r.screen);
        assert.deepEqual(decoded(pw), [settleOf(1n), claimOf(1n, BETTOR.address, 0)]);
      });
    });
  }
});

describe('a held debt is not sent again before it is cleared', () => {
  it('refused in a final block twice: held, P2 told once; passes 3 to 5 send nothing for it and pay the other debt; after --clear it is sent once', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2n, MAKER.address, 1, STRANGER.address, 0, { taker: 5_000n });
      pw.fake.held.set(1n, 25_000n);
      const isBettor = (input: Hex): boolean => {
        try {
          const c = decodeFunctionData({ abi: SENT_ABI, data: input });
          return c.functionName === 'claimPositionFor' && getAddress(c.args[1] as string) === BETTOR.address;
        } catch {
          return false;
        }
      };
      const mine = payoutMining(pw, { status: (tx) => (isBettor(tx.input) ? 0 : 1) });
      const bettorSends = () => payoutSends(pw).filter((s) => isBettor(s.input)).length;
      await pw.payout([], { onSleep: mine });
      assert.equal(bettorSends(), 1);
      await pw.payout([], { onSleep: mine });
      assert.equal(bettorSends(), 2);
      const id = `claim-1-${BETTOR.address}-A`;
      assert.ok((await pw.readState()).held[id] !== undefined);
      assert.equal(pw.told.filter((t) => t.input.startsWith('[ACTION] Payout stuck: 0.02 USDC owed to')).length, 1);
      for (let pass = 3; pass <= 5; pass++) {
        await pw.payout([], { onSleep: mine });
        assert.equal(bettorSends(), 2, `pass ${pass}`);
      }
      assert.equal(pw.e.chain.positions.get(`1:${STRANGER.address.toLowerCase()}:0`)?.claimed, true);
      const cleared = await pw.payout(['--clear', id]);
      assert.equal(cleared.code, 0, cleared.screen);
      assert.match((await pw.record()).at(-1)!, new RegExp(`cleared by hand$`));
      const paid = payoutMining(pw);
      await pw.payout([], { onSleep: paid });
      assert.equal(bettorSends(), 3);
      assert.equal(pw.e.chain.positions.get(`1:${BETTOR.address.toLowerCase()}:0`)?.claimed, true);
      await assertWhole(pw);
    });
  });

  it('refused before sending twice, with no fee: held, P2 once; the next passes send nothing for it while the other debt is paid', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const m = pw.e.chain.markets.get(1n)!;
      m.status = 1;
      m.outcome = 2;
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2n, MAKER.address, 1, STRANGER.address, 0, { taker: 5_000n });
      pw.fake.held.set(1n, 25_000n);
      const record = `1:${BETTOR.address.toLowerCase()}:0`;
      answerAtLatest(pw, record, 'unknown');
      const mine = payoutMining(pw);
      await pw.payout([], { onSleep: mine });
      nextHead(pw);
      answerAtLatest(pw, record, 'unknown');
      await pw.payout([], { onSleep: mine });
      const id = `claim-1-${BETTOR.address}-A`;
      assert.ok((await pw.readState()).held[id] !== undefined);
      const strikes = (await pw.record()).filter((l) => l.includes(`${id}: refused before sending, at block `));
      assert.equal(strikes.length, 2);
      assert.ok(strikes[1]!.endsWith('strike 2 of 2'));
      assert.equal(pw.told.filter((t) => t.input.startsWith('[ACTION] Payout stuck: 0.02 USDC owed to')).length, 1);
      nextHead(pw);
      for (let pass = 3; pass <= 5; pass++) await pw.payout([], { onSleep: mine });
      assert.equal(decoded(pw).filter((d) => d.args[1] === BETTOR.address).length, 0);
      assert.equal(pw.e.chain.positions.get(`1:${STRANGER.address.toLowerCase()}:0`)?.claimed, true);
      await assertWhole(pw);
    });
  });

  it('--clear of an id that is not held changes nothing and exits 1', async () => {
    await withPayout(async (pw) => {
      const r = await pw.payout(['--clear', 'settle-9']);
      assert.equal(r.code, 1);
      assert.match(r.screen, new RegExp(W.PAYOUT_SCREEN.notHeld('settle-9').replace(/[.]/g, '\\.')));
      assert.deepEqual(await pw.record(), []);
    });
  });
});

describe('one send in flight at a time', () => {
  it('a send kept pending: the pass ends at FINAL_WAIT with R9; the next pass sends nothing; P3 at the second look; once final, the next debt is sent', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      let hold = true;
      const mine = payoutMining(pw, { finalize: () => !hold });
      const r1 = await pw.payout([], { onSleep: mine });
      assert.equal(r1.code, 0, r1.screen);
      assert.equal(payoutSends(pw).length, 1);
      assert.match(untimed(await pw.record()).at(-1)!, /^transaction 0x[0-9a-f]{64}: this pass's ten-minute deadline passed; its final outcome is not yet recorded; read again at the next pass$/);
      assert.notEqual((await pw.readState()).inFlight, null);
      const r2 = await pw.payout([], { onSleep: mine });
      assert.equal(r2.code, 0, r2.screen);
      assert.equal(payoutSends(pw).length, 1);
      assert.equal(pw.told.filter((t) => t.input.startsWith('[ACTION] Payout waiting: transaction ')).length, 1);
      hold = false;
      const r3 = await pw.payout([], { onSleep: mine });
      assert.equal(r3.code, 0, r3.screen);
      assert.deepEqual(decoded(pw), [settleOf(1n), claimOf(1n, BETTOR.address, 0)]);
      assert.equal(pw.told.filter((t) => t.input.startsWith('[FYI] Payout checks can run again: transaction ')).length, 1);
      await assertWhole(pw);
    });
  });

  it('a nonce taken by a transaction the program did not send halts with P7 and sends nothing', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      pw.fake.foreign(PAYOUT.address, pw.e.chain.finalized);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 0);
      assert.equal(pw.told.length, 1);
      assert.match(pw.told[0]!.input, /^\[ACTION\] Payouts stopped: the settlement wallet sent a transaction this program did not send \(nonce 0\)\./);
    });
  });

  it('a dropped send stays unresolved: no second signature or send; included later, it is reconciled and the next debt sent', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      pw.e.chain.sendAnswer = 'drop';
      pw.e.chain.countsPending = false;
      const held = payoutMining(pw, { include: () => false });
      const r1 = await pw.payout([], { onSleep: held });
      assert.match(untimed(await pw.record()).at(-1)!, /^transaction 0x[0-9a-f]{64}: outcome unknown; nonce 0 and its maximum fee remain reserved; no new transaction is signed\.$/);
      assert.equal(r1.code, 0, r1.screen);
      pw.e.chain.sendAnswer = 'hash';
      await pw.payout([], { onSleep: held });
      await pw.payout([], { onSleep: held });
      assert.equal(payoutSends(pw).length, 1);
      assert.notEqual((await pw.readState()).inFlight, null);
      const chain = pw.e.chain;
      const top = chain.blocks.get(chain.latest)!;
      const b = chain.block(top.number + 5n, top.timestamp + 10n);
      chain.head(b.number, b.timestamp);
      pw.fake.mine(payoutSends(pw)[0]!, b);
      chain.final(b.number + 7n, b.timestamp + 14n);
      await pw.payout([], { onSleep: payoutMining(pw) });
      assert.deepEqual(decoded(pw), [settleOf(1n), claimOf(1n, BETTOR.address, 0)]);
      assert.equal((await pw.readState()).inFlight, null);
    });
  });
});
