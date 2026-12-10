import type { Hex } from 'viem';
import type { Node } from './chain.js';
import { Halt, type Context, type RunState } from './context.js';
import type { Unlocked } from './key.js';
import { promptYes } from './prompt.js';
import { commas, gwei, pol, say } from './render.js';
import { coversMost, prepare, sendOnce, signChecked, waitForFinal, type Call, type Final } from './transaction.js';
import * as W from './words.js';

export { atFinal, signedMatches, type Call, type Final, type Fixed } from './transaction.js';

/** What a command's read-back answers: 0 the effect expected, 1 another effect, 2 a value it cannot read. */
export type Reported = 0 | 1 | 2;

/**
 * One transaction: its fee and the most it can cost against the balance, its yes, its signature and check, the one
 * send, and its final outcome. `effectAt` reads the effect at the final block; `report` prints what that block shows
 * and answers whether it is the effect expected. The fee paid follows, and any answer but 0 ends the command with
 * that code. A refused transaction is S15, exit 1. `sender` names the command in the sentences that say what to do.
 */
export async function sendOne<T>(
  ctx: Context,
  run: RunState,
  node: Node,
  key: Unlocked,
  label: string,
  sender: W.Sender,
  call: Call,
  effectAt: (at: { hash: Hex }) => Promise<T>,
  report: (final: Final<T>) => Reported,
): Promise<void> {
  const { fixed, most } = await prepare(node, key.address, call, (balance, cost) => {
    if (!coversMost(balance, cost)) {
      say(ctx, W.S14(label, pol(balance), pol(cost)));
      throw new Halt(1);
    }
  });
  say(ctx, W.S8(gwei(fixed.maxFeePerGas), gwei(fixed.maxPriorityFeePerGas), commas(fixed.gas), pol(most)));
  if (!(await promptYes(ctx, ctx.stdout, W.S9))) {
    say(ctx, W.Q11);
    throw new Halt(1);
  }

  const signed = await signChecked(ctx, key, fixed, call);
  if (signed === null) {
    say(ctx, W.S19);
    throw new Halt(1);
  }
  const { hash } = signed;
  say(ctx, W.S10a(hash));

  run.sentTransaction = hash;
  if ((await sendOnce(ctx, node, signed)) !== 'sent') {
    say(ctx, W.S16(hash, sender));
    throw new Halt(2);
  }
  say(ctx, W.S10(hash));

  const final = await waitForFinal(ctx, node, hash, fixed, effectAt);
  run.sentTransaction = null;
  const fee = W.S20(pol(final.fee));
  if (final.receipt.status === 0) {
    say(ctx, W.S15(hash, commas(final.block.number), sender));
    say(ctx, fee);
    throw new Halt(1);
  }
  const code = report(final);
  say(ctx, fee);
  if (code !== 0) throw new Halt(code);
}
