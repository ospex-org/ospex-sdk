import './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { getAddress, parseTransaction, serializeTransaction, type Hex } from 'viem';
import { SIGN_ENTRY_EXIT } from '../src/entry-result.js';
import { FINAL_WAIT } from '../src/headless.js';
import { command, world } from './world.js';
import { SEND_ENTRIES_EXIT, sendEntriesRefused, unread, type SendEntriesResult } from '../src/send-result.js';
import { SEND_SETTINGS, STUCK_AFTER } from '../src/send-entries.js';
import * as W from '../src/words.js';
import { runBuilt } from './built.js';
import { ENTRANT } from './entry-world.js';
import { BETTOR_LABEL, PASSWORD, SET } from './example.js';
import { BETTOR_KEY } from './keys.js';
import { found, shapes } from './scanner.js';
import { accountIn, type SentTransaction } from './fake-chain.js';
import { stepsOf, withNoRenameTo, writesOf } from './file-door.js';
import { AUTHOR, AUTHOR_KEY, DEPLOYED, keyOf, openForIn, OTHER_GAMES, RECORD_STATE, RECORDER } from './fake-recorder.js';
import { keystoreText } from './keystore-maker.js';
import { GAME, named, PART, SENDER, START, states, withSender, type Kept, type SendOptions, type SendWorld, type Written } from './send-world.js';

/** The built command. */
const MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
/** The chain id of Polygon. */
const POLYGON = 137;
/** Another game of the fake chain, half an hour before the example's. */
const EARLIER_GAME = 430n;
const EARLIER_START = START - 1800n;
/** A start an hour after the example's. */
const LATER_START = START + 3600n;
/** Caps in POL. On the fake chain one send can cost 0.00366 at the most, the same call with a quarter more fee 0.004575, and one in a block did cost 0.002275. */
const [UNDER_ONE_SEND, UNDER_A_RISE, UNDER_TWO_SENDS, UNDER_TWICE_THE_MOST, UNDER_A_RISE_AND_A_SEND] = ['0.003', '0.004', '0.005', '0.006', '0.008'];
/** A hash that nothing on the fake chain has. */
const NO_HASH: Hex = `0x${'1'.repeat(64)}`;
/** A label that no keystore has. */
const NO_LABEL = 'not-there';
/** How the name of a new file ends until the file is in its place. */
const TEMPORARY_ENDING = `.${'a'.repeat(12)}.tmp`;
/** More steps than the final block is behind the latest one. */
const PAST_FINAL = 4;
/** How long a line waits on its way out, in milliseconds: longer than a pass takes to move its files. */
const LINE_WAITS = 200;
/** Stops a pass at its first wait, which comes after its first send. */
const STOPPED: SendOptions = { onSleep: ({ controller }) => controller.abort() };
const [recorded, notRecorded] = ['recorded', 'not recorded'] as const;

function addEarlierGame(w: SendWorld): Record<string, unknown> {
  const { games } = w.e.chain;
  const game = games.get(GAME);
  assert.ok(game !== undefined);
  games.set(EARLIER_GAME, { ...game, date: EARLIER_START, start: EARLIER_START });
  return { game: { id: Number(EARLIER_GAME) } };
}

/** Puts new blocks on the chain until the latest one before them is final. */
function makeFinal(w: SendWorld): void {
  for (let i = 0; i < PAST_FINAL; i++) w.step();
}

/** A new block with the wallet's next transaction in it, while the final block stays where it was. */
function stepOnly(w: SendWorld, ...mined: ReadonlyArray<SentTransaction | undefined>): void {
  const { chain } = w.e;
  const { finalized } = chain;
  w.step(...mined);
  chain.finalized = finalized;
}

/** How many transactions were signed: each one that was sent, once however often it went. */
const signedIn = (w: SendWorld): number => new Set(w.sent.map(({ raw }) => raw)).size;

/** Runs a pass that is given these entries and can open no wallet, and gives the states in its line. */
async function saysAlone(w: SendWorld, entries: readonly Written[] = []): Promise<ReturnType<typeof states>> {
  const r = await w.send(entries, { label: NO_LABEL });
  assert.deepEqual([r.code, r.result.refusal, r.result.sender], [SEND_ENTRIES_EXIT.done, null, null], r.stderr);
  return states(r.result);
}

/** Whether the pass has a file of its own on an entry among the open ones, and whether it has one among the proved ones. */
const isIn = (w: SendWorld, { id }: Written): [boolean, boolean] => [w.names('open').includes(`${id}.json`), w.names('ended').includes(`${id}.json`)];

const feeOf = (raw: Hex): { most: bigint; tip: bigint } => {
  const { maxFeePerGas = 0n, maxPriorityFeePerGas = 0n } = parseTransaction(raw);
  return { most: maxFeePerGas, tip: maxPriorityFeePerGas };
};

/** The call of a signed transaction, signed again by the entry's author in place of the wallet, with these fields changed. */
const signedAgain = (raw: Hex, over: { to?: Hex; value?: bigint; chainId?: number } = {}): Promise<Hex> => {
  const { to = RECORDER, data = '0x', nonce = 0, gas = 0n, maxFeePerGas = 0n, maxPriorityFeePerGas = 0n } = parseTransaction(raw);
  return AUTHOR.signTransaction({ type: 'eip1559', chainId: POLYGON, to, data, nonce, gas, maxFeePerGas, maxPriorityFeePerGas, ...over });
};

/** Sends an entry, loses the transaction, takes the game's start away and makes a block at this time final. */
async function sentThenAt(w: SendWorld, pick: Written, seconds: bigint): Promise<void> {
  await w.send([pick], STOPPED);
  const game = w.e.chain.games.get(GAME) ?? assert.fail();
  game.start = 0n;
  w.ms = Number(seconds) * 1000;
  makeFinal(w);
  w.e.chain.block(w.e.chain.finalized, seconds);
}

describe('send-entries', () => {
  it('sends each entry once, the soonest game first, the next one after the receipt of the one before, and proves them at a final block', () =>
    withSender(async (w) => {
      const [later, sooner] = [await w.entry('later'), await w.entry('sooner', addEarlierGame(w))];
      const receiptsAtSend: number[] = [];
      const finalAtSend: bigint[] = [];
      const note = w.e.chain.onSend;
      w.e.chain.onSend = (tx) => {
        note?.(tx);
        receiptsAtSend.push(w.e.chain.receipts.size);
        finalAtSend.push(w.e.chain.finalized);
      };
      const r = await w.send([later, sooner]);
      assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.sender], [SEND_ENTRIES_EXIT.done, 'done', null, SENDER.address], r.stderr);
      assert.deepEqual(states(r.result), [['later', recorded, null], ['sooner', recorded, null]]);
      assert.deepEqual(w.sent.map((tx) => [tx.nonce, openForIn(tx.input)?.gameId]), [[0n, EARLIER_GAME], [1n, GAME]]);
      assert.deepEqual(w.sent.map((tx) => openForIn(tx.input)?.answer), [sooner.text, later.text]);
      assert.deepEqual(receiptsAtSend, [0, 1]);
      const first = w.recorder.records.get(keyOf(sooner));
      assert.ok(first !== undefined && (finalAtSend[1] ?? 0n) < first.from, 'the second goes before the first is final');
      assert.deepEqual(r.result.entries.map(({ transactions }) => transactions), [[w.sent[1]?.hash], [w.sent[0]?.hash]]);
      assert.deepEqual([w.names('open').length, w.names('ended').length], [2, 2]);

      const again = await w.send([later, sooner]);
      assert.deepEqual([w.names('open'), w.names('ended').length], [[], 2]);
      assert.deepEqual([again.code, again.result.sender, again.result.entries], [0, null, r.result.entries], 'a second pass opens no key and gives the same lines');
      assert.equal(w.sent.length, 2);
    }));

  it("reads the line that sign-entry writes for the entry's file", () =>
    withSender(async (w) => {
      const written = await w.write('pick');
      await w.e.keystores.write(ENTRANT, keystoreText(AUTHOR_KEY, PASSWORD));
      const signing = world({
        env: { POLYGON_RPC_URL: w.e.env.POLYGON_RPC_URL, OSPEX_ENTRY_PASSWORD_FILE: w.passwordFile },
        origins: w.e.origins,
        tty: false,
        seams: { recorder: RECORDER },
      });
      assert.equal(await command(signing, ['sign-entry', ENTRANT, written.file, '--keystores', w.e.keystores.path]), SIGN_ENTRY_EXIT.signed);
      await writeFile(join(w.root, `${written.name}.signed`), signing.stdout());
      const r = await w.send([written]);
      assert.deepEqual(states(r.result), [['pick', recorded, null]], r.stderr);
      assert.equal(r.result.entries[0]?.commitment, written.commitment);
    }));
});

describe('send-entries after a stop', () => {
  it('goes on where the entry had no file yet', () =>
    withSender(async (w) => {
      const [ready, late] = [await w.entry('ready'), w.fileOf(named('late'))];
      const r = await w.send([late, ready]);
      assert.deepEqual(states(r.result), [['late', 'waiting', 'ENTRY_FILE'], ['ready', recorded, null]]);
      await w.entry('late', { side: 'away' });
      assert.deepEqual(states((await w.send([late, ready])).result), [['late', recorded, null], ['ready', recorded, null]]);
      assert.equal(w.sent.length, 2);
    }));

  it('goes on where the entry was not signed yet, with the same bytes', () =>
    withSender(async (w) => {
      const pick = await w.write('pick');
      assert.deepEqual(states((await w.send([pick])).result), [['pick', 'waiting', 'NOT_SIGNED']]);
      assert.equal(w.sent.length, 0);
      await w.sign(pick);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
      assert.deepEqual(w.sent.map((tx) => openForIn(tx.input)?.answer), [pick.text]);
    }));

  it('sends the saved transaction where the stop came between its save and its send', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const stopped = await w.send([pick], { onTrace: (event, { controller }) => void (event === 'send' && controller.abort()) });
      assert.deepEqual([stopped.code, stopped.result.state, stopped.result.refusal, w.sent.length], [SEND_ENTRIES_EXIT.stopped, 'stopped', 'INTERRUPTED', 0]);
      const saved = w.kept('open', pick.id)?.transactions;
      assert.equal(saved?.length, 1);
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), w.sent.map(({ raw }) => raw)], [[['pick', recorded, null]], saved]);
    }));

  for (const lost of [false, true]) {
    it(`goes on where the stop came between the send and the receipt, the transaction ${lost ? 'lost by the node' : 'in a block since'}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        const stopped = await w.send([pick], { onSleep: ({ controller }) => controller.abort() });
        assert.deepEqual([stopped.result.refusal, states(stopped.result)], ['INTERRUPTED', [['pick', 'sent', 'INTERRUPTED']]]);
        const [first] = w.sent;
        assert.ok(first !== undefined);
        if (lost) w.e.chain.sends.length = 0;
        else for (const mined of [first, undefined, undefined, undefined]) w.step(mined);
        const r = await w.send([pick]);
        assert.deepEqual(states(r.result), [['pick', recorded, null]], r.stderr);
        assert.deepEqual(w.sent.map(({ raw }) => raw), lost ? [first.raw, first.raw] : [first.raw], 'the same bytes, and none where the record is there');
        assert.equal(w.recorder.records.size, 1);
      }));
  }

  it('goes on where the stop came between the receipt and the final block', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      let looks = 0;
      const stopped = await w.send([pick], {
        onSleep: ({ controller }) => {
          if (looks++ === 0) w.step(w.due());
          else controller.abort();
        },
      });
      assert.deepEqual([stopped.result.refusal, states(stopped.result)], ['INTERRUPTED', [['pick', 'sent', 'INTERRUPTED']]], 'a receipt alone is not recorded');
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), w.sent.length], [[['pick', recorded, null]], 1]);
    }));

  it('finishes an entry that an earlier pass left and that this one is not given', () =>
    withSender(async (w) => {
      const [left, other] = [await w.entry('left'), await w.entry('other', { side: 'away' })];
      await w.send([left], { onSleep: ({ controller }) => controller.abort() });
      const r = await w.send([other]);
      assert.deepEqual([states(r.result), w.sent.map(({ nonce }) => nonce)], [[['other', recorded, null], ['left', recorded, null]], [0n, 0n, 1n]]);
    }));

  it('ends a pass that has no final block by its deadline, and proves the entry in the next one', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const begun = w.ms;
      const { chain } = w.e;
      const r = await w.send([pick], {
        onSleep: () => {
          const { finalized } = chain;
          w.step(w.due());
          chain.finalized = finalized;
        },
      });
      assert.deepEqual([r.code, r.result.refusal, states(r.result)], [SEND_ENTRIES_EXIT.stopped, 'DEADLINE', [['pick', 'sent', 'DEADLINE']]]);
      assert.equal(w.ms - begun, FINAL_WAIT);
      w.step();
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', recorded, null]], 1]);
    }));
});

describe('the end of an entry', () => {
  const stops: Array<{ name: string; lose: (w: SendWorld, pick: Written) => Promise<unknown>; more: number }> = [
    { name: 'the pass that proved it was stopped as its line went out', lose: (w, pick) => w.cutOff([pick]), more: 2 },
    { name: 'the caller was stopped before it kept the line', lose: (w, pick) => w.send([pick]), more: 1 },
  ];
  const ways: Array<{ name: string; isGiven?: true; change?: (pick: Written) => Promise<void> }> = [
    { name: 'the entry is given again', isGiven: true },
    { name: 'its caller holds the entry back' },
    { name: "the entry's file is gone", change: ({ file }) => rm(file) },
  ];
  for (const { name: stop, lose, more } of stops) {
    for (const { name, isGiven = false, change } of ways) {
      it(`is in the line of the next pass, with no wallet opened and nothing sent, and then leaves no work behind: ${stop}, and ${name}`, () =>
        withSender(async (w) => {
          const pick = await w.entry('pick');
          const given = isGiven ? [pick] : [];
          await lose(w, pick);
          await change?.(pick);
          for (let pass = 0; pass < more; pass++) {
            const [hasWork] = isIn(w, pick);
            assert.deepEqual([await saysAlone(w, given), hasWork], [[['pick', recorded, null]], true]);
          }
          assert.deepEqual(isIn(w, pick), [false, true]);
          assert.deepEqual([await saysAlone(w, given), w.sent.length], [isGiven ? [['pick', recorded, null]] : [], 1]);
        }));
    }
  }

  const outs: Array<{ name: string; before: (w: SendWorld, pick: Written) => Promise<unknown>; was: [boolean, boolean]; is: [boolean, boolean] }> = [
    { name: 'the first line that has it', before: async () => undefined, was: [true, false], is: [true, true] },
    { name: 'the second one', before: (w, pick) => w.send([pick]), was: [true, true], is: [false, true] },
  ];
  for (const { name, before, was, is } of outs) {
    it(`does not count as said until the whole line is out, and the lock is held until then: ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        await before(w, pick);
        const whileItWaits: unknown[] = [];
        const onLine = async (): Promise<void> => {
          await pause(LINE_WAITS);
          whileItWaits.push(isIn(w, pick), w.locks.size);
        };
        const r = await w.send([pick], { onLine });
        assert.deepEqual([whileItWaits, states(r.result), isIn(w, pick), w.locks.size], [[was, 1], [['pick', recorded, null]], is, 0]);
      }));

    it(`does not count as said where its line fails on its way out, and the next pass says it: ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        await before(w, pick);
        await w.cutOff([pick]);
        assert.deepEqual([isIn(w, pick), w.locks.size], [was, 0]);
        assert.deepEqual([await saysAlone(w), isIn(w, pick), w.sent.length], [[['pick', recorded, null]], is, 1]);
      }));

    it(`counts as said where its line goes to a file that takes it in parts, and the file has all of it: ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        await before(w, pick);
        const { code, text, stderr } = await w.intoFile([pick]);
        assert.match(text, /^\{[^\n]*\}\n$/);
        assert.deepEqual([code, states(JSON.parse(text) as SendEntriesResult), isIn(w, pick)], [SEND_ENTRIES_EXIT.done, [['pick', recorded, null]], is], stderr);
      }));

    for (const { full, isSilent } of [
      { full: 'fails when it is full', isSilent: false },
      { full: 'then takes nothing', isSilent: true },
    ]) {
      it(`does not count as said where its line goes to a file that has room for a part of it and ${full}, and the next pass says it: ${name}`, () =>
        withSender(async (w) => {
          const pick = await w.entry('pick');
          await before(w, pick);
          const { code, text, stderr } = await w.intoFile([pick], PART, isSilent);
          assert.deepEqual([code, text.length, isIn(w, pick), w.locks.size], [SEND_ENTRIES_EXIT.stopped, PART, was, 0]);
          assert.ok(stderr.endsWith(`${W.SEND_ENTRIES.notOut}\n`), stderr);
          assert.deepEqual([await saysAlone(w), isIn(w, pick), w.sent.length], [[['pick', recorded, null]], is, 1]);
        }));
    }
  }

  it('is said twice where the first proof of a pass is the first to find it, after a pass that had no final block by its deadline', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      assert.deepEqual(states((await w.send([pick], { onSleep: () => stepOnly(w, w.due()) })).result), [['pick', 'sent', 'DEADLINE']]);
      makeFinal(w);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [true, true]]);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [false, true]]);
      assert.deepEqual([await saysAlone(w), w.sent.length], [[], 1]);
    }));

  it('is said twice where the entry is not recorded and nothing was ever sent for it', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
      w.ms = Number(START) * 1000;
      makeFinal(w);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', notRecorded, null]], [true, true]]);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', notRecorded, null]], [false, true]]);
      assert.deepEqual([await saysAlone(w), w.sent.length], [[], 0]);
    }));

  it('counts as said in the line of a pass that was stopped by another entry later', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick'), await w.entry('next', { side: 'away' })];
      await w.send([pick], STOPPED);
      w.step(w.due());
      makeFinal(w);
      for (const [given, open] of [[[next], true], [[], false]] as const) {
        const r = await w.send(given, STOPPED);
        assert.deepEqual([r.result.refusal, states(r.result).sort()], ['INTERRUPTED', [['next', 'sent', 'INTERRUPTED'], ['pick', recorded, null]]]);
        assert.deepEqual([isIn(w, pick), isIn(w, next)], [[open, true], [true, false]]);
        w.e.chain.sends.length = 0;
      }
    }));

  it('does not count as said where a fixed line went out in place of the one that has it', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, SENDER.address));
      await writeFile(w.passwordFile, SENDER.address);
      const r = await w.send([pick], { names: ['entry 1'] });
      assert.deepEqual([r.result.refusal, w.recorder.records.size, isIn(w, pick)], ['RESULT_HOLDS_SECRET', 1, [true, false]]);
      assert.ok(r.stderr.includes(`${W.SEND_ENTRIES.unsaid}\n`), r.stderr);
      await writeFile(w.passwordFile, PASSWORD);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [true, true]]);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [false, true]]);
    }));

  it('is in the line, with words on stderr, where the disk does not take its file, and is said again until it does', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const r = await withNoRenameTo(w.pathOf('ended', pick.id), () => w.send([pick]));
      assert.deepEqual([r.code, r.result.state, states(r.result), isIn(w, pick)], [SEND_ENTRIES_EXIT.done, 'done', [['pick', recorded, null]], [true, false]]);
      assert.ok(r.stderr.includes(`${W.SEND_ENTRIES.notMoved(pick.name, SEND_SETTINGS.state)}\n`), r.stderr);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [true, true]]);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [false, true]]);
    }));

  it('does not count as said where the file among the proved ones cannot be read, and that file is written anew', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick]);
      const whole = w.kept('open', pick.id);
      await writeFile(w.pathOf('ended', pick.id), '{');
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [true, true]]);
      assert.deepEqual(w.kept('ended', pick.id), whole);
      assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', recorded, null]], [false, true]]);
    }));

  const behind: Array<{ name: string; proved: 'recorded' | 'not recorded'; line: string; before: (w: SendWorld, pick: Written) => Promise<unknown>; prove: (w: SendWorld, pick: Written) => Promise<unknown> }> = [
    { name: 'a recorded one', proved: recorded, line: 'sent', before: async () => undefined, prove: (w, pick) => w.send([pick]) },
    {
      name: 'one that is not recorded and was never sent',
      proved: notRecorded,
      line: 'waiting',
      before: (w, pick) => w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } }),
      prove: async (w) => {
        w.ms = Number(START) * 1000;
        makeFinal(w);
        await saysAlone(w);
      },
    },
  ];
  for (const { name, proved, line, before, prove } of behind) {
    it(`has nothing sent or signed after it was said, also where a node that is behind does not show it: ${name}`, () =>
      withSender(async (w) => {
        const { chain } = w.e;
        const pick = await w.entry('pick');
        await before(w, pick);
        const early = { latest: chain.latest, finalized: chain.finalized };
        await prove(w, pick);
        const [late, sent] = [{ latest: chain.latest, finalized: chain.finalized }, w.sent.length];
        Object.assign(chain, early);
        const r = await w.send([]);
        assert.deepEqual([r.code, r.result.sender, states(r.result), w.sent.length], [SEND_ENTRIES_EXIT.done, null, [['pick', line, 'END_NOT_SHOWN']], sent], r.stderr);
        assert.ok(r.stderr.includes(`${pick.name}: ${line}, an earlier pass proved its end, and the final block that the node gives now does not show it.`), r.stderr);
        assert.deepEqual(isIn(w, pick), [true, true]);
        Object.assign(chain, late);
        assert.deepEqual([await saysAlone(w), isIn(w, pick)], [[['pick', proved, null]], [false, true]]);
      }));
  }

  it('is not named among the entries that wait behind another one while the node does not show it', () =>
    withSender(async (w) => {
      const { chain } = w.e;
      const [pick, next] = [await w.entry('pick'), await w.entry('next', { side: 'away' })];
      await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
      const early = { latest: chain.latest, finalized: chain.finalized };
      w.ms = Number(START) * 1000;
      makeFinal(w);
      assert.deepEqual(await saysAlone(w), [['pick', notRecorded, null]]);
      Object.assign(chain, early);
      chain.account(SENDER.address, { pol: 10n ** 15n });
      const r = await w.send([next]);
      assert.deepEqual(states(r.result), [['next', 'waiting', 'SHORT_OF_POL'], ['pick', 'waiting', 'END_NOT_SHOWN']]);
      assert.ok(r.stderr.includes(`the wallet holds 0.001 POL. Send POL to ${SENDER.address}.`), r.stderr);
    }));

  for (const { name, move } of [
    { name: 'after one line', move: copyFile },
    { name: 'after both', move: rename },
  ]) {
    it(`no longer counts once the entry is given again and goes out again, so that a stop then leaves a transaction that the next pass follows: ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
        await move(w.pathOf('open', pick.id), w.pathOf('ended', pick.id));
        const { result: r, steps } = await stepsOf(() => w.send([pick], STOPPED));
        assert.deepEqual([states(r.result), isIn(w, pick)], [[['pick', 'sent', 'INTERRUPTED']], [true, false]]);
        const proved = dirname(w.pathOf('ended', pick.id));
        const order = steps.flatMap(({ path, did }) => (did === 'rename' || (did === 'flush' && path === proved) ? [did] : []));
        assert.deepEqual(order, process.platform === 'win32' ? ['rename', 'rename'] : ['rename', 'flush', 'rename'], 'it is open again, then no longer proved, and then its transaction is saved');
        w.e.chain.sends.length = 0;
        assert.deepEqual(states((await w.send([])).result), [['pick', recorded, null]]);
        assert.deepEqual([signedIn(w), w.sent.length], [1, 2]);
      }));
  }

  it('asks the node the same few things for each entry when it is only said again, however many were proved before', () =>
    withSender(async (w) => {
      const { chain } = w.e;
      const older = [await w.entry('one'), await w.entry('two', { side: 'away' })];
      await w.send(older);
      await saysAlone(w);
      await w.send([await w.entry('three', { note: 'three' }), await w.entry('four', { note: 'four' })]);
      const before = chain.requests.length;
      assert.deepEqual((await saysAlone(w)).sort(), [['four', recorded, null], ['three', recorded, null]]);
      const asked = new Map<string, number>();
      for (const { method } of chain.requests.slice(before)) asked.set(method, (asked.get(method) ?? 0) + 1);
      assert.deepEqual(Object.fromEntries(asked), { eth_chainId: 1, eth_getBlockByNumber: 3, eth_getCode: 2, eth_call: 6, eth_getTransactionCount: 2 });
    }));
});

describe('a stuck transaction', () => {
  /** Lets the clock run with new blocks that leave the wallet's transactions out until the last sent is number `count`. */
  const minedFrom = (w: SendWorld, count: number, which: 'first' | 'last') => () => w.step(w.sent.length < count ? undefined : w.sent.at(which === 'first' ? 0 : -1));

  for (const which of ['last', 'first'] as const) {
    it(`is replaced by the same call at the same nonce with a higher fee, saved beside it, and the ${which} one in a block is the entry`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        const begun = w.ms;
        const mine = minedFrom(w, 2, which);
        const r = await w.send([pick], { onSleep: () => (w.recorder.records.size === 0 ? mine() : w.step()) });
        const [first, second] = w.sent;
        assert.ok(first !== undefined && second !== undefined && w.sent.length === 2);
        assert.deepEqual([second.nonce, second.input, second.to], [first.nonce, first.input, first.to]);
        const [was, is] = [feeOf(first.raw), feeOf(second.raw)];
        assert.ok(is.most * 100n > was.most * 125n && is.tip * 100n > was.tip * 125n, 'both fee fields rise by a quarter');
        assert.ok(w.ms - begun >= STUCK_AFTER);
        assert.deepEqual([states(r.result), r.result.entries[0]?.transactions, w.recorder.records.size], [[['pick', recorded, null]], [first.hash, second.hash], 1]);
        assert.deepEqual(w.kept('ended', pick.id)?.transactions, [first.raw, second.raw]);
      }));
  }

  it('waits where its higher fee is over the cap, with everything behind it, and the next pass with a higher cap goes on', () =>
    withSender(async (w) => {
      const [stuck, behind] = [await w.entry('stuck', addEarlierGame(w)), await w.entry('behind')];
      const r = await w.send([stuck, behind], { settings: { [SEND_SETTINGS.cap]: UNDER_A_RISE }, onSleep: () => w.step() });
      assert.deepEqual([r.code, states(r.result)], [SEND_ENTRIES_EXIT.done, [['stuck', 'sent', 'OVER_CAP'], ['behind', 'waiting', 'BEHIND']]]);
      assert.match(r.stderr, /^stuck\.430\.spread can cost up to 0\.0045\d* POL, and OSPEX_ENTRY_COST_CAP allows 0\.004 POL, so that fee is not paid\. Entries that wait behind it: behind\.431\.spread\. The next pass tries again\. To pay more, raise OSPEX_ENTRY_COST_CAP\.$/m);
      assert.equal(w.sent.length, 1);
      assert.deepEqual(states((await w.send([stuck, behind])).result), [['stuck', recorded, null], ['behind', recorded, null]]);
      assert.deepEqual(w.sent.map(({ nonce }) => nonce), [0n, 0n, 1n]);
    }));

  it('keeps its fee where another transaction of the wallet must go first', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const { chain } = w.e;
      const answers = chain.intercept;
      chain.intercept = (method, params) => (method === 'eth_getTransactionCount' && params[1] === 'pending' ? { result: '0x1' } : answers?.(method, params));
      const r = await w.send([pick], { onSleep: () => w.step() });
      assert.deepEqual([r.result.refusal, states(r.result)], ['DEADLINE', [['pick', 'sent', 'NOT_NEXT']]]);
      assert.deepEqual([signedIn(w), w.sent[0]?.nonce], [1, 1n], 'only the same bytes, again');
    }));

  it('is still seen into a block when its entry is recorded by another sender, since it holds the nonce of the next one', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick'), await w.entry('next', { side: 'away' })];
      await w.send([pick], { onSleep: ({ controller }) => controller.abort() });
      w.recorder.record(pick, w.e.chain.latest, START);
      for (let i = 0; i < 4; i++) w.step();
      const held = await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_A_RISE }, onSleep: () => w.step() });
      assert.deepEqual(states(held.result), [['pick', recorded, null]]);
      assert.deepEqual([w.names('open'), w.names('ended')], [[`${pick.id}.json`], []], 'it stays open while its transaction can take the nonce');
      const r = await w.send([next]);
      assert.deepEqual([states(r.result), w.sent.at(-1)?.nonce], [[['next', recorded, null], ['pick', recorded, null]], 1n], r.stderr);
      assert.deepEqual([w.names('open').length, w.names('ended').length, w.recorder.records.size], [2, 2, 2]);
      assert.deepEqual([states((await w.send([next])).result), w.names('open')], [[['next', recorded, null], ['pick', recorded, null]], []]);
    }));

  it('is named with an entry that is recorded and whose transaction still waits behind it', () =>
    withSender(async (w) => {
      const [stuck, pick] = [await w.entry('stuck', addEarlierGame(w)), await w.entry('pick')];
      const { chain } = w.e;
      await w.send([stuck, pick], { onSleep: ({ controller }) => (w.sent.length === 1 ? stepOnly(w, w.due()) : controller.abort()) });
      chain.receipts.clear();
      chain.sends.length = 0;
      w.recorder.records.delete(keyOf(stuck));
      chain.changeFrom(chain.finalized + 1n, (state) => void state.accounts.set(SENDER.address.toLowerCase(), { ...accountIn(state, SENDER.address), nonce: 0n }));
      w.recorder.record(pick, chain.latest, START);
      makeFinal(w);
      const r = await w.send([stuck, pick], { settings: { [SEND_SETTINGS.cap]: UNDER_A_RISE }, onSleep: () => w.step() });
      assert.deepEqual(states(r.result), [['stuck', 'sent', 'OVER_CAP'], ['pick', recorded, null]], r.stderr);
      assert.ok(r.stderr.includes(`Entries that wait behind it: ${pick.name}.`), r.stderr);
    }));
});

describe('a nonce that is counted as taken', () => {
  it('is still held while no receipt and no final block says so: no fee is raised, and nothing goes behind it', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick', addEarlierGame(w)), await w.entry('next')];
      await w.send([pick], STOPPED);
      const { chain } = w.e;
      chain.sends.length = 0;
      chain.changeFrom(chain.latest, (state) => void state.accounts.set(SENDER.address.toLowerCase(), { ...accountIn(state, SENDER.address), nonce: 1n }));
      const held = await w.send([pick, next], { onSleep: () => stepOnly(w) });
      assert.deepEqual([held.result.refusal, states(held.result)], ['DEADLINE', [['pick', 'sent', 'NONCE_NOT_FINAL'], ['next', 'waiting', 'DEADLINE']]]);
      assert.equal(signedIn(w), 1, 'only the same bytes, again');
      makeFinal(w);
      const r = await w.send([pick, next]);
      assert.deepEqual([states(r.result), signedIn(w)], [[['pick', recorded, null], ['next', recorded, null]], 3]);
    }));

  it('has its receipt later where the node is behind with it, and nothing is signed for it in between', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick', addEarlierGame(w)), await w.entry('next')];
      const { chain } = w.e;
      const answers = chain.intercept;
      const seenAt = w.ms + 2 * STUCK_AFTER;
      const isBehind = (): boolean => w.ms < seenAt;
      chain.intercept = (method, params) => (method === 'eth_getTransactionReceipt' && isBehind() ? { result: null } : answers?.(method, params));
      const r = await w.send([pick, next], { onSleep: () => (isBehind() ? stepOnly(w, w.due()) : w.step(w.due())) });
      assert.deepEqual(states(r.result), [['pick', recorded, null], ['next', recorded, null]], r.stderr);
      assert.deepEqual([signedIn(w), w.sent.at(-1)?.nonce], [2, 1n]);
    }));

  it('proves the entry where the node never gives its receipt, once a final block counts the nonce', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick', addEarlierGame(w)), await w.entry('next')];
      const answers = w.e.chain.intercept;
      w.e.chain.intercept = (method, params) => (method === 'eth_getTransactionReceipt' ? { result: null } : answers?.(method, params));
      const r = await w.send([pick, next]);
      assert.deepEqual(states(r.result), [['pick', recorded, null], ['next', recorded, null]], r.stderr);
      assert.equal(signedIn(w), 2);
    }));
});

describe('what an entry may cost', () => {
  it('leaves an entry that is over the cap and goes on with the others', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const r = await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
      assert.deepEqual([r.code, states(r.result), w.sent.length], [SEND_ENTRIES_EXIT.done, [['pick', 'waiting', 'OVER_CAP']], 0]);
      assert.deepEqual(states((await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_A_RISE } })).result), [['pick', recorded, null]]);
    }));

  it('counts what its failed transactions cost', () =>
    withSender(async (w) => {
      const [pick, other] = [await w.entry('pick', addEarlierGame(w)), await w.entry('other')];
      const settings = { [SEND_SETTINGS.cap]: UNDER_TWO_SENDS };
      const failing = { settings, onSleep: () => (w.sent.length === 1 && w.e.chain.receipts.size === 0 ? w.recorder.mine(w.sent[0] ?? assert.fail(), w.e.chain.head(w.e.chain.latest, 0n), true) : w.step()) };
      const failed = await w.send([pick], failing);
      assert.deepEqual(states(failed.result), [['pick', 'waiting', 'FAILED']], 'a failed transaction says nothing of the entry');
      const r = await w.send([pick, other], { settings });
      assert.deepEqual(states(r.result), [['pick', 'waiting', 'OVER_CAP'], ['other', recorded, null]]);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null], ['other', recorded, null]]);
    }));

  it('counts a failed transaction at the most that it can cost until its receipt is in a final block', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const settings = { [SEND_SETTINGS.cap]: UNDER_TWICE_THE_MOST };
      const { chain } = w.e;
      const failed = await w.send([pick], {
        settings,
        onSleep: ({ controller }) => (chain.receipts.size === 0 ? w.recorder.mine(w.sent[0] ?? assert.fail(), chain.head(chain.latest, 0n), true) : controller.abort()),
      });
      assert.deepEqual([states(failed.result), chain.latest > chain.finalized], [[['pick', 'waiting', 'FAILED']], true]);
      assert.deepEqual([states((await w.send([pick], { settings })).result), w.sent.length], [[['pick', 'waiting', 'OVER_CAP']], 1]);
      assert.deepEqual([states((await w.send([pick], { settings })).result), w.sent.length], [[['pick', recorded, null]], 2]);
    }));

  for (const [what, over] of [
    ['names a block that is not on the chain', { blockHash: NO_HASH }],
    ["is another transaction's", { transactionHash: NO_HASH }],
  ] as const) {
    it(`holds a nonce whose receipt ${what}, and counts what it cost when the receipt is right`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        const settings = { [SEND_SETTINGS.cap]: UNDER_TWICE_THE_MOST };
        const { chain } = w.e;
        await w.send([pick], STOPPED);
        w.recorder.mine(w.sent[0] ?? assert.fail(), chain.head(chain.latest, 0n), true);
        makeFinal(w);
        const answers = chain.intercept;
        chain.intercept = (method, params) => {
          const receipt = method === 'eth_getTransactionReceipt' ? chain.receipts.get(String(params[0])) : undefined;
          return receipt === undefined ? answers?.(method, params) : { result: { ...receipt, ...over } };
        };
        assert.deepEqual([states((await w.send([pick], { settings })).result), signedIn(w)], [[['pick', 'sent', 'NONCE_NOT_FINAL']], 1]);
        chain.intercept = answers;
        assert.deepEqual([states((await w.send([pick], { settings })).result), signedIn(w)], [[['pick', recorded, null]], 2]);
      }));
  }

  it('counts nothing for a nonce that another transaction took, once a final block shows it', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], STOPPED);
      const { chain } = w.e;
      chain.sends.length = 0;
      chain.changeFrom(chain.latest, (state) => void state.accounts.set(SENDER.address.toLowerCase(), { ...accountIn(state, SENDER.address), nonce: 1n }));
      makeFinal(w);
      const r = await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_TWO_SENDS } });
      assert.deepEqual([states(r.result), w.sent.map(({ nonce }) => nonce)], [[['pick', recorded, null]], [0n, 1n]], r.stderr);
    }));

  it('counts the dearest of the transactions at a nonce until a final block has the receipt of one', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const settings = { [SEND_SETTINGS.cap]: UNDER_A_RISE_AND_A_SEND };
      const { chain } = w.e;
      const failed = await w.send([pick], {
        settings,
        onSleep: ({ controller }) => {
          if (w.sent.length === 1) w.step();
          else if (chain.receipts.size === 0) w.recorder.mine(w.sent[0] ?? assert.fail(), chain.head(chain.latest, 0n), true);
          else controller.abort();
        },
      });
      assert.deepEqual([states(failed.result), w.sent.length], [[['pick', 'waiting', 'FAILED']], 2]);
      assert.deepEqual([states((await w.send([pick], { settings })).result), w.sent.length], [[['pick', 'waiting', 'OVER_CAP']], 2]);
      assert.deepEqual([states((await w.send([pick], { settings })).result), w.sent.at(-1)?.nonce], [[['pick', recorded, null]], 1n]);
    }));

  it('stops at an entry that the wallet cannot pay for, and says where to send POL', () =>
    withSender(async (w) => {
      const [pick, behind] = [await w.entry('pick', addEarlierGame(w)), await w.entry('behind')];
      const wallet = w.e.chain.account(SENDER.address, { pol: 10n ** 15n });
      const r = await w.send([pick, behind]);
      assert.deepEqual([states(r.result), w.sent.length], [[['pick', 'waiting', 'SHORT_OF_POL'], ['behind', 'waiting', 'BEHIND']], 0]);
      assert.ok(r.stderr.includes(`the wallet holds 0.001 POL. Entries that wait behind it: ${behind.name}. Send POL to ${SENDER.address}.`), r.stderr);
      wallet.pol = 10n ** 18n;
      assert.deepEqual(states((await w.send([pick, behind])).result), [['pick', recorded, null], ['behind', recorded, null]]);
    }));
});

describe('what the chain says of an entry', () => {
  it('is recorded when another sender sent it, with nothing sent here', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      w.recorder.record(pick, w.e.chain.latest, START);
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), w.sent.length], [[['pick', recorded, null]], 0]);
    }));

  it('is not recorded while only a block after the final one has it', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      w.recorder.record(pick, w.e.chain.latest, START);
      const early = await w.send([pick], { ...STOPPED, isJudgedByTest: true });
      assert.deepEqual(states(early.result), [['pick', 'waiting', 'AlreadyRecorded']]);
      makeFinal(w);
      assert.deepEqual(states((await w.send([pick], { isJudgedByTest: true })).result), [['pick', recorded, null]]);
    }));

  for (const [name, state] of Object.entries(RECORD_STATE)) {
    it(`is ${state === RECORD_STATE.open ? '' : 'not '}recorded after the game's start when its record is ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        if (state !== RECORD_STATE.absent) w.recorder.record(pick, w.e.chain.latest, START, state);
        w.ms = Number(START) * 1000;
        for (let i = 0; i < 4; i++) w.step();
        const r = await w.send([pick]);
        assert.deepEqual([states(r.result), w.sent.length], [[['pick', state === RECORD_STATE.open ? recorded : notRecorded, null]], 0], r.stderr);
      }));
  }

  it('is not known in the last second before the start, and at the start is not recorded', () =>
    withSender(async (w) => {
      const pick = await w.write('pick');
      w.ms = Number(START - 1n) * 1000;
      for (let i = 0; i < 4; i++) w.step();
      w.e.chain.block(w.e.chain.finalized, START - 1n);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', 'waiting', 'NOT_SIGNED']]);
      w.e.chain.block(w.e.chain.finalized, START);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', notRecorded, null]]);
    }));

  it('is not sent for a game that the recorder would refuse, by the name of its refusal', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const game = w.e.chain.games.get(GAME);
      assert.ok(game !== undefined);
      game.status = 0;
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', 'waiting', 'GameNotVerified']], 0]);
      game.status = 2;
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  it('is not read where the recorder has no code any more', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const r = await w.send([pick], {
        onSleep: () => {
          w.step(w.due());
          if (w.recorder.records.size > 0) w.e.chain.changeFrom(w.e.chain.latest, ({ code }) => void code.delete(RECORDER.toLowerCase()));
        },
      });
      assert.deepEqual([r.result.refusal, states(r.result)], ['NO_RECORDER_CODE', [['pick', 'sent', 'NO_RECORDER_CODE']]]);
    }));

  it('takes the next nonce by the receipts where the node still counts the old one', () =>
    withSender(async (w) => {
      const [first, second] = [await w.entry('first', addEarlierGame(w)), await w.entry('second')];
      const answers = w.e.chain.intercept;
      w.e.chain.intercept = (method, params) => (method === 'eth_getTransactionCount' && params[1] === 'pending' ? { result: '0x0' } : answers?.(method, params));
      assert.deepEqual(states((await w.send([first, second])).result), [['first', recorded, null], ['second', recorded, null]]);
      assert.deepEqual(w.sent.map(({ nonce }) => nonce), [0n, 1n]);
    }));
});

describe('what send-entries does not send', () => {
  const unsigned: Array<{ name: string; over: Record<string, unknown> }> = [
    { name: 'that is not the author\'s', over: { signature: `0x${'1'.repeat(128)}1b` } },
    { name: 'for another expiry', over: { expiry: (START + 1n).toString() } },
    { name: 'of a refusal', over: { state: 'refused', signature: null } },
  ];
  for (const { name, over } of unsigned) {
    it(`leaves an entry with a signature ${name}, and sends it with its own`, () =>
      withSender(async (w) => {
        const pick = await w.write('pick');
        await w.sign(pick, over);
        assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', 'waiting', 'NOT_SIGNED']], 0]);
        await w.sign(pick);
        assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
      }));
  }

  it('leaves an entry with a signature over another entry, and sends it with its own', () =>
    withSender(async (w) => {
      const [pick, other] = [await w.write('pick'), await w.entry('other', { side: 'away' })];
      await writeFile(join(w.root, `${pick.name}.signed`), await readFile(join(w.root, `${other.name}.signed`)));
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', 'waiting', 'NOT_SIGNED']], 0]);
      await w.sign(pick);
      assert.deepEqual(states((await w.send([pick, other])).result), [['pick', recorded, null], ['other', recorded, null]]);
    }));

  it('gives a line to each file that is not an entry, and goes on with the others', () =>
    withSender(async (w) => {
      const files: Array<[string, string]> = [['empty', ''], ['marked', '\ufeff{}'], ['list', '[]'], ['other', '{"format":"x","game":{"id":431},"author":"0xf02b60da7631b1ed43d7d98220265e1212fb3321"}']];
      for (const [name, text] of files) await writeFile(w.fileOf(named(name)), text);
      const pick = await w.entry('pick');
      const r = await w.send([...files.map(([name]) => w.fileOf(named(name))), pick]);
      assert.deepEqual(states(r.result), [
        ['empty', 'waiting', 'ENTRY_SIZE'],
        ['marked', 'waiting', 'ENTRY_TEXT'],
        ['list', 'waiting', 'ENTRY_FORM'],
        ['other', 'waiting', 'UNKNOWN_FORMAT'],
        ['pick', recorded, null],
      ]);
    }));

  it('sends nothing where the signed transaction is not the one that was prepared, and keeps none of it', () =>
    withSender(async (w) => {
      const [pick, other] = [await w.entry('pick'), await w.entry('other', { side: 'away' })];
      await w.send([other]);
      const signed = w.sent[0]?.raw ?? assert.fail();
      const r = await w.send([pick], { seams: { afterTransactionSignature: () => signed } });
      assert.deepEqual([r.code, r.result.refusal, w.sent.length, w.kept('open', pick.id)?.transactions], [SEND_ENTRIES_EXIT.stopped, 'TRANSACTION_DIFFERS', 1, []]);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));
});

describe("the pass's own files", () => {
  const damages: Array<{ name: string; text: (kept: Kept, raw: Hex, other: { kept: Kept; raw: Hex }) => string | Kept | Promise<Kept> }> = [
    { name: 'that is cut short', text: (kept) => JSON.stringify(kept).slice(0, -1) },
    { name: 'of another version', text: (kept) => ({ ...kept, version: 2 }) },
    { name: 'that says that the entry is recorded', text: (kept) => ({ ...kept, ending: { state: 'recorded' } }) },
    { name: 'with a name that is not an entry\'s', text: (kept) => ({ ...kept, name: 'pick' }) },
    { name: 'with the bytes of another entry', text: (kept, _raw, other) => ({ ...kept, answer: other.kept.answer }) },
    { name: 'that is the whole file of another entry', text: (_kept, _raw, other) => other.kept },
    { name: "with a signature that is not the author's", text: (kept) => ({ ...kept, signed: { expiry: START.toString(), signature: `0x${'1'.repeat(128)}1b` } }) },
    { name: 'with a transaction of another entry', text: (kept, _raw, other) => ({ ...kept, transactions: [other.raw] }) },
    { name: 'with a transaction to another contract', text: async (kept, raw) => ({ ...kept, transactions: [await signedAgain(raw, { to: SENDER.address })] }) },
    { name: 'with a transaction that sends POL', text: async (kept, raw) => ({ ...kept, transactions: [await signedAgain(raw, { value: 1n })] }) },
    { name: 'with a transaction for another chain', text: async (kept, raw) => ({ ...kept, transactions: [await signedAgain(raw, { chainId: 1 })] }) },
  ];

  for (const { name, text } of damages) {
    it(`leaves a file ${name} as it is, signs nothing for its entry, sends the others, and goes on where it was when it is whole again`, () =>
      withSender(async (w) => {
        const [other, pick, next] = [await w.entry('other', { side: 'away' }), await w.entry('pick', addEarlierGame(w)), await w.entry('next')];
        await w.send([other]);
        await w.send([pick], STOPPED);
        const path = w.pathOf('open', pick.id);
        const [whole, otherRaw, raw] = [await readFile(path, 'utf8'), ...w.sent.map((tx) => tx.raw)];
        assert.ok(otherRaw !== undefined && raw !== undefined);
        const made = await text(JSON.parse(whole) as Kept, raw, { kept: w.kept('ended', other.id) ?? assert.fail(), raw: otherRaw });
        const damaged = typeof made === 'string' ? made : JSON.stringify(made);
        await writeFile(path, damaged);

        const r = await w.send([pick, next]);
        assert.deepEqual([r.code, r.result.complete, states(r.result)], [SEND_ENTRIES_EXIT.done, true, [['pick', 'not known', 'KEPT_FILE'], ['next', recorded, null]]], r.stderr);
        assert.ok(r.stderr.includes(`could not be read: ${pick.id}. It is left as it is, and nothing is signed for its entry. The other entries go on.`), r.stderr);
        assert.deepEqual(states((await w.send([])).result), [['next', recorded, null], [pick.id, 'not known', 'KEPT_FILE']], 'it has a line in a pass that is not given its entry');
        assert.deepEqual([w.sent.slice(2).map((tx) => openForIn(tx.input)?.answer), await readFile(path, 'utf8')], [[next.text], damaged]);

        await writeFile(path, whole);
        assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', recorded, null]], 3]);
      }));
  }

  const misplaced: Array<{ name: string; to: (own: string, another: string) => string; text?: (whole: string) => string; isCopy?: true; holdsAnother?: true }> = [
    { name: 'under a name that is no hash', to: (own) => join(dirname(own), 'a-copy.json') },
    { name: "under another entry's hash", to: (_own, another) => another, holdsAnother: true },
    { name: 'under a name with another ending', to: (own) => `${own}.bak` },
    { name: 'under its own name without the ending', to: (own) => join(dirname(own), basename(own, '.json')) },
    { name: 'under another name and of another version', to: (own) => `${own}.bak`, text: (whole) => JSON.stringify({ ...(JSON.parse(whole) as Kept), version: 2 }) },
    { name: 'there twice, once under another name', to: (own) => `${own}.bak`, isCopy: true },
    { name: 'under a name that only ends like a temporary file', to: (own) => join(dirname(own), `a-copy.json${TEMPORARY_ENDING}`) },
  ];

  for (const { name, to, text = (whole: string) => whole, isCopy = false, holdsAnother = false } of misplaced) {
    it(`signs nothing for an entry whose file is ${name}, leaves that file as it is, sends the others, and goes on when it is put right`, () =>
      withSender(async (w) => {
        const [pick, next, another] = [await w.entry('pick', addEarlierGame(w)), await w.entry('next'), await w.entry('another', { note: 'another' })];
        await w.send([pick], STOPPED);
        const own = w.pathOf('open', pick.id);
        const moved = to(own, w.pathOf('open', another.id));
        const whole = await readFile(own, 'utf8');
        await writeFile(moved, text(whole));
        if (!isCopy) await rm(own);
        w.e.chain.sends.length = 0;

        const r = await w.send([pick, next, another]);
        const anothers = holdsAnother ? ['another', 'not known', 'KEPT_FILE'] : ['another', recorded, null];
        assert.deepEqual([r.code, states(r.result)], [SEND_ENTRIES_EXIT.done, [['pick', 'not known', 'KEPT_FILE'], ['next', recorded, null], anothers]], r.stderr);
        assert.deepEqual([w.sent.filter((tx) => openForIn(tx.input)?.answer === pick.text).length, await readFile(moved, 'utf8')], [1, text(whole)]);

        await rm(moved);
        await writeFile(own, whole);
        assert.deepEqual(states((await w.send([pick, another])).result), [['pick', recorded, null], ['another', recorded, null], ['next', recorded, null]]);
      }));
  }

  it('takes no notice of a file that a stop left before it was put in its place, nor of one with another ending that holds no entry', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
      const { written } = await writesOf(null, () => w.send([pick], STOPPED));
      const [left, text] = [...written].at(-1) ?? assert.fail();
      assert.ok(left.startsWith(w.pathOf('open', pick.id)) && !w.names('open').includes(basename(left)), left);
      await writeFile(left, text);
      await writeFile(join(w.state, 'open', 'notes.txt'), 'a note');
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), signedIn(w)], [[['pick', recorded, null]], 1], r.stderr);
    }));

  it('goes on with an entry whose file is whole again, where another entry took its nonce in between', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick', addEarlierGame(w)), await w.entry('next')];
      await w.send([pick], STOPPED);
      const path = w.pathOf('open', pick.id);
      const whole = await readFile(path, 'utf8');
      await writeFile(path, whole.slice(1));
      w.e.chain.sends.length = 0;
      assert.deepEqual(states((await w.send([pick, next])).result), [['pick', 'not known', 'KEPT_FILE'], ['next', recorded, null]]);
      await writeFile(path, whole);
      const r = await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_TWO_SENDS } });
      assert.deepEqual([states(r.result), w.sent.map(({ nonce }) => nonce), w.recorder.records.size], [[['pick', recorded, null], ['next', recorded, null]], [0n, 0n, 1n], 2], r.stderr);
    }));

  it('goes on with every entry, and raises their fees, while the folder has a file that is no entry\'s', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], STOPPED);
      await writeFile(w.pathOf('open', PASSWORD), '{}');
      const r = await w.send([pick], { onSleep: () => w.step(signedIn(w) > 1 ? w.due() : undefined) });
      assert.deepEqual([states(r.result), signedIn(w)], [[['pick', recorded, null], ['file 1', 'not known', 'KEPT_FILE']], 2], r.stderr);
    }));

  it('flushes each file before it is put in its place, and the names of its two folders', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const { result: r, steps } = await stepsOf(() => w.send([pick]));
      assert.deepEqual(states(r.result), [['pick', recorded, null]]);
      const places = steps.flatMap(({ path, did }, at) => (did === 'rename' ? [{ path, at }] : []));
      assert.deepEqual(places.map(({ path }) => path), [w.pathOf('open', pick.id), w.pathOf('open', pick.id), w.pathOf('ended', pick.id)], 'the entry, its transaction and its end');
      for (const { path, at } of places) {
        const before = steps.slice(at - 4, at);
        assert.deepEqual(before.map(({ did }) => did), ['open', 'write', 'flush', 'close']);
        assert.ok(before.every((step) => step.path.startsWith(path)));
      }
      const flushed = steps.filter(({ path, did }) => did === 'flush' && path === w.state);
      assert.equal(flushed.length, process.platform === 'win32' ? 0 : 1);
    }));

  it('leaves an entry whose saved transaction is not of the wallet that it opens, sends the others, and goes on when the file is right', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick', addEarlierGame(w)), await w.entry('next')];
      await w.send([pick], STOPPED);
      const path = w.pathOf('open', pick.id);
      const whole = await readFile(path, 'utf8');
      const raw = w.sent[0]?.raw ?? assert.fail();
      const { r, s, yParity, maxFeePerGas = 0n, ...fields } = parseTransaction(raw) as ReturnType<typeof parseTransaction> & { r: Hex; s: Hex; yParity: number };
      const { to = RECORDER, data = '0x', nonce = 0, gas = 0n, maxPriorityFeePerGas = 0n } = fields;
      const dearer = serializeTransaction({ type: 'eip1559', chainId: POLYGON, to, data, nonce, gas, maxFeePerGas: maxFeePerGas * 2n, maxPriorityFeePerGas }, { r, s, yParity });
      w.e.chain.sends.length = 0;
      for (const other of [await signedAgain(raw), dearer]) {
        await writeFile(path, JSON.stringify({ ...(JSON.parse(whole) as Kept), transactions: [other] }));
        const run = await w.send([pick, next]);
        assert.deepEqual([run.code, states(run.result)], [SEND_ENTRIES_EXIT.done, [['pick', 'sent', 'OTHER_WALLET'], ['next', recorded, null]]], run.stderr);
        assert.ok(run.stderr.includes(`${pick.name} has a saved transaction of a wallet that is not ${SENDER.address}`), run.stderr);
      }
      assert.deepEqual(w.sent.map((tx) => openForIn(tx.input)?.answer), [pick.text, next.text]);
      await writeFile(path, whole);
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', recorded, null]], 3]);
    }));

  it('proves an entry again where its file is among the ones that are proved, and sends it when the recorder does not have it', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
      await rename(w.pathOf('open', pick.id), w.pathOf('ended', pick.id));
      assert.deepEqual([states((await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } })).result), w.names('open')], [[['pick', 'waiting', 'OVER_CAP']], [`${pick.id}.json`]]);
      await rename(w.pathOf('open', pick.id), w.pathOf('ended', pick.id));
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', recorded, null]], 1]);
    }));

  it('signs nothing for an entry whose proved file cannot be read, gives what the chain says of it, and goes on with the others', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick'), await w.entry('next', { side: 'away' })];
      await w.send([]);
      const path = w.pathOf('ended', pick.id);
      await writeFile(path, '{');
      assert.deepEqual(states((await w.send([pick, next])).result), [['pick', 'not known', 'KEPT_FILE'], ['next', recorded, null]]);
      assert.deepEqual([w.sent.map((tx) => openForIn(tx.input)?.answer), await readFile(path, 'utf8')], [[next.text], '{']);
      w.recorder.record(pick, w.e.chain.finalized, START);
      assert.deepEqual([states((await w.send([pick])).result), await readFile(path, 'utf8')], [[['pick', recorded, null], ['next', recorded, null]], '{']);
    }));
});

describe('an entry that waits', () => {
  const removeFiles = async (w: SendWorld, ...picks: readonly Written[]): Promise<void> => {
    for (const { name, file } of picks) for (const path of [file, join(w.root, `${name}.signed`)]) await rm(path, { force: true });
  };

  it('has a line in each later pass that is not given its file, and goes out when nothing holds it any more', () =>
    withSender(async (w) => {
      const [stuck, behind, unsigned] = [await w.entry('stuck', addEarlierGame(w)), await w.entry('behind'), await w.write('unsigned', { side: 'away' })];
      const held = { settings: { [SEND_SETTINGS.cap]: UNDER_A_RISE }, onSleep: () => w.step() };
      await w.send([stuck, behind, unsigned], held);
      await removeFiles(w, stuck, behind, unsigned);
      const lines = (result: Awaited<ReturnType<SendWorld['send']>>['result']): unknown[] => states(result).sort();
      assert.deepEqual(lines((await w.send([], held)).result), [['behind', 'waiting', 'BEHIND'], ['stuck', 'sent', 'OVER_CAP'], ['unsigned', 'waiting', 'BEHIND']]);
      assert.deepEqual(lines((await w.send([])).result), [['behind', recorded, null], ['stuck', recorded, null], ['unsigned', 'waiting', 'NOT_SIGNED']]);
      assert.deepEqual(w.sent.map((tx) => openForIn(tx.input)?.answer), [stuck.text, stuck.text, stuck.text, behind.text]);
      w.ms = Number(START) * 1000;
      makeFinal(w);
      assert.deepEqual(lines((await w.send([])).result), [['behind', recorded, null], ['stuck', recorded, null], ['unsigned', notRecorded, null]]);
      assert.deepEqual(lines((await w.send([])).result), [['unsigned', notRecorded, null]]);
      assert.deepEqual(lines((await w.send([])).result), [], 'what is proved is told twice');
    }));

  it('is kept, beside what earlier passes left, before anything is asked of the node', () =>
    withSender(async (w) => {
      const [left, given] = [await w.entry('left', addEarlierGame(w)), await w.entry('given')];
      await w.send([left], STOPPED);
      const { chain } = w.e;
      const answers = chain.intercept;
      chain.intercept = () => ({ error: { code: -32000, message: 'busy' } });
      const r = await w.send([given, w.fileOf(named('not-there'))]);
      assert.deepEqual([r.code, r.result.refusal, r.result.complete], [SEND_ENTRIES_EXIT.refused, 'NODE_SILENT', true]);
      assert.deepEqual(states(r.result), [['given', 'waiting', 'NODE_SILENT'], ['not-there', 'waiting', 'ENTRY_FILE'], ['left', 'sent', 'NODE_SILENT']]);
      chain.intercept = answers;
      await removeFiles(w, left, given);
      assert.deepEqual(states((await w.send([])).result).sort(), [['given', recorded, null], ['left', recorded, null]]);
    }));

  it('has a line where the pass stops while it still takes up what it was given', () =>
    withSender(async (w) => {
      const [left, first] = [await w.entry('left', addEarlierGame(w)), await w.entry('first')];
      const [second, third] = [await w.entry('second', { side: 'away' }), await w.entry('third', { note: 'third' })];
      await w.send([left], STOPPED);
      const r = await withNoRenameTo(w.pathOf('open', second.id), () => w.send([first, second, third]));
      assert.deepEqual([r.code, r.result.refusal, r.result.complete, w.sent.length], [SEND_ENTRIES_EXIT.refused, 'UNEXPECTED', true, 1]);
      assert.deepEqual(states(r.result), [...['first', 'second', 'third'].map((name) => [name, 'waiting', 'UNEXPECTED']), ['left', 'sent', 'UNEXPECTED']]);
      const again = await w.send([second, third]);
      assert.deepEqual(states(again.result).sort(), ['first', 'left', 'second', 'third'].map((name) => [name, recorded, null]));
    }));

  it('has a line where an error that nothing catches ends the built command, by its place and not by its name', () => {
    const crash = `process.on('newListener', (name) => name === 'uncaughtException' && queueMicrotask(() => { throw new Error('${PASSWORD}'); }))`;
    const options = ['--import', `data:text/javascript,${encodeURIComponent(crash)}`];
    const r = spawnSync(process.execPath, [...options, MAIN, 'send-entries', 'nobody', `${PASSWORD}.entry`, 'pick.entry'], { env: {}, input: '', encoding: 'utf8' });
    const entries = ['entry 1', 'entry 2'].map((name) => unread(name, 'UNEXPECTED', 'not known'));
    assert.deepEqual([r.status, JSON.parse(r.stdout)], [SEND_ENTRIES_EXIT.stopped, { state: 'stopped', refusal: 'UNEXPECTED', sender: null, complete: false, entries }], r.stderr);
    assert.deepEqual(found(r.stdout + r.stderr, shapes(PASSWORD)), []);
  });
});

describe('an entry whose signature has expired', () => {
  it("is over at a final block of that second where the game's start cannot be read, and goes out again with a new signature", () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await sentThenAt(w, pick, START);
      const first = await w.send([pick], STOPPED);
      assert.deepEqual([states(first.result), first.result.entries[0]?.block?.time], [[['pick', 'waiting', 'ATTEMPT_OVER']], START.toString()]);
      const over = await w.send([pick]);
      assert.deepEqual([over.result.state, states(over.result)], ['done', [['pick', 'waiting', 'ATTEMPT_OVER']]], over.stderr);
      const signed = w.sent.length;
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', 'waiting', 'ATTEMPT_OVER']], signed], 'the same signature is not sent again');

      (w.e.chain.games.get(GAME) ?? assert.fail()).start = LATER_START;
      await w.sign(pick, {}, LATER_START);
      assert.deepEqual(states((await w.send([pick], STOPPED)).result), [['pick', 'sent', 'INTERRUPTED']], 'a new signature is a new attempt');
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), openForIn(w.sent.at(-1)?.input ?? '0x')?.expiry], [[['pick', recorded, null]], LATER_START], r.stderr);
    }));

  it('is not over in the second before', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await sentThenAt(w, pick, START - 1n);
      const r = await w.send([pick], STOPPED);
      assert.deepEqual(states(r.result), [['pick', 'sent', 'INTERRUPTED']]);
    }));
});

describe('what a line shows of a name and what an entry may hold', () => {
  it('takes a file whose name is an entrant, a game and a market, and keeps nothing of one with another name or a protected value in it', () =>
    withSender(async (w) => {
      const { hostname } = new URL(w.e.env.POLYGON_RPC_URL ?? '');
      const there = [await w.entry(PASSWORD), await w.entry('n'.repeat(65), { side: 'away' }), await w.entry('Pick', addEarlierGame(w))];
      const others = [named('\u001b[2J'), named('a\u202eb'), '\n{"state":"recorded"}', named(hostname), named(''), named('pick', '0431'), named('pick', GAME, 'moon'), 'pick', `${named('pick')}.more`, `more.${named('pick')}`];
      const longest = await w.entry('n'.repeat(64), { note: 'the longest name' });
      const refused = [...there.map(({ file }) => file), ...others.map((name) => w.fileOf(name))];
      const places = refused.map((_, at) => `entry ${at + 1}`);
      const r = await w.send([...refused, longest], { names: [...places, longest.name] });
      assert.deepEqual(states(r.result), [...places.map((place) => [place, 'waiting', 'ENTRY_NAME']), ['n'.repeat(64), recorded, null]]);
      assert.deepEqual([w.names('open'), w.names('ended')], [[`${longest.id}.json`], [`${longest.id}.json`]]);
      assert.deepEqual(found(r.stderr, ['\u001b', '\u202e', '"recorded"', 'n'.repeat(65), 'Pick', 'moon']), []);
      const good = [await w.entry('one'), await w.entry('two', { side: 'away' }), await w.entry('three', addEarlierGame(w))];
      assert.deepEqual(states((await w.send(good)).result), ['one', 'two', 'three', 'n'.repeat(64)].map((name) => [name, recorded, null]), 'the same entries go out under names of their own');
    }));

  it('gives an entry by its place where the name in its saved file may not be shown', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
      const path = w.pathOf('open', pick.id);
      const whole = await readFile(path, 'utf8');
      for (const name of [named(PASSWORD), named(BETTOR_KEY.slice(2))]) {
        await writeFile(path, JSON.stringify({ ...w.kept('open', pick.id), name }));
        const r = await w.send([], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
        assert.deepEqual(states(r.result), [['entry 1', 'waiting', 'OVER_CAP']]);
        assert.ok(r.stderr.includes('entry 1 can cost up to'), r.stderr);
        assert.deepEqual(states((await w.send([], STOPPED)).result), [['entry 1', 'sent', 'INTERRUPTED']]);
        assert.deepEqual(states((await w.send([], STOPPED)).result), [['entry 1', 'sent', 'INTERRUPTED']], 'the file that the pass saved is read again');
        assert.equal(w.kept('open', pick.id)?.name, null);
        w.e.chain.sends.length = 0;
        await writeFile(path, whole);
      }
      assert.deepEqual(states((await w.send([])).result), [['pick', recorded, null]]);
    }));

  it("neither sends nor keeps an entry whose text holds the wallet's password or key or the node's address, however it is written, and writes no name that holds one", () =>
    withSender(async (w) => {
      const { host } = new URL(w.e.env.POLYGON_RPC_URL ?? '');
      const held = [await w.entry('password', { note: `it is ${PASSWORD}` }), await w.entry('node', { note: host }), await w.entry('key', { note: BETTOR_KEY.slice(2).toUpperCase() })];
      const escaped = await w.write('escaped');
      await writeFile(escaped.file, escaped.text.replace('a-made-up-rule', [...PASSWORD].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')));
      const good = [await w.entry('plain'), await w.entry(BETTOR_KEY.slice(2), { note: 'its name is the key' })];
      const files = [...held, escaped, ...good];
      const names = [...files.slice(0, -1).map(({ name }) => name), `entry ${files.length}`];
      const lines = [...['password', 'node', 'key', 'escaped'].map((name) => [name, 'waiting', 'ENTRY_HOLDS_SECRET']), ['plain', recorded, null], ['entry 6', recorded, null]];
      const kept = good.map(({ id }) => `${id}.json`).sort();
      for (const [pass, open] of [['the first pass', kept], ['the next one', []]] as const) {
        const { result: r, written } = await writesOf(null, () => w.send(files, { names }));
        assert.deepEqual(states(r.result), lines, pass);
        assert.deepEqual(found([...written.values()].join('\n').toLowerCase(), [PASSWORD, BETTOR_KEY.slice(2), host]), [], pass);
        assert.deepEqual([w.names('open').sort(), w.names('ended').sort()], [open, kept], pass);
      }
      assert.deepEqual(w.sent.map((tx) => openForIn(tx.input)?.answer), good.map(({ text }) => text));
      w.ms = Number(START) * 1000;
      makeFinal(w);
      assert.deepEqual(states((await w.send(held)).result), lines.slice(0, held.length), 'after the start of its game');
      assert.deepEqual([w.names('open'), w.names('ended').length], [[], good.length]);
    }));

  describe('an entry that an earlier pass kept, whose text holds what is the password now', () => {
    const LATER_PASSWORD = 'a-later-made-up-password';
    const setPassword = async (w: SendWorld, password: string): Promise<void> => {
      await w.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, password));
      await writeFile(w.passwordFile, password);
    };
    const goesOn: Array<{ name: string; then: (w: SendWorld, pick: Written) => Promise<void>; isGone?: true }> = [
      { name: 'both go on when its transaction is in a block', then: async (w) => [w.sent[0], ...Array<undefined>(PAST_FINAL)].forEach((tx) => w.step(tx)) },
      { name: 'both go on when the password is another one again', then: (w) => setPassword(w, PASSWORD) },
      { name: 'that one takes its place when its files are taken away', then: (w, { id, file }) => Promise.all([rm(file), rm(w.pathOf('open', id))]).then(() => undefined), isGone: true },
    ];
    for (const { name, then, isGone = false } of goesOn) {
      it(`is not sent again and has nothing new signed or saved, the one behind it waits, a line says what frees it, and ${name}`, () =>
        withSender(async (w) => {
          const [pick, next] = [await w.entry('pick', { ...addEarlierGame(w), note: LATER_PASSWORD }), await w.entry('next')];
          await w.send([pick], STOPPED);
          w.e.chain.sends.length = 0;
          await setPassword(w, LATER_PASSWORD);
          await w.sign(pick, {}, LATER_START);
          const before = w.kept('open', pick.id);
          const r = await w.send([pick, next]);
          assert.deepEqual([r.code, states(r.result)], [SEND_ENTRIES_EXIT.done, [['pick', 'sent', 'ENTRY_HOLDS_SECRET'], ['next', 'waiting', 'BEHIND']]], r.stderr);
          assert.deepEqual([w.sent.length, w.kept('open', pick.id)], [1, before]);
          assert.ok(r.stderr.includes(`${W.SEND_ENTRIES.holdsPlace(pick.name, `open/${pick.id}.json`, [next.name])}\n`), r.stderr);

          await then(w, pick);
          const later = await w.send([]);
          assert.deepEqual([states(later.result).sort(), signedIn(w)], [[['next', recorded, null], ...(isGone ? [] : [['pick', recorded, null]])], 2], later.stderr);
          assert.equal(w.sent.at(-1)?.nonce, isGone ? 0n : 1n);
        }));
    }

    it('has no transaction signed where it has none yet, holds back no other, and goes out when the password is another one again', () =>
      withSender(async (w) => {
        const [pick, next] = [await w.entry('pick', { ...addEarlierGame(w), note: LATER_PASSWORD }), await w.entry('next')];
        await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_ONE_SEND } });
        const before = w.kept('open', pick.id) ?? assert.fail();
        await setPassword(w, LATER_PASSWORD);
        const r = await w.send([pick, next]);
        assert.deepEqual([r.code, states(r.result)], [SEND_ENTRIES_EXIT.done, [['pick', 'waiting', 'ENTRY_HOLDS_SECRET'], ['next', recorded, null]]], r.stderr);
        assert.deepEqual([signedIn(w), w.kept('open', pick.id)], [1, before]);

        await setPassword(w, PASSWORD);
        assert.deepEqual([states((await w.send([])).result).sort(), signedIn(w)], [[['next', recorded, null], ['pick', recorded, null]], 2]);
      }));

    it('is told as one that holds a secret also when its signature has expired, so that it is not signed again', () =>
      withSender(async (w) => {
        const pick = await w.entry('pick', { note: LATER_PASSWORD });
        await sentThenAt(w, pick, START);
        await setPassword(w, LATER_PASSWORD);
        assert.deepEqual(states((await w.send([pick])).result), [['pick', 'sent', 'ENTRY_HOLDS_SECRET']]);
        await setPassword(w, PASSWORD);
        assert.deepEqual(states((await w.send([pick], STOPPED)).result), [['pick', 'waiting', 'ATTEMPT_OVER']]);
      }));
  });
});

describe('what may not be written out', () => {
  const [ANOTHER_PASSWORD, WITHHELD_LINE] = ['another-made-up-password', `${W.SEND_ENTRIES.withheld}\n`];

  const labels: Array<{ name: string; keystore: string | null; refusal: string; line: (label: string) => string }> = [
    { name: 'names no keystore', keystore: null, refusal: 'KEYSTORE', line: W.U5 },
    { name: 'names a file that is no keystore', keystore: '{}', refusal: 'KEYSTORE', line: W.U6 },
    { name: 'names a keystore of another password', keystore: keystoreText(BETTOR_KEY, ANOTHER_PASSWORD), refusal: 'WRONG_PASSWORD', line: (label) => W.TAKE.wrongPassword(SEND_SETTINGS.password, label) },
  ];
  for (const { name, keystore, refusal, line } of labels) {
    it(`gives a fixed line in place of the one with the label where the label holds the password and ${name}, and that one for any other label`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        for (const label of [PASSWORD, `my-${PASSWORD}-1`, 'a-label']) {
          if (keystore !== null) await w.e.keystores.write(label, keystore);
          const r = await w.send([pick], { label });
          assert.deepEqual([r.code, r.result.refusal, states(r.result)], [SEND_ENTRIES_EXIT.refused, refusal, [['pick', 'waiting', refusal]]]);
          assert.ok(r.stderr.startsWith(label === 'a-label' ? `${line(label)}\n` : WITHHELD_LINE), r.stderr);
        }
        assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
      }));
  }

  it('gives the result with no name and no value in it where it would hold the password, and the whole one when the password is another', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, SENDER.address));
      await writeFile(w.passwordFile, SENDER.address);
      const r = await w.send([pick], { names: ['entry 1'] });
      assert.deepEqual([r.code, r.result], [SEND_ENTRIES_EXIT.stopped, { state: 'stopped', refusal: 'RESULT_HOLDS_SECRET', sender: null, complete: false, entries: [unread('entry 1', 'RESULT_HOLDS_SECRET', 'not known')] }]);
      assert.deepEqual(found(JSON.stringify(r), shapes(SENDER.address)), []);

      await w.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, PASSWORD));
      await writeFile(w.passwordFile, PASSWORD);
      const whole = await w.send([pick, await w.entry('next', { note: 'next' })]);
      assert.deepEqual([whole.result.sender, states(whole.result), w.sent.length], [SENDER.address, [['pick', recorded, null], ['next', recorded, null]], 2]);
    }));
});

describe('a pass that is refused', () => {
  const refusals: Array<{ name: string; refusal: string; isRead?: true; options: (w: SendWorld) => Parameters<SendWorld['send']>[1] | Promise<Parameters<SendWorld['send']>[1]> }> = [
    { name: 'no node setting', refusal: 'SETTINGS', options: () => ({ settings: { POLYGON_RPC_URL: undefined } }) },
    ...Object.values(SEND_SETTINGS).map((name) => ({ name: `no ${name}`, refusal: 'SETTINGS', options: () => ({ settings: { [name]: undefined } }) })),
    { name: 'a cap that is not an amount', refusal: 'SETTINGS', options: () => ({ settings: { [SEND_SETTINGS.cap]: '-1' } }) },
    { name: 'a folder that is not there', refusal: 'STATE_FOLDER', options: (w) => ({ settings: { [SEND_SETTINGS.state]: join(w.root, 'not-there') } }) },
    { name: 'another pass at work', refusal: 'ANOTHER_PASS', options: () => ({ lock: async () => null }) },
    { name: 'a system with no lock', refusal: 'NO_LOCK', options: () => ({ lock: async () => assert.fail() }) },
    {
      name: 'another chain',
      refusal: 'WRONG_CHAIN',
      isRead: true,
      options: (w) => {
        const { chain } = w.e;
        chain.chainId = 1n;
        return { lock: async () => ({ release: async () => void (chain.chainId = 137n) }) };
      },
    },
    {
      name: 'no contract at the recorder',
      refusal: 'NO_RECORDER_CODE',
      isRead: true,
      options: ({ e: { chain } }) => {
        const [at, code] = [RECORDER.toLowerCase(), chain.code.get(RECORDER.toLowerCase()) ?? '0x'];
        chain.code.delete(at);
        return { lock: async () => ({ release: async () => void chain.code.set(at, code) }) };
      },
    },
    {
      name: 'a recorder that names another games set than the signpost',
      refusal: 'GAMES_DIFFER',
      isRead: true,
      options: ({ recorder }) => {
        recorder.games = OTHER_GAMES;
        return { lock: async () => ({ release: async () => void (recorder.games = SET.games) }), onSign: () => assert.fail('nothing is signed') };
      },
    },
  ];
  for (const { name, refusal, isRead = false, options } of refusals) {
    it(`gives each entry a line and sends nothing: ${name}`, () =>
      withSender(async (w) => {
        const picks = [await w.entry('one'), await w.entry('two', { side: 'away' })];
        const r = await w.send(picks, await options(w));
        assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.complete], [SEND_ENTRIES_EXIT.refused, 'refused', refusal, isRead], r.stderr);
        const state = isRead ? 'waiting' : 'not known';
        assert.deepEqual([states(r.result), w.sent.length], [[['one', state, refusal], ['two', state, refusal]], 0]);
        assert.deepEqual(states((await w.send(picks)).result), [['one', recorded, null], ['two', recorded, null]]);
      }));
  }

  it("sends nothing again for an entry on its way while the recorder names another games set, says both, and goes on once it names the signpost's", () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], STOPPED);
      w.recorder.games = OTHER_GAMES;
      const r = await w.send([pick], { onSign: () => assert.fail('nothing is signed') });
      assert.deepEqual([r.code, r.result.refusal, states(r.result), w.sent.length], [SEND_ENTRIES_EXIT.refused, 'GAMES_DIFFER', [['pick', 'sent', 'GAMES_DIFFER']], 1]);
      assert.ok(r.stderr.startsWith(`The recorder names another games set: its own is ${OTHER_GAMES}, the signpost's is ${SET.games}. Report it. Nothing was sent.\n`), r.stderr);
      w.recorder.games = SET.games;
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  it("holds the recorder's games set to the one that the signpost names at the same final block, and not at a later one", () =>
    withSender(async (w) => {
      const { chain } = w.e;
      chain.changeFrom(chain.latest, (state) => {
        state.gamesEntry.contracts = [OTHER_GAMES];
      });
      const pick = await w.entry('pick');
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
      makeFinal(w);
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', 'sent', 'GAMES_DIFFER']], 1]);
    }));

  it("the built command asks for the recorder at its own address and no node but its setting's, and sends nothing where the chain has no contract there", { skip: process.platform !== 'linux' }, () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const { chain, keystores } = w.e;
      const node = chain.server.origin;
      const env = { POLYGON_RPC_URL: node, [SEND_SETTINGS.password]: w.passwordFile, [SEND_SETTINGS.state]: w.state, [SEND_SETTINGS.cap]: '1' };
      const r = await runBuilt(['send-entries', BETTOR_LABEL, pick.file, '--keystores', keystores.path], env, node);
      const asked = chain.requests.flatMap(({ method, params: [at] }) => (method === 'eth_getCode' ? [getAddress(at as string)] : []));
      const result = JSON.parse(r.stdout) as SendEntriesResult;
      assert.deepEqual([r.status, result.refusal, states(result), asked, w.sent.length], [SEND_ENTRIES_EXIT.refused, 'NO_RECORDER_CODE', [['pick', 'waiting', 'NO_RECORDER_CODE']], [DEPLOYED], 0], r.stderr);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  /** The options with which the wallet does not open, by the refusal of each. */
  const noWallet = async (w: SendWorld): Promise<Array<[string, SendOptions]>> => {
    const other = join(w.root, 'another-password');
    await writeFile(other, 'not the password\n', { mode: 0o600 });
    return [
      ['WRONG_PASSWORD', { settings: { [SEND_SETTINGS.password]: other } }],
      ['PASSWORD_FILE', { settings: { [SEND_SETTINGS.password]: join(w.root, 'not-there') } }],
      ['KEYSTORE', { label: NO_LABEL }],
    ];
  };

  it('keeps nothing and asks the node nothing where the wallet does not open for a new entry, which has its line and goes out when it is given again', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      for (const [refusal, options] of await noWallet(w)) {
        const r = await w.send([pick], options);
        assert.deepEqual([r.code, r.result.refusal, r.result.complete, states(r.result)], [SEND_ENTRIES_EXIT.refused, refusal, true, [['pick', 'waiting', refusal]]]);
        assert.deepEqual([w.names('open'), w.e.chain.requests.length], [[], 0]);
      }
      assert.deepEqual(states((await w.send([])).result), [], 'a later pass does not know of it');
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  it('stops with a line where the wallet does not open for an entry that an earlier pass left, and goes on with it when it does', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], STOPPED);
      for (const [refusal, options] of await noWallet(w)) {
        const r = await w.send([pick], options);
        assert.deepEqual([r.code, r.result.refusal, states(r.result), w.sent.length], [SEND_ENTRIES_EXIT.stopped, refusal, [['pick', 'sent', refusal]], 1]);
      }
      assert.deepEqual(states((await w.send([])).result), [['pick', recorded, null]]);
    }));

  it('opens the wallet for a new file to keep and for something to send, and for nothing else', () =>
    withSender(async (w) => {
      const [pick, unsigned] = [await w.entry('pick'), await w.write('unsigned', { side: 'away' })];
      await w.send([pick, unsigned]);
      const r = await w.send([pick, unsigned], { label: NO_LABEL });
      assert.deepEqual([r.code, r.result.sender, states(r.result)], [SEND_ENTRIES_EXIT.done, null, [['pick', recorded, null], ['unsigned', 'waiting', 'NOT_SIGNED']]], r.stderr);
      await w.sign(unsigned);
      const signed = await w.send([unsigned], { label: NO_LABEL });
      assert.deepEqual([signed.code, states(signed.result)], [SEND_ENTRIES_EXIT.refused, [['unsigned', 'waiting', 'KEYSTORE']]]);
      assert.deepEqual(states((await w.send([unsigned])).result), [['unsigned', recorded, null]]);
    }));

  it('stops with each line where the node falls silent, and goes on when it answers', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const answers = w.e.chain.intercept;
      w.e.chain.intercept = (method, params) => (method === 'eth_maxPriorityFeePerGas' ? { error: { code: -32000, message: 'busy' } } : answers?.(method, params));
      const r = await w.send([pick]);
      assert.deepEqual([r.code, r.result.refusal, states(r.result)], [SEND_ENTRIES_EXIT.stopped, 'NODE_SILENT', [['pick', 'waiting', 'NODE_SILENT']]]);
      w.e.chain.intercept = answers;
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  it('takes one label, files and one flag', async () => {
    for (const [argv, line] of [
      [['send-entries'], W.A7],
      [['send-entries', '../x'], W.A7],
      [['send-entries', 'x', 'pick.entry', '--game', '431'], W.SEND_ENTRIES_USAGE],
    ] as const) {
      const w = world({ env: {}, origins: [], tty: false });
      assert.equal(await command(w, argv), SEND_ENTRIES_EXIT.refused);
      assert.deepEqual([w.stderr(), JSON.parse(w.stdout())], [`${line}\n`, sendEntriesRefused('ARGUMENTS')]);
    }
  });

  it('goes on with what earlier passes left when it is given no file', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], { onSleep: ({ controller }) => controller.abort() });
      await rm(pick.file);
      assert.deepEqual(states((await w.send([])).result), [['pick', recorded, null]]);
    }));
});
