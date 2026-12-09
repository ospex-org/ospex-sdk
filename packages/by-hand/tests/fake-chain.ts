// A fake Polygon node over JSON-RPC. It answers from its own state, decodes calls with its own copies of the contracts'
// ABIs (from the contracts' sources, not from the tool), and computes getOrderHash with its own copy of the order's
// type. A raw transaction sent to it is recorded and never forwarded.

import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionResult,
  getAddress,
  hashTypedData,
  keccak256,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  toBytes,
  toFunctionSelector,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { FakeServer, type Reply } from './server.js';

const fakeAddress = (n: number): Address => getAddress(`0x${'0'.repeat(32)}c055${n.toString(16).padStart(4, '0')}`);

/** The set's addresses. Made up, except the four the example screens print, which are the set's own. */
export const SET = {
  signpost: getAddress('0x6A487d62aA9D803cF465F3d8fcF363d6cEb1602A'),
  core: fakeAddress(0x1001),
  markets: fakeAddress(0x1002),
  positions: getAddress('0x305bD997C2F9780Ed2cb46Ab7d46A7cEdC545aca'),
  matching: fakeAddress(0x1004),
  moneyline: getAddress('0x04cd55E6B929DE48F2CE29CeeD1D86C3920bC0bC'),
  spread: fakeAddress(0x1006),
  total: fakeAddress(0x1007),
  relay: getAddress('0x65b448b2664b3a4bF0233254e9Ab30485Efcc7fc'),
  coin: getAddress('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'),
  games: fakeAddress(0x1009),
  timelock: fakeAddress(0x100a),
  sender: fakeAddress(0x100b),
} as const;

// The fake's own ABI fragments, from the contracts' sources.
const SIGNPOST = parseAbi([
  'function entryCount() view returns (uint256)',
  'function getEntry(uint256 id) view returns ((uint8 kind, address coin, address[] contracts, bytes32[] codeHashes, bytes20 commit, uint64 deployBlock, uint8 status, string reason))',
]);
const CORE = parseAbi([
  'function getModule(bytes32 moduleType) view returns (address)',
  'function i_games() view returns (address)',
  'function i_token() view returns (address)',
  'function s_finalized() view returns (bool)',
]);
const MATCHING = parseAbi([
  'function getOrderHash((address account, uint256 gameId, address scorer, int32 lineTicks, uint8 positionType, uint16 oddsTick, uint256 riskAmount, uint256 nonce, uint256 expiry, uint256 minFill) order) view returns (bytes32)',
  'function getFloor(address account, uint256 gameId, address scorer, int32 lineTicks) view returns (uint96)',
  'function s_version(address account) view returns (uint128)',
  'function isCourier(address account, address courier) view returns (bool)',
  'function registerCourier(address courier)',
  'function TAKING_STAKE_CAP() view returns (uint256)',
  'function s_takingStakeCapLifted() view returns (bool)',
  'function s_filledRisk(bytes32 orderHash) view returns (uint256)',
  'function i_timelock() view returns (address)',
]);
const RELAY = parseAbi(['function i_matching() view returns (address)', 'function i_timelock() view returns (address)', 'function s_sender() view returns (address)']);
const GAMES = parseAbi([
  'function getGameStatus(uint256 gameId) view returns (uint8)',
  'function getGameIdentity(uint256 gameId) view returns (string league, string homeTeam, string awayTeam, uint64 date, (uint8 seat, string id)[] hints)',
  'function getGameStart(uint256 gameId) view returns (uint64)',
  'function getGameWindow(uint256 gameId) view returns (uint64)',
  'function getGameScores(uint256 gameId) view returns (uint32 homeScore, uint32 awayScore)',
  'error OspexGames__UnknownGame(uint256 gameId)',
]);
const COIN = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
const MARKETS = parseAbi([
  'function getMarketId(uint256 gameId, address scorer, int32 lineTicks) view returns (uint256)',
  'function getMarket(uint256 marketId) view returns ((uint256 gameId, address scorer, int32 lineTicks, uint8 status, uint8 outcome))',
  'function settleMarket(uint256 marketId)',
  'error OspexMarkets__AlreadySettled(uint256 marketId)',
  'error OspexMarkets__UnknownMarket(uint256 marketId)',
  'error OspexMarkets__GameNotEnded(uint256 gameId, uint8 status)',
]);
const POSITIONS = parseAbi([
  'function getPosition(uint256 marketId, address user, uint8 side) view returns ((uint256 risk, uint256 profit, uint8 side, bool claimed))',
  'function claimPosition(uint256 marketId, uint8 side) returns (uint256 payout)',
  'error OspexPositions__NotSettled(uint256 marketId)',
  'error OspexPositions__AlreadyClaimed()',
  'error OspexPositions__MarketShort(uint256 marketId, uint256 asked, uint256 total)',
]);

/** The pinned source's numbers the fake acts on, its own copy: GameStatus Scored, MarketStatus Open and Closed, Outcome None and Home. */
export const SOURCE = { scored: 4, open: 0, closed: 1, none: 0, home: 2 } as const;

/** OspexPositions__NoPayout(), as its selector: 0x7c35fae3. */
export const NO_PAYOUT_SELECTOR: Hex = '0x7c35fae3';

/** The fake's own copy of the order's type. */
const ORDER_TYPE = {
  OspexOrder: [
    { name: 'account', type: 'address' },
    { name: 'gameId', type: 'uint256' },
    { name: 'scorer', type: 'address' },
    { name: 'lineTicks', type: 'int32' },
    { name: 'positionType', type: 'uint8' },
    { name: 'oddsTick', type: 'uint16' },
    { name: 'riskAmount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
    { name: 'minFill', type: 'uint256' },
  ],
} as const;

const MODULE_NAMES = ['MARKET_MODULE', 'POSITION_MODULE', 'MATCHING_MODULE', 'MONEYLINE_SCORER_MODULE', 'SPREAD_SCORER_MODULE', 'TOTAL_SCORER_MODULE'] as const;

export interface FakeBlock {
  number: bigint;
  hash: Hex;
  timestamp: bigint;
  baseFeePerGas: bigint;
}

export interface FakeAccount {
  pol: bigint;
  coin: bigint;
  allowance: bigint;
  registered: boolean;
  version: bigint;
  floor: bigint;
  nonce: bigint;
}

export interface FakeGame {
  status: number;
  league: string;
  home: string;
  away: string;
  date: bigint;
  start: bigint;
  window: bigint;
  /** Home first, away second: read only while the status is Scored. */
  scores?: readonly [number, number];
}

/** A market on the fake markets contract, with the outcome its settle writes. */
export interface FakeMarket {
  gameId: bigint;
  scorer: Address;
  lineTicks: number;
  status: number;
  outcome: number;
  settlesTo: number;
}

/** One account's record on one side, with what its claim pays: the contract's answer, set by a test. */
export interface FakePosition {
  risk: bigint;
  profit: bigint;
  side: number;
  claimed: boolean;
  payout: bigint;
}

/** A position's key in the fake: market, account and side. */
export const positionKey = (market: bigint, account: string, side: number): string => `${market}:${account.toLowerCase()}:${side}`;

export interface SentTransaction {
  raw: Hex;
  hash: Hex;
  from: Address;
  to: Address;
  nonce: bigint;
  input: Hex;
}

type Rpc = { result: unknown } | { error: { code: number; message: string; data?: Hex } } | { reply: Reply };

/** What a test does with a raw send: answer with its hash, another hash, an error, or nothing. */
export type SendAnswer = 'hash' | 'other hash' | 'error' | 'drop';

export class FakeChain {
  chainId = 137n;
  readonly blocks = new Map<bigint, FakeBlock>();
  latest = 0n;
  finalized = 0n;
  private salt = 0;

  entryCount = 3n;
  entry = {
    kind: 1,
    coin: SET.coin as Address,
    contracts: [SET.core, SET.markets, SET.positions, SET.matching, SET.moneyline, SET.spread, SET.total, SET.relay] as Address[],
    codeHashes: [] as Hex[],
    commit: '0x37585ae3dbb57ffa214c826fc99fa6bcb423257d' as Hex,
    deployBlock: 98_000_000n,
    status: 0,
    reason: '',
  };
  readonly code = new Map<string, Hex>();
  modules: Record<(typeof MODULE_NAMES)[number], Address> = {
    MARKET_MODULE: SET.markets,
    POSITION_MODULE: SET.positions,
    MATCHING_MODULE: SET.matching,
    MONEYLINE_SCORER_MODULE: SET.moneyline,
    SPREAD_SCORER_MODULE: SET.spread,
    TOTAL_SCORER_MODULE: SET.total,
  };
  coreGames: Address = SET.games;
  coreToken: Address = SET.coin;
  coreFinalized = true;
  relayMatching: Address = SET.matching;
  relayTimelock: Address = SET.timelock;
  matchingTimelock: Address = SET.timelock;
  coinDecimals = 6;

  readonly games = new Map<bigint, FakeGame>();
  readonly markets = new Map<bigint, FakeMarket>();
  readonly positions = new Map<string, FakePosition>();
  /** A refusal every claim's call answers with, for a test of a refusal the tool does not stop on by name. */
  claimRefusal: Hex | null = null;
  readonly accounts = new Map<string, FakeAccount>();
  readonly filledRisk = new Map<string, bigint>();
  takingCap = 10_000n;
  capLifted = false;
  /** Replaces the contract's order hash, for a test of the tool's comparison. */
  orderHashOverride: Hex | null = null;

  tip = 30_000_000_000n;
  readonly gasEstimates = { approve: 56_000n, registerCourier: 48_000n, settleMarket: 52_584n, claimPosition: 101_172n };
  readonly sends: SentTransaction[] = [];
  sendAnswer: SendAnswer = 'hash';
  /** Called with each raw send, after it is recorded: a test mines it here. */
  onSend: ((tx: SentTransaction) => void) | null = null;
  readonly transactions = new Map<string, Record<string, unknown>>();
  readonly receipts = new Map<string, Record<string, unknown>>();
  /** Every eth_call, with the function and the block number it was read at. */
  readonly calls: Array<{ to: Address; fn: string; block: bigint }> = [];
  /** Per-method replacements: an answer, or undefined to answer from the state. */
  intercept: ((method: string, params: unknown[]) => Rpc | undefined) | null = null;
  /** Rewrites a whole answer envelope after it is made: a fixture probe renames or reorders its fields here. */
  reshape: ((method: string, body: Record<string, unknown>) => Record<string, unknown>) | null = null;

  readonly server = new FakeServer((r) => this.serve(r.body));
  readonly requests: Array<{ method: string; params: unknown[] }> = [];

  constructor() {
    const all = [...this.entry.contracts, SET.coin, SET.games, SET.signpost];
    all.forEach((a, i) => this.code.set(a.toLowerCase(), toHex(toBytes(`fake contract code ${i} ${a}`))));
    this.entry.codeHashes = this.entry.contracts.map((a) => keccak256(this.code.get(a.toLowerCase()) as Hex));
  }

  /** Adds or replaces a block. */
  block(number: bigint, timestamp: bigint, baseFeePerGas = 15_500_000_000n): FakeBlock {
    const b: FakeBlock = { number, timestamp, baseFeePerGas, hash: keccak256(toBytes(`fake block ${number} ${this.salt}`)) };
    this.blocks.set(number, b);
    return b;
  }

  /** Makes a block the latest, adding it if needed. */
  head(number: bigint, timestamp: bigint): FakeBlock {
    const b = this.blocks.get(number) ?? this.block(number, timestamp);
    this.latest = number;
    return b;
  }

  /** Makes a block final, adding it if needed. */
  final(number: bigint, timestamp: bigint): FakeBlock {
    const b = this.blocks.get(number) ?? this.block(number, timestamp);
    this.finalized = number;
    if (this.latest < number) this.latest = number;
    return b;
  }

  /** Changes a block's hash: a reorganisation at that height. */
  reorg(number: bigint): void {
    const old = this.blocks.get(number);
    if (old === undefined) return;
    this.salt++;
    this.blocks.set(number, { ...old, hash: keccak256(toBytes(`fake block ${number} ${this.salt}`)) });
  }

  account(address: Address, values: Partial<FakeAccount> = {}): FakeAccount {
    const a: FakeAccount = { pol: 0n, coin: 0n, allowance: 0n, registered: false, version: 0n, floor: 0n, nonce: 0n, ...values };
    this.accounts.set(address.toLowerCase(), a);
    return a;
  }

  private acct(address: string): FakeAccount {
    return this.accounts.get(address.toLowerCase()) ?? { pol: 0n, coin: 0n, allowance: 0n, registered: false, version: 0n, floor: 0n, nonce: 0n };
  }

  private at(param: unknown): FakeBlock | null {
    if (param === 'latest' || param === 'pending' || param === undefined) return this.blocks.get(this.latest) ?? null;
    if (param === 'finalized' || param === 'safe') return this.blocks.get(this.finalized) ?? null;
    if (typeof param === 'string') return this.blocks.get(BigInt(param)) ?? null;
    if (typeof param === 'object' && param !== null && 'blockHash' in param) {
      const h = (param as { blockHash: string }).blockHash.toLowerCase();
      for (const b of this.blocks.values()) if (b.hash === h) return b;
    }
    return null;
  }

  private blockJson(b: FakeBlock): Record<string, unknown> {
    return { number: toHex(b.number), hash: b.hash, timestamp: toHex(b.timestamp), baseFeePerGas: toHex(b.baseFeePerGas), transactions: [] };
  }

  async serve(body: string): Promise<Reply> {
    let req: { id?: unknown; method: string; params?: unknown[] };
    try {
      req = JSON.parse(body) as typeof req;
    } catch {
      return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } } };
    }
    const params = req.params ?? [];
    this.requests.push({ method: req.method, params });
    const answer = this.intercept?.(req.method, params) ?? (await this.answer(req.method, params));
    if ('reply' in answer) return answer.reply;
    const envelope: Record<string, unknown> = { jsonrpc: '2.0', id: req.id ?? null, ...answer };
    return { status: 200, body: this.reshape === null ? envelope : this.reshape(req.method, envelope) };
  }

  private async answer(method: string, params: unknown[]): Promise<Rpc> {
    const notFound: Rpc = { error: { code: -32000, message: 'header not found' } };
    switch (method) {
      case 'eth_chainId':
        return { result: toHex(this.chainId) };
      case 'eth_blockNumber':
        return { result: toHex(this.latest) };
      case 'eth_getBlockByNumber': {
        const b = this.at(params[0]);
        return { result: b === null ? null : this.blockJson(b) };
      }
      case 'eth_getCode': {
        if (this.at(params[1]) === null) return notFound;
        return { result: this.code.get(String(params[0]).toLowerCase()) ?? '0x' };
      }
      case 'eth_getBalance': {
        if (this.at(params[1]) === null) return notFound;
        return { result: toHex(this.acct(String(params[0])).pol) };
      }
      case 'eth_call': {
        const b = this.at(params[1]);
        if (b === null) return notFound;
        const call = params[0] as { to: string; data: Hex; from?: string };
        return this.call(getAddress(call.to), call.data, b.number, call.from === undefined ? null : getAddress(call.from));
      }
      case 'eth_estimateGas': {
        const call = params[0] as { data: Hex };
        const selector = call.data.slice(0, 10);
        if (selector === toFunctionSelector('approve(address,uint256)')) return { result: toHex(this.gasEstimates.approve) };
        if (selector === toFunctionSelector('settleMarket(uint256)')) return { result: toHex(this.gasEstimates.settleMarket) };
        if (selector === toFunctionSelector('claimPosition(uint256,uint8)')) return { result: toHex(this.gasEstimates.claimPosition) };
        return { result: toHex(this.gasEstimates.registerCourier) };
      }
      case 'eth_maxPriorityFeePerGas':
        return { result: toHex(this.tip) };
      case 'eth_getTransactionCount':
        return { result: toHex(this.acct(String(params[0])).nonce) };
      case 'eth_sendRawTransaction':
        return this.send(params[0] as Hex);
      case 'eth_getTransactionByHash':
        return { result: this.transactions.get(String(params[0]).toLowerCase()) ?? null };
      case 'eth_getTransactionReceipt':
        return { result: this.receipts.get(String(params[0]).toLowerCase()) ?? null };
      default:
        return { error: { code: -32601, message: 'method not found' } };
    }
  }

  private async send(raw: Hex): Promise<Rpc> {
    const hash = keccak256(raw);
    const tx = parseTransaction(raw);
    const from = getAddress(await recoverTransactionAddress({ serializedTransaction: raw as Parameters<typeof recoverTransactionAddress>[0]['serializedTransaction'] }));
    const sent: SentTransaction = { raw, hash, from, to: getAddress(tx.to as string), nonce: BigInt(tx.nonce ?? 0), input: (tx.data ?? '0x') as Hex };
    this.sends.push(sent);
    this.transactions.set(hash, {
      hash,
      from,
      to: sent.to,
      nonce: toHex(sent.nonce),
      chainId: toHex(tx.chainId ?? 0),
      value: toHex(tx.value ?? 0n),
      input: sent.input,
    });
    this.onSend?.(sent);
    switch (this.sendAnswer) {
      case 'hash':
        return { result: hash };
      case 'other hash':
        return { result: keccak256(toBytes('another transaction')) };
      case 'error':
        return { error: { code: -32000, message: 'already known' } };
      case 'drop':
        return { reply: { drop: true } };
    }
  }

  /** Puts a sent transaction in a block, with its receipt, and applies its effect. */
  mine(tx: SentTransaction, at: FakeBlock, status: 0 | 1 = 1): void {
    this.receipts.set(tx.hash, {
      transactionHash: tx.hash,
      blockHash: at.hash,
      blockNumber: toHex(at.number),
      status: toHex(status),
      gasUsed: toHex(50_000n),
      effectiveGasPrice: toHex(45_500_000_000n),
    });
    const a = this.acct(tx.from);
    a.nonce = tx.nonce + 1n;
    this.accounts.set(tx.from.toLowerCase(), a);
    if (status === 0) return;
    if (tx.to === SET.coin) {
      const { args } = decodeFunctionData({ abi: COIN, data: tx.input });
      if (args !== undefined && args.length === 2) a.allowance = args[1] as bigint;
    } else if (tx.to === SET.matching) a.registered = true;
    else if (tx.to === SET.markets && knows(MARKETS, tx.input)) {
      const c = decodeFunctionData({ abi: MARKETS, data: tx.input });
      const m = c.functionName === 'settleMarket' ? this.markets.get(c.args[0]) : undefined;
      if (m !== undefined) {
        m.status = SOURCE.closed;
        m.outcome = m.settlesTo;
      }
    } else if (tx.to === SET.positions && knows(POSITIONS, tx.input)) {
      const c = decodeFunctionData({ abi: POSITIONS, data: tx.input });
      if (c.functionName !== 'claimPosition') return;
      const p = this.positions.get(positionKey(c.args[0], tx.from, c.args[1]));
      if (p === undefined) return;
      p.claimed = true;
      a.coin += p.payout;
      const receipt = this.receipts.get(tx.hash) as Record<string, unknown>;
      receipt.logs = [transferLog(SET.positions, tx.from, p.payout)];
    }
  }

  private call(to: Address, data: Hex, block: bigint, from: Address | null): Rpc {
    const r = (abi: Abi, functionName: string, result: unknown): Rpc => {
      this.calls.push({ to, fn: functionName, block });
      return { result: encodeFunctionResult({ abi, functionName, result } as Parameters<typeof encodeFunctionResult>[0]) };
    };
    const revert = (data: Hex): Rpc => ({ error: { code: 3, message: 'execution reverted', data } });
    if (to === SET.signpost) {
      const c = decodeFunctionData({ abi: SIGNPOST, data });
      if (c.functionName === 'entryCount') return r(SIGNPOST, 'entryCount', this.entryCount);
      if (c.args[0] !== 2n) return revert('0x');
      return r(SIGNPOST, 'getEntry', { ...this.entry, commit: this.entry.commit });
    }
    if (to === SET.core) {
      const c = decodeFunctionData({ abi: CORE, data });
      switch (c.functionName) {
        case 'getModule': {
          const name = MODULE_NAMES.find((n) => keccak256(toBytes(n)) === c.args[0]);
          return r(CORE, 'getModule', name === undefined ? '0x0000000000000000000000000000000000000000' : this.modules[name]);
        }
        case 'i_games':
          return r(CORE, 'i_games', this.coreGames);
        case 'i_token':
          return r(CORE, 'i_token', this.coreToken);
        case 's_finalized':
          return r(CORE, 's_finalized', this.coreFinalized);
      }
    }
    if (to === SET.matching) {
      const c = decodeFunctionData({ abi: MATCHING, data });
      switch (c.functionName) {
        case 'getOrderHash': {
          const order = c.args[0];
          const hash =
            this.orderHashOverride ??
            hashTypedData({ domain: { name: 'Ospex', version: '3', chainId: 137, verifyingContract: SET.matching }, types: ORDER_TYPE, primaryType: 'OspexOrder', message: order });
          return r(MATCHING, 'getOrderHash', hash);
        }
        case 'getFloor':
          return r(MATCHING, 'getFloor', this.acct(c.args[0]).floor);
        case 's_version':
          return r(MATCHING, 's_version', this.acct(c.args[0]).version);
        case 'isCourier':
          return r(MATCHING, 'isCourier', getAddress(c.args[1]) === SET.relay && this.acct(c.args[0]).registered);
        case 'TAKING_STAKE_CAP':
          return r(MATCHING, 'TAKING_STAKE_CAP', this.takingCap);
        case 's_takingStakeCapLifted':
          return r(MATCHING, 's_takingStakeCapLifted', this.capLifted);
        case 's_filledRisk':
          return r(MATCHING, 's_filledRisk', this.filledRisk.get(c.args[0].toLowerCase()) ?? 0n);
        case 'i_timelock':
          return r(MATCHING, 'i_timelock', this.matchingTimelock);
        default:
          return revert('0x');
      }
    }
    if (to === SET.relay) {
      const c = decodeFunctionData({ abi: RELAY, data });
      if (c.functionName === 'i_matching') return r(RELAY, 'i_matching', this.relayMatching);
      if (c.functionName === 'i_timelock') return r(RELAY, 'i_timelock', this.relayTimelock);
      return r(RELAY, 's_sender', SET.sender);
    }
    if (to === SET.games) {
      const c = decodeFunctionData({ abi: GAMES, data });
      const id = c.args[0];
      const g = this.games.get(id);
      if (g === undefined) return revert(encodeErrorResult({ abi: GAMES, errorName: 'OspexGames__UnknownGame', args: [id] }));
      switch (c.functionName) {
        case 'getGameStatus':
          return r(GAMES, 'getGameStatus', g.status);
        case 'getGameIdentity':
          return r(GAMES, 'getGameIdentity', [g.league, g.home, g.away, g.date, []]);
        case 'getGameStart':
          return r(GAMES, 'getGameStart', g.start);
        case 'getGameWindow':
          return r(GAMES, 'getGameWindow', g.window);
        case 'getGameScores':
          return g.status === SOURCE.scored && g.scores !== undefined ? r(GAMES, 'getGameScores', g.scores) : revert('0x');
      }
    }
    if (to === SET.markets && knows(MARKETS, data)) {
      const c = decodeFunctionData({ abi: MARKETS, data });
      switch (c.functionName) {
        case 'getMarketId': {
          const [gameId, scorer, lineTicks] = c.args;
          const found = [...this.markets].find(([, m]) => m.gameId === gameId && m.scorer === getAddress(scorer) && m.lineTicks === lineTicks);
          return r(MARKETS, 'getMarketId', found === undefined ? 0n : found[0]);
        }
        case 'getMarket': {
          const m = this.markets.get(c.args[0]);
          if (m === undefined) return revert(encodeErrorResult({ abi: MARKETS, errorName: 'OspexMarkets__UnknownMarket', args: [c.args[0]] }));
          return r(MARKETS, 'getMarket', { gameId: m.gameId, scorer: m.scorer, lineTicks: m.lineTicks, status: m.status, outcome: m.outcome });
        }
        case 'settleMarket': {
          const m = this.markets.get(c.args[0]);
          if (m === undefined) return revert(encodeErrorResult({ abi: MARKETS, errorName: 'OspexMarkets__UnknownMarket', args: [c.args[0]] }));
          if (m.status === SOURCE.closed) return revert(encodeErrorResult({ abi: MARKETS, errorName: 'OspexMarkets__AlreadySettled', args: [c.args[0]] }));
          const status = this.games.get(m.gameId)?.status ?? 0;
          if (status < SOURCE.scored) return revert(encodeErrorResult({ abi: MARKETS, errorName: 'OspexMarkets__GameNotEnded', args: [m.gameId, status] }));
          this.calls.push({ to, fn: 'settleMarket', block });
          return { result: '0x' };
        }
      }
    }
    if (to === SET.positions && knows(POSITIONS, data)) {
      const c = decodeFunctionData({ abi: POSITIONS, data });
      switch (c.functionName) {
        case 'getPosition': {
          const p = this.positions.get(positionKey(c.args[0], c.args[1], c.args[2]));
          return r(POSITIONS, 'getPosition', p === undefined ? { risk: 0n, profit: 0n, side: 0, claimed: false } : { risk: p.risk, profit: p.profit, side: p.side, claimed: p.claimed });
        }
        case 'claimPosition': {
          const [marketId, side] = c.args;
          const m = this.markets.get(marketId);
          if (m === undefined || m.status !== SOURCE.closed) return revert(encodeErrorResult({ abi: POSITIONS, errorName: 'OspexPositions__NotSettled', args: [marketId] }));
          const p = from === null ? undefined : this.positions.get(positionKey(marketId, from, side));
          if (p?.claimed === true) return revert(encodeErrorResult({ abi: POSITIONS, errorName: 'OspexPositions__AlreadyClaimed' }));
          if (p === undefined || p.risk === 0n || p.payout === 0n) return revert(NO_PAYOUT_SELECTOR);
          if (this.claimRefusal !== null) return revert(this.claimRefusal);
          return r(POSITIONS, 'claimPosition', p.payout);
        }
      }
    }
    if (to === SET.coin) {
      const c = decodeFunctionData({ abi: COIN, data });
      switch (c.functionName) {
        case 'balanceOf':
          return r(COIN, 'balanceOf', this.acct(c.args[0]).coin);
        case 'allowance':
          return r(COIN, 'allowance', getAddress(c.args[1]) === SET.positions ? this.acct(c.args[0]).allowance : 0n);
        case 'decimals':
          return r(COIN, 'decimals', this.coinDecimals);
        default:
          return revert('0x');
      }
    }
    return { result: '0x' };
  }
}


/** An order's hash as the fake contract computes it, from wire fields (numbers as decimal strings). */
export function fakeOrderHash(o: Record<string, unknown>): Hex {
  const n = (v: unknown): bigint => BigInt(v as string | number | bigint);
  return hashTypedData({
    domain: { name: 'Ospex', version: '3', chainId: 137, verifyingContract: SET.matching },
    types: ORDER_TYPE,
    primaryType: 'OspexOrder',
    message: {
      account: getAddress(o.account as string),
      gameId: n(o.gameId),
      scorer: getAddress(o.scorer as string),
      lineTicks: Number(o.lineTicks),
      positionType: Number(o.positionType),
      oddsTick: Number(o.oddsTick),
      riskAmount: n(o.riskAmount),
      nonce: n(o.nonce),
      expiry: n(o.expiry),
      minFill: n(o.minFill),
    },
  });
}

/** Whether one of the fake's ABIs has the function a calldata calls: a call it does not know falls through, as to any address. */
const knows = (abi: Abi, data: Hex): boolean => abi.some((item) => item.type === 'function' && toFunctionSelector(item) === data.slice(0, 10));

/** A Transfer event of the coin, as a receipt's log. */
function transferLog(from: Address, to: Address, value: bigint): Record<string, unknown> {
  return { address: SET.coin, topics: encodeEventTopics({ abi: COIN, eventName: 'Transfer', args: { from, to } }), data: encodeAbiParameters([{ type: 'uint256' }], [value]) };
}

/** The fake's ABIs, for tests that encode what the tool should send. */
export const FAKE_ABI = { COIN, MATCHING, MARKETS, POSITIONS } as const;

/** The fake's own copy of the order's type, for a test that signs an order itself. */
export const FAKE_ORDER_TYPE = ORDER_TYPE;
