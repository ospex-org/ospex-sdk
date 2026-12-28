import { getAddress, type Address } from 'viem';
import { NO_DEADLINE, Node } from './chain.js';
import { Halt, type Context } from './context.js';
import type { CourierSet } from './courier.js';
import { say } from './render.js';
import { CHAIN_ID, ENTRY, readSet, SIGNPOST, type BettingSet } from './set.js';
import * as W from './words.js';

/** A node at the address its setting gave, checked to be Polygon (G3 otherwise, exit 1). With `until`, every read of it ends by that time. */
export async function openPolygon(ctx: Context, nodeUrl: string, until = NO_DEADLINE): Promise<Node> {
  const node = new Node(ctx, nodeUrl, until);
  const chainId = await node.chainId();
  if (chainId !== BigInt(CHAIN_ID)) {
    say(ctx, W.G3(chainId.toString()));
    throw new Halt(1, 'WRONG_CHAIN');
  }
  return node;
}

/** The node of openPolygon, and the betting set read from it. */
export async function openChain(ctx: Context, nodeUrl: string, until = NO_DEADLINE): Promise<{ node: Node; set: BettingSet }> {
  const node = await openPolygon(ctx, nodeUrl, until);
  return { node, set: await readSet(node) };
}

/** The courier's set against the signpost's: the first difference is X2. */
export function compareSets(theirs: CourierSet, ours: BettingSet): { field: string; theirs: string; ours: string } | null {
  const plain: Array<[string, string, string]> = [
    ['chainId', BigInt(theirs.chainId).toString(), String(CHAIN_ID)],
    ['entryId', BigInt(theirs.entryId).toString(), ENTRY.toString()],
    ['coinDecimals', String(theirs.coinDecimals), String(ours.coinDecimals)],
  ];
  for (const [field, t, o] of plain) if (t !== o) return { field, theirs: t, ours: o };
  const addresses: Array<[string, string, Address]> = [
    ['signpost', theirs.signpost, SIGNPOST],
    ['core', theirs.core, ours.core],
    ['markets', theirs.markets, ours.markets],
    ['positions', theirs.positions, ours.positions],
    ['matching', theirs.matching, ours.matching],
    ['moneyline', theirs.moneyline, ours.moneyline],
    ['spread', theirs.spread, ours.spread],
    ['total', theirs.total, ours.total],
    ['relay', theirs.relay, ours.relay],
    ['coin', theirs.coin, ours.coin],
    ['games', theirs.games, ours.games],
    ['timelock', theirs.timelock, ours.timelock],
  ];
  for (const [field, t, o] of addresses) {
    if (getAddress(t) !== getAddress(o)) return { field, theirs: getAddress(t), ours: getAddress(o) };
  }
  return null;
}

/** Holds the courier's set to the signpost's: X2 at the first difference, G2 where there is none. */
export function sameSet(ctx: Context, theirs: CourierSet, ours: BettingSet): void {
  const difference = compareSets(theirs, ours);
  if (difference !== null) {
    say(ctx, W.X2(difference.field, difference.theirs, difference.ours));
    throw new Halt(1, 'SET_DIFFERS');
  }
  say(ctx, W.G2);
}
