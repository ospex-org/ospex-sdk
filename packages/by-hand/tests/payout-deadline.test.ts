import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { toFunctionSelector, type Abi } from 'viem';
import type { Seams } from '../src/context.js';
import { FILES, type DurableStep, type PayoutState } from '../src/payout-state.js';
import * as SETS from '../src/set.js';
import { PASSWORD } from './example.js';
import type { SendAnswer } from './fake-chain.js';
import {
  answerAtLatest,
  BETTOR,
  countsOf,
  market,
  PAYOUT,
  PAYOUT_DEPLOY,
  payoutMining,
  payoutSends,
  POL,
  SOURCE,
  STOPPED,
  stopAfterLine,
  tuesday,
  withPayout,
  type Counts,
  type PayoutRun,
  type PayoutWorld,
  type RunOptions,
} from './payout-world.js';
import { mining, runWith, scoredGame, settleArgs, withExample } from './runs.js';
import type { World } from './world.js';

/** The pass's one deadline: this long after it asks for its first final header. */
const DEADLINE_MS = 600_000;

/** How long before the deadline a control moves the clock to: more than every wait that follows it takes. */
const TIMELY_MS = 120_000;

/** Longer than the deadline: how far a command with no deadline is moved. */
const PAST_IT_MS = 2 * DEADLINE_MS;

/** What the deadline leaves a held answer: less than the context's timeout for a request. */
const HELD_MS = 500;

/** How long a held answer that comes in time is held. */
const SOON_MS = 20;

/** The longest sleep between two looks at a transaction, and an offset that leaves the last one shorter. */
const POLL_MS = 2000;
const OFFSET_MS = 1500;

/** The two lines of a pass that ends at its deadline, as they must read after their time. */
const R9 = (hash: string): string => `transaction ${hash}: this pass's ten-minute deadline passed; its final outcome is not yet recorded; read again at the next pass`;
const R21 = "this pass's ten-minute deadline passed; no transaction is now in flight; the pass sent nothing more";

/** What every line of an expiry says, and what the lines of a silent node, an unclear send and a halt say. */
const EXPIRY = /ten-minute deadline passed/;
const OTHER_ENDINGS = /the node did not answer|outcome unknown|stopped: /;

/** A sent line and a final line of either call. */
const SENT = /: sent 0x[0-9a-f]{64}, nonce /;
const FINAL = /: final at block /;

const STEPS: readonly DurableStep[] = ['journal', 'checkpoint', 'state'];

/** The width of a record line's time and the space after it. */
const TIME_WIDTH = '2026-12-02 03:05:00 '.length;
const untimed = (line: string): string => line.slice(TIME_WIDTH);

type Sleep = (ms: number) => void;

/** The state on disk while a run is stopped at a synchronous hook. */
const stateNow = (pw: PayoutWorld, file: string = FILES.state): PayoutState => JSON.parse(readFileSync(join(pw.state, file), 'utf8')) as PayoutState;

/** Moves the running pass's clock on to this long after the pass's start. */
function clockTo(pw: PayoutWorld, start: number, ms: number): void {
  assert.ok(pw.active !== null);
  pw.active.clock.ms = Math.max(pw.active.clock.ms, start + ms);
}

const FUNCTIONS = new Map<string, string>(
  [SETS.SIGNPOST_ABI, SETS.CORE_ABI, SETS.MATCHING_ABI, SETS.RELAY_ABI, SETS.GAMES_ABI, SETS.COIN_ABI, SETS.MARKETS_ABI, SETS.POSITIONS_ABI, SETS.TIMELOCK_ABI].flatMap((abi: Abi) =>
    abi.flatMap((item) => (item.type === 'function' ? [[toFunctionSelector(item), item.name] as const] : [])),
  ),
);

/** A selector's length in a calldata, and the largest market a topic of these tests names. */
const SELECTOR_WIDTH = 10;
const LAST_MARKET = 1000n;

/** A request as a site names it: what it reads, then how it names its block. */
function nameOf(method: string, params: unknown[]): string {
  const at = method === 'eth_getBlockByNumber' ? params[0] : params[1];
  const block = typeof at === 'object' && at !== null ? 'hash' : typeof at === 'string' && at.startsWith('0x') ? 'number' : at;
  if (method === 'eth_call') return `${FUNCTIONS.get((params[0] as { data: string }).data.slice(0, SELECTOR_WIDTH))} ${block}`;
  if (method !== 'eth_getLogs') return block === undefined ? method : `${method} ${block}`;
  const [, second] = (params[0] as { topics: ReadonlyArray<string | null> }).topics;
  return typeof second === 'string' && BigInt(second) <= LAST_MARKET ? 'eth_getLogs market' : method;
}

const ANCHOR = 'eth_getBlockByNumber finalized';

/** Calls `act` at each read of the next pass from its first final header on, before the read is answered, with its name and how many of that name there were. */
function atReads(pw: PayoutWorld, act: (name: string, nth: number) => void): void {
  const inner = pw.e.chain.intercept;
  const seen = new Map<string, number>();
  pw.e.chain.intercept = (method, params) => {
    const name = nameOf(method, params);
    if (seen.size > 0 || name === ANCHOR) {
      const nth = (seen.get(name) ?? 0) + 1;
      seen.set(name, nth);
      act(name, nth);
    }
    return inner?.(method, params);
  };
}

/** The world as it stood when the deadline came. */
interface Moment {
  state: PayoutState;
  record: string[];
  counts: Counts;
  requests: number;
  told: number;
  looked: boolean;
}

/** The world now, `from` being the first request of the running pass. */
function momentOf(pw: PayoutWorld, from: number): Moment {
  const state = stateNow(pw);
  const path = join(pw.state, FILES.record);
  const requests = pw.e.chain.requests;
  return {
    state,
    record: existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((l) => l !== '') : [],
    counts: countsOf(pw),
    requests: requests.length,
    told: pw.told.length,
    looked: requests.slice(from).some((r) => r.method === 'eth_getTransactionReceipt' && r.params[0] === state.inFlight?.hash),
  };
}

/** The next pass, its clock moved to `ms` after its start at the `nth` read named `name`; the world at that moment. */
async function passMovedAt(pw: PayoutWorld, name: string, nth: number, ms: number, options: RunOptions): Promise<{ run: PayoutRun; moment: Moment }> {
  const start = pw.clock.ms;
  const from = pw.e.chain.requests.length;
  const moments: Moment[] = [];
  atReads(pw, (read, count) => {
    if (read !== name || count !== nth) return;
    clockTo(pw, start, ms);
    moments.push(momentOf(pw, from));
  });
  const run = await pw.payout([], options);
  const [moment] = moments;
  assert.ok(moment !== undefined, `no read ${nth} of ${name}`);
  return { run, moment };
}

const expiries = (lines: readonly string[]): string[] => lines.map(untimed).filter((l) => EXPIRY.test(l));

/**
 * A pass that ended at its deadline: nothing read, signed or sent after it; the state as it was, in one transition, but
 * for a look at the transaction in flight when the pass had read for it; its one line; nothing told; the lock given back.
 */
async function assertExpired(pw: PayoutWorld, run: PayoutRun, moment: Moment): Promise<void> {
  assert.equal(run.code, 0, run.screen);
  assert.equal(pw.e.chain.requests.length, moment.requests, 'a request after the deadline');
  assert.deepEqual(countsOf(pw), moment.counts);
  const flight = moment.state.inFlight;
  const lines = await pw.record();
  assert.deepEqual(lines.slice(0, moment.record.length), moment.record);
  assert.deepEqual(lines.slice(moment.record.length).map(untimed), [flight === null ? R21 : R9(flight.hash)]);
  const state = await pw.readState();
  const inFlight = flight === null ? null : { ...flight, looks: flight.looks + (moment.looked ? 1 : 0) };
  assert.deepEqual(state, { ...moment.state, inFlight, seq: moment.state.seq + 1, record: state.record });
  assert.equal(pw.told.length, moment.told);
  assert.equal(pw.locks.size, 0);
  assert.deepEqual(refused, []);
}

/** A pass that ended in time: none of its lines is an expiry's, no transaction is left in flight, and the lock is given back. */
async function assertTimely(pw: PayoutWorld, run: PayoutRun): Promise<void> {
  assert.equal(run.code, 0, run.screen);
  assert.deepEqual(expiries(await pw.record()), []);
  assert.equal((await pw.readState()).inFlight, null);
  assert.equal(pw.locks.size, 0);
}

/** The fixture of Tue 12/8 paid once: two sends, each with one sent line, one final line and its fee counted once. */
async function assertPaidOnce(pw: PayoutWorld): Promise<void> {
  const lines = await pw.record();
  const shown = lines.join('\n');
  const sends = payoutSends(pw);
  assert.deepEqual(sends.map((s) => s.nonce), [0n, 1n], shown);
  assert.equal(pw.e.chain.positions.get(`1:${BETTOR.address.toLowerCase()}:0`)?.claimed, true, shown);
  for (const s of sends) assert.equal(lines.filter((l) => l.includes(`: sent ${s.hash},`)).length, 1, shown);
  assert.equal(lines.filter((l) => FINAL.test(l)).length, sends.length, shown);
  assert.equal(new Set(lines).size, lines.length, shown);
  const state = await pw.readState();
  assert.equal(state.nonce, sends.length);
  assert.equal(state.inFlight, null);
  assert.deepEqual(Object.values(state.fees).flatMap((f) => f.hashes), sends.map((s) => s.hash));
  assert.deepEqual({ ...countsOf(pw) }, { begun: 2, completed: 2, requests: 2, sends: 2 });
}

/** Market 1 of the fixture closed to the home side: the bettor's claim is the one debt. */
function claimOwed(pw: PayoutWorld): void {
  tuesday(pw);
  const m = pw.e.chain.markets.get(1n);
  assert.ok(m !== undefined);
  m.status = SOURCE.closed;
  m.outcome = SOURCE.home;
}

/** The first answer to a read of the next pass lost: the read is asked again. */
function loseFirst(pw: PayoutWorld, name: string): void {
  const inner = pw.e.chain.intercept;
  let lost = false;
  pw.e.chain.intercept = (method, params) => {
    const answer = inner?.(method, params);
    if (lost || nameOf(method, params) !== name) return answer;
    lost = true;
    return { reply: { drop: true } };
  };
}

const COUNT = 'marketCount hash';

type Stage = (pw: PayoutWorld) => Sleep | Promise<Sleep>;

/** A stage with one whole pass run over it. */
const afterOnePass = (stage: Stage): Stage => async (pw) => {
  const onSleep = await stage(pw);
  await pw.payout([], { onSleep });
  return onSleep;
};

/** A stage over the fixture with some ranges of logs refused. */
const logsRefused = (refuse: (from: bigint, to: bigint) => boolean): Stage => (pw) => {
  tuesday(pw);
  pw.fake.refuseLogs = refuse;
  return payoutMining(pw);
};

const claimRefused: Stage = (pw) => {
  claimOwed(pw);
  answerAtLatest(pw, `1:${BETTOR.address.toLowerCase()}:0`, 'NoPayout');
  return payoutMining(pw);
};

const settleFails: Stage = (pw) => (market(pw, 1n), payoutMining(pw, { status: () => 0 }));

const REFUSED_BLOCK = PAYOUT_DEPLOY + 3000n;

/** The chains a pass is run over, each staged up to that pass, with the sends the pass makes when it ends in time. */
const SCENES = {
  'a settle and its claim': { sends: 2, stage: (pw) => (tuesday(pw), payoutMining(pw)) },
  'a transaction in flight from an earlier pass': {
    sends: 1,
    stage: async (pw) => {
      tuesday(pw);
      const onSleep = payoutMining(pw);
      const stopped = await pw.payout([], { onSleep, onStdout: stopAfterLine(SENT) });
      assert.equal(stopped.code, STOPPED, stopped.screen);
      return onSleep;
    },
  },
  'a claim the latest block refuses': { sends: 0, stage: claimRefused },
  'a claim refused at the second pass': { sends: 0, stage: afterOnePass(claimRefused) },
  'a settle that fails': { sends: 1, stage: settleFails },
  'a settle that fails at the second pass': { sends: 1, stage: afterOnePass(settleFails) },
  'a market whose records fall short': { sends: 1, stage: (pw) => (claimOwed(pw), pw.fake.held.set(1n, 25_000n), payoutMining(pw)) },
  'log ranges refused over 1,000 blocks': { sends: 2, stage: logsRefused((from, to) => to - from + 1n > 1000n) },
  'one block of logs refused': { sends: 2, stage: logsRefused((from, to) => from <= REFUSED_BLOCK && REFUSED_BLOCK <= to) },
  'a final block replaced twice': {
    sends: 2,
    stage: (pw) => {
      tuesday(pw);
      atReads(pw, (name, nth) => {
        if (name === 'eth_getBlockByNumber number' && nth <= 2) pw.e.chain.reorg(pw.e.chain.finalized);
      });
      return payoutMining(pw);
    },
  },
  'a first answer lost': { sends: 2, stage: (pw) => (tuesday(pw), loseFirst(pw, COUNT), payoutMining(pw)) },
} satisfies Record<string, { stage: Stage; sends: number }>;

type Scene = keyof typeof SCENES;

/** Every read of a pass: what it is, the chain it is made over, its name, and which read of that name it is. */
const SITES: ReadonlyArray<readonly [what: string, scene: Scene, name: string, nth: number]> = [
  ["the census's final header", 'a settle and its claim', ANCHOR, 1],
  ["the signpost's entry count", 'a settle and its claim', 'entryCount hash', 1],
  ["the signpost's entry", 'a settle and its claim', 'getEntry hash', 1],
  ["a contract's code", 'a settle and its claim', 'eth_getCode hash', 1],
  ["the coin's code", 'a settle and its claim', 'eth_getCode hash', 9],
  ["the coin's decimals", 'a settle and its claim', 'decimals hash', 1],
  ["the core's finalized flag", 'a settle and its claim', 's_finalized hash', 1],
  ["the core's coin", 'a settle and its claim', 'i_token hash', 1],
  ["the core's games set", 'a settle and its claim', 'i_games hash', 1],
  ["the games set's code", 'a settle and its claim', 'eth_getCode hash', 10],
  ["a module's address", 'a settle and its claim', 'getModule hash', 1],
  ["the relay's matching contract", 'a settle and its claim', 'i_matching hash', 1],
  ["the matching contract's timelock", 'a settle and its claim', 'i_timelock hash', 1],
  ["the relay's timelock", 'a settle and its claim', 'i_timelock hash', 2],
  ["the relay's sender", 'a settle and its claim', 's_sender hash', 1],
  ["the key's POL", 'a settle and its claim', 'eth_getBalance hash', 1],
  ["the key's USDC", 'a settle and its claim', 'balanceOf hash', 1],
  ["the key's games credit", 'a settle and its claim', 'getCredit hash', 1],
  ["the key's permit count", 'a settle and its claim', 'nonces hash', 1],
  ["the key's code", 'a settle and its claim', 'eth_getCode hash', 11],
  ["the key's nonce", 'a settle and its claim', 'eth_getTransactionCount hash', 1],
  ["a role's id", 'a settle and its claim', 'PROPOSER_ROLE hash', 1],
  ["a second role's id", 'a settle and its claim', 'CANCELLER_ROLE hash', 1],
  ["a third role's id", 'a settle and its claim', 'EXECUTOR_ROLE hash', 1],
  ["the admin role's id", 'a settle and its claim', 'DEFAULT_ADMIN_ROLE hash', 1],
  ['whether the key holds a role', 'a settle and its claim', 'hasRole hash', 1],
  ['a window of logs', 'a settle and its claim', 'eth_getLogs', 1],
  ['the last window of logs', 'a settle and its claim', 'eth_getLogs', 55],
  ['a refused range asked again', 'log ranges refused over 1,000 blocks', 'eth_getLogs', 2],
  ['half of a refused range', 'log ranges refused over 1,000 blocks', 'eth_getLogs', 3],
  ['the header of the last block scanned', 'one block of logs refused', 'eth_getBlockByNumber number', 1],
  ['the market count', 'a settle and its claim', COUNT, 1],
  ['a read whose answer is lost', 'a first answer lost', COUNT, 1],
  ["a read's second request", 'a first answer lost', COUNT, 2],
  ['a market', 'a settle and its claim', 'getMarket hash', 1],
  ["a game's status", 'a settle and its claim', 'getGameStatus hash', 1],
  ["a closed market's held total", 'a settle and its claim', 's_heldTotal hash', 1],
  ["a claim's call", 'a settle and its claim', 'claimPositionFor hash', 1],
  ["one market's logs read again", 'a market whose records fall short', 'eth_getLogs market', 1],
  ["the census's final header read again", 'a settle and its claim', 'eth_getBlockByNumber number', 1],
  ['the final header after two replacements', 'a final block replaced twice', ANCHOR, 3],
  ["an incomplete market's game", 'a market whose records fall short', 'getGameIdentity hash', 1],
  ['the latest header before a send', 'a settle and its claim', 'eth_getBlockByNumber latest', 1],
  ["a settle's call at the latest block", 'a settle and its claim', 'settleMarket number', 1],
  ["a claim's call at the latest block", 'a settle and its claim', 'claimPositionFor number', 1],
  ["a refused debt's fresh final header", 'a claim the latest block refuses', ANCHOR, 2],
  ["a refused debt's call at a fresh final block", 'a claim the latest block refuses', 'claimPositionFor hash', 3],
  ["a refused debt's fresh final header read again", 'a claim the latest block refuses', 'eth_getBlockByNumber number', 2],
  ["a held debt's game at the latest block", 'a claim refused at the second pass', 'getGameIdentity number', 1],
  ["the fee's header", 'a settle and its claim', 'eth_getBlockByNumber latest', 2],
  ["the node's tip", 'a settle and its claim', 'eth_maxPriorityFeePerGas', 1],
  ['the gas estimate', 'a settle and its claim', 'eth_estimateGas', 1],
  ["the key's POL at the latest block", 'a settle and its claim', 'eth_getBalance latest', 1],
  ["the key's pending nonce, the last read before a signature", 'a settle and its claim', 'eth_getTransactionCount pending', 1],
  ["a sent transaction's first receipt", 'a settle and its claim', 'eth_getTransactionReceipt', 1],
  ['a later look at its receipt', 'a settle and its claim', 'eth_getTransactionReceipt', 2],
  ['the transaction by its hash', 'a settle and its claim', 'eth_getTransactionByHash', 1],
  ["a wait's final header", 'a settle and its claim', ANCHOR, 2],
  ["the inclusion block's header", 'a settle and its claim', 'eth_getBlockByNumber number', 2],
  ["a settle's effect", 'a settle and its claim', 'getMarket hash', 2],
  ["a wait's final header read again", 'a settle and its claim', 'eth_getBlockByNumber number', 3],
  ['the inclusion time, its final outcome read', 'a settle and its claim', 'eth_getBlockByNumber number', 4],
  ["a failed settle's refusal, its final outcome read", 'a settle that fails', 'settleMarket hash', 1],
  ["a held settle's game, its final outcome read", 'a settle that fails at the second pass', 'getGameIdentity hash', 1],
  ['the header of the block a later census starts from', 'a settle and its claim', 'eth_getBlockByNumber number', 5],
  ["a claim's effect", 'a settle and its claim', 'getPosition hash', 1],
  ['the census after every debt is paid', 'a settle and its claim', COUNT, 3],
  ["an earlier pass's transaction, its receipt", 'a transaction in flight from an earlier pass', 'eth_getTransactionReceipt', 1],
  ["the census before an earlier pass's transaction is looked at", 'a transaction in flight from an earlier pass', COUNT, 1],
];

describe('one final-read deadline: every read of a pass', () => {
  for (const [what, scene, name, nth] of SITES) {
    it(`nested read expires: ${what}`, async () => {
      await withPayout(async (pw) => {
        const onSleep = await SCENES[scene].stage(pw);
        const { run, moment } = await passMovedAt(pw, name, nth, DEADLINE_MS, { onSleep });
        await assertExpired(pw, run, moment);
      });
    });

    it(`control, the same read before the deadline: ${what}`, async () => {
      await withPayout(async (pw) => {
        const { stage, sends } = SCENES[scene];
        const onSleep = await stage(pw);
        const before = payoutSends(pw).length;
        const { run } = await passMovedAt(pw, name, nth, DEADLINE_MS - TIMELY_MS, { onSleep });
        await assertTimely(pw, run);
        assert.equal(payoutSends(pw).length - before, sends, run.screen);
        assert.equal((await pw.record()).some((l) => OTHER_ENDINGS.test(l)), false);
      });
    });
  }

  it('control: every read a pass makes over each of these chains has its case above', async () => {
    const made = new Set<string>();
    for (const { stage } of Object.values(SCENES)) {
      await withPayout(async (pw) => {
        const onSleep = await stage(pw);
        atReads(pw, (name) => void made.add(name));
        await pw.payout([], { onSleep });
      });
    }
    made.delete('eth_sendRawTransaction');
    assert.deepEqual([...made].sort(), [...new Set(SITES.map(([, , name]) => name))].sort());
  });
});

/** Moves the running pass's clock to `to` milliseconds after its start at the first read named `name` of that number. */
function clockAt(pw: PayoutWorld, name: string, nth: number, to: number): void {
  const start = pw.clock.ms;
  atReads(pw, (read, count) => {
    if (read === name && count === nth) clockTo(pw, start, to);
  });
}

describe('one final-read deadline: the waits', () => {
  it('census and later anchors share the flight wait', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const start = pw.clock.ms;
      clockAt(pw, COUNT, 1, DEADLINE_MS / 4);
      clockAt(pw, COUNT, 2, DEADLINE_MS / 2);
      const run = await pw.payout([], { onSleep: payoutMining(pw, { include: (tx) => tx.nonce === 0n }) });
      assert.equal(run.code, 0, run.screen);
      assert.equal(pw.clock.ms - start, DEADLINE_MS);
      const [settle, claim] = payoutSends(pw);
      assert.ok(settle !== undefined && claim !== undefined);
      assert.deepEqual((await pw.record()).map(untimed).slice(-1), [R9(claim.hash)]);
      assert.deepEqual({ ...countsOf(pw) }, { begun: 2, completed: 2, requests: 2, sends: 2 });
      const { inFlight } = await pw.readState();
      assert.deepEqual([inFlight?.hash, inFlight?.nonce, inFlight?.looks], [claim.hash, 1, 1]);
    });
  });

  it('control: census and later anchors share the flight wait, and the same debts finish before the deadline', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      clockAt(pw, COUNT, 1, DEADLINE_MS / 4);
      clockAt(pw, COUNT, 2, DEADLINE_MS / 2);
      const run = await pw.payout([], { onSleep: payoutMining(pw) });
      await assertTimely(pw, run);
      await assertPaidOnce(pw);
    });
  });

  it('request and sleep end at cutoff: the last sleep between two looks', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const start = pw.clock.ms;
      clockAt(pw, 'eth_getTransactionReceipt', 1, DEADLINE_MS - POLL_MS - OFFSET_MS);
      const mine = payoutMining(pw, { finalize: () => false });
      const sleeps: number[] = [];
      const run = await pw.payout([], { onSleep: (ms) => (sleeps.push(ms), mine(ms)) });
      assert.equal(run.code, 0, run.screen);
      assert.deepEqual(sleeps, [POLL_MS, OFFSET_MS]);
      assert.equal(pw.clock.ms - start, DEADLINE_MS);
      assert.deepEqual(expiries(await pw.record()), [R9(payoutSends(pw)[0]!.hash)]);
    });
  });

  it('control: request and sleep end at cutoff, and a final block before it ends the wait at its next whole sleep', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      clockAt(pw, 'eth_getTransactionReceipt', 1, DEADLINE_MS - TIMELY_MS);
      const mine = payoutMining(pw);
      const sleeps: number[] = [];
      const run = await pw.payout([], { onSleep: (ms) => (sleeps.push(ms), mine(ms)) });
      await assertTimely(pw, run);
      assert.deepEqual([...new Set(sleeps)], [POLL_MS]);
      await assertPaidOnce(pw);
    });
  });

  it("control: another command's wait has no deadline", async () => {
    await withExample(async (e) => {
      scoredGame(e);
      let looks = 0;
      const finalize = mining(e, { finalize: () => looks > 1 });
      const onSleep = (w: World): void => {
        looks += 1;
        if (looks === 1) w.clock.ms += PAST_IT_MS;
        finalize(w);
      };
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], settleArgs(e), { onSleep });
      assert.equal(code, 0, out);
      assert.match(out, /is in final block/);
      assert.equal(e.chain.sends.length, 1);
    });
  });
});

type Part = 'headers' | 'body';

/** The network door that holds one answer to a read, its headers or its body alone, for `forMs`, or until its request is aborted when that is null. */
function holding(name: string, nth: number, part: Part, forMs: number | null, aborted: string[]): (door: typeof fetch) => typeof fetch {
  let seen = 0;
  return (door) => async (url, init) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    const response = await door(url, init);
    if (nameOf(method, params) !== name || ++seen !== nth) return response;
    const text = await response.text();
    const gate = new Promise<string>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => (aborted.push(name), reject(new Error('aborted'))));
      if (forMs !== null) setTimeout(() => resolve(text), forMs);
    });
    if (part === 'headers') return new Response(await gate, { headers: response.headers });
    return new Response(new ReadableStream({ pull: async (c) => (c.enqueue(new TextEncoder().encode(await gate)), c.close()) }), { headers: response.headers });
  };
}

/** Reads whose answer is held, each with the read just before it, where the clock moves. */
const HOLDS: ReadonlyArray<readonly [what: string, scene: Scene, before: readonly [string, number], read: readonly [string, number]]> = [
  ["the census's first read", 'a settle and its claim', [ANCHOR, 1], ['entryCount hash', 1]],
  ["a sent transaction's receipt, where a silent node is asked again", 'a settle and its claim', ['eth_sendRawTransaction', 1], ['eth_getTransactionReceipt', 1]],
  ["a failed settle's refusal, where a silent node is a name not read", 'a settle that fails', ['eth_getBlockByNumber number', 4], ['settleMarket hash', 1]],
];

describe('one final-read deadline: an answer that is held', () => {
  for (const [what, scene, [before, count], [name, nth]] of HOLDS) {
    for (const part of ['headers', 'body'] as const) {
      it(`request and sleep end at cutoff: the ${part} of ${what}`, async () => {
        await withPayout(async (pw) => {
          const onSleep = await SCENES[scene].stage(pw);
          const start = pw.clock.ms;
          const from = pw.e.chain.requests.length;
          clockAt(pw, before, count, DEADLINE_MS - HELD_MS);
          const moments: Moment[] = [];
          atReads(pw, (read, n) => {
            if (read === name && n === nth) moments.push(momentOf(pw, from));
          });
          const aborted: string[] = [];
          const run = await pw.payout([], { onSleep, fetch: holding(name, nth, part, null, aborted) });
          const [moment] = moments;
          assert.ok(moment !== undefined);
          await assertExpired(pw, run, moment);
          assert.deepEqual(aborted, [name]);
          assert.equal(pw.clock.ms - start, DEADLINE_MS - HELD_MS);
        });
      });

      it(`control: request and sleep end at cutoff, and an answer held for less comes in time: the ${part} of ${what}`, async () => {
        await withPayout(async (pw) => {
          const { stage, sends } = SCENES[scene];
          const onSleep = await stage(pw);
          clockAt(pw, before, count, DEADLINE_MS - TIMELY_MS);
          const run = await pw.payout([], { onSleep, fetch: holding(name, nth, part, SOON_MS, []) });
          await assertTimely(pw, run);
          assert.equal(payoutSends(pw).length, sends);
        });
      });
    }
  }
});

/** Seams that call `act` after `step` of the first commit whose next state `which` picks; `locked` has whether the lock was held at each step from there on. */
function atCommit(pw: PayoutWorld, step: DurableStep, which: (next: PayoutState) => boolean, act: () => void, locked: boolean[]): Seams {
  let picked = false;
  let done = false;
  return {
    afterDurable: (s) => {
      if (!done && s === 'journal') picked = which(stateNow(pw, FILES.journal));
      if (!done && picked && s === step) {
        done = true;
        act();
      }
      if (done) locked.push(pw.locks.size === 1);
    },
  };
}

/** The commits of a pass over the fixture that the deadline can fall in: which, what may still be sent after it, and how many sends there are then. */
const COMMITS: ReadonlyArray<readonly [what: string, which: (next: PayoutState) => boolean, after: readonly string[], sends: number]> = [
  ["a settle's reservation", (next) => next.inFlight !== null, ['eth_sendRawTransaction'], 1],
  ["a settle's final outcome", (next) => next.nonce === 1, [], 1],
  ["the last claim's final outcome", (next) => next.nonce === 2, [], 2],
];

describe('one final-read deadline: a commit that has begun', () => {
  for (const [what, which, after, sends] of COMMITS) {
    for (const step of STEPS) {
      it(`begun commit finishes: ${step} of ${what}`, async () => {
        await withPayout(async (pw) => {
          tuesday(pw);
          const onSleep = payoutMining(pw);
          const start = pw.clock.ms;
          const requests: number[] = [];
          const locked: boolean[] = [];
          const act = (): void => {
            clockTo(pw, start, DEADLINE_MS);
            requests.push(pw.e.chain.requests.length);
          };
          const run = await pw.payout([], { onSleep, seams: atCommit(pw, step, which, act, locked) });
          assert.equal(run.code, 0, run.screen);
          assert.deepEqual(pw.e.chain.requests.slice(requests[0]).map((r) => r.method), after);
          const all = payoutSends(pw);
          const last = all.at(-1);
          assert.ok(last !== undefined);
          assert.equal(all.length, sends);
          const lines = (await pw.record()).map(untimed);
          const state = await pw.readState();
          const kept = after.length > 0;
          assert.deepEqual([state.inFlight?.hash, state.inFlight?.looks, state.nonce], kept ? [last.hash, 0, sends - 1] : [undefined, undefined, sends]);
          assert.match(lines.at(-2)!, kept ? SENT : FINAL);
          assert.deepEqual(lines.filter((l) => EXPIRY.test(l)), lines.slice(-1));
          assert.equal(lines.at(-1), kept ? R9(last.hash) : R21);
          assert.ok(locked.length > 0 && locked.every((held) => held));
          assert.equal(pw.locks.size, 0);
          const next = await pw.payout([], { onSleep });
          assert.equal(next.code, 0, next.screen);
          await assertPaidOnce(pw);
        });
      });

      it(`control: begun commit finishes, and one before the deadline goes on: ${step} of ${what}`, async () => {
        await withPayout(async (pw) => {
          tuesday(pw);
          const start = pw.clock.ms;
          const locked: boolean[] = [];
          const run = await pw.payout([], { onSleep: payoutMining(pw), seams: atCommit(pw, step, which, () => clockTo(pw, start, DEADLINE_MS - TIMELY_MS), locked) });
          await assertTimely(pw, run);
          assert.ok(locked.length > 0);
          await assertPaidOnce(pw);
        });
      });
    }
  }
});

/** The moments of one send that the deadline can fall at, with how a run's clock is moved there. */
const ADMITTED: Record<string, (pw: PayoutWorld, act: () => void) => RunOptions> = {
  'during the signature': (_pw, act) => ({ seams: { afterTransactionSignature: (serialized) => (act(), serialized) } }),
  'as the send reaches the node': (pw, act) => {
    atReads(pw, (name, nth) => {
      if (name === 'eth_sendRawTransaction' && nth === 1) act();
    });
    return {};
  },
};

const ANSWERS: readonly SendAnswer[] = ['hash', 'other hash', 'error', 'drop'];

/** The key's POL in a world where it is below the most a send can cost. */
const LOW_POL = { pol: POL / 1000n };

/** A pass that commits the end of the POL stop, its last commit before a signature, with its clock moved there to `to` milliseconds after its start. */
async function funded(pw: PayoutWorld, to: number): Promise<PayoutRun> {
  claimOwed(pw);
  const onSleep = payoutMining(pw);
  await pw.payout([], { onSleep });
  assert.deepEqual(Object.keys((await pw.readState()).alerts), ['P4']);
  const account = pw.e.chain.accounts.get(PAYOUT.address.toLowerCase());
  assert.ok(account !== undefined);
  account.pol = POL;
  const start = pw.clock.ms;
  return pw.payout([], { onSleep, seams: atCommit(pw, 'state', (next) => next.alerts.P4 === undefined, () => clockTo(pw, start, to), []) });
}

describe('one final-read deadline: a send that has begun', () => {
  for (const [moment, options] of Object.entries(ADMITTED)) {
    for (const answer of ANSWERS) {
      it(`admitted send has no successor: ${moment}, answered with ${answer}`, async () => {
        await withPayout(async (pw) => {
          tuesday(pw);
          pw.e.chain.sendAnswer = answer;
          const onSleep = payoutMining(pw);
          const start = pw.clock.ms;
          const run = await pw.payout([], { onSleep, ...options(pw, () => clockTo(pw, start, DEADLINE_MS)) });
          assert.equal(run.code, 0, run.screen);
          assert.equal(pw.e.chain.requests.at(-1)?.method, 'eth_sendRawTransaction');
          assert.deepEqual({ ...countsOf(pw) }, { begun: 1, completed: 1, requests: 1, sends: 1 });
          const [sent] = payoutSends(pw);
          const { inFlight } = await pw.readState();
          assert.ok(sent !== undefined && inFlight !== null);
          assert.deepEqual([inFlight.hash, inFlight.nonce, inFlight.looks], [sent.hash, 0, 0]);
          assert.ok(BigInt(inFlight.reserved) > 0n);
          const lines = (await pw.record()).map(untimed);
          assert.equal(lines.at(-1), R9(sent.hash));
          assert.equal(lines.filter((l) => SENT.test(l)).length, answer === 'hash' ? 1 : 0);
          assert.equal(lines.filter((l) => l.startsWith('transaction ')).length, 1);
          assert.deepEqual(pw.told, []);
          pw.e.chain.sendAnswer = 'hash';
          const next = await pw.payout([], { onSleep });
          assert.equal(next.code, 0, next.screen);
          await assertPaidOnce(pw);
        });
      });

      it(`control: admitted send has no successor, and one before the deadline is handled as it was: ${moment}, answered with ${answer}`, async () => {
        await withPayout(async (pw) => {
          tuesday(pw);
          pw.e.chain.sendAnswer = answer;
          const onSleep = payoutMining(pw);
          const start = pw.clock.ms;
          const run = await pw.payout([], { onSleep, ...options(pw, () => clockTo(pw, start, DEADLINE_MS - TIMELY_MS)) });
          assert.equal(run.code, 0, run.screen);
          const lines = (await pw.record()).map(untimed);
          assert.deepEqual(lines.filter((l) => EXPIRY.test(l)), []);
          if (answer !== 'hash') {
            assert.match(lines.at(-1)!, OTHER_ENDINGS);
            assert.equal((await pw.readState()).inFlight?.looks, 1);
            pw.e.chain.sendAnswer = 'hash';
            await pw.payout([], { onSleep });
          }
          await assertPaidOnce(pw);
        });
      });
    }
  }

  it('no signature begins at the deadline after the last commit before it', async () => {
    await withPayout(async (pw) => {
      const run = await funded(pw, DEADLINE_MS);
      assert.equal(run.code, 0, run.screen);
      assert.deepEqual({ ...countsOf(pw) }, { begun: 0, completed: 0, requests: 0, sends: 0 });
      assert.deepEqual(expiries(await pw.record()), [R21]);
      assert.equal((await pw.readState()).inFlight, null);
    }, LOW_POL);
  });

  it('control: no signature begins at the deadline after the last commit before it, and one before the deadline does', async () => {
    await withPayout(async (pw) => {
      await assertTimely(pw, await funded(pw, DEADLINE_MS - TIMELY_MS));
      assert.deepEqual({ ...countsOf(pw) }, { begun: 1, completed: 1, requests: 1, sends: 1 });
    }, LOW_POL);
  });
});

describe('one final-read deadline: the next pass', () => {
  it('next pass starts anew: the transaction kept in flight is resolved once, then the next debt is sent', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const start = pw.clock.ms;
      clockAt(pw, COUNT, 1, DEADLINE_MS / 2);
      const held = payoutMining(pw, { finalize: () => false });
      const first = await pw.payout([], { onSleep: held });
      assert.equal(first.code, 0, first.screen);
      assert.equal(pw.clock.ms - start, DEADLINE_MS);
      const [settle] = payoutSends(pw);
      assert.ok(settle !== undefined);
      assert.deepEqual(expiries(await pw.record()), [R9(settle.hash)]);
      const chain = pw.e.chain;
      const top = chain.blocks.get(chain.latest)!;
      chain.final(top.number + 7n, top.timestamp + 14n);
      clockAt(pw, COUNT, 1, DEADLINE_MS - TIMELY_MS);
      const second = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(second.code, 0, second.screen);
      assert.equal(expiries(await pw.record()).length, 1);
      await assertPaidOnce(pw);
    });
  });

  it('control: next pass starts anew, and one more with nothing owed is quiet', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const onSleep = payoutMining(pw);
      await pw.payout([], { onSleep });
      await assertPaidOnce(pw);
      const [lines, told] = [await pw.record(), pw.told.length];
      const run = await pw.payout([], { onSleep });
      assert.equal(run.code, 0, run.screen);
      assert.deepEqual([await pw.record(), pw.told.length], [lines, told]);
      await assertPaidOnce(pw);
    });
  });
});
