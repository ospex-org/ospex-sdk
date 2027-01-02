import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as W from '../src/words.js';
import { MEMORY } from './collector.js';
import { keystoresFlag, MAKER, MAKER_LABEL, PASSWORD, POL, type Example } from './example.js';
import { SOURCE } from './fake-chain.js';
import { LATE, NOT_ENDED, orLate } from './or-late.js';
import { countsOf, payoutMining, payoutSends, tuesday, withPayout } from './payout-world.js';
import { claimArgs, quoteArgs, rawSends, runWith, scoredGame, settleArgs, settled, signatures, withExample } from './runs.js';
import { UNFINISHED } from './server.js';
import { command, type World } from './world.js';

const METHOD = 'eth_chainId';
/** The time-out of a read that stands still, and of a request where the reads before a send are answered. */
const READ_TIMEOUT_MS = 300;
const SEND_TIMEOUT_MS = 1000;
/** How long an answer stands still before Ctrl+C: the memory is collected some times in it. */
const HELD_MS = 150;
/** The most that a case waits for a command, and a time-out that no case waits for. */
const MOST_WAIT_MS = 30_000;
const UNUSED_MS = 2 * MOST_WAIT_MS;

/** How many sends the run began, by its own trace. */
const sendsBegun = (w: World): number => w.trace.filter((event) => event === 'send').length;

describe('a command whose node does not end its answer', () => {
  for (const { memory, during } of MEMORY) {
    for (const { name, reply } of UNFINISHED) {
      it(`names the method and not the node at the time-out, while ${name}, with ${memory}`, () =>
        during(() =>
          withExample(async (e) => {
            e.chain.intercept = () => ({ reply });
            const ended = await orLate(runWith(e, [], quoteArgs(e), {}, { timeoutMs: READ_TIMEOUT_MS }), MOST_WAIT_MS);
            assert.ok(ended !== LATE, NOT_ENDED);
            assert.deepEqual([ended.code, ended.out, e.chain.requests.length], [1, `${W.X3(METHOD)}\n`, 2]);
            assert.ok(!ended.out.includes(new URL(e.chain.server.origin).host), 'it names the node');
          }),
        ));

      it(`ends with 130 and no word at Ctrl+C, while ${name}, with ${memory}`, () =>
        during(() =>
          withExample(async (e) => {
            const w = e.world([], { timeoutMs: UNUSED_MS });
            e.chain.intercept = () => {
              setTimeout(() => w.controller.abort(), HELD_MS);
              return { reply };
            };
            const ended = await orLate(command(w, quoteArgs(e)), MOST_WAIT_MS);
            assert.ok(ended !== LATE, NOT_ENDED);
            assert.deepEqual([ended, w.screen(), e.chain.requests.length], [130, '', 1]);
          }),
        ));
    }
  }
});

describe('a send at the screen whose answer stands still', () => {
  const SENDERS: ReadonlyArray<{ sender: W.Sender; ready: (e: Example) => void; args: (e: Example) => string[] }> = [
    {
      sender: 'setup',
      ready: (e) => void e.chain.account(MAKER.address, { pol: POL / 2n, coin: 50_000n, allowance: 0n, registered: true }),
      args: (e) => ['setup', MAKER_LABEL, ...keystoresFlag(e)],
    },
    { sender: 'settle', ready: scoredGame, args: (e) => settleArgs(e) },
    {
      sender: 'claim',
      ready: (e) => {
        scoredGame(e);
        settled(e, SOURCE.home);
      },
      args: (e) => claimArgs(e),
    },
    { sender: 'approve', ready: () => undefined, args: (e) => ['approve', MAKER_LABEL, '1.234567', ...keystoresFlag(e)] },
  ];
  for (const { memory, during } of MEMORY) {
    for (const { sender, ready, args } of SENDERS) {
      it(`${sender} says at the time-out that the answer is not clear, exit 2, after one physical send, with ${memory}`, () =>
        during(() =>
          withExample(async (e) => {
            ready(e);
            e.chain.sendAnswer = 'unended';
            const ended = await orLate(runWith(e, [PASSWORD, 'yes'], args(e), {}, { timeoutMs: SEND_TIMEOUT_MS }), MOST_WAIT_MS);
            assert.ok(ended !== LATE, NOT_ENDED);
            const { w, code, out } = ended;
            const [sent] = e.chain.sends;
            assert.ok(sent !== undefined, out);
            assert.deepEqual([code, sendsBegun(w), rawSends(e), signatures(w)], [2, 1, 1, 1], out);
            assert.ok(out.endsWith(`${W.S10a(sent.hash)}\n${W.S16(sent.hash, sender)}\n`), out);
          }),
        ));

      it(`${sender} says at Ctrl+C that it stopped waiting, exit 130, after one physical send, with ${memory}`, () =>
        during(() =>
          withExample(async (e) => {
            ready(e);
            e.chain.sendAnswer = 'unended';
            const press = (w: World, event: string): void => {
              if (event === 'send') e.chain.onSend = () => void setTimeout(() => w.controller.abort(), HELD_MS);
            };
            const ended = await orLate(runWith(e, [PASSWORD, 'yes'], args(e), { onTrace: press }, { timeoutMs: UNUSED_MS }), MOST_WAIT_MS);
            assert.ok(ended !== LATE, NOT_ENDED);
            const { w, code, out } = ended;
            const [sent] = e.chain.sends;
            assert.ok(sent !== undefined, out);
            assert.deepEqual([code, sendsBegun(w), rawSends(e), signatures(w)], [130, 1, 1, 1], out);
            assert.ok(out.endsWith(`${W.S10a(sent.hash)}\n${W.S17(sent.hash, sender)}\n`), out);
          }),
        ));
    }
  }
});

describe("a payout's send whose answer stands still", () => {
  for (const { memory, during } of MEMORY) {
    for (const by of ['the time-out', 'Ctrl+C'] as const) {
      it(`is kept at ${by} after one physical send, and the next pass reconciles it from the chain, with ${memory}`, () =>
        during(() =>
          withPayout(async (pw) => {
            tuesday(pw);
            const { chain } = pw.e;
            chain.sendAnswer = 'unended';
            const press = (): void => {
              if (by === 'Ctrl+C' && payoutSends(pw).length === 1) setTimeout(() => pw.active?.controller.abort(), HELD_MS);
            };
            const onSleep = payoutMining(pw, { after: press });
            const stopped = await orLate(pw.payout([], { onSleep }), MOST_WAIT_MS);
            assert.ok(stopped !== LATE, NOT_ENDED);
            const [sent] = payoutSends(pw);
            assert.ok(sent !== undefined, stopped.screen);
            assert.deepEqual(countsOf(pw), { begun: 1, completed: 1, requests: 1, sends: 1 });
            const { inFlight } = await pw.readState();
            assert.deepEqual([stopped.code, inFlight?.hash, inFlight?.looks], by === 'Ctrl+C' ? [2, sent.hash, 0] : [0, sent.hash, 1], stopped.screen);
            assert.ok(stopped.screen.endsWith(by === 'Ctrl+C' ? `${W.E1}\n` : `${W.PAYOUT_RECORD.R10('', sent.hash, '0')}\n`), stopped.screen);

            chain.sendAnswer = 'hash';
            const next = await orLate(pw.payout([], { onSleep }), MOST_WAIT_MS);
            assert.ok(next !== LATE, NOT_ENDED);
            assert.equal(next.code, 0, next.screen);
            assert.deepEqual(payoutSends(pw).map(({ nonce }) => nonce), [0n, 1n], 'the send that was kept, and then the claim');
            assert.equal((await pw.readState()).inFlight, null);
            assert.deepEqual(countsOf(pw), { begun: 2, completed: 2, requests: 2, sends: 2 });
          }),
        ));
    }
  }
});
