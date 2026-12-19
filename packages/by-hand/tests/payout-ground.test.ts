// The ground the payout tests stand on. The fake chain answers a request from the state of the block it names, under
// each of that block's names, and a signature is counted apart from a send. Then three reads of the payout command, each
// made at one block while another block would answer otherwise: a paid claim's effect, the key's POL and the key's code.

import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, encodeFunctionData, parseAbi, toHex, type Address, type Hex } from 'viem';
import { Halt } from '../src/context.js';
import { accountIn, type ChainState } from './fake-chain.js';
import { STRANGER } from './keys.js';
import { claimed, ROLE_IDS } from './payout-chain.js';
import {
  BETTOR,
  countsOf,
  GAME,
  MAKER,
  nextHead,
  PAYOUT,
  PAYOUT_DEPLOY,
  payoutMining,
  payoutSends,
  POL,
  SET,
  SOURCE,
  STOPPED,
  tuesday,
  withPayout,
  type Counts,
  type PayoutWorld,
} from './payout-world.js';

/** The calls the payout command makes, as the contracts' sources write them. */
const CALLS = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function nonces(address owner) view returns (uint256)',
  'function getCredit(address account) view returns (uint256)',
  'function getGameStatus(uint256 gameId) view returns (uint8)',
  'function s_sender() view returns (address)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function marketCount() view returns (uint256)',
  'function getMarket(uint256 marketId) view returns ((uint256 gameId, address scorer, int32 lineTicks, uint8 status, uint8 outcome))',
  'function settleMarket(uint256 marketId)',
  'function getPosition(uint256 marketId, address user, uint8 side) view returns ((uint256 risk, uint256 profit, uint8 side, bool claimed))',
  'function s_heldTotal(uint256 marketId) view returns (uint256)',
  'function claimPositionFor(uint256 marketId, address account, uint8 side) returns (uint256 payout)',
]);

const MARKET = 1n;
const SIDE_A = 0;

/** What the bettor's claim of the fixture pays, in units, and what the stranger's beside it pays. */
const BETTOR_PAYOUT = 20_000n;
const STRANGER_PAYOUT = 5_000n;

/** The bettor's record in the fake. */
const BETTOR_RECORD = `${MARKET}:${BETTOR.address.toLowerCase()}:${SIDE_A}`;

/** One read the payout command makes of the node at a block: what it reads, and its request with the block's name in it. */
interface BlockRead {
  what: string;
  method: string;
  params: (block: unknown) => unknown[];
}

const ofKey = (what: string, method: string): BlockRead => ({ what, method, params: (block) => [PAYOUT.address, block] });
const ofCall = (what: string, to: Address, data: Hex): BlockRead => ({ what, method: 'eth_call', params: (block) => [{ to, data, from: PAYOUT.address }, block] });

const READS: readonly BlockRead[] = [
  ofKey("the key's POL", 'eth_getBalance'),
  ofKey("the key's code", 'eth_getCode'),
  ofKey("the key's nonce", 'eth_getTransactionCount'),
  ofCall("the key's USDC", SET.coin, encodeFunctionData({ abi: CALLS, functionName: 'balanceOf', args: [PAYOUT.address] })),
  ofCall("the key's permits", SET.coin, encodeFunctionData({ abi: CALLS, functionName: 'nonces', args: [PAYOUT.address] })),
  ofCall("the key's games credit", SET.games, encodeFunctionData({ abi: CALLS, functionName: 'getCredit', args: [PAYOUT.address] })),
  ofCall("the relay's sender", SET.relay, encodeFunctionData({ abi: CALLS, functionName: 's_sender' })),
  ofCall("the timelock's role", SET.timelock, encodeFunctionData({ abi: CALLS, functionName: 'hasRole', args: [ROLE_IDS.PROPOSER_ROLE, PAYOUT.address] })),
  ofCall("the game's status", SET.games, encodeFunctionData({ abi: CALLS, functionName: 'getGameStatus', args: [GAME] })),
  ofCall('the market count', SET.markets, encodeFunctionData({ abi: CALLS, functionName: 'marketCount' })),
  ofCall('the market', SET.markets, encodeFunctionData({ abi: CALLS, functionName: 'getMarket', args: [MARKET] })),
  ofCall("the settle's call", SET.markets, encodeFunctionData({ abi: CALLS, functionName: 'settleMarket', args: [MARKET] })),
  ofCall('the position', SET.positions, encodeFunctionData({ abi: CALLS, functionName: 'getPosition', args: [MARKET, BETTOR.address, SIDE_A] })),
  ofCall('the held total', SET.positions, encodeFunctionData({ abi: CALLS, functionName: 's_heldTotal', args: [MARKET] })),
  ofCall("the claim's call", SET.positions, encodeFunctionData({ abi: CALLS, functionName: 'claimPositionFor', args: [MARKET, BETTOR.address, SIDE_A] })),
];

/** Changes a state of the fixture so that every read of READS answers otherwise. */
function changeAll(state: ChainState): void {
  const key = PAYOUT.address.toLowerCase();
  Object.assign(accountIn(state, PAYOUT.address), { pol: 1n, coin: 2n, nonce: 3n });
  state.code.set(key, '0x6000');
  state.permits.set(key, 1n);
  state.credit.set(key, 1n);
  state.relaySender = PAYOUT.address;
  state.roles.set(ROLE_IDS.PROPOSER_ROLE, new Set([key]));
  state.games.get(GAME)!.status = SOURCE.scored + 1;
  const market = state.markets.get(MARKET)!;
  state.markets.set(MARKET + 1n, { ...market });
  market.status = SOURCE.closed;
  market.outcome = SOURCE.home;
  claimed(state, MARKET, BETTOR.address, SIDE_A);
}

/** The fake node's answer to one request, as text: its result, or its error. */
async function ask(pw: PayoutWorld, method: string, params: unknown[]): Promise<string> {
  const reply = await pw.e.chain.serve(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
  assert.ok('body' in reply, method);
  const { result, error } = reply.body as { result?: unknown; error?: unknown };
  return JSON.stringify(error ?? result);
}

/** A block by its number and by its hash, as a request names it. */
function namesOf(pw: PayoutWorld, number: bigint): unknown[] {
  const b = pw.e.chain.blocks.get(number);
  assert.ok(b !== undefined, `no block ${number}`);
  return [toHex(number), { blockHash: b.hash, requireCanonical: true }];
}

/** The answer to each read of READS at one block, asked under each of these names for it: the same under every one. */
async function answersUnder(pw: PayoutWorld, names: readonly unknown[]): Promise<string[]> {
  const answers: string[] = [];
  for (const read of READS) {
    const each = new Set<string>();
    for (const name of names) each.add(await ask(pw, read.method, read.params(name)));
    const [answer] = each;
    assert.ok(each.size === 1 && answer !== undefined, `${read.what}: ${[...each].join(' and ')}`);
    answers.push(answer);
  }
  return answers;
}

/** The reads whose answers differ between two blocks, by name. */
const differing = (a: readonly string[], b: readonly string[]): string[] => READS.filter((_, i) => a[i] !== b[i]).map((read) => read.what);

/** The fixture of Tue 12/8 with market 1 settled to the home side: the bettor's claim is owed, and the stranger's when asked for. */
function claimsOwed(pw: PayoutWorld, stranger = false): void {
  tuesday(pw);
  const market = pw.e.chain.markets.get(MARKET)!;
  market.status = SOURCE.closed;
  market.outcome = SOURCE.home;
  if (!stranger) return;
  pw.fake.fill(MARKET, PAYOUT_DEPLOY + 2n, MAKER.address, 1, STRANGER.address, SIDE_A, { taker: STRANGER_PAYOUT });
  pw.fake.held.set(MARKET, BETTOR_PAYOUT + STRANGER_PAYOUT);
}

/** The sentences told that begin with this text. */
const toldOf = (pw: PayoutWorld, start: string): string[] => pw.told.map((t) => t.input).filter((s) => s.startsWith(start));

const isPaid = (pw: PayoutWorld, owner: Address): boolean => pw.e.chain.positions.get(`${MARKET}:${owner.toLowerCase()}:${SIDE_A}`)?.claimed === true;

/** The record's lines that say a claim was paid. */
const paidLines = async (pw: PayoutWorld): Promise<string[]> => (await pw.record()).filter((l) => / side A: final at block \d+: paid .* USDC to its owner;/.test(l));

const NONE: Counts = { begun: 0, completed: 0, requests: 0, sends: 0 };
const ONE: Counts = { begun: 1, completed: 1, requests: 1, sends: 1 };
const TWO: Counts = { begun: 2, completed: 2, requests: 2, sends: 2 };

describe('the fake chain answers from the block a request names', () => {
  it('each read answers the same under every name of one block, and otherwise at another block whose state differs', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const chain = pw.e.chain;
      const final = ['finalized', 'safe', ...namesOf(pw, chain.finalized)];
      const latest = ['latest', ...namesOf(pw, chain.latest)];
      const fixture = await answersUnder(pw, final);
      assert.deepEqual(await answersUnder(pw, latest), fixture);
      chain.stage(chain.latest, changeAll);
      assert.deepEqual(await answersUnder(pw, final), fixture);
      assert.deepEqual(differing(fixture, await answersUnder(pw, latest)), READS.map((read) => read.what));
    });
  });

  it('a block the chain does not have, by its hash or its number, one past the head, or a tag it does not know: every read fails', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const ahead = pw.e.chain.latest + 1n;
      pw.e.chain.block(ahead, pw.e.chain.blocks.get(pw.e.chain.latest)!.timestamp + 2n);
      for (const name of [{ blockHash: `0x${'ee'.repeat(32)}`, requireCanonical: true }, ...namesOf(pw, ahead), toHex(ahead + 1n), 'earliest']) {
        for (const answer of await answersUnder(pw, [name])) assert.match(answer, /header not found/);
      }
      for (const answer of await answersUnder(pw, namesOf(pw, pw.e.chain.latest))) assert.doesNotMatch(answer, /header not found/);
    });
  });

  it("a mined claim shows from its block on: the blocks below it keep every answer, and only the claim's effects differ", async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      const chain = pw.e.chain;
      const below = [chain.finalized, chain.latest];
      const before = await answersUnder(pw, below.flatMap((n) => namesOf(pw, n)));
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      const [sent] = payoutSends(pw);
      assert.ok(sent !== undefined);
      const included = BigInt(chain.receipts.get(sent.hash)!.blockNumber as string);
      assert.ok(below.every((n) => n < included));
      assert.deepEqual(await answersUnder(pw, below.flatMap((n) => namesOf(pw, n))), before);
      const after = await answersUnder(pw, namesOf(pw, included));
      assert.deepEqual(differing(before, after), ["the key's nonce", 'the position', 'the held total', "the claim's call"]);
      assert.deepEqual(await answersUnder(pw, ['latest', 'finalized']), after);
    });
  });

  it("a change from a block on leaves the blocks below it; a state given to one block is that block's alone, and no later change reaches it", async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const chain = pw.e.chain;
      const pol = (amount: bigint) => (state: ChainState) => void (accountIn(state, PAYOUT.address).pol = amount);
      const balances = async (numbers: readonly bigint[]): Promise<string[]> => Promise.all(numbers.map((n) => ask(pw, 'eth_getBalance', [PAYOUT.address, toHex(n)])));
      const shown = (...amounts: bigint[]): string[] => amounts.map((a) => JSON.stringify(toHex(a)));
      const low = chain.latest;
      const [given, high] = [nextHead(pw), nextHead(pw)];
      chain.stage(given, pol(1n));
      assert.deepEqual(await balances([low, given, high]), shown(POL / 2n, 1n, POL / 2n));
      chain.changeFrom(high, pol(3n));
      assert.deepEqual(await balances([low, given, high]), shown(POL / 2n, 1n, 3n));
      chain.changeFrom(given, pol(4n));
      assert.deepEqual(await balances([low, given, high]), shown(POL / 2n, 1n, 4n));
      assert.deepEqual(await balances([nextHead(pw)]), shown(4n));
      assert.throws(() => chain.stage(chain.latest + 1n, pol(5n)), /has no block/);
    });
  });

  for (const [what, answer, counted, pending] of [
    ['answered', 'hash', true, 1n],
    ['whose answer was dropped', 'drop', true, 1n],
    ["whose answer was dropped, which the node's pending count leaves out", 'drop', false, 0n],
  ] as const) {
    it(`a send ${what}, in no block: the pending nonce is ${pending}, the latest block's is 0; once mined, both are 1`, async () => {
      await withPayout(async (pw) => {
        claimsOwed(pw);
        const chain = pw.e.chain;
        const nonces = async (): Promise<string[]> => [await ask(pw, 'eth_getTransactionCount', [PAYOUT.address, 'pending']), await ask(pw, 'eth_getTransactionCount', [PAYOUT.address, 'latest'])];
        chain.sendAnswer = answer;
        chain.countsPending = counted;
        await pw.payout([], { onSleep: payoutMining(pw, { include: () => false }) });
        assert.deepEqual(countsOf(pw), ONE);
        chain.sendAnswer = 'hash';
        chain.countsPending = true;
        assert.deepEqual(await nonces(), [JSON.stringify(toHex(pending)), '"0x0"']);
        const block = chain.blocks.get(nextHead(pw))!;
        pw.fake.mine(payoutSends(pw)[0]!, block);
        assert.deepEqual(await nonces(), ['"0x1"', '"0x1"']);
      });
    });
  }

  it('a log carries the hash the chain has for its block, after a replacement too', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const chain = pw.e.chain;
      const next = chain.latest + 2n;
      pw.fake.fill(MARKET, next, MAKER.address, 1, STRANGER.address, SIDE_A);
      const hashes = async (): Promise<string[]> => {
        const found = JSON.parse(await ask(pw, 'eth_getLogs', [{ address: SET.positions, topics: [], fromBlock: toHex(chain.finalized), toBlock: toHex(next) }])) as Array<{ blockHash: string }>;
        return found.map((l) => l.blockHash);
      };
      assert.equal(nextHead(pw), next);
      const first = chain.blocks.get(next)!.hash;
      assert.deepEqual(await hashes(), [first]);
      chain.reorg(next);
      const second = chain.blocks.get(next)!.hash;
      assert.notEqual(second, first);
      assert.deepEqual(await hashes(), [second]);
    });
  });
});

describe('a signature is counted apart from a send, over every run of a test', () => {
  const OTHER = { chainId: 137, to: SET.positions, nonce: 0, gas: 21_000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n } as const;

  it('signed and not sent, as the signed transaction is not the one prepared: one signature, no send', async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      const other = await STRANGER.signTransaction(OTHER);
      const r = await pw.payout([], { seams: { afterTransactionSignature: () => other } });
      assert.equal(r.code, 0, r.screen);
      assert.deepEqual(countsOf(pw), { ...NONE, begun: 1, completed: 1 });
    });
  });

  it("a test's own seam that stops the run after the signature: the signature is counted all the same, and no send", async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      const stop = (): never => {
        throw new Halt(STOPPED);
      };
      const r = await pw.payout([], { seams: { afterTransactionSignature: stop } });
      assert.equal(r.code, STOPPED, r.screen);
      assert.deepEqual(countsOf(pw), { ...NONE, begun: 1, completed: 1 });
    });
  });

  it('a settle and a claim, each signed and sent once: two of each', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.deepEqual(countsOf(pw), TWO);
      assert.equal(payoutSends(pw).length, 2);
    });
  });

  it('a run killed after its send, then the next: the second run adds to the first, and counts the next debt alone', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const mine = payoutMining(pw);
      const killed = (): never => {
        throw new Error('killed');
      };
      await pw.payout([], { onSleep: killed });
      assert.deepEqual(countsOf(pw), ONE);
      const r = await pw.payout([], { onSleep: mine });
      assert.equal(r.code, 0, r.screen);
      assert.deepEqual(countsOf(pw), TWO);
    });
  });

  it("a send by another account is counted, though it is none of the payout key's; one the node refuses is a request and no transaction", async () => {
    await withPayout(async (pw) => {
      const chain = pw.e.chain;
      const raw = await STRANGER.signTransaction(OTHER);
      await ask(pw, 'eth_sendRawTransaction', [raw]);
      assert.deepEqual(countsOf(pw), { ...NONE, requests: 1, sends: 1 });
      assert.deepEqual(payoutSends(pw), []);
      const inner = chain.intercept;
      chain.intercept = (method, params) => (method === 'eth_sendRawTransaction' ? { error: { code: -32000, message: 'busy' } } : inner?.(method, params));
      await ask(pw, 'eth_sendRawTransaction', [raw]);
      assert.deepEqual(countsOf(pw), { ...NONE, requests: 2, sends: 1 });
    });
  });
});

describe('a fee is counted on the UTC date of its inclusion block', () => {
  for (const [head, day] of [
    ['2026-12-02T23:59:49Z', '2026-12-02'],
    ['2026-12-02T23:59:50Z', '2026-12-03'],
  ] as const) {
    it(`the head at ${head} and the claim included 10 seconds later: counted on ${day}, by its hash, in wei`, async () => {
      await withPayout(async (pw) => {
        claimsOwed(pw);
        pw.e.chain.head(pw.e.chain.latest + 1n, BigInt(Date.parse(head)) / 1000n);
        const r = await pw.payout([], { onSleep: payoutMining(pw) });
        assert.equal(r.code, 0, r.screen);
        const [sent] = payoutSends(pw);
        assert.ok(sent !== undefined);
        const { fees } = await pw.readState();
        assert.deepEqual(Object.keys(fees), [day]);
        assert.deepEqual(fees[day]?.hashes, [sent.hash]);
        assert.equal(fees[day]?.spent, (pw.fake.gasUsed * pw.fake.effectiveGasPrice).toString());
      });
    });
  }
});

/** A pass that sends one claim and ends with it mined, in no final block. */
async function sendInFlight(pw: PayoutWorld): Promise<void> {
  const r = await pw.payout([], { onSleep: payoutMining(pw, { finalize: () => false }) });
  assert.equal(r.code, 0, r.screen);
  assert.notEqual((await pw.readState()).inFlight, null);
  assert.deepEqual(countsOf(pw), ONE);
}

/** Finality moved past the head, to a new block, with a later latest block: the final block's number. */
function finalPastHead(pw: PayoutWorld): bigint {
  const final = pw.e.chain.blocks.get(nextHead(pw))!;
  pw.e.chain.final(final.number, final.timestamp);
  assert.ok(nextHead(pw) > final.number);
  return final.number;
}

/** One pass that pays the bettor's claim and nothing else: one signature, one send, the claim's own call, nothing told to act on. */
async function assertOneClaim(pw: PayoutWorld): Promise<void> {
  const r = await pw.payout([], { onSleep: payoutMining(pw) });
  assert.equal(r.code, 0, r.screen);
  assert.deepEqual(countsOf(pw), ONE);
  const [sent] = payoutSends(pw);
  assert.ok(sent !== undefined);
  assert.equal(sent.to, SET.positions);
  const call = decodeFunctionData({ abi: CALLS, data: sent.input });
  assert.deepEqual([call.functionName, call.args], ['claimPositionFor', [MARKET, BETTOR.address, SIDE_A]]);
  assert.ok(isPaid(pw, BETTOR.address));
  assert.equal((await paidLines(pw)).length, 1);
  assert.deepEqual(toldOf(pw, '[ACTION]'), []);
  assert.deepEqual(refused, []);
}

describe('payout ground', () => {
  it('N1-block final: a claim in flight whose receipt is in a final block that does not show it claimed, while the latest block does: P7, no paid line, and nothing new signed or sent', async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      await sendInFlight(pw);
      const final = finalPastHead(pw);
      pw.e.chain.stage(final, (state) => {
        state.positions.get(BETTOR_RECORD)!.claimed = false;
        state.held.set(MARKET, BETTOR_PAYOUT);
      });
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      const [sent] = payoutSends(pw);
      assert.ok(sent !== undefined);
      assert.equal(toldOf(pw, `[ACTION] Payouts stopped: the claim ${sent.hash} is final, but its receipt does not show 0.02 USDC paid to ${BETTOR.address} alone.`).length, 1, r.screen);
      assert.deepEqual(await paidLines(pw), []);
      assert.deepEqual(countsOf(pw), ONE);
    });
  });

  it('N1-block control: a claim in flight that its final block shows claimed is resolved once, and the next debt is paid', async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw, true);
      await sendInFlight(pw);
      finalPastHead(pw);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.deepEqual(countsOf(pw), TWO);
      assert.ok(isPaid(pw, BETTOR.address) && isPaid(pw, STRANGER.address));
      assert.equal((await paidLines(pw)).length, 2);
      const state = await pw.readState();
      assert.equal(state.inFlight, null);
      assert.equal(state.nonce, 2);
      assert.deepEqual(toldOf(pw, '[ACTION]'), []);
    });
  });

  it("N5-block balance: the key's POL covers the most possible fee at the final block and not at the latest: P4, and nothing signed or sent", async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      pw.e.chain.stage(pw.e.chain.latest, (state) => void (accountIn(state, PAYOUT.address).pol = POL / 1000n));
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(toldOf(pw, '[ACTION] Payouts stopped: the settlement wallet holds 0.001 POL, less than the next payout').length, 1, r.screen);
      assert.deepEqual(countsOf(pw), NONE);
      assert.equal(isPaid(pw, BETTOR.address), false);
    });
  });

  it("N5-block control: the key's POL covers the most possible fee at both blocks: the one claim is signed, sent and paid", async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      await assertOneClaim(pw);
    });
  });

  it("N7-block code: code at the key's address at the final block and none at the latest: P6, and nothing signed or sent", async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      pw.e.chain.stage(pw.e.chain.finalized, (state) => state.code.set(PAYOUT.address.toLowerCase(), '0x6000'));
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(toldOf(pw, `[ACTION] Payouts stopped: the settlement wallet ${PAYOUT.address} has code, read at final block `).length, 1, r.screen);
      assert.deepEqual(countsOf(pw), NONE);
      assert.equal(isPaid(pw, BETTOR.address), false);
    });
  });

  it("N7-block control: no code at the key's address at either block, read at both: the one claim is signed, sent and paid", async () => {
    await withPayout(async (pw) => {
      claimsOwed(pw);
      const code = async (tag: string): Promise<string> => ask(pw, 'eth_getCode', [PAYOUT.address, tag]);
      assert.deepEqual([await code('finalized'), await code('latest')], ['"0x"', '"0x"']);
      await assertOneClaim(pw);
    });
  });
});
