import type { TypedDataSigner } from '@ospex/rules';
import { encodeAbiParameters, getAddress, keccak256, parseAbi, recoverTypedDataAddress, stringToBytes, zeroHash, type Address, type Hex } from 'viem';
import type { At, Node } from './chain.js';
import { Refused } from './entry-refusal.js';
import { isChainSignature } from './order.js';
import { CHAIN_ID, SIGNPOST, SIGNPOST_ABI } from './set.js';

/** The recorder's address on Polygon: the one contract that entries are signed for, sent to and read from. It is a candidate, and the first entries that Ospex sends to it are tests. */
export const RECORDER: Address = '0xDc27b8506FBDef5722611711aD619a622606c1EE';

/** The number of the games set's entry on the signpost. The entry's first contract is the games set itself. */
export const GAMES_ENTRY = 1n;

/** The recorder's calls that this package makes, and the refusals of the one that is sent. */
export const RECORDER_ABI = parseAbi([
  'function games() view returns (address)',
  'function getRecord(address author, uint256 gameId, bytes32 format, bytes32 commitment) view returns (uint64 start, uint8 state)',
  'function openFor(address author, uint256 gameId, bytes32 format, string answer, uint256 expiry, bytes signature) returns (bytes32 commitment)',
  'error ZeroFormat()',
  'error EmptyAnswer()',
  'error AnswerTooLarge(uint256 length)',
  'error SignatureExpired(uint256 expiry)',
  'error NotSignedByAuthor(address author)',
  'error AlreadyRecorded(bytes32 entryKey)',
  'error GameReadFailed(uint256 gameId, uint8 read)',
  'error GameNotVerified(uint256 gameId, uint256 status)',
  'error TooLate(uint256 gameId, uint64 start)',
]);

/** The states that `getRecord` gives, by the contract's numbers. */
export const RECORD_STATES = ['absent', 'open', 'sealed', 'opened'] as const;
export type RecordState = (typeof RECORD_STATES)[number];

/** The most bytes that the recorder takes as one answer. */
export const MAX_ANSWER_BYTES = 4096;

/**
 * Refuses a recorder whose games set, `games`, is at another address than the one that the signpost names at `at`, with
 * the line that `differs` makes of the two. It compares the addresses and nothing else of the signpost's entry.
 */
export async function holdGames(node: Node, games: Address, differs: (its: Address, signposts: Address) => string, at: At): Promise<void> {
  const { contracts } = await node.view<{ contracts: readonly [Address, ...Address[]] }>(SIGNPOST_ABI, SIGNPOST, 'getEntry', [GAMES_ENTRY], at);
  const signposts = getAddress(contracts[0]);
  if (games !== signposts) throw new Refused('GAMES_DIFFER', differs(games, signposts));
}

/** The first of the nine words of every commitment. */
const COMMITMENT_DOMAIN = keccak256(stringToBytes('OspexRecorder.answer.v1'));
/** The salt of every open entry. */
export const OPEN_SALT = zeroHash;
/** The nine words that a commitment is the hash of, by their kinds. */
const COMMITMENT_WORDS = [
  { name: 'domain', type: 'bytes32' },
  { name: 'chainId', type: 'uint256' },
  { name: 'recorder', type: 'address' },
  { name: 'games', type: 'address' },
  { name: 'author', type: 'address' },
  { name: 'gameId', type: 'uint256' },
  { name: 'format', type: 'bytes32' },
  { name: 'answerHash', type: 'bytes32' },
  { name: 'salt', type: 'bytes32' },
] as const;

/** The one type that this package signs for the recorder. */
const OPEN_TYPES = {
  Open: [
    { name: 'author', type: 'address' },
    { name: 'gameId', type: 'uint256' },
    { name: 'format', type: 'bytes32' },
    { name: 'answer', type: 'string' },
    { name: 'expiry', type: 'uint256' },
  ],
} as const;

/** An open entry: its answer as text, whose UTF-8 is the entry's bytes. */
export interface OpenEntry {
  author: Address;
  gameId: bigint;
  format: Hex;
  answer: string;
}

/** The typed data of one open entry: for this recorder on Polygon, and good until `expiry`, in seconds. */
export function openTypedData(recorder: Address, entry: OpenEntry, expiry: bigint) {
  const { author, gameId, format, answer } = entry;
  return {
    domain: { name: 'OspexRecorder', version: '1', chainId: CHAIN_ID, verifyingContract: getAddress(recorder) },
    types: OPEN_TYPES,
    primaryType: 'Open',
    message: { author, gameId, format, answer, expiry },
  } as const;
}

/** What the recorder keeps an open entry under, beside its author, its game and its format. The expiry is no part of it. */
export function openCommitment(recorder: Address, games: Address, entry: OpenEntry): Hex {
  return commitmentOf(recorder, games, entry, keccak256(stringToBytes(entry.answer)), OPEN_SALT);
}

/** The commitment of any entry: its envelope, the Keccak-256 of its answer's bytes, and its salt. */
export function commitmentOf(recorder: Address, games: Address, { author, gameId, format }: Omit<OpenEntry, 'answer'>, answerHash: Hex, salt: Hex): Hex {
  return keccak256(encodeAbiParameters(COMMITMENT_WORDS, [COMMITMENT_DOMAIN, BigInt(CHAIN_ID), recorder, games, author, gameId, format, answerHash, salt]));
}

/** Signs one open entry and nothing else: the typed data is built here, and no caller hands any in. */
export function signOpen(key: TypedDataSigner, recorder: Address, entry: OpenEntry, expiry: bigint): Promise<Hex> {
  return key.signTypedData(openTypedData(recorder, entry, expiry));
}

/** Whether a signature is in the chain's form and recovers the entry's author over this entry and this expiry. */
export async function isSignedByAuthor(recorder: Address, entry: OpenEntry, expiry: bigint, signature: Hex): Promise<boolean> {
  if (!isChainSignature(signature)) return false;
  try {
    return getAddress(await recoverTypedDataAddress({ ...openTypedData(recorder, entry, expiry), signature })) === getAddress(entry.author);
  } catch {
    return false;
  }
}
