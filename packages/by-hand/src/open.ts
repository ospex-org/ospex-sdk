import { Node } from './chain.js';
import { Halt, type Context } from './context.js';
import { say } from './render.js';
import { CHAIN_ID, readSet, type BettingSet } from './set.js';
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
