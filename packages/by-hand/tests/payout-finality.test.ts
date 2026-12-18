import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { decodeFunctionData, encodeErrorResult, encodeFunctionData, toFunctionSelector, toHex, type Hex } from 'viem';
import { Halt, type Seams } from '../src/context.js';
import { CLOSED, MARKET_STATUS, named, OUTCOME } from '../src/market.js';
import { stamp, STRIKES_TO_HOLD } from '../src/payout.js';
import { FILES, type DurableStep, type PayoutState } from '../src/payout-state.js';
import { pol, usdc } from '../src/render.js';
import * as W from '../src/words.js';
import { FAKE_ABI, type ChainState, type FakeChain, type SentTransaction } from './fake-chain.js';
import { claimed, PAYOUT_ABI } from './payout-chain.js';
import { STRANGER } from './keys.js';
import {
  answerAtLatest,
  BETTOR,
  finalOf,
  GAME,
  INCLUSION_DAY,
  MAKER,
  market,
  miningFinals,
  nextHead,
  PAYOUT_DEPLOY,
  payoutSends,
  SET,
  SOURCE,
  STOPPED,
  stopAtNonce,
  tuesday,
  withPayout,
  type FinalsMining,
  type PayoutMining,
  type PayoutRun,
  type PayoutWorld,
} from './payout-world.js';
import { signatures } from './runs.js';

const R = W.PAYOUT_RECORD;

/** The steps of one durable commit, each a place a run can stop after. */
const STEPS: readonly DurableStep[] = ['journal', 'checkpoint', 'state'];

/** A receipt's status as the fake node answers it for a transaction that failed. */
const FAILED_STATUS = toHex(0);

/** A chain that is not Polygon's: the chain id a node's answer may name wrongly. */
const OTHER_CHAIN = 80_002;

/** The game status the naming read's refusal carries: any status but Scored. */
const NOT_ENDED_STATUS = 3;

/** A refusal the payout command reads by its name, as the markets contract encodes it. */
const NAMED_REFUSAL = 'OspexMarkets__GameNotEnded';

/** A node's answer to a call that reverted, before its revert data. */
const REVERTED = { code: 3, message: 'execution reverted' } as const;

/** The place of R16's method, to read any R16 line by its words. */
const METHOD_PLACE = '\u0000';

/** The claim the fixture of Tue 12/8 pays: the bettor's, on side A of market 1, for 20,000 units. */
const CLAIM = { market: 1n, side: 'A', payout: 20_000n } as const;

/** A call's selector: settleMarket's, and the games set's read of a game's names. */
const SETTLE_SELECTOR = toFunctionSelector('settleMarket(uint256)');
const IDENTITY_SELECTOR = toFunctionSelector('getGameIdentity(uint256)');

/** A record line without its time. */
const untimed = (line: string): string => line.slice(stamp(0).length);

/** How many lines of the record are this line, its time aside: a record line built with an empty time. */
const count = (lines: readonly string[], line: string): number => lines.filter((l) => untimed(l) === line).length;

/** The market a send settles, or null for any other call. */
function settled(tx: SentTransaction): bigint | null {
  try {
    const c = decodeFunctionData({ abi: FAKE_ABI.MARKETS, data: tx.input });
    return c.functionName === 'settleMarket' ? c.args[0] : null;
  } catch {
    return null;
  }
}

/** Whether a request is an eth_call made at a block named by its hash, to `to` when given, with a calldata of this selector. */
function callAtHash(method: string, params: unknown[], selector: Hex, to?: string): boolean {
  if (method !== 'eth_call' || typeof params[1] !== 'object' || params[1] === null) return false;
  const call = params[0] as { to?: string; data?: string; from?: string };
  return call.data?.startsWith(selector) === true && (to === undefined || call.to?.toLowerCase() === to.toLowerCase());
}

/**
 * The node silent at the read that names why a settle failed in its final block, its call made again from the key at
 * that block. Every other request is answered as before.
 */
function silentNaming(pw: PayoutWorld): void {
  const inner = pw.e.chain.intercept;
  pw.e.chain.intercept = (method, params) => {
    const naming = callAtHash(method, params, SETTLE_SELECTOR) && (params[0] as { from?: string }).from !== undefined;
    return naming ? { reply: { drop: true } } : inner?.(method, params);
  };
}

/** The games set's read of a game's names, silent at every block named by its hash. */
function silentNames(pw: PayoutWorld): void {
  const inner = pw.e.chain.intercept;
  pw.e.chain.intercept = (method, params) => (callAtHash(method, params, IDENTITY_SELECTOR, SET.games) ? { reply: { drop: true } } : inner?.(method, params));
}

/** Markets 1 and 2 on game 431, scored and open: settle-1 is sent first, and settle-2 is the debt after it. */
function twoSettles(pw: PayoutWorld): void {
  market(pw, 1n);
  market(pw, 2n);
}

/** Mining that fails the first `times` sends of settle-1 in their blocks, and mines every other send with status 1. */
function failingSettleOne(pw: PayoutWorld, times: number): FinalsMining {
  let left = times;
  return miningFinals(pw, { status: (tx) => (settled(tx) === 1n && left-- > 0 ? 0 : 1) });
}

/** Mining that fails settle-1's first send, whose final block, and no other, refuses settle-1's call with a refusal the command reads by name. */
function failingNamed(pw: PayoutWorld): FinalsMining {
  const data = encodeErrorResult({ abi: FAKE_ABI.MARKETS, errorName: NAMED_REFUSAL, args: [GAME, NOT_ENDED_STATUS] });
  const mining = failingSettleOne(pw, 1);
  let bound = false;
  return {
    ...mining,
    onSleep: (ms) => {
      mining.onSleep(ms);
      const first = payoutSends(pw)[0];
      if (bound || first === undefined) return;
      bound = true;
      answeredAt(pw, SETTLE_CALL, finalOf(pw, mining, first.hash).final, { error: { ...REVERTED, data } });
    },
  };
}

/** How the node's answer for a transaction by its hash shows its chain id: absent, null, or another chain's. */
type ChainAnswer = 'absent' | 'null' | 'other';

/** The fake node's answer for a sent transaction by its hash, to change what the program reads back. */
function answerFor(pw: PayoutWorld, tx: SentTransaction): Record<string, unknown> {
  const answer = pw.e.chain.transactions.get(tx.hash);
  assert.ok(answer !== undefined, `no transaction ${tx.hash}`);
  return answer;
}

function showChain(pw: PayoutWorld, tx: SentTransaction, shown: ChainAnswer): void {
  const answer = answerFor(pw, tx);
  if (shown === 'absent') delete answer.chainId;
  else answer.chainId = shown === 'null' ? null : toHex(OTHER_CHAIN);
}

/** Mining as the fixture's, where settle-1's transaction is read back as `change` leaves the node's answer. */
function readBackChanged(pw: PayoutWorld, change: (tx: SentTransaction) => void, m: PayoutMining = {}): FinalsMining {
  return miningFinals(pw, {
    ...m,
    after: (tx) => {
      if (settled(tx) === 1n) change(tx);
    },
  });
}

/** The fees the state counts: all on the fixture's inclusion day, each send's hash once, and their fees' sum in wei. */
function assertFeesOnce(pw: PayoutWorld, mining: FinalsMining, state: PayoutState, sends: readonly SentTransaction[]): void {
  assert.deepEqual(Object.keys(state.fees), [INCLUSION_DAY]);
  assert.deepEqual([...(state.fees[INCLUSION_DAY]?.hashes ?? [])].sort(), sends.map((s) => s.hash).sort());
  for (const fees of Object.values(state.fees)) assert.equal(BigInt(fees.spent), fees.hashes.reduce((sum, h) => sum + finalOf(pw, mining, h).fee, 0n));
}

/** Whether a record line is R16, the node silent at a method, whichever method it names. */
function isSilentLine(line: string): boolean {
  const [head = '', tail = ''] = R.R16('', METHOD_PLACE).split(METHOD_PLACE);
  const rest = untimed(line);
  return rest.startsWith(head) && rest.endsWith(tail);
}

/** Every send's sent line once, no line twice, and no pass ended by a silent node. */
function assertLinesOnce(lines: readonly string[], sends: readonly SentTransaction[]): void {
  const shown = lines.join('\n');
  for (const s of sends) assert.equal(lines.filter((l) => l.includes(`: sent ${s.hash},`)).length, 1, shown);
  assert.equal(new Set(lines).size, lines.length, shown);
  assert.equal(lines.some(isSilentLine), false, shown);
}

/**
 * Settle-1 failed in its final block and resolved once, then the next debt sent: settle-1 no longer in flight, each
 * send's nonce in turn, R5 at strike 1 with `refusal`, R2 for market 2, each fee and each line once.
 */
async function assertFailedThenNext(pw: PayoutWorld, mining: FinalsMining, start: number, refusal: string): Promise<void> {
  const lines = await pw.record();
  const shown = lines.join('\n');
  const sends = payoutSends(pw);
  const first = sends[0];
  assert.ok(first !== undefined && settled(first) === 1n, shown);
  assert.equal(pw.e.chain.receipts.get(first.hash)?.status, FAILED_STATUS);
  const state = await pw.readState();
  assert.equal(state.inFlight, null, shown);
  assert.equal(state.nonce, start + sends.length, shown);
  assert.deepEqual(
    sends.map((s) => s.nonce),
    sends.map((_, i) => BigInt(start + i)),
  );
  const failed = finalOf(pw, mining, first.hash);
  assert.equal(count(lines, R.R5('', 'settle-1', failed.final.toString(), refusal, pol(failed.fee), '1')), 1, shown);
  const two = sends.find((s) => settled(s) === 2n);
  assert.ok(two !== undefined, shown);
  const paid = finalOf(pw, mining, two.hash);
  assert.equal(count(lines, R.R2('', '2', String(GAME), paid.final.toString(), named(MARKET_STATUS, CLOSED) ?? '', named(OUTCOME, SOURCE.home) ?? '', pol(paid.fee))), 1, shown);
  assertFeesOnce(pw, mining, state, sends);
  assertLinesOnce(lines, sends);
}

/**
 * The fixture of Tue 12/8 paid with settle-1 resolved once: settle-1 no longer in flight, R2 for it, then the claim
 * sent and R4, each nonce in turn, each fee and each line once.
 */
async function assertSettledThenClaimed(pw: PayoutWorld, mining: FinalsMining, start: number): Promise<void> {
  const lines = await pw.record();
  const shown = lines.join('\n');
  const sends = payoutSends(pw);
  const [settle, claim] = sends;
  assert.ok(settle !== undefined && settled(settle) === 1n, shown);
  const state = await pw.readState();
  assert.equal(state.inFlight, null, shown);
  assert.equal(state.nonce, start + 2, shown);
  assert.ok(claim !== undefined && sends.length === 2, shown);
  assert.deepEqual([settle.nonce, claim.nonce], [BigInt(start), BigInt(start + 1)]);
  const s = finalOf(pw, mining, settle.hash);
  assert.equal(count(lines, R.R2('', '1', String(GAME), s.final.toString(), named(MARKET_STATUS, CLOSED) ?? '', named(OUTCOME, SOURCE.home) ?? '', pol(s.fee))), 1, shown);
  const c = finalOf(pw, mining, claim.hash);
  assert.equal(count(lines, R.R4('', String(CLAIM.market), BETTOR.address, CLAIM.side, c.final.toString(), usdc(CLAIM.payout), pol(c.fee))), 1, shown);
  assert.equal(pw.e.chain.positions.get(`${CLAIM.market}:${BETTOR.address.toLowerCase()}:0`)?.claimed, true);
  assertFeesOnce(pw, mining, state, sends);
  assertLinesOnce(lines, sends);
}

/**
 * Settle-1 still waits after two passes, as before: in flight by its hash with two looks, R9 at each, the nonce not
 * moved, no fee counted, the claim not sent, and the second pass neither signs nor sends.
 */
async function assertStillWaits(pw: PayoutWorld, mining: FinalsMining, start: number): Promise<void> {
  const r1 = await pw.payout([], { onSleep: mining.onSleep });
  assert.equal(r1.code, 0, r1.screen);
  assert.equal(signatures(r1.world), 1, r1.screen);
  const r2 = await pw.payout([], { onSleep: mining.onSleep });
  assert.equal(r2.code, 0, r2.screen);
  assert.equal(signatures(r2.world), 0, r2.screen);
  assert.equal(r2.world.trace.includes('send'), false, r2.screen);
  const lines = await pw.record();
  const shown = lines.join('\n');
  const sends = payoutSends(pw);
  const [settle] = sends;
  assert.ok(settle !== undefined && sends.length === 1, shown);
  const state = await pw.readState();
  assert.equal(state.inFlight?.hash, settle.hash, shown);
  assert.equal(state.inFlight?.looks, 2, shown);
  assert.equal(state.nonce, start, shown);
  assert.deepEqual(Object.values(state.fees).flatMap((f) => f.hashes), []);
  assert.equal(count(lines, R.R9('', settle.hash)), 2, shown);
}

describe('a transaction that failed in a final block, when the read that names its refusal is silent', () => {
  it('red: settle-1 failed in its final block and its naming read silent: resolved once with R5 and the unread refusal, and settle-2 is sent and paid', async () => {
    await withPayout(async (pw) => {
      twoSettles(pw);
      silentNaming(pw);
      const start = (await pw.readState()).nonce;
      const mining = failingSettleOne(pw, 1);
      const r = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r.code, 0, r.screen);
      await assertFailedThenNext(pw, mining, start, W.UNREAD_REFUSAL);
      assert.equal((await pw.readState()).strikes['settle-1']?.count, 1);
      assert.equal(signatures(r.world), payoutSends(pw).length, r.screen);
      assert.deepEqual(refused, []);
    });
  });

  it('control: the same with the naming read answering: R5 names the refusal, and settle-2 is sent and paid', async () => {
    await withPayout(async (pw) => {
      twoSettles(pw);
      const start = (await pw.readState()).nonce;
      const mining = failingNamed(pw);
      const r = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r.code, 0, r.screen);
      await assertFailedThenNext(pw, mining, start, NAMED_REFUSAL);
      assert.equal((await pw.readState()).strikes['settle-1']?.count, 1);
      assert.equal(signatures(r.world), payoutSends(pw).length, r.screen);
    });
  });

  for (const step of STEPS) {
    it(`a run stopped after the ${step} of the commit that resolves settle-1, its naming read silent: the next start counts each fee and writes each line once`, async () => {
      await withPayout(async (pw) => {
        twoSettles(pw);
        silentNaming(pw);
        const start = (await pw.readState()).nonce;
        const mining = failingSettleOne(pw, 1);
        const r1 = await pw.payout([], { onSleep: mining.onSleep, seams: stopAtNonce(pw, step, start + 1) });
        assert.equal(r1.code, STOPPED, r1.screen);
        const r2 = await pw.payout([], { onSleep: mining.onSleep });
        assert.equal(r2.code, 0, r2.screen);
        await assertFailedThenNext(pw, mining, start, W.UNREAD_REFUSAL);
        assert.equal(signatures(r1.world) + signatures(r2.world), payoutSends(pw).length);
      });
    });
  }

  it("the second strike with the game's names silent: the strike and the hold are committed, P1 names the game by its number, and a third pass sends nothing for it", async () => {
    await withPayout(async (pw) => {
      twoSettles(pw);
      silentNames(pw);
      const start = (await pw.readState()).nonce;
      const mining = failingSettleOne(pw, 2);
      const r1 = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r1.code, 0, r1.screen);
      const r2 = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r2.code, 0, r2.screen);
      const lines = await pw.record();
      const shown = lines.join('\n');
      const sends = payoutSends(pw);
      const again = sends.filter((s) => settled(s) === 1n)[1];
      assert.ok(again !== undefined, shown);
      const state = await pw.readState();
      assert.equal(state.inFlight, null, shown);
      assert.ok(state.held['settle-1'] !== undefined, shown);
      assert.equal(state.strikes['settle-1']?.count, 2, shown);
      assert.equal(state.nonce, start + sends.length, shown);
      const failed = finalOf(pw, mining, again.hash);
      assert.equal(count(lines, R.R5('', 'settle-1', failed.final.toString(), W.UNREAD_REFUSAL, pol(failed.fee), '2')), 1, shown);
      assert.equal(count(lines, R.R7('', 'settle-1')), 1, shown);
      const reason = W.PAYOUT_PARTS.refusedFinal(failed.final.toString(), W.UNREAD_REFUSAL);
      assert.deepEqual(
        pw.told.map((t) => t.input),
        [W.PAYOUT_TELL.P1('1', String(GAME), reason)],
      );
      assertFeesOnce(pw, mining, state, sends);
      assertLinesOnce(lines, sends);
      const r3 = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r3.code, 0, r3.screen);
      assert.equal(payoutSends(pw).length, sends.length);
      assert.equal(signatures(r3.world), 0, r3.screen);
    });
  });
});

describe("a transaction in a final block that the node returns with no chain id", () => {
  for (const shown of ['absent', 'null'] as const) {
    it(`red: settle-1 final and read back with its chain id ${shown}: resolved once with R2, and the claim is sent and paid`, async () => {
      await withPayout(async (pw) => {
        tuesday(pw);
        const start = (await pw.readState()).nonce;
        const mining = readBackChanged(pw, (tx) => showChain(pw, tx, shown));
        const r = await pw.payout([], { onSleep: mining.onSleep });
        assert.equal(r.code, 0, r.screen);
        await assertSettledThenClaimed(pw, mining, start);
        assert.equal(signatures(r.world), payoutSends(pw).length, r.screen);
        assert.deepEqual(refused, []);
      });
    });
  }

  it('control: the same read back with chain id 137: resolved once with R2, and the claim is sent and paid', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const start = (await pw.readState()).nonce;
      const mining = readBackChanged(pw, () => undefined);
      const r = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r.code, 0, r.screen);
      await assertSettledThenClaimed(pw, mining, start);
      assert.equal(signatures(r.world), payoutSends(pw).length, r.screen);
    });
  });

  for (const step of STEPS) {
    it(`a run stopped after the ${step} of the commit that resolves settle-1, read back with no chain id: the next start counts each fee and writes each line once, and one more pass adds nothing`, async () => {
      await withPayout(async (pw) => {
        tuesday(pw);
        const start = (await pw.readState()).nonce;
        const mining = readBackChanged(pw, (tx) => showChain(pw, tx, 'absent'));
        const r1 = await pw.payout([], { onSleep: mining.onSleep, seams: stopAtNonce(pw, step, start + 1) });
        assert.equal(r1.code, STOPPED, r1.screen);
        const r2 = await pw.payout([], { onSleep: mining.onSleep });
        assert.equal(r2.code, 0, r2.screen);
        await assertSettledThenClaimed(pw, mining, start);
        const record = await pw.record();
        const r3 = await pw.payout([], { onSleep: mining.onSleep });
        assert.equal(r3.code, 0, r3.screen);
        assert.deepEqual(await pw.record(), record);
        assert.equal(payoutSends(pw).length, 2);
        assert.equal(signatures(r3.world), 0, r3.screen);
      });
    });
  }

  const stillWaits: ReadonlyArray<readonly [string, (pw: PayoutWorld, tx: SentTransaction) => void, PayoutMining]> = [
    ['its chain id present and another chain', (pw, tx) => showChain(pw, tx, 'other'), {}],
    ['its chain id absent and another sender', (pw, tx) => void Object.assign(answerFor(pw, tx), { chainId: undefined, from: STRANGER.address }), {}],
    ['its chain id absent and another nonce', (pw, tx) => void Object.assign(answerFor(pw, tx), { chainId: undefined, nonce: toHex(tx.nonce + 1n) }), {}],
    ['its chain id absent and another recipient', (pw, tx) => void Object.assign(answerFor(pw, tx), { chainId: undefined, to: SET.positions }), {}],
    ['its chain id absent and another value', (pw, tx) => void Object.assign(answerFor(pw, tx), { chainId: undefined, value: toHex(1) }), {}],
    [
      'its chain id absent and another calldata',
      (pw, tx) => void Object.assign(answerFor(pw, tx), { chainId: undefined, input: encodeFunctionData({ abi: FAKE_ABI.MARKETS, functionName: 'settleMarket', args: [2n] }) }),
      {},
    ],
    ['its chain id absent and its receipt not in a final block', (pw, tx) => showChain(pw, tx, 'absent'), { finalize: () => false }],
  ];
  for (const [what, change, m] of stillWaits) {
    it(`settle-1 read back with ${what}: it still waits in flight at each pass, and nothing is signed, sent or counted`, async () => {
      await withPayout(async (pw) => {
        tuesday(pw);
        const start = (await pw.readState()).nonce;
        await assertStillWaits(pw, readBackChanged(pw, (tx) => change(pw, tx), m), start);
      });
    });
  }
});

/** The refusal of a settle whose market is closed, as the markets contract names it. */
const ALREADY_SETTLED = 'OspexMarkets__AlreadySettled';

/** The sides as the positions contract numbers them: A, the side of the fixture's bettor and of the stranger's fill; B, the maker's. */
const SIDES = { A: 0, B: 1 } as const;

/** The bettor's claim of the fixture of Tue 12/8: its debt's id, and its record's key in the fake. */
const BETTOR_CLAIM = { id: `claim-${CLAIM.market}-${BETTOR.address}-${CLAIM.side}`, key: `${CLAIM.market}:${BETTOR.address.toLowerCase()}:${SIDES.A}` } as const;

/** Settle-1's debt id. */
const SETTLE_ID = `settle-${CLAIM.market}`;

/** The calldata of the bettor's claim: the census makes its call at a final block, and a send's check at the latest block. */
const BETTOR_CALL = encodeFunctionData({ abi: PAYOUT_ABI.POSITIONS, functionName: 'claimPositionFor', args: [CLAIM.market, BETTOR.address, SIDES.A] });

/** The calldata of settle-1, whose call a send's check makes at the latest block. */
const SETTLE_CALL = encodeFunctionData({ abi: FAKE_ABI.MARKETS, functionName: 'settleMarket', args: [CLAIM.market] });

/** A stranger's winning claim on market 1 beside the bettor's: its fill's block, what it pays, and its record's key in the fake. */
const STRANGER_CLAIM = { block: PAYOUT_DEPLOY + 2n, payout: 5_000n, key: `${CLAIM.market}:${STRANGER.address.toLowerCase()}:${SIDES.A}` } as const;

/** How far finality moves from the census's final block, on or back. */
const FINALITY_STEP = 10n;

/** The seconds between two blocks, to give a block that finality moves to its time. */
const BLOCK_SECONDS = 2n;

/** The code a pass ends with on the error path, after P10. */
const FAILED = 2;

/** The place of R6's block, to read an R6 line at whichever block. */
const BLOCK_PLACE = '\u0000';

/** How a request's block begins when it names the block by its number, and not by a tag such as latest. */
const NUMBER_PREFIX = '0x';

/** A refused debt's first strike, as the state counts it. */
const FIRST_STRIKE = 1;

/** Each strike a refused debt takes, from the first to the one that holds it. */
const STRIKES = Array.from({ length: STRIKES_TO_HOLD }, (_, i) => FIRST_STRIKE + i);

/** The bettor's claim's answers at a final block that prove no absence of it: refusals outside the ones that name nothing owed, and one no name reads. */
const CLAIM_NEITHER = ['MarketShort', 'NotSettled', 'unknown'] as const;

/** Bytes a claim's call answers with that are not a payout. */
const NOT_A_PAYOUT: Hex = '0x1234';

/** The latest block's refusals of a claim that name nothing owed: the fake's answer and the contract's name for it. */
const CLAIM_REFUSALS = [
  { answer: 'NoPayout', name: 'OspexPositions__NoPayout' },
  { answer: 'AlreadyClaimed', name: 'OspexPositions__AlreadyClaimed' },
] as const;

/** The latest block's NoPayout for the bettor's claim: the refusal the cases use when the refusal is not what they vary. */
const [NO_PAYOUT] = CLAIM_REFUSALS;

/** A debt the latest block refuses while a final block shows it owed: its id, the refusal's name, its call's calldata, and the sentence its hold tells. */
interface Refused {
  id: string;
  refusal: string;
  call: Hex;
  told: (reason: string) => string;
}

/** Whether a request is an eth_call made at the latest block, named by its number, with this calldata. */
function callAtLatest(pw: PayoutWorld, method: string, params: unknown[], data: Hex): boolean {
  return method === 'eth_call' && params[1] === toHex(pw.e.chain.latest) && (params[0] as { data?: string }).data?.toLowerCase() === data.toLowerCase();
}

/** The block each eth_call of this calldata named, from request `from` on, in order: `number <n>`, or `hash <n>` for a block named by its hash. */
function namedBlocks(pw: PayoutWorld, data: Hex, from = 0): string[] {
  return pw.e.chain.requests.slice(from).flatMap(({ method, params }) => {
    if (method !== 'eth_call' || (params[0] as { data?: string }).data?.toLowerCase() !== data.toLowerCase()) return [];
    const at = params[1];
    if (typeof at === 'string') return [at.startsWith(NUMBER_PREFIX) ? `number ${BigInt(at)}` : at];
    const hash = (at as { blockHash?: string }).blockHash?.toLowerCase();
    const block = [...pw.e.chain.blocks.values()].find((b) => b.hash === hash);
    return [`hash ${block?.number ?? 'none'}`];
  });
}

/** Game 431 as a sentence names it, by the names the games set holds. */
function gameOf(pw: PayoutWorld): string {
  const g = pw.e.chain.games.get(GAME);
  assert.ok(g !== undefined);
  return W.PAYOUT_PARTS.game(String(GAME), g.away, g.home);
}

/** How many of the record's lines are R6 for this debt, refusal and strike, at whichever block. */
function r6Count(lines: readonly string[], id: string, refusal: string, k: string): number {
  const [head = '', tail = ''] = R.R6('', id, BLOCK_PLACE, refusal, k).split(BLOCK_PLACE);
  return lines.filter((l) => untimed(l).startsWith(head) && untimed(l).endsWith(tail)).length;
}

/** The fixture of Tue 12/8 with market 1 already settled to the home side: the census at a final block lists the bettor's claim. */
function claimOwed(pw: PayoutWorld): void {
  tuesday(pw);
  const m = pw.e.chain.markets.get(CLAIM.market);
  assert.ok(m !== undefined);
  m.status = SOURCE.closed;
  m.outcome = SOURCE.home;
}

/** The bettor's claim owed at the final block and at every other but the latest, which refuses it with `refusal`; `beside` owes more at every block. */
function claimRefused(pw: PayoutWorld, refusal: (typeof CLAIM_REFUSALS)[number], beside: () => void = () => undefined): Refused {
  claimOwed(pw);
  beside();
  answerAtLatest(pw, BETTOR_CLAIM.key, refusal.answer);
  return { id: BETTOR_CLAIM.id, refusal: refusal.name, call: BETTOR_CALL, told: (reason) => W.PAYOUT_TELL.P2(usdc(CLAIM.payout), BETTOR.address, String(CLAIM.market), gameOf(pw), reason, BETTOR_CLAIM.id) };
}

/** Settle-1 owed at the final block, market 1 open on a scored game, while exactly the latest block shows it closed and its settle answers AlreadySettled. */
function settleRefused(pw: PayoutWorld): Refused {
  market(pw, CLAIM.market);
  pw.e.chain.stage(pw.e.chain.latest, settleMarketOne);
  return { id: SETTLE_ID, refusal: ALREADY_SETTLED, call: SETTLE_CALL, told: (reason) => W.PAYOUT_TELL.P1(String(CLAIM.market), gameOf(pw), reason) };
}

/** Each red's debt: the bettor's claim under each refusal that names nothing owed, and settle-1 under AlreadySettled. */
const REFUSED: ReadonlyArray<readonly [string, (pw: PayoutWorld) => Refused]> = [
  ...CLAIM_REFUSALS.map((r) => [`the bettor's claim owed at the final block, the latest block answering ${r.answer}`, (pw: PayoutWorld) => claimRefused(pw, r)] as const),
  ['settle-1 open on a scored game at the final block, the latest block answering AlreadySettled', settleRefused],
];

/** At the latest block's call of the debt, once and before it is answered: finality set to block `to`. */
function atLatestCheck(pw: PayoutWorld, call: Hex, to: bigint): void {
  const inner = pw.e.chain.intercept;
  let done = false;
  pw.e.chain.intercept = (method, params) => {
    if (!done && callAtLatest(pw, method, params, call)) {
      done = true;
      const census = pw.e.chain.blocks.get(pw.e.chain.finalized);
      assert.ok(census !== undefined);
      pw.e.chain.final(to, census.timestamp + (to - census.number) * BLOCK_SECONDS);
    }
    return inner?.(method, params);
  };
}

/** Market 1 settled to the home side in a state, as the markets contract leaves it. */
function settleMarketOne(state: ChainState): void {
  const m = state.markets.get(CLAIM.market);
  assert.ok(m !== undefined);
  m.status = SOURCE.closed;
  m.outcome = SOURCE.home;
}

/** Game 431 with a status other than Scored in a state. */
function notEnded(state: ChainState): void {
  const g = state.games.get(GAME);
  assert.ok(g !== undefined);
  g.status = NOT_ENDED_STATUS;
}

/**
 * One pass over a debt the latest block refuses and a fresh final block past the census's shows still owed: R6 under
 * the latest block's refusal, strike 1 and no hold, the call made again at the fresh block, and nothing signed or sent.
 */
async function assertStruckAtFresh(pw: PayoutWorld, refused: Refused, fresh: bigint): Promise<void> {
  const latest = pw.e.chain.latest;
  const r = await pw.payout([]);
  assert.equal(r.code, 0, r.screen);
  const lines = await pw.record();
  const shown = lines.join('\n');
  assert.equal(count(lines, R.R6('', refused.id, latest.toString(), refused.refusal, String(FIRST_STRIKE))), 1, shown);
  const state = await pw.readState();
  assert.equal(state.strikes[refused.id]?.count, FIRST_STRIKE, shown);
  assert.equal(state.held[refused.id], undefined, shown);
  const calls = namedBlocks(pw, refused.call);
  assert.equal(calls[calls.indexOf(`number ${latest}`) + 1], `hash ${fresh}`, calls.join(', '));
  assert.equal(signatures(r.world), 0, r.screen);
  assert.deepEqual(payoutSends(pw), []);
}

/** A fake node's answer to one request: a result, an error, or a reply such as none. */
type Answer = NonNullable<ReturnType<NonNullable<FakeChain['intercept']>>>;

/** The debt's call at block `number`, under either name for it, answered with `answer`; at every other block as before. */
function answeredAt(pw: PayoutWorld, call: Hex, number: bigint, answer: Answer): void {
  const inner = pw.e.chain.intercept;
  pw.e.chain.intercept = (method, params) => {
    const at = params[1];
    const named = typeof at === 'object' && at !== null ? (at as { blockHash?: string }).blockHash === pw.e.chain.blocks.get(number)?.hash : at === toHex(number);
    const asked = method === 'eth_call' && (params[0] as { data?: string }).data?.toLowerCase() === call.toLowerCase();
    return named && asked ? answer : inner?.(method, params);
  };
}

/**
 * The node silent at the debt's call at a block named by its hash, when no other eth_call came between it and the
 * latest block's call of it, until `stop` is called: the read made again right after the latest block's refusal.
 * The census's reads are answered as before.
 */
function rereadSilent(pw: PayoutWorld, call: Hex): { stop: () => void } {
  const inner = pw.e.chain.intercept;
  let on = true;
  let checked = false;
  pw.e.chain.intercept = (method, params) => {
    if (method === 'eth_call') {
      if (callAtLatest(pw, method, params, call)) checked = true;
      else if (on && checked && callAtHash(method, params, call)) return { reply: { drop: true } };
      else checked = false;
    }
    return inner?.(method, params);
  };
  return { stop: () => void (on = false) };
}

/** Seams that stop a run after `step` of the first commit whose state gives the debt `count` strikes. */
function stopAtStrike(pw: PayoutWorld, step: DurableStep, id: string, count: number): Seams {
  let closing = false;
  let stopped = false;
  return {
    afterDurable: (s) => {
      if (stopped) return;
      if (s === 'journal') closing = (JSON.parse(readFileSync(join(pw.state, FILES.journal), 'utf8')) as PayoutState).strikes[id]?.count === count;
      if (closing && s === step) {
        stopped = true;
        throw new Halt(STOPPED);
      }
    },
  };
}

/**
 * The first pass over a refused debt: R6 at the latest block with the refusal and strike 1, the debt's call made at the
 * latest block's number and then again at the final block by its hash, and nothing signed, sent or told.
 */
async function assertFirstStrike(pw: PayoutWorld, refused: Refused): Promise<void> {
  const final = pw.e.chain.finalized;
  const latest = pw.e.chain.latest;
  const from = pw.e.chain.requests.length;
  const r = await pw.payout([]);
  assert.equal(r.code, 0, r.screen);
  const lines = await pw.record();
  const shown = lines.join('\n');
  assert.equal(count(lines, R.R6('', refused.id, latest.toString(), refused.refusal, String(FIRST_STRIKE))), 1, shown);
  assert.equal((await pw.readState()).strikes[refused.id]?.count, FIRST_STRIKE, shown);
  const calls = namedBlocks(pw, refused.call, from);
  const check = calls.indexOf(`number ${latest}`);
  assert.ok(check !== -1, calls.join(', '));
  assert.equal(calls[check + 1], `hash ${final}`, calls.join(', '));
  assert.equal(signatures(r.world), 0, r.screen);
  assert.deepEqual(payoutSends(pw), []);
  assert.deepEqual(pw.told, []);
}

/**
 * Two passes over a refused debt, then two more: held at the second with R7 and its one sentence, each R6 once at the
 * latest block, the passes after the hold quiet, nothing signed or sent, and the nonce and the fees as they were.
 */
async function assertHeldAlone(pw: PayoutWorld, refused: Refused): Promise<void> {
  const before = await pw.readState();
  const latest = pw.e.chain.latest.toString();
  const runs = [await pw.payout([]), await pw.payout([])];
  for (const r of runs) assert.equal(r.code, 0, r.screen);
  const held = await pw.record();
  const shown = held.join('\n');
  assert.ok((await pw.readState()).held[refused.id] !== undefined, shown);
  assert.equal(count(held, R.R7('', refused.id)), 1, shown);
  for (const k of STRIKES) assert.equal(count(held, R.R6('', refused.id, latest, refused.refusal, String(k))), 1, shown);
  assert.deepEqual(
    pw.told.map((t) => t.input),
    [refused.told(W.PAYOUT_PARTS.refusedBefore(refused.refusal))],
  );
  runs.push(await pw.payout([]), await pw.payout([]));
  assert.deepEqual(await pw.record(), held);
  assert.equal(pw.told.length, 1);
  for (const r of runs) {
    assert.equal(r.code, 0, r.screen);
    assert.equal(signatures(r.world), 0, r.screen);
  }
  assert.deepEqual(payoutSends(pw), []);
  const after = await pw.readState();
  assert.equal(after.nonce, before.nonce);
  assert.deepEqual(after.fees, before.fees);
}

describe('a debt the latest block refuses as not owed while a final block still shows it owed', () => {
  for (const [what, refusedIn] of REFUSED) {
    it(`red: ${what}: the first pass reads it again at the final block, strikes it and writes R6`, async () => {
      await withPayout(async (pw) => assertFirstStrike(pw, refusedIn(pw)));
    });

    it(`red: ${what}: the second pass holds it with R7 and its sentence once; later passes are quiet, and nothing is signed, sent or counted`, async () => {
      await withPayout(async (pw) => assertHeldAlone(pw, refusedIn(pw)));
    });
  }

  it("other debts go on: the bettor's refused claim is struck and held while the stranger's claim is sent and paid once, and only its receipt is counted", async () => {
    await withPayout(async (pw) => {
      const refusedClaim = claimRefused(pw, NO_PAYOUT, () => {
        pw.fake.fill(CLAIM.market, STRANGER_CLAIM.block, MAKER.address, SIDES.B, STRANGER.address, SIDES.A, { taker: STRANGER_CLAIM.payout });
        pw.fake.held.set(CLAIM.market, CLAIM.payout + STRANGER_CLAIM.payout);
      });
      const start = (await pw.readState()).nonce;
      const mining = miningFinals(pw);
      const r1 = await pw.payout([], { onSleep: mining.onSleep });
      nextHead(pw);
      answerAtLatest(pw, BETTOR_CLAIM.key, NO_PAYOUT.answer);
      const r2 = await pw.payout([], { onSleep: mining.onSleep });
      for (const r of [r1, r2]) assert.equal(r.code, 0, r.screen);
      const lines = await pw.record();
      const shown = lines.join('\n');
      for (const k of STRIKES) assert.equal(r6Count(lines, refusedClaim.id, refusedClaim.refusal, String(k)), 1, shown);
      const state = await pw.readState();
      assert.ok(state.held[refusedClaim.id] !== undefined, shown);
      const sends = payoutSends(pw);
      const [paid] = sends;
      assert.ok(paid !== undefined && sends.length === 1, shown);
      assert.equal(signatures(r1.world) + signatures(r2.world), 1, shown);
      const p = finalOf(pw, mining, paid.hash);
      assert.equal(count(lines, R.R4('', String(CLAIM.market), STRANGER.address, CLAIM.side, p.final.toString(), usdc(STRANGER_CLAIM.payout), pol(p.fee))), 1, shown);
      assert.equal(pw.e.chain.positions.get(STRANGER_CLAIM.key)?.claimed, true);
      assert.equal(pw.e.chain.positions.get(BETTOR_CLAIM.key)?.claimed, false);
      assert.equal(state.nonce, start + 1, shown);
      assertFeesOnce(pw, mining, state, sends);
      assertLinesOnce(lines, sends);
      assert.deepEqual(
        pw.told.map((t) => t.input),
        [refusedClaim.told(W.PAYOUT_PARTS.refusedBefore(refusedClaim.refusal))],
      );
    });
  });

  it("control: the final block and the latest block both show the bettor's claim paid and market 1 closed: nothing is listed, signed, sent, struck or told", async () => {
    await withPayout(async (pw) => {
      claimOwed(pw);
      const position = pw.e.chain.positions.get(BETTOR_CLAIM.key);
      assert.ok(position !== undefined);
      position.claimed = true;
      pw.fake.held.set(CLAIM.market, 0n);
      const r = await pw.payout([]);
      assert.equal(r.code, 0, r.screen);
      assert.equal(signatures(r.world), 0, r.screen);
      assert.deepEqual(payoutSends(pw), []);
      assert.deepEqual(await pw.record(), []);
      assert.deepEqual((await pw.readState()).strikes, {});
      assert.deepEqual(pw.told, []);
    });
  });

  it("control: the final block and the latest block both show the bettor's claim payable: one payment, as before, and no strike", async () => {
    await withPayout(async (pw) => {
      claimOwed(pw);
      const start = (await pw.readState()).nonce;
      const mining = miningFinals(pw);
      const r = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r.code, 0, r.screen);
      const lines = await pw.record();
      const shown = lines.join('\n');
      const sends = payoutSends(pw);
      const [paid] = sends;
      assert.ok(paid !== undefined && sends.length === 1, shown);
      assert.equal(signatures(r.world), 1, r.screen);
      const p = finalOf(pw, mining, paid.hash);
      assert.equal(count(lines, R.R4('', String(CLAIM.market), BETTOR.address, CLAIM.side, p.final.toString(), usdc(CLAIM.payout), pol(p.fee))), 1, shown);
      const state = await pw.readState();
      assert.deepEqual(state.strikes, {}, shown);
      assert.equal(state.nonce, start + 1, shown);
      assertFeesOnce(pw, mining, state, sends);
      assertLinesOnce(lines, sends);
      assert.deepEqual(pw.told, []);
    });
  });

  it("a refusal that clears before the second strike: R6 at strike 1, then the bettor's claim is paid as usual and its strike is cleared", async () => {
    await withPayout(async (pw) => {
      const refusedClaim = claimRefused(pw, NO_PAYOUT);
      const mining = miningFinals(pw);
      const r1 = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r1.code, 0, r1.screen);
      assert.equal(r6Count(await pw.record(), refusedClaim.id, refusedClaim.refusal, String(FIRST_STRIKE)), 1, (await pw.record()).join('\n'));
      nextHead(pw);
      const r2 = await pw.payout([], { onSleep: mining.onSleep });
      assert.equal(r2.code, 0, r2.screen);
      const lines = await pw.record();
      const shown = lines.join('\n');
      const sends = payoutSends(pw);
      const [paid] = sends;
      assert.ok(paid !== undefined && sends.length === 1, shown);
      const p = finalOf(pw, mining, paid.hash);
      assert.equal(count(lines, R.R4('', String(CLAIM.market), BETTOR.address, CLAIM.side, p.final.toString(), usdc(CLAIM.payout), pol(p.fee))), 1, shown);
      assert.equal(r6Count(lines, refusedClaim.id, refusedClaim.refusal, String(STRIKES_TO_HOLD)), 0, shown);
      const state = await pw.readState();
      assert.equal(state.strikes[refusedClaim.id], undefined, shown);
      assert.equal(state.held[refusedClaim.id], undefined, shown);
      assertFeesOnce(pw, mining, state, sends);
      assert.deepEqual(pw.told, []);
    });
  });

  it("finality moves on after the census: the owner claims, the latest block answers AlreadyClaimed, and a fresh final block past the census's shows no debt: read there, with no strike", async () => {
    await withPayout(async (pw) => {
      claimOwed(pw);
      const census = pw.e.chain.finalized;
      const latest = pw.e.chain.latest;
      const fresh = census + FINALITY_STEP;
      pw.e.chain.changeFrom(fresh, (state) => claimed(state, CLAIM.market, BETTOR.address, SIDES.A));
      atLatestCheck(pw, BETTOR_CALL, fresh);
      const r = await pw.payout([]);
      assert.equal(r.code, 0, r.screen);
      assert.deepEqual(await pw.record(), []);
      assert.deepEqual((await pw.readState()).strikes, {});
      assert.deepEqual(pw.told, []);
      assert.equal(signatures(r.world), 0, r.screen);
      assert.deepEqual(namedBlocks(pw, BETTOR_CALL), [`hash ${census}`, `number ${latest}`, `hash ${fresh}`]);
    });
  });

  it('a final reread that fails is never taken as no debt: the pass ends with R16 and no strike; with the node answering, the next pass strikes it', async () => {
    await withPayout(async (pw) => {
      const refusedClaim = claimRefused(pw, NO_PAYOUT);
      const reread = rereadSilent(pw, BETTOR_CALL);
      const r1 = await pw.payout([]);
      assert.equal(r1.code, 0, r1.screen);
      const first = await pw.record();
      assert.equal(first.filter(isSilentLine).length, 1, first.join('\n'));
      assert.equal(r6Count(first, refusedClaim.id, refusedClaim.refusal, String(FIRST_STRIKE)), 0, first.join('\n'));
      const silent = await pw.readState();
      assert.deepEqual(silent.strikes, {});
      assert.equal(silent.silent.count, 1);
      reread.stop();
      const r2 = await pw.payout([]);
      assert.equal(r2.code, 0, r2.screen);
      const lines = await pw.record();
      assert.equal(r6Count(lines, refusedClaim.id, refusedClaim.refusal, String(FIRST_STRIKE)), 1, lines.join('\n'));
      assert.equal((await pw.readState()).strikes[refusedClaim.id]?.count, FIRST_STRIKE);
      assert.deepEqual(payoutSends(pw), []);
      assert.deepEqual(pw.told, []);
    });
  });

  it("a fresh final block behind the census's proves nothing: the pass ends on the error path with P10, and the debt is neither struck nor skipped quietly", async () => {
    await withPayout(async (pw) => {
      const refusedClaim = claimRefused(pw, NO_PAYOUT);
      atLatestCheck(pw, BETTOR_CALL, pw.e.chain.finalized - FINALITY_STEP);
      const r = await pw.payout([]);
      assert.equal(r.code, FAILED, r.screen);
      const lines = await pw.record();
      assert.equal(r6Count(lines, refusedClaim.id, refusedClaim.refusal, String(FIRST_STRIKE)), 0, lines.join('\n'));
      assert.deepEqual((await pw.readState()).strikes, {});
      assert.deepEqual(
        pw.told.map((t) => t.input),
        [W.PAYOUT_TELL.P10],
      );
      assert.deepEqual(payoutSends(pw), []);
    });
  });

  it("finality moves on after the census for settle-1: market 1 is settled, and the latest block and a fresh final block past the census's both answer AlreadySettled: read there, with no strike", async () => {
    await withPayout(async (pw) => {
      market(pw, CLAIM.market);
      const latest = pw.e.chain.latest;
      const fresh = pw.e.chain.finalized + FINALITY_STEP;
      pw.e.chain.changeFrom(fresh, settleMarketOne);
      atLatestCheck(pw, SETTLE_CALL, fresh);
      const r = await pw.payout([]);
      assert.equal(r.code, 0, r.screen);
      assert.deepEqual(await pw.record(), []);
      assert.deepEqual((await pw.readState()).strikes, {});
      assert.deepEqual(pw.told, []);
      assert.equal(signatures(r.world), 0, r.screen);
      assert.deepEqual(payoutSends(pw), []);
      assert.deepEqual(namedBlocks(pw, SETTLE_CALL), [`number ${latest}`, `hash ${fresh}`]);
    });
  });

  it("a claim that pays 0 at a fresh final block is no debt: the latest block answers NoPayout, and finality moves on to a block where the claim pays 0: read there, with no strike", async () => {
    await withPayout(async (pw) => {
      const refusedClaim = claimRefused(pw, NO_PAYOUT);
      const latest = pw.e.chain.latest;
      const fresh = pw.e.chain.finalized + FINALITY_STEP;
      pw.e.chain.changeFrom(fresh, (state) => state.claimAnswers.set(BETTOR_CLAIM.key, 0n));
      atLatestCheck(pw, BETTOR_CALL, fresh);
      const r = await pw.payout([]);
      assert.equal(r.code, 0, r.screen);
      const lines = await pw.record();
      for (const k of STRIKES) assert.equal(r6Count(lines, refusedClaim.id, refusedClaim.refusal, String(k)), 0, lines.join('\n'));
      const state = await pw.readState();
      assert.deepEqual(state.strikes, {});
      assert.equal(state.held[refusedClaim.id], undefined);
      const calls = namedBlocks(pw, BETTOR_CALL);
      assert.equal(calls[calls.indexOf(`number ${latest}`) + 1], `hash ${fresh}`, calls.join(', '));
      assert.equal(signatures(r.world), 0, r.screen);
      assert.deepEqual(payoutSends(pw), []);
    });
  });

  for (const answer of CLAIM_NEITHER) {
    it(`a fresh final block that proves no absence, the bettor's claim answering ${answer} there: struck under the latest block's NoPayout, and nothing signed or sent`, async () => {
      await withPayout(async (pw) => {
        const refusedClaim = claimRefused(pw, NO_PAYOUT);
        const fresh = pw.e.chain.finalized + FINALITY_STEP;
        pw.e.chain.changeFrom(fresh, (state) => state.claimAnswers.set(BETTOR_CLAIM.key, answer));
        atLatestCheck(pw, BETTOR_CALL, fresh);
        await assertStruckAtFresh(pw, refusedClaim, fresh);
      });
    });
  }

  it("a fresh final block that proves no absence of settle-1, game 431 not ended there: struck under the latest block's AlreadySettled, and nothing signed or sent", async () => {
    await withPayout(async (pw) => {
      const refusedSettle = settleRefused(pw);
      const fresh = pw.e.chain.finalized + FINALITY_STEP;
      pw.e.chain.changeFrom(fresh, notEnded);
      atLatestCheck(pw, SETTLE_CALL, fresh);
      await assertStruckAtFresh(pw, refusedSettle, fresh);
    });
  });

  it('claim bytes a final block answers that are not a payout prove nothing: the pass ends on the error path with P10, and the claim is neither struck nor skipped quietly', async () => {
    await withPayout(async (pw) => {
      const refusedClaim = claimRefused(pw, NO_PAYOUT);
      const fresh = pw.e.chain.finalized + FINALITY_STEP;
      atLatestCheck(pw, BETTOR_CALL, fresh);
      answeredAt(pw, BETTOR_CALL, fresh, { result: NOT_A_PAYOUT });
      const r = await pw.payout([]);
      assert.equal(r.code, FAILED, r.screen);
      const lines = await pw.record();
      assert.equal(r6Count(lines, refusedClaim.id, refusedClaim.refusal, String(FIRST_STRIKE)), 0, lines.join('\n'));
      assert.deepEqual((await pw.readState()).strikes, {});
      assert.deepEqual(
        pw.told.map((t) => t.input),
        [W.PAYOUT_TELL.P10],
      );
      assert.deepEqual(payoutSends(pw), []);
    });
  });

  for (const k of STRIKES) {
    for (const step of STEPS) {
      it(`a run stopped after the ${step} of the commit of strike ${k} of the bettor's claim: the next starts write each R6 and R7 once, tell P2 once, and sign, send and count nothing`, async () => {
        await withPayout(async (pw) => {
          const refusedClaim = claimRefused(pw, NO_PAYOUT);
          const before = await pw.readState();
          const latest = pw.e.chain.latest.toString();
          const runs: PayoutRun[] = [];
          for (let pass = 1; pass < k; pass++) runs.push(await pw.payout([]));
          const stopped = await pw.payout([], { seams: stopAtStrike(pw, step, refusedClaim.id, k) });
          assert.equal(stopped.code, STOPPED, stopped.screen);
          runs.push(await pw.payout([]), await pw.payout([]));
          for (const r of runs) assert.equal(r.code, 0, r.screen);
          const lines = await pw.record();
          const shown = lines.join('\n');
          assert.ok((await pw.readState()).held[refusedClaim.id] !== undefined, shown);
          assert.equal(count(lines, R.R7('', refusedClaim.id)), 1, shown);
          for (const strike of STRIKES) assert.equal(count(lines, R.R6('', refusedClaim.id, latest, refusedClaim.refusal, String(strike))), 1, shown);
          assert.equal(new Set(lines).size, lines.length, shown);
          assert.deepEqual(
            pw.told.map((t) => t.input),
            [refusedClaim.told(W.PAYOUT_PARTS.refusedBefore(refusedClaim.refusal))],
          );
          assert.equal([...runs, stopped].reduce((n, r) => n + signatures(r.world), 0), 0);
          assert.deepEqual(payoutSends(pw), []);
          const after = await pw.readState();
          assert.equal(after.nonce, before.nonce);
          assert.deepEqual(after.fees, before.fees);
        });
      });
    }
  }
});
