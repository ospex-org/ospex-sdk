import { decodeAbiParameters, decodeEventLog, decodeFunctionResult, encodeAbiParameters, getAddress, toEventSelector, type Abi, type Address, type Hex } from 'viem';
import { isRevert, Unexpected, type At, type Block, type HistoricalLog, type Node } from './chain.js';
import { claimForCall, settleCall } from './calls.js';
import { readGameStatus } from './game.js';
import { CLOSED, refusalName, SCORED } from './market.js';
import type { Cache } from './payout-state.js';
import { CHAIN_ID, COIN_ABI, GAMES_ABI, MARKETS_ABI, MATCHING_ABI, POSITIONS_ABI, readSetAt, TIMELOCK_ABI, type BettingSet } from './set.js';
import type { Call } from './transaction.js';

/** A side as the positions contract numbers it, and as a debt's id names it. */
export const SIDE_NAMES = ['A', 'B'] as const;

/** One debt the chain shows: a settle of an open market whose game is scored, or a claim whose call pays. */
export type Debt =
  | { kind: 'settle'; id: string; market: bigint; game: bigint; call: Call }
  | { kind: 'claim'; id: string; market: bigint; game: bigint; owner: Address; side: number; payout: bigint; call: Call };

/** The refusals of a claim that mean nothing is owed on that record. */
export const NOT_OWED: readonly string[] = ['OspexPositions__NoPayout', 'OspexPositions__AlreadyClaimed'];

/** A record of a closed market whose claim is refused by anything but NoPayout or AlreadyClaimed. */
export interface Unresolved {
  id: string;
  market: bigint;
  game: bigint;
  owner: Address;
  side: number;
  refusal: string;
}

/** A closed market whose unpaid total the records read do not account for. */
export interface Incomplete {
  market: bigint;
  game: bigint;
  total: bigint;
  records: string[];
}

/** A log naming the key, from the scan: what kind, who did it, and its identity. */
export interface KeyLog {
  key: string;
  kind: 'approval' | 'courier' | 'agent' | 'reporter';
  account: Address;
}

/** The census at one final block: the debts, what is unresolved, the logs naming the key, and the next cache. */
export interface Owed {
  debts: Debt[];
  unresolved: Unresolved[];
  incomplete: Incomplete[];
  keyLogs: KeyLog[];
  /** Whether every log range up to the final block was read, so the list is complete there. */
  scanned: boolean;
  cache: Cache;
}

/** The key's own reads at one final block. */
export interface KeyReads {
  pol: bigint;
  usdc: bigint;
  credit: bigint;
  permits: bigint;
  code: boolean;
  nonce: bigint;
  sender: boolean;
  roles: string[];
  set: BettingSet;
}

/** The timelock's four roles, by the names the payout sentences give them and the functions that answer their ids. */
export const ROLES = [
  { name: 'proposer', fn: 'PROPOSER_ROLE' },
  { name: 'canceller', fn: 'CANCELLER_ROLE' },
  { name: 'executor', fn: 'EXECUTOR_ROLE' },
  { name: 'admin', fn: 'DEFAULT_ADMIN_ROLE' },
] as const;

/** A debt's id: settle-<market>, or claim-<market>-<owner>-<A|B> with the owner checksummed. */
export function debtId(market: bigint, owner?: Address, side?: number): string {
  if (owner === undefined || side === undefined) return `settle-${market}`;
  return `claim-${market}-${getAddress(owner)}-${SIDE_NAMES[side]}`;
}

/** The cache's identity: the chain, the set's addresses and code hashes, and its deploy block. */
export function cacheIdentity(set: BettingSet): string {
  const { core, markets, positions, matching, moneyline, spread, total, relay, coin, games, timelock, codeHashes, deployBlock } = set;
  return JSON.stringify([CHAIN_ID, core, markets, positions, matching, moneyline, spread, total, relay, coin, games, timelock, codeHashes, deployBlock.toString()]);
}

/** The logs that a scan asks for: one emitter, and topics by position, null for any. */
export interface LogKind {
  address: Address;
  topics: (Hex | null)[];
}

interface Kind extends LogKind {
  name: 'filled' | KeyLog['kind'];
  abi: Abi;
}

const keyTopic = (key: Address): Hex => encodeAbiParameters([{ type: 'address' }], [key]);

function kinds(set: BettingSet, key: Address): Kind[] {
  const k = keyTopic(key);
  return [
    { name: 'filled', abi: POSITIONS_ABI, address: set.positions, topics: [toEventSelector(POSITIONS_ABI.find((x) => x.type === 'event' && x.name === 'PositionFilled')!)] },
    { name: 'approval', abi: COIN_ABI, address: set.coin, topics: [toEventSelector(COIN_ABI.find((x) => x.type === 'event' && x.name === 'Approval')!), null, k] },
    { name: 'courier', abi: MATCHING_ABI, address: set.matching, topics: [toEventSelector(MATCHING_ABI.find((x) => x.type === 'event' && x.name === 'CourierRegistered')!), null, k] },
    { name: 'agent', abi: MATCHING_ABI, address: set.matching, topics: [toEventSelector(MATCHING_ABI.find((x) => x.type === 'event' && x.name === 'AgentGranted')!), null, k] },
    { name: 'reporter', abi: GAMES_ABI, address: set.games, topics: [toEventSelector(GAMES_ABI.find((x) => x.type === 'event' && x.name === 'ReporterApproved')!), k] },
  ];
}

/** Whether a log is one the filter asked for, from its range, not removed, and of its exact emitter and topics. */
function fits(log: HistoricalLog, kind: LogKind, from: bigint, to: bigint): boolean {
  if (log.removed || log.blockNumber < from || log.blockNumber > to || log.address !== kind.address) return false;
  return kind.topics.every((t, i) => t === null || log.topics[i]?.toLowerCase() === t.toLowerCase());
}

/**
 * One range of one kind, all of it or nothing: a refused range is split in two and each half read, down to one
 * block; a one-block refusal, or any log that does not fit, leaves the range unread (null).
 */
async function readRange(node: Node, kind: LogKind, from: bigint, to: bigint): Promise<HistoricalLog[] | null> {
  const logs = await node.logs({ address: kind.address, topics: kind.topics, fromBlock: from, toBlock: to });
  if (logs === 'refused') {
    if (from === to) return null;
    const middle = from + (to - from) / 2n;
    const low = await readRange(node, kind, from, middle);
    if (low === null) return null;
    const high = await readRange(node, kind, middle + 1n, to);
    return high === null ? null : [...low, ...high];
  }
  return logs.every((l) => fits(l, kind, from, to)) ? [...logs] : null;
}

/**
 * Every log of the kinds from `from` to `to`, in adjacent ranges of at most `span` blocks, deduplicated by block hash
 * and log index; and the last block up to which every kind was read whole. A range left unread stops the scan there.
 */
export async function scan<K extends LogKind>(node: Node, all: readonly K[], from: bigint, to: bigint, span: bigint): Promise<{ logs: Array<{ kind: K; log: HistoricalLog }>; through: bigint }> {
  const seen = new Set<string>();
  const logs: Array<{ kind: K; log: HistoricalLog }> = [];
  let through = from - 1n;
  for (let start = from; start <= to; start += span) {
    const end = start + span - 1n < to ? start + span - 1n : to;
    const window: Array<{ kind: K; log: HistoricalLog }> = [];
    for (const kind of all) {
      const read = await readRange(node, kind, start, end);
      if (read === null) return { logs, through };
      for (const log of read) window.push({ kind, log });
    }
    for (const item of window) {
      const id = `${item.log.blockHash}:${item.log.logIndex}`;
      if (seen.has(id)) continue;
      seen.add(id);
      logs.push(item);
    }
    through = end;
  }
  return { logs, through };
}

/** The account-side records a fill makes: the maker on its side and the taker on its side, as owner:A|B. */
function fillRecords(log: HistoricalLog): { market: bigint; records: string[] } | null {
  try {
    const e = decodeEventLog({ abi: POSITIONS_ABI, eventName: 'PositionFilled', data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    const maker = `${getAddress(e.args.maker)}:${SIDE_NAMES[e.args.makerSide] ?? ''}`;
    const taker = `${getAddress(e.args.taker)}:${SIDE_NAMES[e.args.takerSide] ?? ''}`;
    if (maker.endsWith(':') || taker.endsWith(':')) return null;
    return { market: e.args.marketId, records: [maker, taker] };
  } catch {
    return null;
  }
}

/** Who did what a key log records: the coin's owner, the account that registered or granted; the reporter's own address. */
function keyLog(kind: Kind, log: HistoricalLog): KeyLog | null {
  const key = `${kind.name}:${log.blockHash}:${log.logIndex}`;
  const topic = log.topics[1];
  if (kind.name === 'filled' || topic === undefined) return null;
  const [account] = decodeAbiParameters([{ type: 'address' }], topic);
  return { key, kind: kind.name, account };
}

/** The key's reads at one final block: POL, USDC, games credit, permit count, code, nonce, the relay's sender and the timelock's roles. */
export async function readKey(node: Node, set: BettingSet, f: Block, key: Address): Promise<KeyReads> {
  const at: At = { hash: f.hash };
  const pinned = await readSetAt(node, f, at);
  const pol = await node.balance(key, at);
  const usdc = await node.view<bigint>(COIN_ABI, set.coin, 'balanceOf', [key], at);
  const credit = await node.view<bigint>(GAMES_ABI, set.games, 'getCredit', [key], at);
  const permits = await node.view<bigint>(COIN_ABI, set.coin, 'nonces', [key], at);
  const code = (await node.code(key, at)) !== '0x';
  const nonce = await node.nonce(key, at);
  const roles: string[] = [];
  for (const role of ROLES) {
    const id = await node.view<Hex>(TIMELOCK_ABI, pinned.timelock, role.fn, [], at);
    if (await node.view<boolean>(TIMELOCK_ABI, pinned.timelock, 'hasRole', [id, key], at)) roles.push(role.name);
  }
  return { pol, usdc, credit, permits, code, nonce, sender: pinned.sender === key, roles, set: pinned };
}

interface MarketRead {
  gameId: bigint;
  status: number;
}

/** A claim's call made at F as the key: its payout, or the name of its refusal. */
async function simulate(node: Node, at: At, key: Address, call: Call): Promise<{ payout: bigint } | { refusal: string }> {
  const out = await node.callRaw(call.to, call.data, at, key);
  if (isRevert(out)) return { refusal: refusalName(out, POSITIONS_ABI) };
  try {
    return { payout: decodeFunctionResult({ abi: POSITIONS_ABI, functionName: 'claimPositionFor', data: out }) };
  } catch {
    throw new Unexpected('claimPositionFor');
  }
}

const fromRecord = (r: string): { owner: Address; side: number } => {
  const [owner, side] = r.split(':') as [string, string];
  return { owner: getAddress(owner), side: SIDE_NAMES.indexOf(side as 'A' | 'B') };
};

/**
 * What is owed at the final block F, from reads alone: the scan from the cache's last block, the
 * markets 1 to marketCount, each open market's game and each closed market's records simulated as the key, and the
 * census check with its market-filtered rescan. The cache comes back with the blocks actually scanned.
 */
export async function listOwed(node: Node, set: BettingSet, f: Block, cache: Cache, key: Address, span: bigint): Promise<Owed> {
  const at: At = { hash: f.hash };
  const identity = cacheIdentity(set);
  let base: Cache = cache.identity === identity ? cache : { identity, scanned: null, finished: {}, records: {} };
  if (base.scanned !== null) {
    const replaced = BigInt(base.scanned.number) > f.number || (await node.block(BigInt(base.scanned.number))).hash !== base.scanned.hash;
    if (replaced) base = { identity, scanned: null, finished: {}, records: {} };
  }
  const all = kinds(set, key);
  const from = base.scanned === null ? set.deployBlock : BigInt(base.scanned.number) + 1n;
  const { logs, through } = await scan(node, all, from, f.number, span);
  const scanned = through === f.number;
  const records: Record<string, string[]> = {};
  for (const [m, list] of Object.entries(base.records)) records[m] = [...list];
  const keyLogs: KeyLog[] = [];
  for (const { kind, log } of logs) {
    if (kind.name !== 'filled') {
      const found = keyLog(kind, log);
      if (found !== null) keyLogs.push(found);
      continue;
    }
    const fill = fillRecords(log);
    if (fill === null) continue;
    const list = records[fill.market.toString()] ?? [];
    for (const r of fill.records) if (!list.includes(r)) list.push(r);
    records[fill.market.toString()] = list;
  }

  const finished: Cache['finished'] = {};
  const debts: Debt[] = [];
  const unresolved: Unresolved[] = [];
  const incomplete: Incomplete[] = [];
  const count = await node.view<bigint>(MARKETS_ABI, set.markets, 'marketCount', [], at);
  for (let id = 1n; id <= count; id++) {
    const proof = base.finished[id.toString()];
    if (proof !== undefined && base.scanned !== null && BigInt(proof.number) <= BigInt(base.scanned.number)) {
      finished[id.toString()] = proof;
      delete records[id.toString()];
      continue;
    }
    const market = await node.view<MarketRead>(MARKETS_ABI, set.markets, 'getMarket', [id], at);
    const game = market.gameId;
    if (market.status !== CLOSED) {
      if ((await readGameStatus(node, set, game, at)) === SCORED) debts.push({ kind: 'settle', id: debtId(id), market: id, game, call: settleCall(set, id) });
      continue;
    }
    const total = await node.view<bigint>(POSITIONS_ABI, set.positions, 's_heldTotal', [id], at);
    if (total === 0n) {
      if (scanned) finished[id.toString()] = { number: f.number.toString(), hash: f.hash };
      delete records[id.toString()];
      continue;
    }
    let census = await countMarket(node, set, at, key, id, game, records[id.toString()] ?? []);
    if (census.sum !== total || census.unresolved.length > 0) {
      const again = await scan(node, [{ ...all[0]!, topics: [all[0]!.topics[0]!, encodeAbiParameters([{ type: 'uint256' }], [id])] }], set.deployBlock, through, span);
      const list = records[id.toString()] ?? [];
      for (const { log } of again.logs) for (const r of fillRecords(log)?.records ?? []) if (!list.includes(r)) list.push(r);
      records[id.toString()] = list;
      census = await countMarket(node, set, at, key, id, game, list);
    }
    debts.push(...census.debts);
    unresolved.push(...census.unresolved);
    if (census.sum !== total || census.unresolved.length > 0) incomplete.push({ market: id, game, total, records: census.unresolved.map((u) => u.id) });
  }
  const scannedBlock = through >= from ? { number: through.toString(), hash: through === f.number ? f.hash : (await node.block(through)).hash } : base.scanned;
  return { debts, unresolved, incomplete, keyLogs, scanned, cache: { identity, scanned: scannedBlock, finished, records } };
}

/** One closed market's records simulated: the claims that pay, the unresolved refusals, and the sum of the payouts. */
async function countMarket(node: Node, set: BettingSet, at: At, key: Address, market: bigint, game: bigint, list: readonly string[]) {
  const debts: Debt[] = [];
  const unresolved: Unresolved[] = [];
  let sum = 0n;
  for (const r of [...list].sort()) {
    const { owner, side } = fromRecord(r);
    const call = claimForCall(set, market, owner, side);
    const answer = await simulate(node, at, key, call);
    const id = debtId(market, owner, side);
    if ('payout' in answer) {
      if (answer.payout === 0n) continue;
      debts.push({ kind: 'claim', id, market, game, owner, side, payout: answer.payout, call });
      sum += answer.payout;
    } else if (!NOT_OWED.includes(answer.refusal)) unresolved.push({ id, market, game, owner, side, refusal: answer.refusal });
  }
  return { debts, unresolved, sum };
}
