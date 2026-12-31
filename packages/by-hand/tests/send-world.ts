import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { keccak256, stringToBytes, type Hex } from 'viem';
import type { Locker, Output, Seams } from '../src/context.js';
import { run } from '../src/main.js';
import { SEND_ENTRIES_EXIT, sendEntriesRefused, unread, type EntryLine, type SendEntriesResult } from '../src/send-result.js';
import { SEND_SETTINGS } from '../src/send-entries.js';
import { SEND_ENTRIES } from '../src/words.js';
import { entryText } from './entry-world.js';
import { BETTOR, BETTOR_LABEL, example, GAME, PASSWORD, START, type Example } from './example.js';
import type { FakeBlock, SentTransaction } from './fake-chain.js';
import { AUTHOR, AUTHOR_KEY, commitmentOf, FakeRecorder, nextNonce, openForIn, RECORD_STATE, RECORDER, RECORDER_FORMATS, signerOf, type RecordKey, type RecorderFormat } from './fake-recorder.js';
import { withRoom } from './file-door.js';
import { BETTOR_KEY, MAKER, STRANGER } from './keys.js';
import { memoryLocker } from './payout-world.js';
import { leaks } from './scanner.js';
import { watchingSigner, type Transaction } from './signer-door.js';
import { world, type World } from './world.js';

/** The wallet that sends the entries. */
export const SENDER = BETTOR;
/** How many blocks the final one is behind the latest. */
export const FINAL_LAG = 3n;
/** What stops a run whose line nobody gets. */
const CUT_OFF = 'the run was stopped as its line went out';
/** A pipe whose reader is gone: a write fails, and the pipe says so by an event too, as Node's own does. */
class Gone extends Socket {
  override _write(_text: unknown, _encoding: unknown, done: (err: Error) => void): void {
    done(new Error(CUT_OFF));
  }
}
/** How many bytes a file takes of the result's line with each write, which is less than any such line has. */
export const PART = 100;
/** The settings that let an entry cost 0.05 POL, more than ten times what one send can cost on the fake chain. */
const WIDE_CAP = '0.05';

/** The accounts whose keys sign entries here, by their addresses as an entry has them. */
const AUTHORS = new Map([AUTHOR, STRANGER, MAKER].map((account) => [account.address.toLowerCase(), account]));

/** One entry's files as a test wrote them, and the four parts of the key that the recorder has it under. */
export interface Written extends RecordKey {
  name: string;
  file: string;
  text: string;
  /** The hash of its bytes, which names the pass's own file on it. */
  id: Hex;
}

/** The pass's own file on an entry. */
export interface Kept {
  version: number;
  name: string | null;
  answer: string;
  signed: { expiry: string; signature: Hex } | null;
  transactions: Hex[];
}

const idOf = (text: string): Hex => keccak256(stringToBytes(text));

/** What an entry's own text says of the account that signs it, its game, its format and its market. */
function partsOf(text: string): { account: typeof AUTHOR; gameId: bigint; format: Hex; market: string } {
  const { author, game, format, market } = JSON.parse(text) as { author: string; game: { id: number }; format: RecorderFormat; market: string };
  return { account: AUTHORS.get(author) ?? assert.fail(`no key here for ${author}`), gameId: BigInt(game.id), format: RECORDER_FORMATS[format], market };
}

/** An entry's name, by its entrant: on the example's game and its spread unless another is given. */
export const named = (entrant: string, game: number | bigint | string = GAME, market = 'spread'): string => `${entrant}.${game}.${market}`;

export interface SendOptions {
  seams?: Seams;
  settings?: Record<string, string | undefined>;
  label?: string;
  /** The lock that the pass takes, in place of the one in memory. Null gives it none, so that it takes the system's own. */
  lock?: Locker | null;
  /** Called with each transaction that the wallet is asked to sign, before it signs: a change to it is signed. */
  onSign?: (tx: Transaction) => void;
  /** The names that the lines of the files give, where they are not the files' own. */
  names?: readonly string[];
  /** Whether the test alone holds the proved states to the chain, in place of what every pass is held to. */
  isJudgedByTest?: boolean;
  /** Called after each wait, in place of a new block with the wallet's next transaction in it. */
  onSleep?: (w: World) => void;
  /** Called on each step that the run traces, before it is made. */
  onTrace?: (event: string, w: World) => void;
  /** Called as the result's line goes out, which is out once this ends. */
  onLine?: () => void | Promise<void>;
}

export interface SendRun {
  code: number;
  result: SendEntriesResult;
  stderr: string;
}

/** The example with the made-up author's entries, a wallet that sends them, the recorder on the chain and the pass's own folder. */
export class SendWorld {
  readonly recorder: FakeRecorder;
  /** Every raw send that reached the node, across the runs. */
  readonly sent: SentTransaction[] = [];
  /** What was wrong with a send at the moment that it reached the node. */
  private readonly faults: string[] = [];
  readonly locks = new Set<string>();
  /** The clock that one run leaves to the next. */
  ms = 1_796_180_700_000;

  constructor(
    readonly e: Example,
    readonly root: string,
  ) {
    this.recorder = new FakeRecorder(e.chain);
    e.chain.code.set(RECORDER.toLowerCase(), '0x60806040');
    e.chain.onSend = (tx) => {
      this.sent.push(tx);
      const args = openForIn(tx.input);
      if (args === null || tx.to !== RECORDER) this.faults.push('a send that is not openFor to the recorder');
      const kept = args === null ? null : this.kept('open', idOf(args.answer));
      if (kept?.transactions.includes(tx.raw) !== true) this.faults.push('a send whose signed bytes were not on the disk');
    };
  }

  get state(): string {
    return join(this.root, 'state');
  }
  get passwordFile(): string {
    return join(this.root, 'password-file');
  }

  /** The pass's own file on an entry, in one of its two folders, or null. */
  kept(folder: 'open' | 'ended', id: Hex): Kept | null {
    const path = this.pathOf(folder, id);
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Kept) : null;
  }
  /** Where the pass keeps its own file of this name. */
  pathOf(folder: 'open' | 'ended', id: string): string {
    return join(this.state, folder, `${id}.json`);
  }
  /** Where an entry's file of this name is, or would be. */
  fileOf(name: string): string {
    return join(this.root, `${name}.entry`);
  }
  /** The names in one of the pass's two folders. */
  names(folder: 'open' | 'ended'): string[] {
    return readdirSync(join(this.state, folder));
  }

  /** Another game on the chain, with the example's teams and this start: what an entry has in place of the example's game. */
  addGame(id: bigint, start: bigint): Record<string, unknown> {
    const { games } = this.e.chain;
    games.set(id, { ...(games.get(GAME) ?? assert.fail()), date: start, start });
    return { game: { id: Number(id) } };
  }

  /** Writes an entrant's entry to its file and nothing beside it. */
  async write(entrant: string, over: Record<string, unknown> = {}): Promise<Written> {
    const text = entryText(over);
    const { account, gameId, format, market } = partsOf(text);
    const name = named(entrant, gameId, market);
    const file = this.fileOf(name);
    await writeFile(file, text);
    const author = account.address;
    return { name, file, text, author, gameId, format, commitment: commitmentOf(author, gameId, format, text), id: idOf(text) };
  }

  /** Writes the line beside an entry's file that `sign-entry` gives for it, with these fields changed: good until its game's start, or until the given time. */
  async sign({ name, text, commitment }: Written, over: Record<string, unknown> = {}, until?: bigint): Promise<void> {
    const { account, gameId, format } = partsOf(text);
    const expiry = until ?? this.e.chain.games.get(gameId)?.start ?? 0n;
    const signature = await account.signTypedData({
      domain: { name: 'OspexRecorder', version: '1', chainId: 137, verifyingContract: RECORDER },
      types: {
        Open: [
          { name: 'author', type: 'address' },
          { name: 'gameId', type: 'uint256' },
          { name: 'format', type: 'bytes32' },
          { name: 'answer', type: 'string' },
          { name: 'expiry', type: 'uint256' },
        ],
      },
      primaryType: 'Open',
      message: { author: account.address, gameId, format, answer: text, expiry },
    });
    await writeFile(join(this.root, `${name}.signed`), `${JSON.stringify({ state: 'signed', refusal: null, commitment, expiry: expiry.toString(), signature, ...over })}\n`);
  }

  /** An entry's file with its author's signature beside it. */
  async entry(entrant: string, over: Record<string, unknown> = {}): Promise<Written> {
    const written = await this.write(entrant, over);
    await this.sign(written);
    return written;
  }

  /** The wallet's transaction that a block takes next: the last one sent at its next nonce. */
  due(): SentTransaction | undefined {
    const { chain } = this.e;
    return this.sent.filter((tx) => tx.nonce === nextNonce(chain, tx.from)).at(-1);
  }

  /** A new latest block at the time of the clock, with these transactions in it; the final one follows FINAL_LAG behind. */
  step(...mined: ReadonlyArray<SentTransaction | undefined>): void {
    const { chain } = this.e;
    const [number, time] = [chain.latest + 1n, BigInt(Math.floor(this.ms / 1000))];
    const block = chain.block(number, time);
    chain.head(number, time);
    chain.final(number - FINAL_LAG, time - FINAL_LAG);
    for (const tx of mined) if (tx !== undefined) this.recorder.mine(tx, block);
  }

  /** What one pass runs in: its clock goes on from where the one before left it. */
  private worldOf(options: SendOptions): World {
    const { seams, settings } = options;
    const w: World = world({
      env: {
        POLYGON_RPC_URL: this.e.env.POLYGON_RPC_URL,
        [SEND_SETTINGS.password]: this.passwordFile,
        [SEND_SETTINGS.state]: this.state,
        [SEND_SETTINGS.cap]: WIDE_CAP,
        ...settings,
      },
      origins: this.e.origins,
      tty: false,
      startMs: this.ms,
      seams: { recorder: RECORDER, ...seams },
      onSleep: () => {
        this.ms = w.clock.ms;
        if (options.onSleep === undefined) this.step(this.due());
        else options.onSleep(w);
      },
      onTrace: (event) => options.onTrace?.(event, w),
      onStdout: () => options.onLine?.(),
    });
    return w;
  }

  private argv(files: readonly string[], label: string): string[] {
    return ['send-entries', label, ...files, '--keystores', this.e.keystores.path];
  }

  /** One pass over these entries whose line fails on its way out: nobody has that line, and nothing that would come after it is done. */
  async cutOff(entries: readonly Written[]): Promise<void> {
    const w = this.worldOf({});
    assert.equal(await run(this.argv(entries.map(({ file }) => file), BETTOR_LABEL), { ...w.ctx, stdout: new Gone(), lock: memoryLocker(this.locks) }), SEND_ENTRIES_EXIT.stopped, 'the pass ends with its line');
    assert.ok(w.stderr().endsWith(`${SEND_ENTRIES.notOut}\n`), w.stderr());
    this.ms = w.clock.ms;
  }

  /** One pass over these entries none of whose words can be written: its exit code, and what is on stdout. */
  async unheard(entries: readonly Written[], options: SendOptions = {}): Promise<{ code: number; stdout: string }> {
    const w = this.worldOf(options);
    const stderr: Output = { write: () => assert.fail('the words could not be written') };
    const code = await run(this.argv(entries.map(({ file }) => file), BETTOR_LABEL), { ...w.ctx, stderr, lock: memoryLocker(this.locks) });
    this.ms = w.clock.ms;
    return { code, stdout: w.stdout() };
  }

  /**
   * One pass over these entries whose stdout is a file that takes a line in parts and has room for this many bytes: its
   * exit code, what the file then has, and stderr. The stream to it is as Node's own is: it asks once and names no error.
   */
  async intoFile(entries: readonly Written[], room = Infinity, isSilent = false): Promise<{ code: number; text: string; stderr: string }> {
    const w = this.worldOf({});
    const path = join(this.root, 'stdout');
    const file = await open(path, 'w');
    const write = (text: string, done?: () => void): void => {
      writeSync(file.fd, Buffer.from(text));
      done?.();
    };
    try {
      const code = await withRoom(file.fd, { most: PART, room, isSilent }, () => run(this.argv(entries.map((of) => of.file), BETTOR_LABEL), { ...w.ctx, stdout: { fd: file.fd, write }, lock: memoryLocker(this.locks) }));
      this.ms = w.clock.ms;
      return { code, text: await readFile(path, 'utf8'), stderr: w.stderr() };
    } finally {
      await file.close();
    }
  }

  /** One pass over these entries, held to what every pass keeps to. */
  async send(entries: readonly (Written | string)[], options: SendOptions = {}): Promise<SendRun> {
    const { label = BETTOR_LABEL, lock = memoryLocker(this.locks) } = options;
    const files = entries.map((of) => (typeof of === 'string' ? of : of.file));
    const w = this.worldOf(options);
    const before = this.sent.length;
    const watch = { typedData: () => assert.fail('no typed data is signed'), transaction: (tx: Transaction) => options.onSign?.(tx) };
    const code = await watchingSigner(watch, () => run(this.argv(files, label), { ...w.ctx, ...(lock === null ? {} : { lock }) }));
    this.ms = w.clock.ms;
    const [stdout, stderr] = [w.stdout(), w.stderr()];
    assert.match(stdout, /^\{[^\n]*\}\n$/, 'stdout is one line of JSON');
    const result = JSON.parse(stdout) as SendEntriesResult;
    assert.deepEqual(this.faults, []);
    if (options.isJudgedByTest !== true) this.holds(result, options.names ?? files.map((file) => basename(file, '.entry')));
    for (const tx of this.sent.slice(before)) {
      const args = openForIn(tx.input);
      assert.equal(args === null ? null : await signerOf(args), args?.author, "each send carries its author's own signature");
    }
    const hidden = [PASSWORD, BETTOR_KEY.slice(2), AUTHOR_KEY.slice(2), this.root, this.e.keystores.path, ...this.e.origins.map((origin) => new URL(origin).host)];
    assert.deepEqual(leaks([{ name: 'stdout', text: stdout }, { name: 'stderr', text: stderr }], hidden.flatMap((text) => [text, JSON.stringify(text).slice(1, -1)])), []);
    return { code, result, stderr };
  }

  /** The record that a block has under the four parts that an entry's line gives. */
  private recordOf({ author, game, format, commitment }: EntryLine, block: FakeBlock): ReturnType<FakeRecorder['recordAt']> {
    if (author === null || game === null || format === null || commitment === null) return undefined;
    return this.recorder.recordAt({ author, gameId: BigInt(game), format: RECORDER_FORMATS[format], commitment }, block);
  }

  /** What each result keeps to: a line for every file, in order, and a proved state, or an attempt that is over, only where the chain proves it. */
  private holds(result: SendEntriesResult, names: readonly string[]): void {
    const { chain } = this.e;
    assert.deepEqual(Object.keys(result), Object.keys(sendEntriesRefused('')));
    assert.deepEqual(result.entries.slice(0, names.length).map(({ entry }) => entry), names, 'a line for each file, in order');
    for (const line of result.entries) {
      assert.deepEqual(Object.keys(line), Object.keys(unread('', '')));
      const final = chain.blocks.get(BigInt(line.block?.number ?? chain.finalized)) ?? assert.fail('no such block');
      const found = this.recordOf(line, final);
      if (line.state === 'waiting' || line.state === 'not known') assert.notEqual(line.reason, null, `${line.entry} is not further for a reason`);
      if (line.reason === 'ATTEMPT_OVER') {
        assert.ok(line.block !== null && line.commitment !== null && line.transactions.length > 0 && BigInt(line.block.number) <= chain.finalized);
        assert.equal(found, undefined, `${line.entry} is not there`);
        continue;
      }
      if (line.state !== 'recorded' && line.state !== 'not recorded') {
        assert.equal(line.block, null);
        continue;
      }
      const { block, commitment, game } = line;
      assert.ok(block !== null && commitment !== null && game !== null);
      assert.ok(BigInt(block.number) <= chain.finalized, `${line.entry} is proved at a final block`);
      const open = found?.state === RECORD_STATE.open;
      assert.equal(open, line.state === 'recorded', `${line.entry} is what the record at that block says`);
      if (!open) assert.ok(BigInt(block.time) >= (chain.games.get(BigInt(game))?.start ?? 0n), `${line.entry} is not recorded only from its game's start on`);
    }
  }
}

/** Runs a test body in a fresh world: the sender's keystore, its password file and an empty folder for the pass. */
export async function withSender(body: (w: SendWorld) => Promise<void>): Promise<void> {
  const e = await example();
  const root = await mkdtemp(join(tmpdir(), 'by-hand-send-'));
  const w = new SendWorld(e, root);
  await writeFile(w.passwordFile, `${PASSWORD}\n`, { encoding: 'utf8', mode: 0o600 });
  await mkdir(w.state);
  try {
    await body(w);
    assert.deepEqual(refused, [], 'no request leaves the fakes');
  } finally {
    await e.stop();
    await rm(root, { recursive: true, force: true });
  }
}

/** The state and the reason of each line of a result, by its entrant, or by what stands for the entry's name. */
export const states = (result: SendEntriesResult): Array<[string, EntryLine['state'], string | null]> => result.entries.map(({ entry, state, reason }) => [entry.split('.')[0] ?? '', state, reason]);

export { GAME, START };
