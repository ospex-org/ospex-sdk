// The three example screens, line for line and in order, run against the fakes with the example's values.
// The screen is the ordered transcript of stdout, stderr and the visible typed answers: the password prompt is on
// stderr, and the hidden password never appears.

import './guard.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { orderHash } from '@ospex/rules';
import type { Hex } from 'viem';
import { example, keystoresFlag, BETTOR, BETTOR_LABEL, GAME, MAKER, MAKER_LABEL, PASSWORD, SET, type Example } from './example.js';
import { record, wireQuote } from './fake-courier.js';
import { command, lines } from './world.js';

const QUOTE_SCREEN = `The betting set: entry 2 on the signpost (building), read at block 98,321,550. Every contract's code matches the entry.
The courier serves the same set.
Password for ospex-test-maker (it does not show as you type):
ospex-test-maker is {maker}.

THE QUOTE
Game 431, NBA: Minnesota Timberwolves (away) at Portland Trail Blazers (home).
Start time on the chain: Tue 12/1 10:00 PM CST.
This quote offers a bettor Portland Trail Blazers (home) at +149.
You asked for +150. The quote's step is 167; a bettor's price there, rounded down, is +149.
If it fills, ospex-test-maker holds Minnesota Timberwolves (away) at -150.
Stake: 0.03 USDC. Filled in full, it wins 0.0201 USDC if the Minnesota Timberwolves win.
It ends at that start time, Tue 12/1 10:00 PM CST. No minimum fill.

  account       {maker}
  gameId        431
  scorer        0x04cd55E6B929DE48F2CE29CeeD1D86C3920bC0bC (moneyline)
  lineTicks     0
  positionType  1 (away)
  oddsTick      167
  riskAmount    30000 (0.03 USDC)
  nonce         1796180700 (version 0, grant 0, order number 1796180700)
  expiry        1796184000 (Tue 12/1 10:00 PM CST)
  minFill       0
  order hash    {hash}

Type yes to sign this quote and post it. Anything else stops.
yes
Signed. The signature is ospex-test-maker's.
The matching contract's hash is the same: {hash}.
Posted. The courier answered 201 and recorded the quote as resting.
On the book at block 98,321,556: 0.03 USDC left, 0.03 USDC payable.
To read it again: ospex-by-hand record {hash}
`;

const BET_SCREEN = `The betting set: entry 2 on the signpost (building), read at block 98,321,580. Every contract's code matches the entry.
The courier serves the same set.
Password for ospex-test-bettor (it does not show as you type):
ospex-test-bettor is {bettor}.

THE BET
Game 431, NBA: Minnesota Timberwolves (away) at Portland Trail Blazers (home).
Start time on the chain: Tue 12/1 10:00 PM CST.
Bet: Portland Trail Blazers (home). You typed +149.
Stake: 0.01 USDC, from ospex-test-bettor.
On the book at block 98,321,581: the best quote is +149, with 0.03 USDC payable.
You take: +149
Never worse than: +149
Book arithmetic estimates that 0.009983 USDC of the stake can fill, to win 0.0149 USDC if the Portland Trail Blazers win.
0.000017 USDC is left by this estimate.
The courier's checks decide the fill. This estimate uses the pages read and is not a fill guarantee.
It ends 30 seconds after the chain block read after your yes. No minimum fill.

  account       {bettor}
  gameId        431
  scorer        0x04cd55E6B929DE48F2CE29CeeD1D86C3920bC0bC (moneyline)
  lineTicks     0
  positionType  0 (home)
  oddsTick      249
  riskAmount    10000 (0.01 USDC)
  nonce         set after yes (grant 0; current version; order number: the larger of the current floor and the new block's time)
  expiry        set after yes: the new block's time plus 30 seconds
  minFill       0

Type yes to sign this bet and post it. Anything else stops.
yes
Built at block 98,321,590, whose time is Tue 12/1 9:05:12 PM CST. It ends at 9:05:42 PM CST (1796180742).
  nonce         1796180712 (version 0, grant 0, order number 1796180712)
  expiry        1796180742
  order hash    {hash}
Signed. The signature is ospex-test-bettor's.
The matching contract's hash is the same: {hash}.
Posted. The courier answered 202: the bet is queued.
9:05:13 PM  queued: waiting its turn.
9:05:14 PM  queued: being checked.
9:05:15 PM  queued: being signed and handed to the chain.
9:05:17 PM  sent.
9:05:19 PM  pending.
9:05:31 PM  confirmed.
The bet's record has ended: confirmed.
`;

const SETUP_SCREEN = `The betting set: entry 2 on the signpost (building), read at block 98,320,900. Every contract's code matches the entry.
The courier serves the same set.
Password for ospex-test-maker (it does not show as you type):
ospex-test-maker is {maker}.

SET-UP FOR ospex-test-maker ({maker})
At block 98,320,901: 0.5 POL, 0.05 USDC. Allowance to the positions contract: 0 USDC. Relay registered: no.

1 of 2. The approval.
This lets the verified positions contract, 0x305bD997C2F9780Ed2cb46Ab7d46A7cEdC545aca, take up to 0.05 USDC from this account.
It sets the allowance to 0.05 USDC; it does not add to it. A later change does not undo uses already mined.
Fee: max 61 gwei, priority 30 gwei, gas limit 70,000. The most it can cost: 0.00427 POL.
Type yes to sign and send it. Anything else stops.
yes
Prepared transaction {tx1}. No send has been attempted.
Sent: {tx1}. Waiting for it in a final block.
In final block 98,320,912: the allowance is 0.05 USDC.
Fee paid: 0.002275 POL.

2 of 2. The registration.
This names our relay, 0x65b448b2664b3a4bF0233254e9Ab30485Efcc7fc, as a courier this account allows.
Undoing it is another transaction, and undoes nothing already mined.
Fee: max 61 gwei, priority 30 gwei, gas limit 60,000. The most it can cost: 0.00366 POL.
Type yes to sign and send it. Anything else stops.
yes
Prepared transaction {tx2}. No send has been attempted.
Sent: {tx2}. Waiting for it in a final block.
In final block 98,320,931: the relay is registered.
Fee paid: 0.002275 POL.
Set-up is done for ospex-test-maker.
`;

const fill = (screen: string, values: Record<string, string>): string[] => lines(screen.replace(/\{(\w+)\}/g, (_m, k: string) => values[k] ?? `{${k}}`));

/** The ten fields of a posted body, as the contract and the rules package read them. */
function posted(o: Record<string, unknown>) {
  return {
    account: o.account as Hex,
    gameId: BigInt(o.gameId as string),
    scorer: o.scorer as Hex,
    lineTicks: Number(o.lineTicks),
    positionType: Number(o.positionType),
    oddsTick: Number(o.oddsTick),
    riskAmount: BigInt(o.riskAmount as string),
    nonce: BigInt(o.nonce as string),
    expiry: BigInt(o.expiry as string),
    minFill: BigInt(o.minFill as string),
  };
}

describe('screens', () => {
  let e: Example;
  before(async () => {
    e = await example();
  });
  after(async () => {
    await e.stop();
  });

  it('the quote screen is the expected one, line for line', async () => {
    e.chain.head(98_321_550n, 1_796_180_700n);
    e.chain.account(MAKER.address, { pol: 10n ** 18n / 2n, coin: 50_000n, allowance: 50_000n, registered: true });
    e.courier.bookBlock = { number: '98321556', hash: `0x${'cd'.repeat(32)}`, time: '1796180712' };
    let quoteHash: Hex | null = null;
    e.courier.postOrder = (body, hash) => {
      quoteHash = hash;
      e.courier.quotes.B = [wireQuote({ orderHash: hash, account: MAKER.address, positionType: 1, oddsTick: 167, remaining: 30_000n, payable: 30_000n, recordNumber: 1 })];
      return { status: 201, body: record(hash, 'rest', body.order, 'resting') };
    };
    const w = e.world([PASSWORD, 'yes']);
    const code = await command(w, ['quote', MAKER_LABEL, '--game', '431', '--team', 'home', '--price', '+150', '--stake', '0.03', ...keystoresFlag(e)]);
    assert.equal(code, 0, w.screen());
    assert.ok(quoteHash !== null);
    const body = e.courier.orderPosts[0];
    assert.ok(body !== undefined);
    assert.equal(orderHash(posted(body.order) as Parameters<typeof orderHash>[0], 137, SET.matching), quoteHash);
    assert.deepEqual(lines(w.screen()), fill(QUOTE_SCREEN, { maker: MAKER.address, hash: quoteHash as unknown as string }));
    // The prompt is on stderr, and nothing else is.
    assert.equal(w.stderr(), 'Password for ospex-test-maker (it does not show as you type): \n');
    assert.equal(w.screen().includes(PASSWORD), false);
    assert.equal(w.terminal.hiddenReads, 1);
  });

  it('the bet screen is the expected one, line for line', async () => {
    e.chain.head(98_321_580n, 1_796_180_704n);
    e.chain.account(BETTOR.address, { pol: 10n ** 18n / 2n, coin: 50_000n, allowance: 50_000n, registered: true });
    e.courier.bookBlock = { number: '98321581', hash: `0x${'cd'.repeat(32)}`, time: '1796180706' };
    const quote = `0x${'51'.repeat(32)}` as Hex;
    e.courier.quotes.B = [wireQuote({ orderHash: quote, account: MAKER.address, positionType: 1, oddsTick: 167, remaining: 30_000n, payable: 30_000n, recordNumber: 1 })];
    let betHash: Hex | null = null;
    const stamps = ['9:05:13', '9:05:14', '9:05:15', '9:05:17', '9:05:19', '9:05:31'];
    const states: Array<Record<string, unknown>> = [
      { state: 'queued', turn: 'checking' },
      { state: 'queued', turn: 'sending' },
      { state: 'sent', cross: { state: 'sent', handOffs: 1, txHash: `0x${'77'.repeat(32)}` } },
      { state: 'pending', cross: { state: 'pending', handOffs: 1, txHash: `0x${'77'.repeat(32)}` } },
      { state: 'confirmed', cross: { state: 'confirmed', handOffs: 1, txHash: `0x${'77'.repeat(32)}` } },
    ];
    const at = (stamp: string): number => {
      const [, m, sec] = stamp.split(':').map(Number) as [number, number, number];
      return Date.UTC(2026, 11, 2, 3, m, sec);
    };
    let reads = 0;
    const w = e.world([PASSWORD, 'yes'], {
      onTrace: (ev) => {
        if (ev === 'read-after-yes') e.chain.head(98_321_590n, 1_796_180_712n);
        if (ev === 'post') w.clock.ms = at(stamps[0] as string);
      },
      onSleep: () => {
        reads++;
        w.clock.ms = at(stamps[reads] as string);
      },
    });
    e.courier.postOrder = (body, hash) => {
      betHash = hash;
      e.courier.serveRecords(
        hash,
        states.map(({ state, ...rest }) => ({ status: 200, body: record(hash, 'take', body.order, state as string, rest) })),
      );
      return { status: 202, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) };
    };
    const code = await command(w, ['bet', BETTOR_LABEL, '--game', '431', '--team', 'home', '--price', '+149', '--stake', '0.01', ...keystoresFlag(e)]);
    assert.equal(code, 0, w.screen());
    assert.ok(betHash !== null);
    assert.deepEqual(lines(w.screen()), fill(BET_SCREEN, { bettor: BETTOR.address, hash: betHash as unknown as string }));
    assert.equal(w.screen().includes(PASSWORD), false);
  });

  it('the set-up screen is the expected one, line for line', async () => {
    e.chain.head(98_320_900n, 1_796_180_000n);
    e.chain.account(MAKER.address, { pol: 10n ** 18n / 2n, coin: 50_000n, allowance: 0n, registered: false, nonce: 4n });
    const finals = [98_320_912n, 98_320_931n];
    const mined = [98_320_905n, 98_320_920n];
    let sent = 0;
    e.chain.onSend = (tx) => {
      const b = e.chain.block(mined[sent] as bigint, 1_796_180_100n + BigInt(sent) * 40n);
      e.chain.head(b.number, b.timestamp);
      e.chain.mine(tx, b);
      sent++;
    };
    const w = e.world([PASSWORD, 'yes', 'yes'], {
      onTrace: (ev) => {
        if (ev === 'unlock') e.chain.final(98_320_901n, 1_796_180_002n);
      },
      onSleep: () => {
        const f = finals[sent - 1];
        if (f !== undefined && e.chain.finalized < f) e.chain.final(f, 1_796_180_200n + BigInt(sent) * 40n);
      },
    });
    const code = await command(w, ['setup', MAKER_LABEL, ...keystoresFlag(e)]);
    assert.equal(code, 0, w.screen());
    assert.equal(e.chain.sends.length, 2);
    const [tx1, tx2] = e.chain.sends.map((s) => s.hash);
    assert.deepEqual(lines(w.screen()), fill(SETUP_SCREEN, { maker: MAKER.address, tx1: tx1 as string, tx2: tx2 as string }));
    assert.equal(w.screen().includes(PASSWORD), false);
    void GAME;
  });
});
