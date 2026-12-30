import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getAddress, keccak256, stringToBytes, toHex, zeroHash, type Address, type Hex } from 'viem';
import type { Seams } from '../src/context.js';
import type { FormatName } from '../src/entry.js';
import { run } from '../src/main.js';
import type { BlockNamed } from '../src/pick.js';
import { readEntriesRefused, type EntryFaultName, type ReadEntriesResult } from '../src/read-result.js';
import { ENTRANT, FITTING } from './entry-world.js';
import { example, GAME, START, type Example } from './example.js';
import { ACTION, AUTHOR, commitmentOf, FakeRecorder, RECORD_STATE, RECORDER, recordedLog, type Answered, type RecordedEvent } from './fake-recorder.js';
import { leaks } from './scanner.js';
import { world, type World } from './world.js';

/** The most blocks that the reader asks for at once. */
export const SPAN = 2_000n;
/** The first block of a read. */
export const FIRST = 98_400_000n;
/** The first blocks of the second range and of the third, which is the last and is half as long. */
export const SECOND = FIRST + SPAN;
export const THIRD = SECOND + SPAN;
/** The final block. */
export const FINAL = THIRD + SPAN / 2n - 1n;
/** The first block at the game's start or after it, in the second range. */
export const STARTED = FIRST + 2_500n;
const timeOf = (block: bigint): bigint => START + (block - STARTED) * 2n;

export const idOf = (name: string): Hex => keccak256(stringToBytes(name));
export const MODEL: FormatName = 'ospex.model-pick.v1';
/** The salt of the sealed entries here. */
export const SALT: Hex = keccak256(stringToBytes("a made-up salt for the reader's tests"));

/** One log as the fake node keeps it: its block's hash is the chain's own unless a test gives another. */
export interface KeptLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  block: bigint;
  blockHash: Hex | null;
  transaction: Hex;
  logIndex: number;
  removed: boolean;
}

/** An entry to put on the chain: what its answer is, its block, and what its event says other than by the contract's rule. */
export interface Put {
  text?: Answered;
  block?: bigint;
  author?: Address;
  gameId?: bigint;
  format?: Hex;
  start?: bigint;
  says?: Partial<RecordedEvent>;
  /** The state that `getRecord` gives, or null to leave the record as it is. */
  state?: number | null;
}

export interface ReadOptions {
  from?: bigint;
  settings?: Record<string, string | undefined>;
  seams?: Seams;
  file?: string;
  onStart?: (w: World) => void;
}

export interface ReadRun {
  code: number;
  result: ReadEntriesResult;
  stdout: string;
  stderr: string;
}

/** The example with the recorder's events on its chain, and a list with one entrant. */
export class ReadWorld {
  readonly recorder: FakeRecorder;
  readonly logs: KeptLog[] = [];
  /** Every range that the node was asked for, in order. */
  readonly ranges: Array<{ from: bigint; to: bigint }> = [];
  /** Whether the node refuses a range: by default one that is longer than `SPAN`. */
  refusesRange: (from: bigint, to: bigint) => boolean = (from, to) => to - from + 1n > SPAN;
  /** What the node makes of the logs that a filter finds. */
  reply: (found: KeptLog[]) => KeptLog[] = (found) => found;
  entrants: unknown = [{ entrant: ENTRANT, address: AUTHOR.address.toLowerCase(), first: Number(FIRST), last: null }];

  constructor(
    readonly e: Example,
    readonly root: string,
  ) {
    const { chain } = e;
    this.recorder = new FakeRecorder(chain);
    chain.code.set(RECORDER.toLowerCase(), '0x60');
    chain.final(FINAL, timeOf(FINAL));
    const calls = chain.intercept;
    chain.intercept = (method, params) => {
      if (method === 'eth_getLogs') return this.getLogs(params[0] as { address: string; topics: (Hex | null)[]; fromBlock: Hex; toBlock: Hex });
      if (method === 'eth_getBlockByNumber' && /^0x/.test(String(params[0])) && BigInt(params[0] as Hex) <= chain.latest) this.hashOf(BigInt(params[0] as Hex));
      return calls?.(method, params);
    };
  }

  get file(): string {
    return join(this.root, 'entrants.json');
  }

  /** A block's hash on the chain. */
  hashOf(block: bigint): Hex {
    return (this.e.chain.blocks.get(block) ?? this.e.chain.block(block, timeOf(block))).hash;
  }

  named(block: bigint): BlockNamed {
    return { number: block.toString(), hash: this.hashOf(block), time: timeOf(block).toString() };
  }

  open(put: Put = {}): KeptLog {
    return this.put(ACTION.open, put);
  }
  seal(put: Put = {}): KeptLog {
    return this.put(ACTION.seal, put);
  }
  reveal(put: Put = {}): KeptLog {
    return this.put(ACTION.reveal, { block: STARTED, ...put });
  }

  /** Puts an event in a block, and the record that it leaves. The commitment of a sealed entry is that of its text. */
  private put(action: number, { text = FITTING[MODEL], block = FIRST + 10n, author = AUTHOR.address, gameId = GAME, format = idOf(MODEL), start = START, says = {}, state }: Put): KeptLog {
    const commitment = commitmentOf(author, gameId, format, text, action === ACTION.open ? zeroHash : SALT);
    const told = { answer: action === ACTION.seal ? '' : text, salt: action === ACTION.reveal ? SALT : zeroHash };
    const event: RecordedEvent = { author, gameId, format, commitment, action, start, ...told, ...says };
    const after = state === undefined ? [RECORD_STATE.open, RECORD_STATE.sealed, RECORD_STATE.opened][action] : state;
    if (after !== null && after !== undefined) this.recorder.record(event.commitment, block, start, after);
    const logIndex = this.logs.length;
    const log: KeptLog = { address: RECORDER, ...recordedLog(event), block, blockHash: null, transaction: idOf(`transaction ${logIndex}`), logIndex, removed: false };
    this.logs.push(log);
    return log;
  }

  private getLogs({ address, topics, fromBlock, toBlock }: { address: string; topics: (Hex | null)[]; fromBlock: Hex; toBlock: Hex }) {
    const [from, to] = [BigInt(fromBlock), BigInt(toBlock)];
    this.ranges.push({ from, to });
    if (this.refusesRange(from, to)) return { error: { code: -32005, message: 'query returned more than 10000 results' } };
    const found = this.logs.filter((l) => l.address === getAddress(address) && l.block >= from && l.block <= to && topics.every((t, i) => t === null || l.topics[i] === t));
    const result = this.reply(found).map((l) => ({
      address: l.address.toLowerCase(),
      topics: l.topics,
      data: l.data,
      blockNumber: toHex(l.block),
      blockHash: l.blockHash ?? this.hashOf(l.block),
      transactionHash: l.transaction,
      logIndex: toHex(l.logIndex),
      removed: l.removed,
    }));
    return { result };
  }

  /** One run with no terminal, its input closed and the node's setting alone: one line of JSON on stdout, no file written, and no path or host on either stream. */
  async read(options: ReadOptions = {}): Promise<ReadRun> {
    const { from = FIRST, settings, seams = { recorder: RECORDER }, file = this.file, onStart } = options;
    await writeFile(this.file, typeof this.entrants === 'string' ? this.entrants : JSON.stringify(this.entrants));
    const w: World = world({ env: { POLYGON_RPC_URL: this.e.env.POLYGON_RPC_URL, ...settings }, origins: this.e.origins, tty: false, seams });
    onStart?.(w);
    const code = await run(['read-entries', file, '--from', from.toString()], w.ctx);
    const [stdout, stderr] = [w.stdout(), w.stderr()];
    assert.match(stdout, /^\{[^\n]*\}\n$/, 'stdout is one line of JSON');
    const result = JSON.parse(stdout) as ReadEntriesResult;
    assert.deepEqual(Object.keys(result).sort(), Object.keys(readEntriesRefused('')).sort());
    const hidden = [this.root, ...this.e.origins.map((origin) => new URL(origin).host)];
    assert.deepEqual(leaks([{ name: 'stdout', text: stdout }, { name: 'stderr', text: stderr }], hidden.flatMap((text) => [text, JSON.stringify(text).slice(1, -1)])), []);
    assert.deepEqual(await readdir(this.root), ['entrants.json'], 'no file is written');
    return { code, result, stdout, stderr };
  }

  /** Holds the next run to a whole read. */
  async whole(options: ReadOptions = {}): Promise<ReadEntriesResult> {
    const { code, result, stderr } = await this.read(options);
    assert.deepEqual([code, result.state, result.refusal, result.recorder, result.through], [0, 'whole', null, RECORDER, this.named(FINAL)], stderr);
    return result;
  }

  /** Holds the next run to a read that ends at a block, or before its first one. */
  async incomplete(through: bigint | null, options: ReadOptions = {}): Promise<ReadEntriesResult> {
    const { code, result, stderr } = await this.read(options);
    assert.deepEqual([code, result.state, result.refusal, result.through], [2, 'incomplete', null, through === null ? null : this.named(through)], stderr);
    assert.match(stderr, through === null ? /could not be read whole\.\n$/ : new RegExp(`Nothing after block ${through} could be read whole\\.`));
    return result;
  }

  /** Holds the next run to a refusal by this name, with one line that says it and nothing else in the result. */
  async refuses(name: string, options: ReadOptions = {}, what = name): Promise<void> {
    const { code, result, stderr } = await this.read(options);
    assert.deepEqual([code, result], [1, readEntriesRefused(name)], `${what}: ${stderr}`);
    assert.match(stderr, /^[^\n]+\n$/, what);
  }
}

/** The faults of each entry of a result, in order. */
export const faultsIn = ({ entries }: ReadEntriesResult): Array<readonly EntryFaultName[]> => entries.map(({ faults }) => faults);

/** Runs a test body in a fresh world, whose chain has no entry yet. */
export async function withReader(body: (w: ReadWorld) => Promise<void>): Promise<void> {
  const e = await example();
  const root = await mkdtemp(join(tmpdir(), 'by-hand-read-'));
  try {
    await body(new ReadWorld(e, root));
    assert.deepEqual(refused, [], 'no request leaves the fakes');
    assert.equal(e.chain.requests.some((r) => r.method === 'eth_sendRawTransaction'), false, 'nothing is sent');
  } finally {
    await e.stop();
    await rm(root, { recursive: true, force: true });
  }
}

export { GAME, START };
