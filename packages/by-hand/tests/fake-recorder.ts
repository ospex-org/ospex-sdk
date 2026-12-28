// The recorder on the fake chain, added through its intercept hook. Its ABI here is the fake's own copy, from the
// contract's source.

import { encodeErrorResult, encodeFunctionResult, getAddress, keccak256, parseAbi, toBytes, toFunctionSelector, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { SET, type FakeChain } from './fake-chain.js';

const RECORDER_ABI = parseAbi(['function games() view returns (address)']);
const GAMES = parseAbi(['function getGameStart(uint256 gameId) view returns (uint64)', 'error OspexGames__StartNotWritten(uint256 gameId)']);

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

interface Call {
  to?: string;
  data?: Hex;
}

/** The recorder's answers over a fake chain: it names the chain's own games set, which refuses a game whose start is not written. */
export class FakeRecorder {
  /** The blocks that the recorder and the games set were each read at, in order. */
  readonly reads: Array<{ of: 'recorder' | 'start'; at: unknown }> = [];

  constructor(readonly chain: FakeChain) {
    chain.intercept = (method, params) => (method === 'eth_call' ? this.call(params[0] as Call, params[1]) : undefined);
  }

  private call({ to, data }: Call, at: unknown): { result: Hex } | { error: { code: number; message: string; data: Hex } } | undefined {
    if (to === undefined || data === undefined) return undefined;
    if (getAddress(to) === RECORDER && data === toFunctionSelector(RECORDER_ABI[0])) {
      this.reads.push({ of: 'recorder', at });
      return { result: encodeFunctionResult({ abi: RECORDER_ABI, functionName: 'games', result: SET.games }) };
    }
    if (getAddress(to) !== SET.games || !data.startsWith(toFunctionSelector(GAMES[0]))) return undefined;
    this.reads.push({ of: 'start', at });
    const id = BigInt(`0x${data.slice(10)}`);
    if (this.chain.games.get(id)?.start !== 0n) return undefined;
    return { error: { code: 3, message: 'execution reverted', data: encodeErrorResult({ abi: GAMES, errorName: 'OspexGames__StartNotWritten', args: [id] }) } };
  }
}
