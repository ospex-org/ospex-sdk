// The betting set, read from the signpost and verified: the steps of the courier's own readSet, in its order, every
// read at one block B, and B's hash read again at the end. Every address the tool uses comes from here; the
// signpost's address and the entry's number are the only constants.

import { getAddress, keccak256, parseAbi, toBytes, type Address, type Hex } from 'viem';
import { Unexpected, type At, type Block, type Node } from './chain.js';

export const SIGNPOST: Address = '0x6A487d62aA9D803cF465F3d8fcF363d6cEb1602A';
export const ENTRY = 2n;
export const CHAIN_ID = 137;

// The interface fragments the tool calls, copied from the courier's ABI list (courier/chain/abi.ts in the public
// ospex-org/ospex-courier repository) and extended with the calls this tool makes that the courier does not.

export const SIGNPOST_ABI = parseAbi([
  'function entryCount() view returns (uint256)',
  'function getEntry(uint256 id) view returns ((uint8 kind, address coin, address[] contracts, bytes32[] codeHashes, bytes20 commit, uint64 deployBlock, uint8 status, string reason))',
]);

export const CORE_ABI = parseAbi([
  'function getModule(bytes32 moduleType) view returns (address)',
  'function i_games() view returns (address)',
  'function i_token() view returns (address)',
  'function s_finalized() view returns (bool)',
]);

const ORDER_STRUCT =
  '(address account, uint256 gameId, address scorer, int32 lineTicks, uint8 positionType, uint16 oddsTick, uint256 riskAmount, uint256 nonce, uint256 expiry, uint256 minFill)';

export const MATCHING_ABI = parseAbi([
  `function getOrderHash(${ORDER_STRUCT} order) view returns (bytes32)`,
  'function getFloor(address account, uint256 gameId, address scorer, int32 lineTicks) view returns (uint96)',
  'event Crossed(address indexed courier, bytes32 indexed takingOrderHash, address indexed taker, uint256 marketId, uint256 totalMakerRisk, uint256 totalTakerRisk)',
  'function s_version(address account) view returns (uint128)',
  'function isCourier(address account, address courier) view returns (bool)',
  'function registerCourier(address courier)',
  'function TAKING_STAKE_CAP() view returns (uint256)',
  'function s_takingStakeCapLifted() view returns (bool)',
  'function s_filledRisk(bytes32 orderHash) view returns (uint256)',
  'function i_timelock() view returns (address)',
  'event CourierRegistered(address indexed account, address indexed courier)',
  'event AgentGranted(address indexed account, address indexed agent, uint32 number, uint256 stakeCap, uint64 endsAt, (uint256 gameId, address scorer, int32 lineTicks)[] lines)',
]);

export const RELAY_ABI = parseAbi([
  'function i_matching() view returns (address)',
  'function i_timelock() view returns (address)',
  'function s_sender() view returns (address)',
]);

export const GAMES_ABI = parseAbi([
  'function getGameStatus(uint256 gameId) view returns (uint8)',
  'function getGameIdentity(uint256 gameId) view returns (string league, string homeTeam, string awayTeam, uint64 date, (uint8 seat, string id)[] hints)',
  'function getGameStart(uint256 gameId) view returns (uint64)',
  'function getGameWindow(uint256 gameId) view returns (uint64)',
  'function getCredit(address account) view returns (uint256)',
  'error OspexGames__UnknownGame(uint256 gameId)',
  'event ReporterApproved(address indexed reporter, uint8 kind, bytes32 codeHash, bytes fixedValues)',
]);

export const COIN_ABI = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)',
  'function nonces(address owner) view returns (uint256)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
]);

/**
 * The markets contract's calls and refusals, from src/betting/IOspexMarkets.sol and src/betting/OspexMarkets.sol in
 * the public ospex-org/ospex-contracts-v2 repository. A market's status and outcome are its enums' numbers.
 */
export const MARKETS_ABI = parseAbi([
  'function getMarketId(uint256 gameId, address scorer, int32 lineTicks) view returns (uint256)',
  'function getMarket(uint256 marketId) view returns ((uint256 gameId, address scorer, int32 lineTicks, uint8 status, uint8 outcome))',
  'function settleMarket(uint256 marketId)',
  'function marketCount() view returns (uint256)',
  'error OspexMarkets__AlreadySettled(uint256 marketId)',
  'error OspexMarkets__UnknownMarket(uint256 marketId)',
  'error OspexMarkets__GameNotEnded(uint256 gameId, uint8 status)',
]);

/**
 * The positions contract's calls and refusals, from src/betting/IOspexPositions.sol and src/betting/OspexPositions.sol
 * in the public ospex-org/ospex-contracts-v2 repository. A side is its enum's number.
 */
export const POSITIONS_ABI = parseAbi([
  'function getPosition(uint256 marketId, address user, uint8 side) view returns ((uint256 risk, uint256 profit, uint8 side, bool claimed))',
  'function claimPosition(uint256 marketId, uint8 side) returns (uint256 payout)',
  'function claimPositionFor(uint256 marketId, address account, uint8 side) returns (uint256 payout)',
  'function s_heldTotal(uint256 marketId) view returns (uint256)',
  'event PositionFilled(uint256 indexed marketId, address indexed maker, address indexed taker, uint8 makerSide, uint8 takerSide, uint256 makerRisk, uint256 takerRisk)',
  'error OspexPositions__NotSettled(uint256 marketId)',
  'error OspexPositions__AlreadyClaimed()',
  'error OspexPositions__NoPayout()',
  'error OspexPositions__MarketShort(uint256 marketId, uint256 asked, uint256 total)',
]);

/** The games set's score read, from src/games/IOspexGames.sol in the public ospex-org/ospex-contracts-v2 repository. */
export const GAME_SCORES_ABI = parseAbi(['function getGameScores(uint256 gameId) view returns (uint32 homeScore, uint32 awayScore)']);

/**
 * The timelock's role reads, OpenZeppelin's TimelockController's: hasRole and the four role ids, each read from the
 * contract itself.
 */
export const TIMELOCK_ABI = parseAbi([
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function PROPOSER_ROLE() view returns (bytes32)',
  'function CANCELLER_ROLE() view returns (bytes32)',
  'function EXECUTOR_ROLE() view returns (bytes32)',
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
]);

/** The coin's Transfer event, the ERC-20 standard's. */
export const TRANSFER_ABI = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);

export const MODULE_TYPES = {
  markets: keccak256(toBytes('MARKET_MODULE')),
  positions: keccak256(toBytes('POSITION_MODULE')),
  matching: keccak256(toBytes('MATCHING_MODULE')),
  moneyline: keccak256(toBytes('MONEYLINE_SCORER_MODULE')),
  spread: keccak256(toBytes('SPREAD_SCORER_MODULE')),
  total: keccak256(toBytes('TOTAL_SCORER_MODULE')),
} as const;

type ModuleName = keyof typeof MODULE_TYPES;
const MODULES: readonly ModuleName[] = ['markets', 'positions', 'matching', 'moneyline', 'spread', 'total'];

export interface BettingSet {
  status: 'building' | 'live';
  core: Address;
  markets: Address;
  positions: Address;
  matching: Address;
  moneyline: Address;
  spread: Address;
  total: Address;
  relay: Address;
  coin: Address;
  coinDecimals: number;
  games: Address;
  timelock: Address;
  sender: Address;
  /** The block the set's deployment began at, from its entry: where a scan of its logs starts. */
  deployBlock: bigint;
  /** The entry's code hashes of its eight contracts, each matched by the contract's code. */
  codeHashes: readonly Hex[];
  /** The block B the set was read at. */
  readAt: Block;
}

/** The line of every moneyline market. */
export const MONEYLINE_LINE = 0;
/** The furthest line the matching contract takes, either way, in tenths. */
export const MAX_LINE_TICKS = 1_000_000;

/** The set does not match its entry: X1, naming the check. */
export class SetRefused {
  constructor(readonly check: string) {}
}

interface Entry {
  kind: number;
  coin: Address;
  contracts: readonly Address[];
  codeHashes: readonly Hex[];
  commit: Hex;
  deployBlock: bigint;
  status: number;
  reason: string;
}

const ZERO = '0x0000000000000000000000000000000000000000';
const NO_CODE_HASH = keccak256('0x');

/**
 * The set as the signpost's entry and the set's contracts answer at one block, `at`, which is `block`: every check
 * of readSet but the block's hash read again, which the caller makes. A contract that refuses a read, or answers what
 * does not decode, fails that step as SetRefused.
 */
export async function readSetAt(node: Node, block: Block, at: At = block.number): Promise<BettingSet> {
  try {
    return await readChecked(node, block, at);
  } catch (err) {
    if (err instanceof Unexpected) throw new SetRefused(err.what);
    throw err;
  }
}

async function readChecked(node: Node, b: Block, at: At): Promise<BettingSet> {
  const count = await node.view<bigint>(SIGNPOST_ABI, SIGNPOST, 'entryCount', [], at);
  if (ENTRY >= count) throw new SetRefused('entryCount');
  const entry = await node.view<Entry>(SIGNPOST_ABI, SIGNPOST, 'getEntry', [ENTRY], at);
  if (entry.kind !== 1) throw new SetRefused('getEntry(2).kind');
  if (entry.status !== 0 && entry.status !== 1) throw new SetRefused('getEntry(2).status');
  if (entry.contracts.length !== 8) throw new SetRefused('getEntry(2).contracts');
  if (entry.codeHashes.length !== 8) throw new SetRefused('getEntry(2).codeHashes');
  const contracts = entry.contracts.map((a) => getAddress(a));
  const distinct = new Set(contracts.map((a) => a.toLowerCase()));
  if (distinct.size !== 8 || contracts.some((a) => a.toLowerCase() === ZERO)) throw new SetRefused('getEntry(2).contracts');

  for (let i = 0; i < 8; i++) {
    const code = await node.code(contracts[i] as Address, at);
    const h = keccak256(code);
    if (code === '0x' || h === NO_CODE_HASH) throw new SetRefused(`eth_getCode(contracts[${i}])`);
    if (h.toLowerCase() !== (entry.codeHashes[i] as string).toLowerCase()) throw new SetRefused(`codeHashes[${i}]`);
  }
  const coin = getAddress(entry.coin);
  if (coin.toLowerCase() === ZERO || (await node.code(coin, at)) === '0x') throw new SetRefused('eth_getCode(coin)');
  const coinDecimals = Number(await node.view<number>(COIN_ABI, coin, 'decimals', [], at));
  // Every amount the tool shows, signs and sends is in units of 10^-6.
  if (coinDecimals !== 6) throw new SetRefused('coin.decimals');

  const core = contracts[0] as Address;
  if (!(await node.view<boolean>(CORE_ABI, core, 's_finalized', [], at))) throw new SetRefused('core.s_finalized');
  if (getAddress(await node.view<Address>(CORE_ABI, core, 'i_token', [], at)) !== coin) throw new SetRefused('core.i_token');
  const games = getAddress(await node.view<Address>(CORE_ABI, core, 'i_games', [], at));
  if (games.toLowerCase() === ZERO || (await node.code(games, at)) === '0x') throw new SetRefused('core.i_games');

  const listed = new Set(contracts);
  const modules = {} as Record<ModuleName, Address>;
  for (const name of MODULES) {
    const a = getAddress(await node.view<Address>(CORE_ABI, core, 'getModule', [MODULE_TYPES[name]], at));
    if (!listed.has(a) || a === core || Object.values(modules).includes(a)) throw new SetRefused(`core.getModule(${name})`);
    modules[name] = a;
  }
  const rest = contracts.filter((a) => a !== core && !Object.values(modules).includes(a));
  if (rest.length !== 1) throw new SetRefused('relay');
  const relay = rest[0] as Address;

  if (getAddress(await node.view<Address>(RELAY_ABI, relay, 'i_matching', [], at)) !== modules.matching) throw new SetRefused('relay.i_matching');
  const timelock = getAddress(await node.view<Address>(MATCHING_ABI, modules.matching, 'i_timelock', [], at));
  if (getAddress(await node.view<Address>(RELAY_ABI, relay, 'i_timelock', [], at)) !== timelock) throw new SetRefused('relay.i_timelock');
  const sender = getAddress(await node.view<Address>(RELAY_ABI, relay, 's_sender', [], at));

  return {
    status: entry.status === 0 ? 'building' : 'live',
    core,
    ...modules,
    relay,
    coin,
    coinDecimals,
    games,
    timelock,
    sender,
    deployBlock: entry.deployBlock,
    codeHashes: entry.codeHashes.map((h) => h.toLowerCase() as Hex),
    readAt: b,
  };
}

async function readOnce(node: Node): Promise<BettingSet | 'moved'> {
  const b = await node.block('latest');
  const set = await readSetAt(node, b);
  const again = await node.block(b.number);
  return again.hash === b.hash ? set : 'moved';
}

/** readSet: once, and once more if block B's hash changed while it was read. */
export async function readSet(node: Node): Promise<BettingSet> {
  for (let round = 0; round < 2; round++) {
    const read = await readOnce(node);
    if (read !== 'moved') return read;
  }
  throw new SetRefused('eth_getBlockByNumber(B).hash');
}
