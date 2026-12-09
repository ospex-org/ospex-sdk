import { decodeErrorResult, getAddress, type Abi, type Address, type Hex } from 'viem';
import { Unexpected, type Node, type Revert } from './chain.js';
import { Halt, type Context } from './context.js';
import { readGameStatus, readIdentity } from './game.js';
import { say, type Protected } from './render.js';
import { GAME_SCORES_ABI, MARKETS_ABI, type BettingSet } from './set.js';
import * as W from './words.js';

/** The games set's GameStatus, its names at their numbers. */
export const GAME_STATUS = ['None', 'Unverified', 'Verified', 'Disputed', 'Scored', 'Voided', 'Released'] as const;
/** The betting set's MarketStatus, its names at their numbers. */
export const MARKET_STATUS = ['Open', 'Closed'] as const;
/** The betting set's Outcome, its names at their numbers. */
export const OUTCOME = ['None', 'Away', 'Home', 'Over', 'Under', 'Push', 'Void'] as const;

/** GameStatus Scored: the one status a market is settled from by its score. */
export const SCORED = GAME_STATUS.indexOf('Scored');
/** MarketStatus Closed: settled, its outcome written. */
export const CLOSED = MARKET_STATUS.indexOf('Closed');

/** The betting set's Side for a moneyline: side A (0) is the home team, side B (1) the away team. */
export const SIDE = { home: 0, away: 1 } as const;

/** A moneyline market's line: the only one a moneyline takes, and the one `bet` bets on. */
const MONEYLINE_LINE = 0;

/** A number read from an enum: its name and number for the screen, or null outside the enum. */
export function named(names: readonly string[], value: number): string | null {
  const name = Number.isInteger(value) && value >= 0 ? names[value] : undefined;
  return name === undefined ? null : `${name} (${value})`;
}

/** An enum value as printed, or M5 and exit 2 for a value outside the enum. */
export function nameOrStop(ctx: Context, names: readonly string[], value: number, what: Parameters<typeof W.M5>[0]): string {
  const name = named(names, value);
  if (name === null) {
    say(ctx, W.M5(what, String(value)));
    throw new Halt(2);
  }
  return name;
}

/** A contract's refusal, by the name of its error in `abi`, or UNREAD_REFUSAL. */
export function refusalName(revert: Revert, abi: Abi): string {
  try {
    return decodeErrorResult({ abi, data: revert.data }).errorName;
  } catch {
    return W.UNREAD_REFUSAL;
  }
}

/** A market as the markets contract stores it, with its two enums as their numbers. */
export interface Market {
  id: bigint;
  status: number;
  outcome: number;
}

/** The game's status, names and score, as the screen shows them. */
export interface GameRead {
  status: number;
  league: string;
  home: string;
  away: string;
  /** Home first, away second; null unless the game is scored. */
  scores: readonly [number, number] | null;
}

/** The game's moneyline market, read at `at`: the market `bet` bets on, or null while no fill has drawn it. */
export async function readMarket(node: Node, set: BettingSet, game: bigint, at: { hash: Hex }): Promise<Market | null> {
  const id = BigInt(await node.view<bigint>(MARKETS_ABI, set.markets, 'getMarketId', [game, set.moneyline, MONEYLINE_LINE], at));
  if (id === 0n) return null;
  const m = await node.view<{ gameId: bigint; scorer: Address; lineTicks: number; status: number; outcome: number }>(MARKETS_ABI, set.markets, 'getMarket', [id], at);
  if (m.gameId !== game || getAddress(m.scorer) !== set.moneyline || m.lineTicks !== MONEYLINE_LINE) throw new Unexpected('getMarket');
  return { id, status: Number(m.status), outcome: Number(m.outcome) };
}

/** The game's status, names and score at `at`; null for a game the games set does not hold, as readGameStatus reads it. */
export async function readGame(ctx: Context, node: Node, set: BettingSet, game: bigint, at: { hash: Hex }, secrets: Protected): Promise<GameRead | null> {
  const s = await readGameStatus(node, set, game, at);
  if (s === null) return null;
  const names = await readIdentity(ctx, node, set, game, at, secrets);
  const scores = s === SCORED ? await node.view<readonly [number, number]>(GAME_SCORES_ABI, set.games, 'getGameScores', [game], at) : null;
  return { status: s, ...names, scores: scores === null ? null : [Number(scores[0]), Number(scores[1])] };
}

/** The game, its score or the status that has none, and the market's line: the lines both commands show. */
export function showGame(ctx: Context, game: bigint, read: GameRead, gameStatus: string, market: Market, marketStatus: string, outcome: string): void {
  say(ctx, W.Q2(game.toString(), read.league, read.away, read.home));
  if (read.scores === null) say(ctx, W.M3(gameStatus));
  else say(ctx, W.M2(read.home, String(read.scores[0]), read.away, String(read.scores[1])));
  say(ctx, W.M4(market.id.toString(), marketStatus, outcome));
}
