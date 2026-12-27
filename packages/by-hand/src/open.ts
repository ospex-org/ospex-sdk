import { getAddress, type Address } from 'viem';
import { Node } from './chain.js';
import { Halt, type Context } from './context.js';
import type { CourierSet } from './courier.js';
import { say } from './render.js';
import { CHAIN_ID, ENTRY, readSet, SIGNPOST, type BettingSet } from './set.js';
import * as W from './words.js';

/** A node at the address its setting gave, checked to be Polygon (G3 otherwise, exit 1), and the betting set read from it. */
export async function openChain(ctx: Context, nodeUrl: string): Promise<{ node: Node; set: BettingSet }> {
  const node = new Node(ctx, nodeUrl);
  const chainId = await node.chainId();
  if (chainId !== BigInt(CHAIN_ID)) {
    say(ctx, W.G3(chainId.toString()));
    throw new Halt(1);
  }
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
