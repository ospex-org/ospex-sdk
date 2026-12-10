// The fake chain's answers for the payout command, added through its intercept hook: eth_getLogs with each log's
// block hash, transaction hash, index and removed flag, refused ranges, a nonce at a block, and the contracts' reads
// the payout command makes, each from the contracts' sources. The ABIs here are the fake's own copies.

import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionResult,
  getAddress,
  keccak256,
  parseAbi,
  toBytes,
  toFunctionSelector,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { FakeChain, positionKey, SET, SOURCE, type FakeBlock, type FakePosition, type SentTransaction } from './fake-chain.js';

const POSITIONS = parseAbi([
  'function claimPositionFor(uint256 marketId, address account, uint8 side) returns (uint256 payout)',
  'function s_heldTotal(uint256 marketId) view returns (uint256)',
  'event PositionFilled(uint256 indexed marketId, address indexed maker, address indexed taker, uint8 makerSide, uint8 takerSide, uint256 makerRisk, uint256 takerRisk)',
  'error OspexPositions__NotSettled(uint256 marketId)',
  'error OspexPositions__AlreadyClaimed()',
  'error OspexPositions__NoPayout()',
  'error OspexPositions__MarketShort(uint256 marketId, uint256 asked, uint256 total)',
]);
const MARKETS = parseAbi(['function marketCount() view returns (uint256)']);
const COIN = parseAbi([
  'function nonces(address owner) view returns (uint256)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
const MATCHING = parseAbi([
  'event CourierRegistered(address indexed account, address indexed courier)',
  'event AgentGranted(address indexed account, address indexed agent, uint32 number, uint256 stakeCap, uint64 endsAt, (uint256 gameId, address scorer, int32 lineTicks)[] lines)',
]);
const GAMES = parseAbi([
  'function getCredit(address account) view returns (uint256)',
  'event ReporterApproved(address indexed reporter, uint8 kind, bytes32 codeHash, bytes fixedValues)',
]);
const TIMELOCK = parseAbi([
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function PROPOSER_ROLE() view returns (bytes32)',
  'function CANCELLER_ROLE() view returns (bytes32)',
  'function EXECUTOR_ROLE() view returns (bytes32)',
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
]);

/** The timelock's role ids, as OpenZeppelin's TimelockController defines them. */
export const ROLE_IDS = {
  PROPOSER_ROLE: keccak256(toBytes('PROPOSER_ROLE')),
  CANCELLER_ROLE: keccak256(toBytes('CANCELLER_ROLE')),
  EXECUTOR_ROLE: keccak256(toBytes('EXECUTOR_ROLE')),
  DEFAULT_ADMIN_ROLE: `0x${'00'.repeat(32)}` as Hex,
} as const;

/** One log on the fake chain, with the metadata eth_getLogs returns. */
export interface FakeLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
  removed: boolean;
}

/**
 * The most transactions of one sender sent and not yet in a final block, at any read of any payout fake in this
 * process: the count a pass of the payout command must never take past 1.
 */
export const OUTSTANDING = { most: 0 };

/** What a claim's call answers for one record: the contract's rule, or a test's replacement. */
export type ClaimAnswer = bigint | 'NoPayout' | 'AlreadyClaimed' | 'NotSettled' | 'MarketShort' | 'unknown';

/** The fake's payout additions over one FakeChain. */
export class PayoutFake {
  readonly logs: FakeLog[] = [];
  /** The held total per market: what the positions contract still holds for its claims. */
  readonly held = new Map<bigint, bigint>();
  /** A claim's answer per record, `positionKey`, replacing the contract's rule. */
  readonly claimAnswers = new Map<string, ClaimAnswer>();
  /** A claim's answer per record when read at a block number rather than a block hash: the latest block's simulation. */
  readonly latestAnswers = new Map<string, ClaimAnswer>();
  readonly credit = new Map<string, bigint>();
  readonly permits = new Map<string, bigint>();
  /** The accounts holding each role. */
  readonly roles = new Map<Hex, Set<string>>();
  /** The relay's sender, read at a block. */
  relaySender: Address = SET.sender;
  /** Refuses an eth_getLogs range: by default, a range over 2,000 blocks, as a node with that limit does. */
  refuseLogs: (from: bigint, to: bigint, topics: readonly (Hex | null)[]) => boolean = (from, to) => to - from + 1n > 2000n;
  /** Every eth_getLogs request, with its range. */
  readonly logRequests: Array<{ from: bigint; to: bigint; topics: readonly (Hex | null)[] }> = [];
  /** Each transaction of an account in a block, the payout key's and any a test adds: the nonce at a block counts them. */
  readonly included: Array<{ from: string; block: bigint }> = [];
  /** A receipt's gas used and effective price, for a test of the fee. */
  gasUsed = 50_000n;
  effectiveGasPrice = 45_500_000_000n;
  claimForEstimate = 120_000n;
  private nextLogIndex = 0;

  constructor(readonly chain: FakeChain) {
    chain.intercept = (method, params) => this.answer(method, params);
  }

  /** A fill's log: the maker on its side and the taker on its side, and their positions with what each claim pays. */
  fill(market: bigint, block: bigint, maker: Address, makerSide: number, taker: Address, takerSide: number, pays: { maker?: bigint; taker?: bigint } = {}): FakeLog {
    const log = this.event(SET.positions, POSITIONS, 'PositionFilled', { marketId: market, maker, taker }, [makerSide, takerSide, 10_000n, 10_000n], [{ type: 'uint8' }, { type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }], block);
    this.position(market, maker, makerSide, pays.maker ?? 0n);
    this.position(market, taker, takerSide, pays.taker ?? 0n);
    return log;
  }

  /** A position with what its claim pays. */
  position(market: bigint, owner: Address, side: number, payout: bigint): FakePosition {
    const key = positionKey(market, owner, side);
    const p = this.chain.positions.get(key) ?? { risk: 10_000n, profit: 10_000n, side, claimed: false, payout: 0n };
    p.payout = payout;
    this.chain.positions.set(key, p);
    return p;
  }

  approval(owner: Address, spender: Address, block: bigint): FakeLog {
    return this.event(SET.coin, COIN, 'Approval', { owner, spender }, [1n], [{ type: 'uint256' }], block);
  }

  courier(account: Address, courier: Address, block: bigint): FakeLog {
    return this.event(SET.matching, MATCHING, 'CourierRegistered', { account, courier }, [], [], block);
  }

  agent(account: Address, agent: Address, block: bigint): FakeLog {
    return this.event(
      SET.matching,
      MATCHING,
      'AgentGranted',
      { account, agent },
      [1, 5n, 2_000_000_000n, []],
      [{ type: 'uint32' }, { type: 'uint256' }, { type: 'uint64' }, { type: 'tuple[]', components: [{ type: 'uint256' }, { type: 'address' }, { type: 'int32' }] }],
      block,
    );
  }

  reporter(reporter: Address, block: bigint): FakeLog {
    return this.event(SET.games, GAMES, 'ReporterApproved', { reporter }, [1, keccak256(toBytes('code')), '0x'], [{ type: 'uint8' }, { type: 'bytes32' }, { type: 'bytes' }], block);
  }

  private event(address: Address, abi: Abi, eventName: string, indexed: Record<string, unknown>, values: readonly unknown[], types: readonly { type: string; components?: readonly { type: string }[] }[], block: bigint): FakeLog {
    const topics = encodeEventTopics({ abi, eventName, args: indexed } as Parameters<typeof encodeEventTopics>[0]) as Hex[];
    const data = types.length === 0 ? '0x' : encodeAbiParameters(types as Parameters<typeof encodeAbiParameters>[0], values as never);
    const log: FakeLog = { address, topics, data, blockNumber: block, transactionHash: keccak256(toBytes(`log ${this.nextLogIndex}`)), logIndex: this.nextLogIndex++, removed: false };
    this.logs.push(log);
    return log;
  }

  /** The block a log is in, made when the chain does not have it. */
  private blockOf(n: bigint): FakeBlock {
    return this.chain.blocks.get(n) ?? this.chain.block(n, 1_765_000_000n + n);
  }

  /** Puts a sent transaction in a block with its receipt, applying a claimPositionFor's effect: the coin to the owner. */
  mine(tx: SentTransaction, at: FakeBlock, status: 0 | 1 = 1, extraTransfer: Address | null = null): void {
    this.chain.mine(tx, at, status);
    this.included.push({ from: tx.from.toLowerCase(), block: at.number });
    const receipt = this.chain.receipts.get(tx.hash) as Record<string, unknown>;
    receipt.gasUsed = toHex(this.gasUsed);
    receipt.effectiveGasPrice = toHex(this.effectiveGasPrice);
    if (status === 0 || tx.input.slice(0, 10) !== toFunctionSelector(POSITIONS[0])) return;
    const c = decodeFunctionData({ abi: POSITIONS, data: tx.input });
    if (c.functionName !== 'claimPositionFor') return;
    const [market, owner, side] = c.args;
    const p = this.chain.positions.get(positionKey(market, owner, side));
    if (p === undefined) return;
    p.claimed = true;
    this.chain.accounts.set(owner.toLowerCase(), { ...this.account(owner), coin: this.account(owner).coin + p.payout });
    this.held.set(market, (this.held.get(market) ?? 0n) - p.payout);
    const logs = [transfer(SET.positions, getAddress(owner), p.payout)];
    if (extraTransfer !== null) logs.push(transfer(SET.positions, extraTransfer, 1n));
    receipt.logs = logs;
  }

  /** A transaction this program did not send, from `from` in block `block`: the account's nonce moves past it. */
  foreign(from: Address, block: bigint): void {
    this.included.push({ from: from.toLowerCase(), block });
    const a = this.account(from);
    this.chain.accounts.set(from.toLowerCase(), { ...a, nonce: a.nonce + 1n });
  }

  private account(a: Address) {
    return this.chain.accounts.get(a.toLowerCase()) ?? { pol: 0n, coin: 0n, allowance: 0n, registered: false, version: 0n, floor: 0n, nonce: 0n };
  }

  /** The claim's answer for one record, by the contract's rule unless a test replaced it. */
  claimAnswer(market: bigint, owner: Address, side: number): ClaimAnswer {
    const replaced = this.claimAnswers.get(positionKey(market, owner, side));
    if (replaced !== undefined) return replaced;
    const m = this.chain.markets.get(market);
    if (m === undefined || m.status !== SOURCE.closed) return 'NotSettled';
    const p = this.chain.positions.get(positionKey(market, owner, side));
    if (p?.claimed === true) return 'AlreadyClaimed';
    if (p === undefined || p.risk === 0n || p.payout === 0n) return 'NoPayout';
    if ((this.held.get(market) ?? 0n) < p.payout) return 'MarketShort';
    return p.payout;
  }

  /** Counts each sender's sends that are not yet in a final block, and keeps the most in OUTSTANDING. */
  private countOutstanding(): void {
    const open = new Map<string, number>();
    for (const s of this.chain.sends) {
      const at = this.chain.receipts.get(s.hash)?.blockNumber;
      if (typeof at === 'string' && BigInt(at) <= this.chain.finalized) continue;
      open.set(s.from, (open.get(s.from) ?? 0) + 1);
    }
    for (const n of open.values()) if (n > OUTSTANDING.most) OUTSTANDING.most = n;
  }

  private answer(method: string, params: unknown[]): ReturnType<NonNullable<FakeChain['intercept']>> {
    this.countOutstanding();
    if (method === 'eth_getBlockByNumber' && typeof params[0] === 'string' && params[0].startsWith('0x')) {
      // A node holds every block up to its head: one the test did not make is made here, and the fake answers it.
      const n = BigInt(params[0]);
      if (n <= this.chain.latest) this.blockOf(n);
      return undefined;
    }
    if (method === 'eth_getLogs') return this.getLogs(params[0] as { address: string; topics: (Hex | null)[]; fromBlock: Hex; toBlock: Hex });
    if (method === 'eth_estimateGas') {
      const data = (params[0] as { data: Hex }).data;
      if (data.slice(0, 10) === toFunctionSelector(POSITIONS[0])) return { result: toHex(this.claimForEstimate) };
      return undefined;
    }
    if (method === 'eth_getTransactionCount' && typeof params[1] === 'object' && params[1] !== null) {
      const hash = (params[1] as { blockHash: string }).blockHash.toLowerCase();
      const b = [...this.chain.blocks.values()].find((x) => x.hash === hash);
      if (b === undefined) return { error: { code: -32000, message: 'header not found' } };
      const from = String(params[0]).toLowerCase();
      return { result: toHex(this.included.filter((x) => x.from === from && x.block <= b.number).length) };
    }
    if (method !== 'eth_call') return undefined;
    const call = params[0] as { to: string; data: Hex; from?: string };
    const to = getAddress(call.to);
    const selector = call.data.slice(0, 10);
    const r = (abi: Abi, functionName: string, result: unknown) => ({ result: encodeFunctionResult({ abi, functionName, result } as Parameters<typeof encodeFunctionResult>[0]) });
    const revert = (data: Hex) => ({ error: { code: 3, message: 'execution reverted', data } });
    const has = (abi: Abi) => abi.some((i) => i.type === 'function' && toFunctionSelector(i) === selector);
    if (to === SET.positions && has(POSITIONS)) {
      const c = decodeFunctionData({ abi: POSITIONS, data: call.data });
      if (c.functionName === 's_heldTotal') return r(POSITIONS, 's_heldTotal', this.held.get(c.args[0]) ?? 0n);
      const [market, owner, side] = c.args as readonly [bigint, Address, number];
      const byNumber = typeof params[1] === 'string';
      const answer = (byNumber ? this.latestAnswers.get(positionKey(market, owner, side)) : undefined) ?? this.claimAnswer(market, owner, side);
      if (typeof answer === 'bigint') return r(POSITIONS, 'claimPositionFor', answer);
      if (answer === 'unknown') return revert('0xdeadbeef');
      if (answer === 'NotSettled') return revert(encodeErrorResult({ abi: POSITIONS, errorName: 'OspexPositions__NotSettled', args: [market] }));
      if (answer === 'MarketShort') return revert(encodeErrorResult({ abi: POSITIONS, errorName: 'OspexPositions__MarketShort', args: [market, 1n, 0n] }));
      return revert(encodeErrorResult({ abi: POSITIONS, errorName: `OspexPositions__${answer}` }));
    }
    if (to === SET.markets && has(MARKETS)) return r(MARKETS, 'marketCount', BigInt(this.chain.markets.size));
    if (to === SET.coin && has(COIN)) {
      const c = decodeFunctionData({ abi: COIN, data: call.data });
      return r(COIN, 'nonces', this.permits.get(String(c.args[0]).toLowerCase()) ?? 0n);
    }
    if (to === SET.games && has(GAMES)) {
      const c = decodeFunctionData({ abi: GAMES, data: call.data });
      return r(GAMES, 'getCredit', this.credit.get(String(c.args[0]).toLowerCase()) ?? 0n);
    }
    if (to === SET.relay && selector === toFunctionSelector('s_sender()')) return { result: encodeAbiParameters([{ type: 'address' }], [this.relaySender]) };
    if (to === SET.timelock && has(TIMELOCK)) {
      const c = decodeFunctionData({ abi: TIMELOCK, data: call.data });
      if (c.functionName === 'hasRole') {
        const [role, account] = c.args as readonly [Hex, Address];
        return r(TIMELOCK, 'hasRole', this.roles.get(role)?.has(account.toLowerCase()) === true);
      }
      return r(TIMELOCK, c.functionName, ROLE_IDS[c.functionName]);
    }
    return undefined;
  }

  private getLogs(filter: { address: string; topics: (Hex | null)[]; fromBlock: Hex; toBlock: Hex }) {
    const from = BigInt(filter.fromBlock);
    const to = BigInt(filter.toBlock);
    this.logRequests.push({ from, to, topics: filter.topics });
    if (this.refuseLogs(from, to, filter.topics)) return { error: { code: -32005, message: 'query returned more than 10000 results' } };
    const found = this.logs.filter(
      (l) => l.address === getAddress(filter.address) && l.blockNumber >= from && l.blockNumber <= to && filter.topics.every((t, i) => t === null || l.topics[i]?.toLowerCase() === t.toLowerCase()),
    );
    return {
      result: found.map((l) => ({
        address: l.address.toLowerCase(),
        topics: l.topics,
        data: l.data,
        blockNumber: toHex(l.blockNumber),
        blockHash: this.blockOf(l.blockNumber).hash,
        transactionHash: l.transactionHash,
        logIndex: toHex(l.logIndex),
        removed: l.removed,
      })),
    };
  }
}

/** A Transfer of the coin out of `from`, as a receipt's log. */
export function transfer(from: Address, to: Address, value: bigint): Record<string, unknown> {
  return { address: SET.coin, topics: encodeEventTopics({ abi: COIN, eventName: 'Transfer', args: { from, to } }), data: encodeAbiParameters([{ type: 'uint256' }], [value]) };
}

/** The fake's payout ABIs, for tests that decode what the program sent. */
export const PAYOUT_ABI = { POSITIONS, MARKETS, COIN, MATCHING, GAMES, TIMELOCK } as const;
