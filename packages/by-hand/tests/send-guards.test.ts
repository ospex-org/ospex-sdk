import './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { formatEther, parseTransaction, toHex, type Hex, type TransactionSerializable } from 'viem';
import type { Locker } from '../src/context.js';
import { readEntry } from '../src/entry.js';
import { flockLocker } from '../src/headless.js';
import { readSent } from '../src/open-for.js';
import { SEND_SETTINGS } from '../src/send-entries.js';
import { SEND_ENTRIES_EXIT } from '../src/send-result.js';
import * as W from '../src/words.js';
import { BETTOR_LABEL } from './example.js';
import type { FakeBlock, SendAnswer, SentTransaction } from './fake-chain.js';
import { AUTHOR, keyOf, openForData, openForIn, RECORD_STATE, RECORDER, RECORDER_FORMATS, type OpenForArgs, type RecordKey } from './fake-recorder.js';
import { stepsOf, withNoRemovalOf, withNoRenameTo } from './file-door.js';
import { BETTOR_KEY, MAKER, STRANGER } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { memoryLocker } from './payout-world.js';
import { DIST } from './reach.js';
import { GAME, SENDER, START, states, withSender, type Kept, type SendOptions, type SendRun, type SendWorld, type Written } from './send-world.js';
import type { Transaction } from './signer-door.js';

const POSIX = process.platform !== 'win32';
const POLYGON = 137;
const GWEI = 10n ** 9n;
/** Another game of the fake chain, half an hour before the example's. */
const [EARLIER_GAME, EARLIER_START] = [430n, START - 1800n];
/** The gas limit of a send on the fake chain, and the most that one unit of it can cost at the chain's own fee. */
const [GAS, FEE] = [60_000n, 61n * GWEI];
/** What one send can cost at the most, what the same call can cost with its fee a quarter higher, and what one in a block did cost: in wei. */
const [ONE_SEND, ONE_RISE, ONE_IN_A_BLOCK] = [GAS * FEE, GAS * ((FEE * 125n) / 100n + 1n), 50_000n * 45_500_000_000n];
/** The most bytes that a password file has. */
const PASSWORD_BYTES = 1_024;
/** More steps than the final block is behind the latest one. */
const PAST_FINAL = 4;
/** The file in the pass's folder that its lock is on. */
const LOCK = 'send-entries.lock';
/** How long the system may take to let go of what an ended process held, in milliseconds. */
const LETS_GO_MS = 10_000;
/** A program that takes the lock on the path that it is given and ends without giving it back: with 0 where it had it. */
const TAKES_AND_ENDS = `const { flockLocker } = await import(${JSON.stringify(pathToFileURL(join(DIST, 'headless.js')).href)}); process.exit((await flockLocker(process.argv[1], 0)) === null ? 1 : 0);`;
/** Stops a pass at its first wait, which comes after its first send. */
const STOPPED: SendOptions = { onSleep: ({ controller }) => controller.abort() };
const recorded = 'recorded';

/** The setting that lets an entry cost this many wei. */
const capOf = (wei: bigint): SendOptions => ({ settings: { [SEND_SETTINGS.cap]: formatEther(wei) } });

/** What the end of a pass's process does to a lock that the pass still holds. */
const endProcess = (w: SendWorld): void => w.locks.clear();

/** Puts new blocks on the chain until the latest one before them is final. */
function makeFinal(w: SendWorld): void {
  for (let i = 0; i < PAST_FINAL; i++) w.step();
}

/** Puts a sent transaction in the latest block as one that failed. */
function fail(w: SendWorld, tx: SentTransaction | undefined): void {
  const { chain } = w.e;
  w.recorder.mine(tx ?? assert.fail('nothing was sent'), chain.head(chain.latest, 0n), true);
}

/** Whether the pass has a file of its own on an entry among the open ones, and whether it has one among the proved ones. */
const isIn = (w: SendWorld, { id }: Written): [boolean, boolean] => [w.names('open').includes(`${id}.json`), w.names('ended').includes(`${id}.json`)];

/** The four parts of the key that the recorder has an entry under. */
const partsOf = ({ author, gameId, format, commitment }: RecordKey): RecordKey => ({ author, gameId, format, commitment });

const signedIn = (w: SendWorld): number => new Set(w.sent.map(({ raw }) => raw)).size;

const finalOf = (w: SendWorld): FakeBlock => w.e.chain.blocks.get(w.e.chain.finalized) ?? assert.fail('no final block');

describe('the key that an entry is proved by', () => {
  for (const [at, part] of (['author', 'gameId', 'format', 'commitment'] as const).entries()) {
    it(`a question with another ${part} finds no record, and the exact one proves the entry`, () =>
      withSender(async (w) => {
        const pick = await w.write('pick');
        w.recorder.record(pick, w.e.chain.finalized, START);
        const { chain } = w.e;
        const answers = chain.intercept;
        const last = 10 + 64 * (at + 1) - 1;
        chain.intercept = (method, params) => {
          const [call, ...rest] = params as [{ to: string; data: Hex }, ...unknown[]];
          const asksForRecord = method === 'eth_call' && call.data.length === 10 + 64 * 4;
          if (!asksForRecord) return answers?.(method, params);
          const { data } = call;
          return answers?.(method, [{ ...call, data: `${data.slice(0, last)}${data[last] === '1' ? '2' : '1'}${data.slice(last + 1)}` }, ...rest]);
        };
        assert.deepEqual(states((await w.send([pick])).result), [['pick', 'waiting', 'NOT_SIGNED']]);
        const asked = w.recorder.asked.at(-1) ?? assert.fail();
        assert.deepEqual((Object.keys(asked) as Array<keyof RecordKey>).filter((name) => asked[name] !== pick[name]), [part]);

        chain.intercept = answers;
        assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
        assert.deepEqual(w.recorder.asked.at(-1), partsOf(pick));
      }));
  }
});

describe('a pass with many entries', () => {
  it("each entry goes out with its own author's signature, is proved by its own key and has its own line, and two files with the same bytes share one transaction", () =>
    withSender(async (w) => {
      const earlier = w.addGame(EARLIER_GAME, EARLIER_START);
      const [stranger, maker] = [STRANGER, MAKER].map(({ address }) => address.toLowerCase());
      const shared = { author: stranger, format: 'ospex.model-pick.v1', market: 'total' };
      const picks = [
        await w.entry('one'),
        await w.entry('one', { format: 'ospex.person-pick.v1', market: 'total' }),
        await w.entry('one', { ...earlier, format: 'ospex.model-pick.v1', market: 'moneyline' }),
        await w.entry('two', shared),
        await w.entry('three', { ...earlier, author: maker, format: 'ospex.person-pick.v1' }),
      ];
      const [, , , original] = picks;
      const twin = await w.entry('four', shared);
      assert.deepEqual([twin.id, twin.name === original?.name], [original?.id, false]);
      const formats = new Set(picks.map(({ format }) => format));
      assert.deepEqual([...formats].sort(), Object.values(RECORDER_FORMATS).sort());

      const given = [...picks, twin];
      const r = await w.send(given);
      assert.deepEqual(r.result.entries.map(({ entry, state }) => [entry, state]), given.map(({ name }) => [name, recorded]), r.stderr);
      assert.equal(w.sent.length, picks.length);
      for (const [at, pick] of given.entries()) {
        const own = w.sent.filter(({ input }) => openForIn(input)?.answer === pick.text);
        const [tx] = own;
        assert.ok(tx !== undefined && own.length === 1, `${pick.name} has one transaction`);
        const { expiry, signature } = JSON.parse(await readFile(join(w.root, `${pick.name}.signed`), 'utf8')) as { expiry: string; signature: Hex };
        const { author, gameId, format, text: answer, commitment } = pick;
        assert.deepEqual(openForIn(tx.input), { author, gameId, format, answer, expiry: BigInt(expiry), signature }, `${pick.name} goes out as its author signed it`);
        assert.deepEqual([w.kept('ended', pick.id)?.transactions, w.kept('ended', pick.id)?.signed], [[tx.raw], { expiry, signature }]);
        const line = r.result.entries[at] ?? assert.fail();
        assert.deepEqual(
          [line.author, line.game, line.format === null ? null : RECORDER_FORMATS[line.format], line.commitment, line.transactions],
          [author, gameId.toString(), format, commitment, [tx.hash]],
          `${pick.name} has its own line`,
        );
      }
      assert.deepEqual([...new Set(w.recorder.asked.map(keyOf))].sort(), picks.map(keyOf).sort(), 'nothing is asked by a mixed key');
      assert.equal(w.names('ended').length, picks.length);
    }));
});

describe('the one call that is sent', () => {
  interface Change {
    name: string;
    change: (tx: Transaction, args: OpenForArgs) => Record<string, unknown>;
  }
  const called = (over: (args: OpenForArgs) => Partial<OpenForArgs>): Change['change'] => (_tx, args) => ({ data: openForData({ ...args, ...over(args) }) });
  /** One thing at a time that no transaction of this command may have, sent or kept. */
  const never: Change[] = [
    { name: 'another contract', change: () => ({ to: SENDER.address }) },
    { name: 'POL', change: () => ({ value: 1n }) },
    { name: 'another chain', change: () => ({ chainId: 1 }) },
    { name: 'an access list', change: () => ({ accessList: [{ address: RECORDER, storageKeys: [] }] }) },
    { name: 'an older type', change: () => ({ type: 'eip2930', gasPrice: FEE, maxFeePerGas: undefined, maxPriorityFeePerGas: undefined }) },
    { name: 'no call', change: () => ({ data: '0x' }) },
    { name: 'a byte after the call', change: ({ data }) => ({ data: `${data}00` }) },
    { name: 'another author', change: called(() => ({ author: STRANGER.address })) },
    { name: 'another game', change: called(({ gameId }) => ({ gameId: gameId + 1n })) },
    { name: 'another format', change: called(() => ({ format: RECORDER_FORMATS['ospex.person-pick.v1'] })) },
    { name: 'another text', change: called(({ answer }) => ({ answer: `${answer} ` })) },
    { name: 'another expiry', change: called(({ expiry }) => ({ expiry: expiry + 1n })) },
    { name: "a signature that is not the author's", change: called(({ signature }) => ({ signature: `${signature.slice(0, -2)}${signature.endsWith('1b') ? '1c' : '1b'}` as Hex })) },
  ];
  /** What a later transaction of the same entry may have, and the one that was prepared may not. */
  const later: Change[] = [
    { name: 'the next nonce', change: ({ nonce = 0 }) => ({ nonce: nonce + 1 }) },
    { name: 'more gas', change: ({ gas = 0n }) => ({ gas: gas + 1n }) },
    { name: 'a higher fee', change: ({ maxFeePerGas = 0n }) => ({ maxFeePerGas: maxFeePerGas + 1n }) },
    { name: 'a higher tip', change: ({ maxPriorityFeePerGas = 0n }) => ({ maxPriorityFeePerGas: maxPriorityFeePerGas + 1n }) },
  ];

  /** What the wallet is asked to sign for an entry, in a pass that keeps and sends nothing of it. */
  async function askedFor(w: SendWorld, pick: Written): Promise<{ tx: Transaction; args: OpenForArgs }> {
    const asked: Transaction[] = [];
    await w.send([pick], { onSign: (tx) => void asked.push({ ...tx }), seams: { afterTransactionSignature: () => '0x' } });
    const [tx] = asked;
    assert.ok(tx !== undefined && asked.length === 1);
    return { tx, args: openForIn(tx.data ?? '0x') ?? assert.fail() };
  }
  const signedBy = (account: typeof SENDER, tx: Omit<Transaction, 'gasPrice' | 'type'>, over: Record<string, unknown> = {}): Promise<Hex> => account.signTransaction({ type: 'eip1559', ...tx, ...over } as TransactionSerializable);

  it('a signed transaction with one thing changed is neither kept nor sent, and the one that was prepared reaches the node as it was', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const { tx, args } = await askedFor(w, pick);
      const wrong = await Promise.all([...never, ...later].map(async ({ name, change }) => ({ name, raw: await signedBy(SENDER, tx, change(tx, args)) })));
      for (const { name, raw } of [...wrong, { name: 'another wallet', raw: await signedBy(AUTHOR, tx) }]) {
        const r = await w.send([pick], { seams: { afterTransactionSignature: () => raw } });
        assert.deepEqual([r.code, r.result.refusal, states(r.result)], [SEND_ENTRIES_EXIT.stopped, 'TRANSACTION_DIFFERS', [['pick', 'waiting', 'TRANSACTION_DIFFERS']]], name);
        assert.deepEqual([w.sent.length, w.kept('open', pick.id)?.transactions], [0, []], name);
      }

      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
      const [sent] = w.sent;
      assert.ok(sent !== undefined && w.sent.length === 1);
      assert.equal(sent.raw, await signedBy(SENDER, tx));
      const { type, chainId, to, data, value = 0n, accessList = [], nonce = 0, gas } = parseTransaction(sent.raw);
      assert.deepEqual([type, chainId, to?.toLowerCase(), value, accessList, nonce, gas, sent.from], ['eip1559', POLYGON, RECORDER.toLowerCase(), 0n, [], 0, GAS, SENDER.address]);
      const { author, gameId, format, text: answer } = pick;
      assert.deepEqual(openForIn(data ?? '0x'), { author, gameId, format, answer, expiry: START, signature: args.signature });
    }));

  it("a kept transaction with one thing changed holds its entry back, another wallet's is left alone, and a lawful one and its replacement go on", () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const { tx, args } = await askedFor(w, pick);
      const path = w.pathOf('open', pick.id);
      const kept = JSON.parse(await readFile(path, 'utf8')) as Kept;
      const keep = (...transactions: Hex[]): Promise<void> => writeFile(path, JSON.stringify({ ...kept, transactions }));
      const entry = readEntry(Buffer.from(pick.text));
      assert.ok(typeof entry !== 'string');
      for (const { name, change } of never) {
        const raw = await signedBy(SENDER, tx, change(tx, args));
        assert.equal(await readSent(raw, RECORDER, entry), null, name);
        await keep(raw);
        const r = await w.send([pick]);
        assert.deepEqual([states(r.result), w.sent.length], [[['pick', 'not known', 'KEPT_FILE']], 0], name);
      }
      await keep(await signedBy(AUTHOR, tx));
      const anothers = await w.send([pick]);
      assert.deepEqual([states(anothers.result), w.sent.length], [[['pick', 'sent', 'OTHER_WALLET']], 0]);

      const first = await signedBy(SENDER, tx);
      for (const { name, change } of later) {
        const second = await signedBy(SENDER, tx, change(tx, args));
        assert.equal((await readSent(second, RECORDER, entry))?.serialized, second, name);
        await keep(first, second);
        const before = w.sent.length;
        const r = await w.send([pick], STOPPED);
        const next = name === 'the next nonce' ? first : second;
        assert.deepEqual([states(r.result), w.sent.slice(before).map(({ raw }) => raw)], [[['pick', 'sent', 'INTERRUPTED']], [next]], name);
        w.e.chain.sends.length = 0;
      }
      await keep(first);
      const r = await w.send([pick]);
      assert.deepEqual([states(r.result), r.result.entries[0]?.transactions, w.sent.at(-1)?.raw], [[['pick', recorded, null]], [w.sent.at(-1)?.hash], first]);
    }));
});

describe('two passes at one moment', () => {
  const ways: Array<{ name: string; skip: boolean; lockOf: (w: SendWorld, asked: unknown[]) => Locker | null }> = [
    {
      name: 'a lock in memory, asked for by its one path and with no wait',
      skip: false,
      lockOf: (w, asked) => (path, waitMs) => {
        asked.push([path, waitMs]);
        return memoryLocker(w.locks)(path, waitMs);
      },
    },
    { name: "the system's own lock", skip: !POSIX, lockOf: () => null },
  ];
  for (const { name, skip, lockOf } of ways) {
    it(`the second is refused and sends nothing while the first is at work, and with nobody else there it sends: ${name}`, { skip }, () =>
      withSender(async (w) => {
        const [pick, other] = [await w.entry('pick'), await w.entry('other', { side: 'away' })];
        const asked: unknown[] = [];
        const lock = lockOf(w, asked);
        const seconds: Array<Promise<SendRun>> = [];
        const first = await w.send([pick], {
          lock,
          onTrace: (event) => {
            if (event === 'send') seconds.push(w.send([other], { lock }));
          },
          onLine: () => Promise.all(seconds).then(() => undefined),
        });
        const [second] = await Promise.all(seconds);
        assert.ok(second !== undefined && seconds.length === 1);
        const { code, result } = second;
        assert.deepEqual([code, result.refusal, states(result)], [SEND_ENTRIES_EXIT.refused, 'ANOTHER_PASS', [['other', 'not known', 'ANOTHER_PASS']]]);
        assert.deepEqual([states(first.result), w.sent.map(({ input }) => openForIn(input)?.answer)], [[['pick', recorded, null]], [pick.text]]);

        const path = join(w.state, LOCK);
        if (lock !== null) assert.deepEqual([asked, w.locks.size], [[[path, 0], [path, 0]], 0]);
        else {
          const free = await flockLocker(path, 0);
          assert.notEqual(free, null, 'the first pass gave it back itself: this process goes on');
          await free?.release();
        }
        assert.deepEqual(states((await w.send([other], { lock })).result), [['other', recorded, null], ['pick', recorded, null]]);
      }));
  }

  it('a pass that the disk stops gives the lock back itself, after its line', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const heldAtLine: number[] = [];
      const r = await withNoRenameTo(w.pathOf('open', pick.id), () => w.send([pick], { onLine: () => void heldAtLine.push(w.locks.size) }));
      assert.deepEqual([r.result.refusal, w.sent.length, heldAtLine, w.locks.size], ['UNEXPECTED', 0, [1], 0]);
      assert.deepEqual(states((await w.send([pick])).result), [['pick', recorded, null]]);
    }));

  for (const { name, options, sends } of [
    { name: 'after its one send', options: {}, sends: 1 },
    { name: 'with its entry over the cap, so that it sends nothing', options: capOf(ONE_SEND - 1n), sends: 0 },
  ]) {
    it(`a pass whose words cannot be written ends with no result, and once its process has ended the next pass takes the lock and nothing is sent twice: ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        const { code, stdout } = await w.unheard([pick], options);
        assert.deepEqual([code, stdout.includes('{'), w.sent.length], [SEND_ENTRIES_EXIT.stopped, false, sends]);
        endProcess(w);
        const { result } = await w.send([pick]);
        assert.deepEqual([result.refusal, states(result), w.sent.length], [null, [['pick', recorded, null]], 1]);
      }));
  }

  it("the system's own lock is free once the process that held it has ended without giving it back", { skip: !POSIX }, () =>
    withSender(async (w) => {
      const path = join(w.state, LOCK);
      const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '--eval', TAKES_AND_ENDS, path], { env: {}, input: '', encoding: 'utf8' });
      assert.equal(status, 0, stderr);
      const next = await flockLocker(path, LETS_GO_MS);
      assert.notEqual(next, null);
      await next?.release();
    }));
});

describe('what an entry may cost, to the last wei', () => {
  const held = 'OVER_CAP';
  it('a first send at the cap goes out, and one that is a wei over it does not', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      assert.deepEqual([states((await w.send([pick], capOf(ONE_SEND - 1n))).result), w.sent.length], [[['pick', 'waiting', held]], 0]);
      assert.deepEqual([states((await w.send([pick], capOf(ONE_SEND))).result), w.sent.length], [[['pick', recorded, null]], 1]);
    }));

  it('a replacement at the cap goes out, and one that is a wei over it does not', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const onSleep = (): void => w.step(signedIn(w) < 2 ? undefined : w.due());
      assert.deepEqual([states((await w.send([pick], { ...capOf(ONE_RISE - 1n), onSleep })).result), signedIn(w)], [[['pick', 'sent', held]], 1]);
      assert.deepEqual([states((await w.send([pick], { ...capOf(ONE_RISE), onSleep })).result), signedIn(w)], [[['pick', recorded, null]], 2]);
    }));

  it('a send after one that failed goes out where both are at the cap together, and not a wei over it', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await w.send([pick], STOPPED);
      fail(w, w.sent[0]);
      makeFinal(w);
      const both = ONE_IN_A_BLOCK + ONE_SEND;
      assert.deepEqual([states((await w.send([pick], capOf(both - 1n))).result), w.sent.length], [[['pick', 'waiting', held]], 1]);
      assert.deepEqual([states((await w.send([pick], capOf(both))).result), w.sent.length], [[['pick', recorded, null]], 2]);
    }));

  it('a wallet that holds just what a send can cost pays for it, and one that holds a wei less does not', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const wallet = w.e.chain.account(SENDER.address, { pol: ONE_SEND - 1n });
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', 'waiting', 'SHORT_OF_POL']], 0]);
      wallet.pol = ONE_SEND;
      assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', recorded, null]], 1]);
    }));

  it("a replacement pays the chain's own fee where that is over a quarter more, and that fee is held to the cap too", () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const { chain } = w.e;
      const [base, tip] = [40n * GWEI, 50n * GWEI];
      const fee = 2n * base + tip;
      const onSleep = (): void => {
        w.step(signedIn(w) < 2 ? undefined : w.due());
        chain.tip = tip;
        (chain.blocks.get(chain.latest) ?? assert.fail()).baseFeePerGas = base;
      };
      assert.deepEqual([states((await w.send([pick], { ...capOf(GAS * fee - 1n), onSleep })).result), signedIn(w)], [[['pick', 'sent', held]], 1]);
      assert.deepEqual([states((await w.send([pick], { ...capOf(GAS * fee), onSleep })).result), signedIn(w)], [[['pick', recorded, null]], 2]);
      const { maxFeePerGas, maxPriorityFeePerGas } = parseTransaction(w.sent.at(-1)?.raw ?? '0x');
      assert.deepEqual([maxFeePerGas, maxPriorityFeePerGas], [fee, tip]);
    }));
});

describe('a final block that is taken back', () => {
  /** Runs `change` just before the node gives a block by its number for the `nth` time. */
  function justBefore(w: SendWorld, number: bigint, nth: number, change: () => void): void {
    const { chain } = w.e;
    const answers = chain.intercept;
    let times = 0;
    chain.intercept = (method, params) => {
      if (method === 'eth_getBlockByNumber' && params[0] === toHex(number) && ++times === nth) change();
      return answers?.(method, params);
    };
  }

  const shown: Array<{ what: string; state: string; show: (w: SendWorld, pick: Written, final: FakeBlock) => void }> = [
    { what: 'the record', state: recorded, show: (w, pick, final) => w.recorder.stage(pick, final, START) },
    {
      what: "the game's start behind it",
      state: 'not recorded',
      show: (w, _pick, { number, timestamp }) => w.e.chain.stage(number, ({ games }) => void games.set(GAME, { ...(games.get(GAME) ?? assert.fail()), start: timestamp })),
    },
  ];
  for (const { what, state, show } of shown) {
    for (const stands of [false, true]) {
      it(`${stands ? 'proves its entry where it stands' : 'proves nothing, and the block in its place is read'}: it had ${what}`, () =>
        withSender(async (w) => {
          const pick = await w.write('pick');
          const final = finalOf(w);
          show(w, pick, final);
          if (!stands) justBefore(w, final.number, 1, () => w.e.chain.reorg(final.number));
          const { result } = await w.send([pick], { isJudgedByTest: true });
          assert.deepEqual(states(result), [stands ? ['pick', state, null] : ['pick', 'waiting', 'NOT_SIGNED']]);
          assert.deepEqual([result.entries[0]?.block?.hash, w.recorder.asked.length], stands ? [final.hash, 1] : [undefined, 2]);
        }));
    }
  }

  for (const stands of [false, true]) {
    it(`${stands ? 'shows that a transaction failed where it stands, and a new one is signed' : 'shows nothing of a transaction, and the same bytes go again'}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        await w.send([pick], STOPPED);
        const { chain } = w.e;
        const mined = chain.latest;
        fail(w, w.sent[0]);
        makeFinal(w);
        const { number } = finalOf(w);
        assert.ok(number > mined);
        const takeBack = (): void => {
          for (let at = mined; at <= chain.latest; at++) chain.reorg(at);
          chain.receipts.clear();
          chain.changeFrom(mined, ({ accounts }) => void ((accounts.get(SENDER.address.toLowerCase()) ?? assert.fail()).nonce = 0n));
        };
        if (!stands) justBefore(w, number, 2, takeBack);
        const r = await w.send([pick]);
        assert.deepEqual([states(r.result), signedIn(w), w.sent.map(({ nonce }) => nonce)], [[['pick', recorded, null]], stands ? 2 : 1, [0n, stands ? 1n : 0n]], r.stderr);
      }));
  }
});

describe("before a game's start", () => {
  for (const [name, state] of Object.entries(RECORD_STATE)) {
    it(`an entry whose record is ${name} at a final block is ${state === RECORD_STATE.open ? 'recorded' : 'neither recorded nor not recorded'}`, () =>
      withSender(async (w) => {
        const pick = await w.write('pick');
        if (state !== RECORD_STATE.absent) w.recorder.record(pick, w.e.chain.finalized, START, state);
        assert.ok(finalOf(w).timestamp < START);
        assert.deepEqual(states((await w.send([pick])).result), [state === RECORD_STATE.open ? ['pick', recorded, null] : ['pick', 'waiting', 'NOT_SIGNED']]);
      }));
  }
});

describe('the order of the steps on the disk', () => {
  /** Runs a pass and gives what it does to the disk and what it sends, in one order. */
  const traced = (w: SendWorld, pick: Written, options: SendOptions = {}): ReturnType<typeof stepsOf<SendRun>> =>
    stepsOf((send) => w.send([pick], { ...options, onTrace: (event) => void (event === 'send' && send()) }));

  it('a transaction is flushed and in its place before it is sent, and an entry leaves the open ones only in the second pass that has its end', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const [open, ended] = [w.pathOf('open', pick.id), w.pathOf('ended', pick.id)];
      const { result, steps } = await traced(w, pick);
      assert.deepEqual(states(result.result), [['pick', recorded, null]]);
      const moves = steps.filter(({ did }) => did === 'rename' || did === 'remove' || did === 'send').map(({ path, did }) => [did, path]);
      assert.deepEqual(moves, [['rename', open], ['rename', open], ['send', ''], ['rename', ended]]);
      const save = ['open', 'write', 'flush', 'close', 'rename', ...(POSIX ? ['open', 'flush', 'close'] : [])];
      const sent = steps.findIndex(({ did }) => did === 'send');
      assert.deepEqual(steps.slice(sent - save.length, sent + 1).map(({ did }) => did), [...save, 'send']);

      const again = await traced(w, pick);
      assert.deepEqual([states(again.result.result), again.steps.filter(({ did }) => did === 'remove' || did === 'send')], [[['pick', recorded, null]], [{ path: open, did: 'remove' }]]);
    }));

  for (const { name, move, was } of [
    { name: 'after one line', move: copyFile, was: [true, true] },
    { name: 'after both', move: rename, was: [false, true] },
  ]) {
    describe(`an entry that goes out again, its end said ${name}`, () => {
      /** An entry whose file is among the proved ones, while the chain does not have it. */
      async function said(w: SendWorld): Promise<Written> {
        const pick = await w.entry('pick');
        await w.send([pick], capOf(ONE_SEND - 1n));
        await move(w.pathOf('open', pick.id), w.pathOf('ended', pick.id));
        return pick;
      }

      it('is saved among the open ones, then leaves the proved ones, and only then is sent', () =>
        withSender(async (w) => {
          const pick = await said(w);
          const [open, ended] = [w.pathOf('open', pick.id), w.pathOf('ended', pick.id)];
          const { result, steps } = await traced(w, pick, STOPPED);
          assert.deepEqual([states(result.result), isIn(w, pick)], [[['pick', 'sent', 'INTERRUPTED']], [true, false]]);
          const moves = steps.filter(({ path, did }) => did === 'rename' || did === 'remove' || did === 'send' || (did === 'flush' && path === dirname(ended)));
          assert.deepEqual(moves.map(({ did, path }) => [did, path]), [['rename', open], ['remove', ended], ...(POSIX ? [['flush', dirname(ended)]] : []), ['rename', open], ['send', '']]);
        }));

      it('stays among the proved ones where the stop comes at its save, and the next pass sends it', () =>
        withSender(async (w) => {
          const pick = await said(w);
          const stopped = await withNoRenameTo(w.pathOf('open', pick.id), () => w.send([pick]));
          assert.deepEqual([stopped.result.state, stopped.result.refusal, isIn(w, pick), w.sent.length], ['stopped', 'UNEXPECTED', was, 0]);
          assert.deepEqual([states((await w.send([pick])).result), signedIn(w)], [[['pick', recorded, null]], 1]);
        }));

      it('is among both where the stop comes at its removal: a pass that is not given it sends nothing, and one that is sends it once', () =>
        withSender(async (w) => {
          const pick = await said(w);
          const stopped = await withNoRemovalOf(w.pathOf('ended', pick.id), () => w.send([pick]));
          assert.deepEqual([stopped.result.state, stopped.result.refusal, isIn(w, pick), w.sent.length], ['stopped', 'UNEXPECTED', [true, true], 0]);
          assert.deepEqual([states((await w.send([])).result), w.sent.length], [[['pick', 'waiting', 'END_NOT_SHOWN']], 0]);
          assert.deepEqual([states((await w.send([pick])).result), signedIn(w)], [[['pick', recorded, null]], 1]);
        }));
    });
  }
});

describe("the wallet's password file", () => {
  /** Holds a pass to the refusal of the password file, with nothing signed, kept or sent, and one with the world's own file to a send. */
  async function isRefused(w: SendWorld, pick: Written, options: SendOptions = {}): Promise<void> {
    const signed: Transaction[] = [];
    const r = await w.send([pick], { ...options, onSign: (tx) => void signed.push(tx) });
    assert.deepEqual([r.code, r.result.refusal, states(r.result)], [SEND_ENTRIES_EXIT.refused, 'PASSWORD_FILE', [['pick', 'waiting', 'PASSWORD_FILE']]]);
    assert.ok(r.stderr.startsWith(`${W.TAKE.passwordFile(SEND_SETTINGS.password)}\n`), r.stderr);
    assert.deepEqual([signed.length, w.sent.length, w.names('open')], [0, 0, []]);
  }
  const sends = async (w: SendWorld, pick: Written): Promise<void> => assert.deepEqual([states((await w.send([pick])).result), w.sent.length], [[['pick', recorded, null]], 1]);

  it('one that its group can read is refused and nothing is signed, and one that its owner alone can read sends', { skip: !POSIX }, () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      await chmod(w.passwordFile, 0o640);
      await isRefused(w, pick);
      await chmod(w.passwordFile, 0o600);
      await sends(w, pick);
    }));

  it('one of a byte over 1 KiB is refused and nothing is signed, and one of 1 KiB sends', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const setPassword = async (password: string): Promise<void> => {
        await w.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, password));
        await writeFile(w.passwordFile, password);
      };
      await setPassword('x'.repeat(PASSWORD_BYTES + 1));
      await isRefused(w, pick);
      await setPassword('x'.repeat(PASSWORD_BYTES));
      await sends(w, pick);
    }));

  it('a folder in its place and no file at all are refused and nothing is signed, and a file sends', () =>
    withSender(async (w) => {
      const pick = await w.entry('pick');
      const folder = join(w.root, 'a-folder');
      await mkdir(folder);
      for (const path of [folder, join(w.root, 'not-there')]) await isRefused(w, pick, { settings: { [SEND_SETTINGS.password]: path } });
      await sends(w, pick);
    }));
});

describe('a send whose answer says little', () => {
  const answers: Array<{ name: string; answer: SendAnswer }> = [
    { name: "the transaction's own hash", answer: 'hash' },
    { name: 'another hash', answer: 'other hash' },
    { name: 'an error', answer: 'error' },
    { name: 'no answer', answer: 'drop' },
  ];
  for (const { name, answer } of answers) {
    for (const isLost of [false, true]) {
      it(`was saved before it, says nothing of the entry, and holds its nonce: ${name}, and the transaction is ${isLost ? 'lost' : 'in a block since'}`, () =>
        withSender(async (w) => {
          const [pick, next] = [await w.entry('pick', w.addGame(EARLIER_GAME, EARLIER_START)), await w.entry('next')];
          const { chain } = w.e;
          chain.sendAnswer = answer;
          const keptAtSend: Array<Hex[] | undefined> = [];
          const onTrace = (event: string): void => void (event === 'send' && keptAtSend.push(w.kept('open', pick.id)?.transactions));
          const stopped = await w.send([pick, next], { ...STOPPED, onTrace });
          const [first] = w.sent;
          assert.ok(first !== undefined && w.sent.length === 1);
          assert.deepEqual([keptAtSend, states(stopped.result)], [[[first.raw]], [['pick', 'sent', 'INTERRUPTED'], ['next', 'waiting', 'INTERRUPTED']]]);

          if (isLost) chain.sends.length = 0;
          else {
            w.step(first);
            makeFinal(w);
          }
          const r = await w.send([pick, next]);
          assert.deepEqual(states(r.result), [['pick', recorded, null], ['next', recorded, null]], r.stderr);
          assert.deepEqual(w.sent.map(({ nonce }) => nonce), isLost ? [0n, 0n, 1n] : [0n, 1n]);
          assert.equal(signedIn(w), 2, 'nothing is signed again');
        }));
    }

    it(`counts at the most that it can cost until a final block has its receipt: ${name}`, () =>
      withSender(async (w) => {
        const pick = await w.entry('pick');
        w.e.chain.sendAnswer = answer;
        await w.send([pick], STOPPED);
        fail(w, w.sent[0]);
        const cap = capOf(2n * ONE_SEND - 1n);
        assert.deepEqual([states((await w.send([pick], cap)).result), w.sent.length], [[['pick', 'waiting', 'OVER_CAP']], 1]);
        makeFinal(w);
        assert.deepEqual([states((await w.send([pick], cap)).result), w.sent.map(({ nonce }) => nonce)], [[['pick', recorded, null]], [0n, 1n]]);
      }));
  }
});
