// The recorder on the fake chain, added through its intercept hook. Its ABI here is the fake's own copy, from the
// contract's source.

import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  encodeFunctionResult,
  getAddress,
  keccak256,
  parseAbi,
  recoverTypedDataAddress,
  stringToBytes,
  toBytes,
  toEventSelector,
  toFunctionSelector,
  toHex,
  zeroHash,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { accountIn, NO_BLOCK, SET, type FakeBlock, type FakeChain, type SentTransaction } from './fake-chain.js';

const RECORDER_ABI = parseAbi([
  'function games() view returns (address)',
  'function getRecord(address author, uint256 gameId, bytes32 format, bytes32 commitment) view returns (uint64 start, uint8 state)',
  'function openFor(address author, uint256 gameId, bytes32 format, string answer, uint256 expiry, bytes signature) returns (bytes32 commitment)',
  'error SignatureExpired(uint256 expiry)',
  'error AlreadyRecorded(bytes32 entryKey)',
  'error GameNotVerified(uint256 gameId, uint256 status)',
  'error TooLate(uint256 gameId, uint64 start)',
]);
const GAMES = parseAbi(['function getGameStart(uint256 gameId) view returns (uint64)', 'error OspexGames__StartNotWritten(uint256 gameId)']);
/** The games set's number for a verified game, the only one that takes entries. */
const VERIFIED = 2;
/** The states of a record, by the contract's numbers. */
export const RECORD_STATE = { absent: 0, open: 1, sealed: 2, opened: 3 } as const;
/** What a call to the recorder did, by the contract's numbers. */
export const ACTION = { open: 0, seal: 1, reveal: 2 } as const;
const RECORDED = parseAbi([
  'event Recorded(address indexed author, uint256 indexed gameId, bytes32 indexed format, bytes32 commitment, uint8 action, uint64 start, string answer, bytes32 salt)',
]);

/** The worked example of the recorder's README: every value in it was worked out with other tools. */
export const README_EXAMPLE = {
  recorder: '0x1111111111111111111111111111111111111111',
  games: '0x2222222222222222222222222222222222222222',
  author: '0xF02b60DA7631B1ED43d7d98220265e1212FB3321',
  gameId: 782n,
  format: `0x${'4'.padStart(64, '0')}`,
  answer: 'Toronto −7.5 – “déjà vu”',
  answerBytes: 34,
  expiry: 1_800_000_000n,
  commitment: '0xe320ef9c75f9cc52caa8b66336fba034293066547ba2ad9b3186aaa18fd09ddb',
  digest: '0x915d674da5dc71e7d006e9ada33a3b6a80356857c5dc6ce5ed24d5d8523d0dbd',
  signature: '0x2fd1d219523ed50818b769bfad59a17958d9a8a11cf02776eb9bbc7a6b09001d742fa66e1fdfaeeaac27edbce0e037ded66db93a3b86d71f0b264cc3db6a22591b',
} as const;

/** The key of that example's author. made up: the keccak256 of the label beside it, which the README publishes; it holds nothing on any chain */
export const AUTHOR_KEY: Hex = keccak256(toBytes("a made-up author for the recorder's tests"));
export const AUTHOR = privateKeyToAccount(AUTHOR_KEY);
export const RECORDER: Address = README_EXAMPLE.recorder;
/** Where the recorder is on Polygon, written out here: no test takes it from the package. Nothing is signed for it in a test. */
export const DEPLOYED: Address = '0xDc27b8506FBDef5722611711aD619a622606c1EE';
/** A games set that the fake signpost does not name. */
export const OTHER_GAMES: Address = README_EXAMPLE.games;

/** The formats of the recorder's own list, each name with its id: `formats/names.json` of ospex-recorder at commit 5b0a193ba878558c3bb3516ec407c74004d51d7e. */
export const RECORDER_FORMATS = {
  'ospex.model-pick.v1': '0xd37a43bb0098318ce8a9e9953542f12204d92068ed297f4527e67d9f6424d3b0',
  'ospex.rule-pick.v1': '0xc1541976500603c1638f0098dabe0ebb8cccfe159dda2e71a2da9ece64e2ca8c',
  'ospex.person-pick.v1': '0x6aac2478405a25d7f23b01c1ea9854723c79af4ed1b1c48da76c6c86fefdd214',
} as const satisfies Record<string, Hex>;
export type RecorderFormat = keyof typeof RECORDER_FORMATS;

interface Call {
  to?: string;
  data?: Hex;
}

type Answer = { result: Hex } | { error: { code: number; message: string; data?: Hex } };

/** The four parts that the contract keeps a record under. */
export interface RecordKey {
  author: Address;
  gameId: bigint;
  format: Hex;
  commitment: Hex;
}

/** The contract's key of a record: the hash of its four parts. */
export const keyOf = ({ author, gameId, format, commitment }: RecordKey): Hex =>
  keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'bytes32' }], [author, gameId, format, commitment]));

/** One record: the block that it stands from, its game's start and its state. */
interface FakeRecord {
  from: bigint;
  start: bigint;
  state: number;
}

/** The arguments of an `openFor`, by the contract's names. */
export interface OpenForArgs {
  author: Address;
  gameId: bigint;
  format: Hex;
  answer: string;
  expiry: bigint;
  signature: Hex;
}

const reverted = (data: Hex): Answer => ({ error: { code: 3, message: 'execution reverted', data } });

/** An answer as a text or as bytes that need not be one. */
export type Answered = string | Uint8Array;
const bytesOf = (answer: Answered): Uint8Array => (typeof answer === 'string' ? stringToBytes(answer) : answer);

/** The contract's commitment of an entry on the fake chain, by the nine words of its source: an open one's salt is zero. */
export function commitmentOf(author: Address, gameId: bigint, format: Hex, answer: Answered, salt: Hex = zeroHash): Hex {
  const words = ['bytes32', 'uint256', 'address', 'address', 'address', 'uint256', 'bytes32', 'bytes32', 'bytes32'].map((type) => ({ type }));
  return keccak256(encodeAbiParameters(words, [keccak256(stringToBytes('OspexRecorder.answer.v1')), 137n, RECORDER, SET.games, author, gameId, format, keccak256(bytesOf(answer)), salt]));
}

/** What the recorder's one event says, by the contract's names. */
export interface RecordedEvent {
  author: Address;
  gameId: bigint;
  format: Hex;
  commitment: Hex;
  action: number;
  start: bigint;
  answer: Answered;
  salt: Hex;
}

/** That event's topics and data, as the contract writes them. */
export function recordedLog({ author, gameId, format, commitment, action, start, answer, salt }: RecordedEvent): { topics: Hex[]; data: Hex } {
  const indexed = [encodeAbiParameters([{ type: 'address' }], [author]), encodeAbiParameters([{ type: 'uint256' }], [gameId]), format];
  const data = ['bytes32', 'uint8', 'uint64', 'bytes', 'bytes32'].map((type) => ({ type }));
  return { topics: [toEventSelector(RECORDED[0]), ...indexed], data: encodeAbiParameters(data, [commitment, action, start, toHex(bytesOf(answer)), salt]) };
}

/** The arguments of an `openFor`'s calldata, or null when it is another call. */
export function openForIn(data: Hex): OpenForArgs | null {
  if (!data.startsWith(toFunctionSelector(RECORDER_ABI[2]))) return null;
  const [author, gameId, format, answer, expiry, signature] = decodeFunctionData({ abi: RECORDER_ABI, data }).args as readonly [Address, bigint, Hex, string, bigint, Hex];
  return { author, gameId, format, answer, expiry, signature };
}

/** The calldata of an `openFor` with these arguments. */
export const openForData = ({ author, gameId, format, answer, expiry, signature }: OpenForArgs): Hex =>
  encodeFunctionData({ abi: RECORDER_ABI, functionName: 'openFor', args: [author, gameId, format, answer, expiry, signature] });

/** The key of the record that an `openFor` makes. */
const keyIn = ({ author, gameId, format, answer }: OpenForArgs): RecordKey => ({ author, gameId, format, commitment: commitmentOf(author, gameId, format, answer) });

/** Who signed an `openFor`'s entry, by the contract's typed data. */
export function signerOf({ author, gameId, format, answer, expiry, signature }: OpenForArgs): Promise<Address> {
  return recoverTypedDataAddress({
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
    message: { author, gameId, format, answer, expiry },
    signature,
  });
}

/** The recorder's answers over a fake chain: it names the chain's own games set, which refuses a game whose start is not written. */
export class FakeRecorder {
  /** Where it is on the chain. */
  address: Address = RECORDER;
  /** The games set that it names. Another one than the chain's own gives the same starts. */
  games: Address = SET.games;
  /** The blocks that the recorder, the games set's starts and the records were each read at, in order. */
  readonly reads: Array<{ of: 'recorder' | 'start' | 'record'; at: unknown }> = [];
  /** What each `getRecord` was asked with, in order, as its calldata says. */
  readonly asked: RecordKey[] = [];
  /** The records, by their keys. */
  readonly records = new Map<Hex, FakeRecord>();
  /** The records that a test gave one block, by that block's hash. */
  private readonly staged = new Map<Hex, Map<Hex, FakeRecord>>();

  constructor(readonly chain: FakeChain) {
    chain.intercept = (method, params) => (method === 'eth_call' ? this.call(params[0] as Call, params[1]) : undefined);
  }

  /** A record from a block on, whoever sent it. */
  record(key: RecordKey, from: bigint, start: bigint, state: number = RECORD_STATE.open): void {
    this.records.set(keyOf(key), { from, start, state });
  }

  /** The record that a block has under a key: the one that a test gave that very block, else one that stands from it or from an earlier one. */
  recordAt(key: RecordKey, block: FakeBlock): FakeRecord | undefined {
    const found = (this.staged.get(block.hash) ?? this.records).get(keyOf(key));
    return found !== undefined && found.from <= block.number ? found : undefined;
  }

  /** Gives one block a record that belongs to it by its hash: a block that takes its place does not have it. */
  stage(key: RecordKey, block: FakeBlock, start: bigint, state: number = RECORD_STATE.open): void {
    this.staged.set(block.hash, new Map([...this.records, [keyOf(key), { from: block.number, start, state }]]));
  }

  /** Puts a sent transaction in a block: it records its entry, or fails where the contract would refuse it there. */
  mine(tx: SentTransaction, at: FakeBlock, fails = false): void {
    const args = openForIn(tx.input);
    const refused = fails || args === null || this.refusal(args, at) !== null;
    this.chain.mine(tx, at, refused ? 0 : 1);
    if (!refused && args !== null) this.record(keyIn(args), at.number, this.chain.games.get(args.gameId)?.start ?? 0n);
  }

  /** The contract's refusal of an `openFor` in a block, in its order, or null. The signature is not looked at here: a test holds each send to it. */
  private refusal(args: OpenForArgs, at: FakeBlock): Hex | null {
    const { gameId, expiry } = args;
    const game = this.chain.stateAt(at).games.get(gameId);
    const key = keyIn(args);
    if (at.timestamp >= expiry) return encodeErrorResult({ abi: RECORDER_ABI, errorName: 'SignatureExpired', args: [expiry] });
    if (this.recordAt(key, at) !== undefined) return encodeErrorResult({ abi: RECORDER_ABI, errorName: 'AlreadyRecorded', args: [keyOf(key)] });
    if (game?.status !== VERIFIED) return encodeErrorResult({ abi: RECORDER_ABI, errorName: 'GameNotVerified', args: [gameId, BigInt(game?.status ?? 0)] });
    if (at.timestamp >= game.start) return encodeErrorResult({ abi: RECORDER_ABI, errorName: 'TooLate', args: [gameId, game.start] });
    return null;
  }

  private blockAt(at: unknown): FakeBlock | undefined {
    const { blocks, latest, finalized } = this.chain;
    if (at === 'latest') return blocks.get(latest);
    if (at === 'finalized') return blocks.get(finalized);
    if (typeof at === 'string') return blocks.get(BigInt(at));
    const { blockHash } = at as { blockHash: Hex };
    return [...blocks.values()].find((b) => b.hash === blockHash);
  }

  private call({ to, data }: Call, at: unknown): Answer | undefined {
    if (to === undefined || data === undefined) return undefined;
    if (getAddress(to) === this.address) return this.answer(data, at);
    const isChains = getAddress(to) === SET.games;
    if (!(isChains || getAddress(to) === this.games) || !data.startsWith(toFunctionSelector(GAMES[0]))) return undefined;
    this.reads.push({ of: 'start', at });
    const id = BigInt(`0x${data.slice(10)}`);
    const block = this.blockAt(at);
    const start = block === undefined ? undefined : this.chain.stateAt(block).games.get(id)?.start;
    if (start === 0n) return reverted(encodeErrorResult({ abi: GAMES, errorName: 'OspexGames__StartNotWritten', args: [id] }));
    return start === undefined || isChains ? undefined : { result: encodeFunctionResult({ abi: GAMES, functionName: 'getGameStart', result: start }) };
  }

  private answer(data: Hex, at: unknown): Answer | undefined {
    if (data === toFunctionSelector(RECORDER_ABI[0])) {
      this.reads.push({ of: 'recorder', at });
      return { result: encodeFunctionResult({ abi: RECORDER_ABI, functionName: 'games', result: this.games }) };
    }
    const block = this.blockAt(at);
    if (block === undefined) return NO_BLOCK;
    const open = openForIn(data);
    if (open !== null) {
      const refusal = this.refusal(open, block);
      if (refusal !== null) return reverted(refusal);
      return { result: encodeFunctionResult({ abi: RECORDER_ABI, functionName: 'openFor', result: commitmentOf(open.author, open.gameId, open.format, open.answer) }) };
    }
    if (!data.startsWith(toFunctionSelector(RECORDER_ABI[1]))) return undefined;
    this.reads.push({ of: 'record', at });
    const [author, gameId, format, commitment] = decodeFunctionData({ abi: RECORDER_ABI, data }).args as readonly [Address, bigint, Hex, Hex];
    const key: RecordKey = { author, gameId, format, commitment };
    this.asked.push(key);
    const found = this.recordAt(key, block);
    return { result: encodeFunctionResult({ abi: RECORDER_ABI, functionName: 'getRecord', result: found === undefined ? [0n, RECORD_STATE.absent] : [found.start, found.state] }) };
  }
}

/** The nonce that an account's next transaction takes, by the fake chain's latest block. */
export const nextNonce = (chain: FakeChain, account: Address): bigint => accountIn(chain, account).nonce;
