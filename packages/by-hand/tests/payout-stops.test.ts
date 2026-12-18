import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, formatEther, parseAbi, type Hex } from 'viem';
import { STRANGER, STRANGER_KEY } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { ROLE_IDS } from './payout-chain.js';
import { BETTOR, market, PAYOUT, PAYOUT_DEPLOY, PAYOUT_PASSWORD, payoutMining, payoutSends, POL, SET, SOURCE, tuesday, withPayout, type PayoutWorld } from './payout-world.js';

const GWEI = 1_000_000_000n;

/** The sentences told that begin with this text. */
const toldOf = (pw: PayoutWorld, start: string): string[] => pw.told.map((t) => t.input).filter((s) => s.startsWith(start));

/** The fixture with market 1 already settled, so the bettor's claim is the one debt. */
function claimOnly(pw: PayoutWorld): void {
  tuesday(pw);
  const m = pw.e.chain.markets.get(1n)!;
  m.status = 1;
  m.outcome = 2;
}

/** A pass that sends the bettor's claim, as each stranger row must leave it. */
const paidBettor = (pw: PayoutWorld): boolean => pw.e.chain.positions.get(`1:${BETTOR.address.toLowerCase()}:0`)?.claimed === true;

describe('a stop-side finding stops payouts; a stranger-side finding does not', () => {
  const stops: Array<{ name: string; finding: string; make: (pw: PayoutWorld) => void }> = [
    { name: 'a permit count of 1', finding: 'has given a USDC approval by signature', make: (pw) => pw.fake.permits.set(PAYOUT.address.toLowerCase(), 1n) },
    { name: "code at the key's address", finding: 'has code', make: (pw) => pw.e.chain.code.set(PAYOUT.address.toLowerCase(), '0x6000') },
    { name: "the key as the relay's sender", finding: "is the relay's sender", make: (pw) => void (pw.fake.relaySender = PAYOUT.address) },
    ...(['PROPOSER_ROLE', 'CANCELLER_ROLE', 'EXECUTOR_ROLE', 'DEFAULT_ADMIN_ROLE'] as const).map((role) => ({
      name: `the timelock's ${role}`,
      finding: `holds the timelock's ${{ PROPOSER_ROLE: 'proposer', CANCELLER_ROLE: 'canceller', EXECUTOR_ROLE: 'executor', DEFAULT_ADMIN_ROLE: 'admin' }[role]} role`,
      make: (pw: PayoutWorld) => void pw.fake.roles.set(ROLE_IDS[role], new Set([PAYOUT.address.toLowerCase()])),
    })),
    { name: 'a ReporterApproved log naming the key', finding: 'was approved as a reporter', make: (pw) => void pw.fake.reporter(PAYOUT.address, PAYOUT_DEPLOY + 5n) },
    { name: 'a games credit of 1 unit', finding: 'holds a games credit of 0.000001 USDC', make: (pw) => pw.fake.credit.set(PAYOUT.address.toLowerCase(), 1n) },
  ];
  for (const row of stops) {
    it(`stop row, alone: ${row.name}: nothing is signed, P6 is told once naming it`, async () => {
      await withPayout(async (pw) => {
        claimOnly(pw);
        row.make(pw);
        const mine = payoutMining(pw);
        const r1 = await pw.payout([], { onSleep: mine });
        const r2 = await pw.payout([], { onSleep: mine });
        assert.equal(r1.code, 0, r1.screen);
        assert.equal(r2.code, 0, r2.screen);
        assert.equal(r1.world.trace.filter((t) => t === 'sign').length + r2.world.trace.filter((t) => t === 'sign').length, 0);
        assert.equal(payoutSends(pw).length, 0);
        const p6 = toldOf(pw, '[ACTION] Payouts stopped: the settlement wallet ');
        assert.equal(p6.length, 1);
        assert.ok(p6[0]!.startsWith(`[ACTION] Payouts stopped: the settlement wallet ${PAYOUT.address} ${row.finding}, read at final block `), p6[0]);
        assert.deepEqual(refused, []);
      });
    });
  }

  const strangers: Array<{ name: string; finding: string; make: (pw: PayoutWorld) => void }> = [
    { name: 'USDC of 1 unit', finding: 'holds 0.000001 USDC', make: (pw) => void (pw.e.chain.accounts.get(PAYOUT.address.toLowerCase())!.coin = 1n) },
    { name: 'an Approval naming the key as spender', finding: `was given a USDC approval by ${STRANGER.address}`, make: (pw) => void pw.fake.approval(STRANGER.address, PAYOUT.address, PAYOUT_DEPLOY + 5n) },
    { name: 'a CourierRegistered naming the key as courier', finding: `was registered as a courier by ${STRANGER.address}`, make: (pw) => void pw.fake.courier(STRANGER.address, PAYOUT.address, PAYOUT_DEPLOY + 5n) },
    { name: 'an AgentGranted naming the key as agent', finding: `was granted as an agent by ${STRANGER.address}`, make: (pw) => void pw.fake.agent(STRANGER.address, PAYOUT.address, PAYOUT_DEPLOY + 5n) },
  ];
  for (const row of strangers) {
    it(`stranger row, alone: ${row.name}: the payout is sent, R20 once and the [FYI] sentence once, also after a later pass and a cache rebuild`, async () => {
      await withPayout(async (pw) => {
        claimOnly(pw);
        row.make(pw);
        const mine = payoutMining(pw);
        const r1 = await pw.payout([], { onSleep: mine });
        assert.equal(r1.code, 0, r1.screen);
        assert.ok(paidBettor(pw), r1.screen);
        await pw.payout([], { onSleep: mine });
        const state = await pw.readState();
        assert.ok(state.cache.scanned !== null);
        pw.e.chain.reorg(BigInt(state.cache.scanned.number));
        await pw.payout([], { onSleep: mine });
        const fyi = toldOf(pw, '[FYI] The settlement wallet ');
        assert.equal(fyi.length, 1);
        assert.ok(fyi[0]!.startsWith(`[FYI] The settlement wallet ${PAYOUT.address} ${row.finding}, read at final block `), fyi[0]);
        const r20 = (await pw.record()).filter((l) => l.includes(`the settlement wallet ${PAYOUT.address} ${row.finding}, read at final block `));
        assert.equal(r20.length, 1);
        assert.equal(toldOf(pw, '[ACTION]').length, 0);
      });
    });
  }

  it('acceptance: every read clean, the debts are sent; a stop finding gone is P9', async () => {
    await withPayout(async (pw) => {
      claimOnly(pw);
      pw.e.chain.code.set(PAYOUT.address.toLowerCase(), '0x6000');
      const mine = payoutMining(pw);
      await pw.payout([], { onSleep: mine });
      assert.equal(payoutSends(pw).length, 0);
      pw.e.chain.code.delete(PAYOUT.address.toLowerCase());
      const r = await pw.payout([], { onSleep: mine });
      assert.equal(r.code, 0, r.screen);
      assert.ok(paidBettor(pw));
      assert.deepEqual(toldOf(pw, '[FYI] Payout checks can run again: '), ["[FYI] Payout checks can run again: the settlement wallet's stop finding no longer reads. Eligible payouts will be reconsidered; held or unresolved items remain waiting."]);
    });
  });
});

/** The claims of `n` debts on market 1: n bettors' records, each paying 1,000 units; the market settled. */
function debts(pw: PayoutWorld, n: number): void {
  market(pw, 1n);
  const m = pw.e.chain.markets.get(1n)!;
  m.status = 1;
  m.outcome = 2;
  for (let i = 0; i < n; i++) {
    const owner = `0x${(0xb000 + i).toString(16).padStart(40, '0')}` as Hex;
    pw.fake.fill(1n, PAYOUT_DEPLOY + 1n + BigInt(i), STRANGER.address, 1, owner as `0x${string}`, 0, { taker: 1_000n });
  }
  pw.fake.held.set(1n, BigInt(n) * 1_000n);
}

/** The fees paid, by the UTC date of each receipt's inclusion block, from the fake's receipts. */
function feesByDay(pw: PayoutWorld): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const s of payoutSends(pw)) {
    const r = pw.e.chain.receipts.get(s.hash);
    if (r === undefined) continue;
    const block = pw.e.chain.blocks.get(BigInt(r.blockNumber as string))!;
    const day = new Date(Number(block.timestamp) * 1000).toISOString().slice(0, 10);
    out.set(day, (out.get(day) ?? 0n) + BigInt(r.gasUsed as string) * BigInt(r.effectiveGasPrice as string));
  }
  return out;
}

describe('the day cap is never passed', () => {
  const caps: Array<[string, bigint]> = [
    ['0.05', POL / 20n],
    ['0.1', POL / 10n],
    ['1', POL],
    ['2', 2n * POL],
  ];
  for (const [capText, cap] of caps) {
    for (const base of [30n, 275n, 600n]) {
      for (const n of [1, 2, 7, 20]) {
        it(`cap ${capText} POL, base fee ${base} gwei, ${n} debts: paid fees within the cap, no send that could pass it signed, P5 once`, async () => {
          await withPayout(
            async (pw) => {
              debts(pw, n);
              pw.e.chain.blocks.get(pw.e.chain.latest)!.baseFeePerGas = base * GWEI;
              pw.fake.effectiveGasPrice = base * GWEI + 30n * GWEI;
              const mine = payoutMining(pw, { baseFee: base * GWEI });
              const r = await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_DAY_CAP: capText } });
              assert.equal(r.code, 0, r.screen);
              for (const [, paid] of feesByDay(pw)) assert.ok(paid <= cap, `${paid} > ${cap}`);
              const most = 150_000n * (2n * base * GWEI + 30n * GWEI);
              const fee = 50_000n * (base * GWEI + 30n * GWEI);
              const sent = payoutSends(pw);
              sent.forEach((_, i) => assert.ok(BigInt(i) * fee + most <= cap, `send ${i} could pass the cap`));
              const fits = Number(cap >= most ? (cap - most) / fee + 1n : 0n);
              assert.equal(sent.length, Math.min(n, fits));
              assert.equal(toldOf(pw, '[ACTION] Payouts stopped at the fee cap for ').length, sent.length < n ? 1 : 0);
              const again = await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_DAY_CAP: capText } });
              assert.equal(again.code, 0);
              assert.equal(payoutSends(pw).length, sent.length);
              assert.equal(toldOf(pw, '[ACTION] Payouts stopped at the fee cap for ').length, sent.length < n ? 1 : 0);
            },
            { pol: 10n * POL },
          );
        });
      }
    }
  }

  it('the next UTC day goes on, and keeps the day before its spend', async () => {
    await withPayout(
      async (pw) => {
        debts(pw, 3);
        const mine = payoutMining(pw);
        await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_DAY_CAP: '0.011' } });
        assert.equal(payoutSends(pw).length, 1);
        const fee = (pw.fake.gasUsed * pw.fake.effectiveGasPrice).toString();
        const first = { spent: fee, hashes: [payoutSends(pw)[0]!.hash] };
        assert.deepEqual((await pw.readState()).fees, { '2026-12-02': first });
        const top = pw.e.chain.blocks.get(pw.e.chain.latest)!;
        pw.e.chain.final(top.number + 10n, top.timestamp + 86_400n);
        await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_DAY_CAP: '0.011' } });
        assert.equal(payoutSends(pw).length, 2);
        assert.deepEqual((await pw.readState()).fees, { '2026-12-02': first, '2026-12-03': { spent: fee, hashes: [payoutSends(pw)[1]!.hash] } });
      },
      { pol: 10n * POL },
    );
  });

  it('a candidate that crosses the cap only through its reservation is never signed', async () => {
    await withPayout(
      async (pw) => {
        debts(pw, 2);
        const mine = payoutMining(pw);
        await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_DAY_CAP: '0.011' } });
        assert.equal(payoutSends(pw).length, 1);
        assert.equal(toldOf(pw, '[ACTION] Payouts stopped at the fee cap for ').length, 1);
      },
      { pol: 10n * POL },
    );
  });

  it("a cap from the fixture's gas and fees, one wei short of the settle's fee and the claim's most: the settle is sent, then P5, and the claim is not signed", async () => {
    await withPayout(
      async (pw) => {
        tuesday(pw);
        const maxFee = 2n * pw.e.chain.blocks.get(pw.e.chain.latest)!.baseFeePerGas + pw.e.chain.tip;
        const mostWithAQuarterMoreGas = (estimate: bigint): bigint => ((estimate * 5n + 3n) / 4n) * maxFee;
        const settleMost = mostWithAQuarterMoreGas(pw.e.chain.gasEstimates.settleMarket);
        const cap = pw.fake.gasUsed * pw.fake.effectiveGasPrice + mostWithAQuarterMoreGas(pw.fake.claimForEstimate) - 1n;
        assert.ok(settleMost <= cap, `the settle's most, ${settleMost}, within the cap, ${cap}`);
        const r = await pw.payout([], { onSleep: payoutMining(pw), env: { OSPEX_PAYOUT_DAY_CAP: formatEther(cap) } });
        assert.equal(r.code, 0, r.screen);
        assert.deepEqual(payoutSends(pw).map((s) => s.to), [SET.markets]);
        const settle = decodeFunctionData({ abi: parseAbi(['function settleMarket(uint256 marketId)']), data: payoutSends(pw)[0]!.input });
        assert.deepEqual([settle.functionName, settle.args], ['settleMarket', [1n]]);
        assert.equal(pw.e.chain.markets.get(1n)!.status, SOURCE.closed);
        assert.equal(r.world.trace.filter((t) => t === 'sign').length, 1);
        assert.equal(toldOf(pw, '[ACTION] Payouts stopped at the fee cap for ').length, 1);
        assert.equal(paidBettor(pw), false);
      },
      { pol: 10n * POL },
    );
  });
});

describe('the POL stop, the silent node and the wrong keystore', () => {
  it('POL below the most possible fee: P4 once, nothing signed; funded, the claim is sent and P9 told', async () => {
    await withPayout(
      async (pw) => {
        claimOnly(pw);
        const mine = payoutMining(pw);
        await pw.payout([], { onSleep: mine });
        await pw.payout([], { onSleep: mine });
        assert.equal(payoutSends(pw).length, 0);
        assert.equal(toldOf(pw, '[ACTION] Payouts stopped: the settlement wallet holds 0.001 POL, less than the next payout').length, 1);
        pw.e.chain.accounts.get(PAYOUT.address.toLowerCase())!.pol = POL;
        await pw.payout([], { onSleep: mine });
        assert.ok(paidBettor(pw));
        assert.deepEqual(toldOf(pw, '[FYI] Payout checks can run again: the settlement wallet holds'), [
          '[FYI] Payout checks can run again: the settlement wallet holds 1 POL. Eligible payouts will be reconsidered; held or unresolved items remain waiting.',
        ]);
      },
      { pol: POL / 1000n },
    );
  });

  it('the node silent: R16 alone at the first pass, P8 at the second, P9 when it answers', async () => {
    await withPayout(async (pw) => {
      claimOnly(pw);
      let silent = true;
      const inner = pw.e.chain.intercept;
      pw.e.chain.intercept = (method, params) => (silent && method === 'eth_getLogs' ? { reply: { drop: true } } : inner?.(method, params));
      const r1 = await pw.payout();
      assert.equal(r1.code, 0, r1.screen);
      assert.match((await pw.record()).at(-1)!, /the node did not answer eth_getLogs; the pass sent nothing more$/);
      assert.equal(pw.told.length, 0);
      await pw.payout();
      assert.deepEqual(toldOf(pw, '[ACTION] Payouts paused'), [
        "[ACTION] Payouts paused: the Polygon node did not answer eth_getLogs at two passes in a row. Nothing is lost; payouts go on when it answers. Nothing for you to do on the box. Tell your agent: check the payout program's Polygon node",
      ]);
      silent = false;
      await pw.payout([], { onSleep: payoutMining(pw) });
      assert.deepEqual(toldOf(pw, '[FYI] Payout checks can run again: the Polygon node answers'), [
        '[FYI] Payout checks can run again: the Polygon node answers. Eligible payouts will be reconsidered; held or unresolved items remain waiting.',
      ]);
      assert.ok(paidBettor(pw));
      assert.equal(payoutSends(pw).length, 1);
    });
  });

  it('a keystore that opens with the password and is not the settlement wallet halts with P7', async () => {
    await withPayout(async (pw) => {
      claimOnly(pw);
      await pw.e.keystores.write('ospex-test-other', keystoreText(STRANGER_KEY, PAYOUT_PASSWORD));
      const r = await pw.argv(['payout', 'ospex-test-other', '--keystores', pw.e.keystores.path], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 0);
      assert.equal(toldOf(pw, '[ACTION] Payouts stopped: the keystore ospex-test-other is not the settlement wallet.').length, 1);
    });
  });
});
