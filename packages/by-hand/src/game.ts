// The game and the account: the K sentences. Every read is at one block, the latest after U4, and again at each
// replacement's prechecks. A missing game is the games set's own refusal, OspexGames__UnknownGame, never a failed
// request. Text from the chain is shown only after render.ts's check; a name that fails is never changed to pass.

import type { Address } from 'viem';
import { Unexpected, isRevert, revertIs, type At, type Block, type Node } from './chain.js';
import { Halt, type Context } from './context.js';
import { checkText, dayTime, say, usdc, type Protected } from './render.js';
import { COIN_ABI, GAMES_ABI, MATCHING_ABI, type BettingSet } from './set.js';
import { K1, K2, K3, K3b, K4, K5, K6, K7 } from './words.js';

export interface Game {
  id: bigint;
  league: string;
  home: string;
  away: string;
  start: bigint;
  closesAt: bigint;
}

export interface Prechecked {
  /** The block the reads were made at: its time is a quote's T. */
  block: Block;
  game: Game;
  version: bigint;
  floor: bigint;
}

/** Who asks: a quote, a bet, or a pick, which is a bet that `take` places before the game's written start only. */
export type Role = 'rest' | 'take' | 'pick';

/** The name a pick stops with once no later block can hold its bet before the game's written start. */
export const STARTED = 'STARTED';

/** Whether a game's written start leaves no block after this one a bet could fill in: the next block is a second later at the least. */
export const startedBy = (start: bigint, block: Block): boolean => start <= block.timestamp + 1n;

type Identity = readonly [string, string, string, bigint, readonly unknown[]];

/** The game's names, checked for the screen. */
export async function readIdentity(ctx: Context, node: Node, set: BettingSet, id: bigint, at: At, secrets: Protected) {
  const [league, home, away] = await node.view<Identity>(GAMES_ABI, set.games, 'getGameIdentity', [id], at);
  for (const text of [league, home, away]) {
    if (!checkText(ctx, text, secrets)) throw new Unexpected('getGameIdentity');
  }
  return { league: league.toUpperCase(), home, away };
}

/** The game's status number at `at`; null for a game the games set does not hold: its refusal UnknownGame, or status 0. */
export async function readGameStatus(node: Node, set: BettingSet, id: bigint, at: At): Promise<number | null> {
  const status = await node.call<number>(GAMES_ABI, set.games, 'getGameStatus', [id], at);
  if (isRevert(status)) {
    if (revertIs(status, GAMES_ABI, 'OspexGames__UnknownGame', [id])) return null;
    throw new Unexpected('getGameStatus');
  }
  const s = Number(status);
  return s === 0 ? null : s;
}

/** The start the chain has written for a game that has one. */
export async function readStart(node: Node, set: BettingSet, id: bigint, at: At): Promise<bigint> {
  return BigInt(await node.view<bigint>(GAMES_ABI, set.games, 'getGameStart', [id], at));
}

/**
 * The game's status: K1, K2 or K4 stop; 2 and 3 go on. A pick on a game that has started by this block stops as
 * started, whatever has become of the game since.
 */
async function readStatus(ctx: Context, node: Node, set: BettingSet, id: bigint, block: Block, role: Role): Promise<void> {
  const s = await readGameStatus(node, set, id, block.number);
  if (s === null) {
    say(ctx, K1(id.toString()));
    throw new Halt(1, 'UNKNOWN_GAME');
  }
  if (s === 1) {
    say(ctx, K2(id.toString()));
    throw new Halt(1, 'NO_WRITTEN_START');
  }
  if (role === 'pick' && startedBy(await readStart(node, set, id, block.number), block)) throw new Halt(1, STARTED);
  if (s === 4 || s === 5 || s === 6) {
    say(ctx, K4(id.toString()));
    throw new Halt(1, 'GAME_ENDED');
  }
  if (s !== 2 && s !== 3) throw new Unexpected('getGameStatus');
}

/** The game and account checks, for one market and line, all read at the latest block. */
export async function precheck(
  ctx: Context,
  node: Node,
  set: BettingSet,
  args: { id: bigint; scorer: Address; lineTicks: number; account: Address; label: string; stake: bigint; role: Role; secrets: Protected },
): Promise<Prechecked> {
  const block = await node.block('latest');
  const at = block.number;
  const id = args.id;
  await readStatus(ctx, node, set, id, block, args.role);
  const names = await readIdentity(ctx, node, set, id, at, args.secrets);
  const start = await readStart(node, set, id, at);
  const window = BigInt(await node.view<bigint>(GAMES_ABI, set.games, 'getGameWindow', [id], at));
  const closesAt = start + window;
  if (args.role === 'rest' && start <= block.timestamp + 1n) {
    say(ctx, K3(id.toString(), dayTime(ctx, start)));
    throw new Halt(1);
  }
  if (args.role === 'take' && closesAt <= block.timestamp + 1n) {
    say(ctx, K3b(id.toString(), dayTime(ctx, closesAt)));
    throw new Halt(1);
  }

  const version = BigInt(await node.view<bigint>(MATCHING_ABI, set.matching, 's_version', [args.account], at));
  const floor = BigInt(await node.view<bigint>(MATCHING_ABI, set.matching, 'getFloor', [args.account, id, args.scorer, args.lineTicks], at));
  if (!(await node.view<boolean>(MATCHING_ABI, set.matching, 'isCourier', [args.account, set.relay], at))) {
    say(ctx, K5(args.label));
    throw new Halt(1, 'NOT_REGISTERED', ['relay']);
  }
  const balance = await node.view<bigint>(COIN_ABI, set.coin, 'balanceOf', [args.account], at);
  const allowance = await node.view<bigint>(COIN_ABI, set.coin, 'allowance', [args.account, set.positions], at);
  if (balance < args.stake || allowance < args.stake) {
    say(ctx, K6(args.label, usdc(balance), usdc(allowance), usdc(args.stake)));
    throw new Halt(1, 'CANNOT_PAY', [...(balance < args.stake ? (['balance'] as const) : []), ...(allowance < args.stake ? (['allowance'] as const) : [])]);
  }
  if (args.role !== 'rest') {
    const cap = await node.view<bigint>(MATCHING_ABI, set.matching, 'TAKING_STAKE_CAP', [], at);
    const lifted = await node.view<boolean>(MATCHING_ABI, set.matching, 's_takingStakeCapLifted', [], at);
    if (args.stake > cap && !lifted) {
      say(ctx, K7(usdc(cap)));
      throw new Halt(1, 'ABOVE_CAP');
    }
  }
  return { block, game: { id, ...names, start, closesAt }, version, floor };
}
