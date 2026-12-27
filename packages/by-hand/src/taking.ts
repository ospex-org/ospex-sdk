import type { Address, Hex } from 'viem';
import type { Block, Node } from './chain.js';
import type { BookQuote } from './courier.js';
import { MATCHING_ABI } from './set.js';

/** One lot: the units of a maker's stake that every fill is whole numbers of, and the least either stake can be. */
export const LOT = 100n;

/** The door's transient refusals, by status: the one identical repeat after two seconds is allowed for these only. */
const TRANSIENT: ReadonlyMap<number, ReadonlySet<string>> = new Map([
  [429, new Set(['RATE_LIMIT_EXCEEDED'])],
  [503, new Set(['QUEUE_FULL', 'NOT_TAKING_BETS', 'NODE_UNUSABLE', 'CHAIN_UNREACHABLE'])],
]);
export const isTransient = (status: number, code: string): boolean => TRANSIENT.get(status)?.has(code) === true;

export interface Estimate {
  /** The taker's stake the arithmetic fills, in units. */
  filled: bigint;
  /** What that fill wins, in units. */
  win: bigint;
  /** The highest tick filled against, or null when nothing fills. */
  worstTick: number | null;
}

/**
 * The book arithmetic, in the listed order: at each meeting quote, whole lots of (tick − 100) taker units against 100
 * maker units, bounded by the quote's payable and the stake left. A quote whose fill would be under 100 units is
 * skipped; the walk ends when less than 100 units are left or the quotes end. A provisional estimate, not the
 * courier's own walk: its other checks can reduce the fill.
 */
export function estimate(quotes: readonly Pick<BookQuote, 'oddsTick' | 'payable'>[], stake: bigint): Estimate {
  let left = stake;
  let filled = 0n;
  let win = 0n;
  let worstTick: number | null = null;
  for (const q of quotes) {
    if (left < 100n) break;
    const per = BigInt(q.oddsTick - 100);
    const byPayable = q.payable / 100n;
    const byStake = left / per;
    const lots = byPayable < byStake ? byPayable : byStake;
    const risk = lots * per;
    if (risk < 100n) continue;
    filled += risk;
    win += lots * 100n;
    left -= risk;
    worstTick = worstTick === null || q.oddsTick > worstTick ? q.oddsTick : worstTick;
  }
  return { filled, win, worstTick };
}

/** What an order has filled at a final block, read at that block's own hash, which is read again after it: null when it changed. */
export async function filledAt(node: Node, matching: Address, hash: Hex, final: Block): Promise<bigint | null> {
  const filled = BigInt(await node.view<bigint>(MATCHING_ABI, matching, 's_filledRisk', [hash], { hash: final.hash }));
  const again = await node.block(final.number);
  return again.hash === final.hash ? filled : null;
}
