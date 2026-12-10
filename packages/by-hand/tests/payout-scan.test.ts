import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { decodeFunctionData, getAddress, parseAbi, type Address } from 'viem';
import { openChain } from '../src/open.js';
import { listOwed } from '../src/owed.js';
import { LOG_SPAN } from '../src/payout.js';
import { commitState, emptyCache, FILES, readState } from '../src/payout-state.js';
import { atFinal } from '../src/transaction.js';
import { world } from './world.js';
import { STRANGER } from './keys.js';
import { BETTOR, MAKER, market, PAYOUT, PAYOUT_DEPLOY, payoutMining, payoutSends, SOURCE, tuesday, withPayout, type PayoutWorld } from './payout-world.js';

/** An owner made up for a record: a distinct address per number. */
const CLAIM_FOR = parseAbi(['function claimPositionFor(uint256 marketId, address account, uint8 side) returns (uint256 payout)']);
const owner = (n: number): Address => getAddress(`0x${(0xa000 + n).toString(16).padStart(40, '0')}`);
const claimed = (pw: PayoutWorld, m: bigint, who: Address, side: number): boolean => pw.e.chain.positions.get(`${m}:${who.toLowerCase()}:${side}`)?.claimed === true;
const toldOf = (pw: PayoutWorld, start: string): string[] => pw.told.map((t) => t.input).filter((s) => s.startsWith(start));

/** Market 1 settled for the home side: the census reads its records at once. */
function closed(pw: PayoutWorld, outcome: number = SOURCE.home): void {
  market(pw, 1n);
  const m = pw.e.chain.markets.get(1n)!;
  m.status = SOURCE.closed;
  m.outcome = outcome;
}

describe('an owed item survives a stop and a start', () => {
  it('case 1: the node silent after the settle; a new process with the cached records removed still sends the claim', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      let restored = false;
      const inner = pw.e.chain.intercept;
      pw.e.chain.intercept = (method, params) =>
        !restored && method === 'eth_getLogs' && pw.e.chain.markets.get(1n)!.status === SOURCE.closed ? { reply: { drop: true } } : inner?.(method, params);
      const mine = payoutMining(pw);
      const r1 = await pw.payout([], { onSleep: mine });
      assert.equal(r1.code, 0, r1.screen);
      assert.equal(payoutSends(pw).length, 1);
      assert.equal(claimed(pw, 1n, BETTOR.address, 0), false);
      assert.match((await pw.record()).at(-1)!, /the node did not answer eth_getLogs; the pass sent nothing more$/);
      restored = true;
      const read = await readState(pw.state);
      assert.ok(read.ok);
      await commitState(pw.state, read.state, { ...read.state, cache: { ...read.state.cache, records: {} } });
      const r2 = await pw.payout([], { onSleep: mine });
      assert.equal(r2.code, 0, r2.screen);
      assert.ok(claimed(pw, 1n, BETTOR.address, 0));
      assert.equal(payoutSends(pw).length, 2);
    });
  });

  it('case 1, killed after the send and before its receipt: the next pass resolves it and sends nothing first', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const mine = payoutMining(pw);
      const r1 = await pw.payout([], {
        onSleep: () => {
          throw new Error('killed');
        },
      });
      assert.equal(r1.code, 2);
      assert.equal(payoutSends(pw).length, 1);
      const r2 = await pw.payout([], { onSleep: mine });
      assert.equal(r2.code, 0, r2.screen);
      const sends = payoutSends(pw);
      assert.equal(sends.length, 2);
      assert.deepEqual(
        sends.map((s) => s.nonce),
        [0n, 1n],
      );
      assert.ok(claimed(pw, 1n, BETTOR.address, 0));
    });
  });

  it('case 2: a completed pass settles the market and leaves its unpaid total; the restart finds and sends the claim', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const mine = payoutMining(pw);
      const r1 = await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_DAY_CAP: '0.011' } });
      assert.equal(r1.code, 0, r1.screen);
      assert.equal(pw.e.chain.markets.get(1n)!.status, SOURCE.closed);
      assert.equal(claimed(pw, 1n, BETTOR.address, 0), false);
      const r2 = await pw.payout([], { onSleep: mine });
      assert.equal(r2.code, 0, r2.screen);
      assert.ok(claimed(pw, 1n, BETTOR.address, 0));
    });
  });

  it('fills at the edges of the log windows, 2000k - 1, 2000k and 2000k + 1 blocks from the deploy block, are every one paid', async () => {
    await withPayout(async (pw) => {
      closed(pw);
      const blocks = [1999n, 2000n, 2001n, 3999n, 4000n, 4001n];
      blocks.forEach((b, i) => pw.fake.fill(1n, PAYOUT_DEPLOY + b, MAKER.address, 1, owner(i), 0, { taker: 1_000n }));
      pw.fake.held.set(1n, 6_000n);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      blocks.forEach((_, i) => assert.ok(claimed(pw, 1n, owner(i), 0), `the fill ${i}`));
      for (const q of pw.fake.logRequests) assert.ok(q.to - q.from < 2000n);
      assert.deepEqual(toldOf(pw, '[ACTION]'), []);
    });
  });

  it('a log the node leaves out, with another payable record: the proven claim is paid, and P11 and R17 say the market is incomplete', async () => {
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 10n, MAKER.address, 1, owner(1), 0, { taker: 1_000n });
      const hidden = pw.fake.fill(1n, PAYOUT_DEPLOY + 20n, MAKER.address, 1, owner(2), 0, { taker: 2_000n });
      pw.fake.logs.splice(pw.fake.logs.indexOf(hidden), 1);
      pw.fake.held.set(1n, 3_000n);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.ok(claimed(pw, 1n, owner(1), 0));
      assert.equal(claimed(pw, 1n, owner(2), 0), false);
      assert.equal(toldOf(pw, '[ACTION] Payout check incomplete on market 1 of game 431, Minnesota Timberwolves at Portland Trail Blazers: the positions contract holds 0.003 USDC').length, 1);
      assert.ok((await pw.record()).some((l) => / market 1: unpaid total 0\.003 USDC; payout coverage incomplete at final block .*; known unresolved records none found\.$/.test(l)));
    });
  });

  it('a range the node always refuses: the census is reported incomplete, never as complete', async () => {
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2500n, MAKER.address, 1, owner(1), 0, { taker: 1_000n });
      pw.fake.held.set(1n, 1_000n);
      pw.fake.refuseLogs = (from, to) => from <= PAYOUT_DEPLOY + 2500n && to >= PAYOUT_DEPLOY + 2500n;
      const r = await pw.payout(['--show']);
      assert.equal(r.code, 0, r.screen);
      assert.match(r.screen, /^Unresolved: market 1: 0\.001 USDC; not yet known, because the chain census could not finish\.$/m);
    });
  });

  it("the waiting summary's three forms, in the P6 told while a games credit stands", async () => {
    const credit = (pw: PayoutWorld) => pw.fake.credit.set(PAYOUT.address.toLowerCase(), 1n);
    const p6 = (pw: PayoutWorld): string => {
      const told = toldOf(pw, '[ACTION] Payouts stopped: ');
      assert.equal(told.length, 1, told.join('\n'));
      return told[0]!;
    };
    // The census finished: the complete form.
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { taker: 20_000n });
      pw.fake.held.set(1n, 20_000n);
      credit(pw);
      assert.equal((await pw.payout([])).code, 0);
      assert.ok(p6(pw).includes('Waiting: 1 payout of 0.02 USDC in all to 1 account, and 0 markets to close. '), p6(pw));
      assert.equal(payoutSends(pw).length, 0);
    });
    // The census did not finish and holds a known claim: the partial form.
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { taker: 20_000n });
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2500n, MAKER.address, 1, owner(1), 0, { taker: 1_000n });
      pw.fake.held.set(1n, 21_000n);
      pw.fake.refuseLogs = (from, to) => from <= PAYOUT_DEPLOY + 2500n && to >= PAYOUT_DEPLOY + 2500n;
      credit(pw);
      assert.equal((await pw.payout([])).code, 0);
      assert.ok(
        p6(pw).includes('Waiting: at least 1 payout of 0.02 USDC in all to 1 account, and 0 markets to close; the rest is not yet known, because the chain census could not finish. '),
        p6(pw),
      );
      assert.equal(payoutSends(pw).length, 0);
    });
    // The census did not finish and holds nothing known: the incomplete form.
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2500n, MAKER.address, 1, owner(1), 0, { taker: 1_000n });
      pw.fake.held.set(1n, 1_000n);
      pw.fake.refuseLogs = (from, to) => from <= PAYOUT_DEPLOY + 2500n && to >= PAYOUT_DEPLOY + 2500n;
      credit(pw);
      assert.equal((await pw.payout([])).code, 0);
      assert.ok(p6(pw).includes('Waiting: not yet known, because the chain census could not finish. '), p6(pw));
      assert.equal(payoutSends(pw).length, 0);
    });
  });

  it('a duplicated log is counted once; a removed log leaves its range unread', async () => {
    await withPayout(async (pw) => {
      closed(pw);
      const log = pw.fake.fill(1n, PAYOUT_DEPLOY + 10n, MAKER.address, 1, owner(1), 0, { taker: 1_000n });
      pw.fake.logs.push({ ...log });
      pw.fake.held.set(1n, 1_000n);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 1);
      assert.deepEqual(toldOf(pw, '[ACTION]'), []);
    });
    await withPayout(async (pw) => {
      closed(pw);
      const log = pw.fake.fill(1n, PAYOUT_DEPLOY + 10n, MAKER.address, 1, owner(1), 0, { taker: 1_000n });
      log.removed = true;
      pw.fake.held.set(1n, 1_000n);
      const r = await pw.payout(['--show']);
      assert.match(r.screen, /not yet known, because the chain census could not finish/);
    });
  });

  it('a replaced anchor: the cache is read again from the deploy block, and nothing is lost', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const mine = payoutMining(pw);
      await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_DAY_CAP: '0.011' } });
      const state = await pw.readState();
      pw.e.chain.reorg(BigInt(state.cache.scanned!.number));
      const before = pw.fake.logRequests.length;
      await pw.payout([], { onSleep: mine });
      assert.ok(pw.fake.logRequests.slice(before).some((q) => q.from === PAYOUT_DEPLOY));
      assert.ok(claimed(pw, 1n, BETTOR.address, 0));
    });
  });

  it('acceptance: nothing owed and a complete census, nothing is sent', async () => {
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 10n, MAKER.address, 1, BETTOR.address, 0);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 0);
      assert.deepEqual(pw.told, []);
      assert.deepEqual(await pw.record(), []);
      assert.ok((await readFile(join(pw.state, FILES.state), 'utf8')).includes('"finished":{"1"'));
      assert.deepEqual(refused, []);
    });
  });
});

/** The owed list itself, read at the final block before any send or signature: what the sends are checked against. */
async function owedList(pw: PayoutWorld) {
  const w = world({ env: pw.e.env, origins: pw.e.origins, typed: [], tty: false });
  const url = pw.e.env.POLYGON_RPC_URL;
  assert.ok(url !== undefined);
  const { node, set } = await openChain(w.ctx, url);
  const { value } = await atFinal(node, (_at, f) => listOwed(node, set, f, emptyCache(), PAYOUT.address, LOG_SPAN));
  return value;
}

describe('the owed list, before simulation of a send or any signature', () => {
  it('three fills, three owners: the claims owed are exactly the owners the fills name, on their sides, and never the key', async () => {
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { taker: 20_000n });
      pw.fake.fill(1n, PAYOUT_DEPLOY + 2n, MAKER.address, 1, STRANGER.address, 0, { taker: 30_000n });
      pw.fake.fill(1n, PAYOUT_DEPLOY + 3n, owner(7), 0, MAKER.address, 1, { maker: 5_000n });
      pw.fake.held.set(1n, 55_000n);
      const owed = await owedList(pw);
      const claims = owed.debts.map((d) => (d.kind === 'claim' ? `${d.owner}:${d.side}:${d.payout}` : d.id)).sort();
      assert.deepEqual(claims, [`${BETTOR.address}:0:20000`, `${STRANGER.address}:0:30000`, `${owner(7)}:0:5000`].sort());
      for (const d of owed.debts) {
        if (d.kind !== 'claim') continue;
        const { args } = decodeFunctionData({ abi: CLAIM_FOR, data: d.call.data });
        assert.deepEqual([args[0], getAddress(args[1]), args[2]], [d.market, d.owner, d.side], `the claim's calldata for ${d.id}`);
        assert.notEqual(getAddress(args[1]), PAYOUT.address);
      }
      assert.deepEqual(owed.incomplete, []);
    });
  });

  it('the loser answering NoPayout is not on the list; the winner is', async () => {
    await withPayout(async (pw) => {
      closed(pw);
      pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { taker: 1n });
      pw.fake.held.set(1n, 1n);
      const owed = await owedList(pw);
      assert.deepEqual(
        owed.debts.map((d) => d.id),
        [`claim-1-${BETTOR.address}-A`],
      );
      assert.deepEqual(owed.unresolved, []);
    });
  });
});

describe('the list, swept (from --show)', () => {
  for (const count of [0, 1, 2, 50]) {
    it(`${count} open markets on a scored game: each is owed a settle`, async () => {
      await withPayout(async (pw) => {
        for (let i = 1; i <= count; i++) market(pw, BigInt(i));
        const r = await pw.payout(['--show']);
        assert.equal(r.code, 0, r.screen);
        const expected = count === 0 ? 'none' : Array.from({ length: count }, (_, i) => `settle-${i + 1}`).join('; ');
        assert.ok(r.screen.includes(`Owed: ${expected}.`), r.screen);
      });
    });
  }

  const statuses: Array<[string, number]> = [
    ['Unverified', 1],
    ['Verified', 2],
    ['Disputed', 3],
    ['Scored', 4],
    ['Voided', 5],
    ['Released', 6],
  ];
  for (const [name, status] of statuses) {
    it(`a market whose game is ${name}: ${name === 'Scored' ? 'settled' : 'not settled'}`, async () => {
      await withPayout(async (pw) => {
        market(pw, 1n, SOURCE.home, status);
        const r = await pw.payout(['--show']);
        assert.ok(r.screen.includes(name === 'Scored' ? 'Owed: settle-1.' : 'Owed: none.'), r.screen);
      });
    });
  }

  for (let records = 1; records <= 5; records++) {
    for (const side of [0, 1]) {
      it(`${records} records on side ${side === 0 ? 'A' : 'B'} winning: each owner is owed exactly its claim`, async () => {
        await withPayout(async (pw) => {
          closed(pw, side === 0 ? SOURCE.home : 1);
          for (let i = 0; i < records; i++) pw.fake.fill(1n, PAYOUT_DEPLOY + 1n + BigInt(i), STRANGER.address, 1 - side, owner(i), side, { taker: 1_000n * BigInt(i + 1) });
          pw.fake.held.set(1n, (1_000n * BigInt(records * (records + 1))) / 2n);
          const r = await pw.payout(['--show']);
          const sideName = side === 0 ? 'A' : 'B';
          const owed = Array.from({ length: records }, (_, i) => `claim-1-${owner(i)}-${sideName}: ${(Number(1_000 * (i + 1)) / 1e6).toString()} USDC`).sort();
          const line = /^Owed: (.*)\.$/m.exec(r.screen)?.[1]?.split('; ').sort();
          assert.deepEqual(line, owed, r.screen);
        });
      });
    }
  }

  for (const [name, outcome] of [
    ['Push', 5],
    ['Void', 6],
  ] as const) {
    it(`outcome ${name}: both sides are owed their refunds`, async () => {
      await withPayout(async (pw) => {
        closed(pw, outcome);
        pw.fake.fill(1n, PAYOUT_DEPLOY + 1n, MAKER.address, 1, BETTOR.address, 0, { maker: 10_000n, taker: 10_000n });
        pw.fake.held.set(1n, 20_000n);
        const r = await pw.payout(['--show']);
        assert.ok(r.screen.includes(`claim-1-${BETTOR.address}-A: 0.01 USDC`), r.screen);
        assert.ok(r.screen.includes(`claim-1-${MAKER.address}-B: 0.01 USDC`), r.screen);
      });
    });
  }
});
