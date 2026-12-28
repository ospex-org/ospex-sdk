import './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseTransaction, type Hex } from 'viem';
import { SIGN_ENTRY_EXIT } from '../src/entry-result.js';
import { FINAL_WAIT } from '../src/headless.js';
import { command, world } from './world.js';
import { SEND_ENTRIES_EXIT, sendEntriesRefused, unread } from '../src/send-result.js';
import { SEND_SETTINGS, STUCK_AFTER } from '../src/send-entries.js';
import * as W from '../src/words.js';
import { ENTRANT } from './entry-world.js';
import { BETTOR_LABEL, PASSWORD } from './example.js';
import { accountIn } from './fake-chain.js';
import { AUTHOR_KEY, openForIn, RECORD_STATE, RECORDER } from './fake-recorder.js';
import { keystoreText } from './keystore-maker.js';
import { GAME, SENDER, START, states, withSender, type SendWorld } from './send-world.js';

/** The built command. */
const MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
/** Another game of the fake chain, half an hour before the example's. */
const EARLIER_GAME = 430n;
const EARLIER_START = START - 1800n;
/** Caps in POL. On the fake chain one send can cost 0.00366 at the most, the same call with a quarter more fee 0.004575, and one in a block did cost 0.002275. */
const [UNDER_ONE_SEND, UNDER_A_RISE, UNDER_TWO_SENDS] = ['0.003', '0.004', '0.005'];
const [recorded, notRecorded] = ['recorded', 'not recorded'] as const;

function addEarlierGame(w: SendWorld): Record<string, unknown> {
  const { games } = w.e.chain;
  const game = games.get(GAME);
  assert.ok(game !== undefined);
  games.set(EARLIER_GAME, { ...game, date: EARLIER_START, start: EARLIER_START });
  return { game: { id: Number(EARLIER_GAME) } };
}

const feeOf = (raw: Hex): { most: bigint; tip: bigint } => {
  const { maxFeePerGas = 0n, maxPriorityFeePerGas = 0n } = parseTransaction(raw);
  return { most: maxFeePerGas, tip: maxPriorityFeePerGas };
};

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
      const first = w.recorder.records.get(sooner.commitment);
      assert.ok(first !== undefined && (finalAtSend[1] ?? 0n) < first.from, 'the second goes before the first is final');
      assert.deepEqual(r.result.entries.map(({ transactions }) => transactions), [[w.sent[1]?.hash], [w.sent[0]?.hash]]);
      assert.deepEqual([w.names('open'), w.names('ended').length], [[], 2]);

      const again = await w.send([later, sooner]);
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
      await writeFile(join(w.root, 'pick.signed'), signing.stdout());
      const r = await w.send([written]);
      assert.deepEqual(states(r.result), [['pick', recorded, null]], r.stderr);
      assert.equal(r.result.entries[0]?.commitment, written.commitment);
    }));
});

describe('send-entries after a stop', () => {
  it('goes on where the entry had no file yet', () =>
    withSender(async (w) => {
      const [ready, late] = [await w.entry('ready'), join(w.root, 'late.entry')];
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
      const saved = w.kept('open', pick.commitment)?.transactions.map(({ raw }) => raw);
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
        assert.deepEqual(w.kept('ended', pick.commitment)?.transactions.map(({ raw }) => raw), [first.raw, second.raw]);
      }));
  }

  it('waits where its higher fee is over the cap, with everything behind it, and the next pass with a higher cap goes on', () =>
    withSender(async (w) => {
      const [stuck, behind] = [await w.entry('stuck', addEarlierGame(w)), await w.entry('behind')];
      const r = await w.send([stuck, behind], { settings: { [SEND_SETTINGS.cap]: UNDER_A_RISE }, onSleep: () => w.step() });
      assert.deepEqual([r.code, states(r.result)], [SEND_ENTRIES_EXIT.done, [['stuck', 'sent', 'OVER_CAP'], ['behind', 'waiting', 'BEHIND']]]);
      assert.match(r.stderr, /^stuck can cost up to 0\.0045\d* POL, and OSPEX_ENTRY_COST_CAP allows 0\.004 POL, so that fee is not paid\. Entries that wait behind it: behind\. The next pass tries again\. To pay more, raise OSPEX_ENTRY_COST_CAP\.$/m);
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
      assert.deepEqual([new Set(w.sent.map(({ raw }) => raw)).size, w.sent[0]?.nonce], [1, 1n], 'only the same bytes, again');
    }));

  it('is still seen into a block when its entry is recorded by another sender, since it holds the nonce of the next one', () =>
    withSender(async (w) => {
      const [pick, next] = [await w.entry('pick'), await w.entry('next', { side: 'away' })];
      await w.send([pick], { onSleep: ({ controller }) => controller.abort() });
      w.recorder.record(pick.commitment, w.e.chain.latest, START);
      for (let i = 0; i < 4; i++) w.step();
      const held = await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_A_RISE }, onSleep: () => w.step() });
      assert.deepEqual(states(held.result), [['pick', recorded, null]]);
      assert.deepEqual([w.names('open'), w.names('ended')], [[`${pick.commitment}.json`], []], 'it stays open while its transaction can take the nonce');
      const r = await w.send([next]);
      assert.deepEqual([states(r.result), w.sent.at(-1)?.nonce], [[['next', recorded, null], ['pick', recorded, null]], 1n], r.stderr);
      assert.deepEqual([w.names('open'), w.names('ended').length, w.recorder.records.size], [[], 2, 2]);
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
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  it('counts a transaction with no receipt at the most that it can cost, where another one took its nonce', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], { onSleep: ({ controller }) => controller.abort() });
      const { chain } = w.e;
      chain.sends.length = 0;
      chain.changeFrom(chain.latest, (state) => void state.accounts.set(SENDER.address.toLowerCase(), { ...accountIn(state, SENDER.address), nonce: 1n }));
      const held = await w.send([pick], { settings: { [SEND_SETTINGS.cap]: UNDER_TWO_SENDS } });
      assert.deepEqual([states(held.result), w.sent.length], [[['pick', 'waiting', 'OVER_CAP']], 1]);
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), w.sent.map(({ nonce }) => nonce)], [[['pick', recorded, null]], [0n, 1n]]);
    }));

  it('stops at an entry that the wallet cannot pay for, and says where to send POL', () =>
    withSender(async (w) => {
      const [pick, behind] = [await w.entry('pick', addEarlierGame(w)), await w.entry('behind')];
      const wallet = w.e.chain.account(SENDER.address, { pol: 10n ** 15n });
      const r = await w.send([pick, behind]);
      assert.deepEqual([states(r.result), w.sent.length], [[['pick', 'waiting', 'SHORT_OF_POL'], ['behind', 'waiting', 'BEHIND']], 0]);
      assert.ok(r.stderr.includes(`the wallet holds 0.001 POL. Entries that wait behind it: behind. Send POL to ${SENDER.address}.`), r.stderr);
      wallet.pol = 10n ** 18n;
      assert.deepEqual(states((await w.send([pick, behind])).result), [['pick', recorded, null], ['behind', recorded, null]]);
    }));
});

describe('what the chain says of an entry', () => {
  it('is recorded when another sender sent it, with nothing sent here', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      w.recorder.record(pick.commitment, w.e.chain.latest, START);
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), w.sent.length], [[['pick', recorded, null]], 0]);
    }));

  for (const [name, state] of Object.entries(RECORD_STATE)) {
    it(`is ${state === RECORD_STATE.open ? '' : 'not '}recorded after the game's start when its record is ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        if (state !== RECORD_STATE.absent) w.recorder.record(pick.commitment, w.e.chain.latest, START, state);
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
    { name: 'of another entry', over: { commitment: `0x${'1'.repeat(64)}` } },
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

  it('gives a line to each file that is not an entry, and goes on with the others', () =>
    withSender(async (w) => {
      const files: Array<[string, string]> = [['empty', ''], ['marked', '\ufeff{}'], ['list', '[]'], ['other', '{"format":"x","game":{"id":431},"author":"0xf02b60da7631b1ed43d7d98220265e1212fb3321"}']];
      for (const [name, text] of files) await writeFile(join(w.root, `${name}.entry`), text);
      const pick = await w.entry('pick');
      const r = await w.send([...files.map(([name]) => join(w.root, `${name}.entry`)), pick]);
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
      assert.deepEqual([r.code, r.result.refusal, w.sent.length, w.kept('open', pick.commitment)], [SEND_ENTRIES_EXIT.stopped, 'TRANSACTION_DIFFERS', 1, null]);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  it('says that a file of its own cannot be read, and makes no second entry', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], { onSleep: ({ controller }) => controller.abort() });
      await writeFile(join(w.state, 'open', `${pick.commitment}.json`), '{');
      const r = await w.send([pick]);
      assert.ok(r.stderr.startsWith(`${pick.commitment}.json in the folder of open entries could not be read`), r.stderr);
      assert.equal(w.recorder.records.size, 1);
    }));
});

describe('a pass that is refused', () => {
  const refusals: Array<{ name: string; refusal: string; options: (w: SendWorld) => Parameters<SendWorld['send']>[1] | Promise<Parameters<SendWorld['send']>[1]> }> = [
    { name: 'no node setting', refusal: 'SETTINGS', options: () => ({ settings: { POLYGON_RPC_URL: undefined } }) },
    ...Object.values(SEND_SETTINGS).map((name) => ({ name: `no ${name}`, refusal: 'SETTINGS', options: () => ({ settings: { [name]: undefined } }) })),
    { name: 'a cap that is not an amount', refusal: 'SETTINGS', options: () => ({ settings: { [SEND_SETTINGS.cap]: '-1' } }) },
    { name: 'a folder that is not there', refusal: 'STATE_FOLDER', options: (w) => ({ settings: { [SEND_SETTINGS.state]: join(w.root, 'not-there') } }) },
    { name: 'another pass at work', refusal: 'ANOTHER_PASS', options: () => ({ lock: async () => null }) },
    { name: 'a system with no lock', refusal: 'NO_LOCK', options: () => ({ lock: async () => assert.fail() }) },
    {
      name: 'another chain',
      refusal: 'WRONG_CHAIN',
      options: (w) => {
        const { chain } = w.e;
        chain.chainId = 1n;
        return { lock: async () => ({ release: async () => void (chain.chainId = 137n) }) };
      },
    },
    {
      name: 'no contract at the recorder',
      refusal: 'NO_RECORDER_CODE',
      options: ({ e: { chain } }) => {
        const [at, code] = [RECORDER.toLowerCase(), chain.code.get(RECORDER.toLowerCase()) ?? '0x'];
        chain.code.delete(at);
        return { lock: async () => ({ release: async () => void chain.code.set(at, code) }) };
      },
    },
  ];
  for (const { name, refusal, options } of refusals) {
    it(`gives each entry a line and sends nothing: ${name}`, () =>
      withSender(async (w) => {
        const picks = [await w.entry('one'), await w.entry('two', { side: 'away' })];
        const r = await w.send(picks, await options(w));
        assert.deepEqual([r.code, r.result.state, r.result.refusal], [SEND_ENTRIES_EXIT.refused, 'refused', refusal], r.stderr);
        assert.deepEqual([states(r.result), w.sent.length], [[['one', 'waiting', refusal], ['two', 'waiting', refusal]], 0]);
        assert.deepEqual(states((await w.send(picks)).result), [['one', recorded, null], ['two', recorded, null]]);
      }));
  }

  it('the built command says that it has no address for the recorder, and asks the node nothing', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const env = { POLYGON_RPC_URL: w.e.env.POLYGON_RPC_URL, [SEND_SETTINGS.password]: w.passwordFile, [SEND_SETTINGS.state]: w.state, [SEND_SETTINGS.cap]: '1' };
      const r = spawnSync(process.execPath, [MAIN, 'send-entries', BETTOR_LABEL, pick.file, '--keystores', w.e.keystores.path], { env, input: '', encoding: 'utf8' });
      assert.deepEqual([r.status, JSON.parse(r.stdout), w.e.chain.requests.length], [SEND_ENTRIES_EXIT.refused, sendEntriesRefused('NO_RECORDER', [unread('pick', 'NO_RECORDER')]), 0], r.stderr);
    }));

  it('stops with each line where the wallet does not open, and goes on when it does', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const other = join(w.root, 'another-password');
      await writeFile(other, 'not the password\n', { mode: 0o600 });
      for (const [refusal, options] of [
        ['WRONG_PASSWORD', { settings: { [SEND_SETTINGS.password]: other } }],
        ['PASSWORD_FILE', { settings: { [SEND_SETTINGS.password]: join(w.root, 'not-there') } }],
        ['KEYSTORE', { label: 'not-there' }],
      ] as const) {
        const r = await w.send([pick], options);
        assert.deepEqual([r.code, r.result.refusal, states(r.result), w.sent.length], [SEND_ENTRIES_EXIT.stopped, refusal, [['pick', 'waiting', refusal]], 0]);
      }
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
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
