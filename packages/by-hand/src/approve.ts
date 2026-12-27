import type { Context, RunState } from './context.js';
import type { Args } from './main.js';
import { openSigning } from './main.js';
import { commas, pol, say, usdc } from './render.js';
import { CHAIN_ID } from './set.js';
import { sendSetup, standing } from './setup.js';
import * as W from './words.js';

type ApproveArgs = Extract<Args, { command: 'approve' }>;

/**
 * `approve <label> <USDC>`: sets the account's allowance to the verified positions contract to the amount; it never
 * adds to it. An allowance that already equals the amount at a final block is left, and nothing is signed. Otherwise
 * set-up's approval, of this amount, through the send path, read back at a final block.
 */
export async function approve(ctx: Context, run: RunState, args: ApproveArgs): Promise<number> {
  const { node, set, key } = await openSigning(ctx, args.label, args.keystores, args.passwordFile);
  const stands = await standing(node, set, key.address);
  const at = commas(stands.block.number);
  const amount = usdc(args.amount);

  say(ctx, '');
  say(ctx, W.V1(args.label, key.address));
  say(ctx, W.C2(at, pol(stands.pol), usdc(stands.coin)));
  say(ctx, W.V1b(at, stands.block.hash));
  say(ctx, W.V2(String(CHAIN_ID), set.coin));
  say(ctx, W.V3(set.positions));
  say(ctx, W.V4(stands.registered ? 'yes' : 'no'));
  if (!stands.registered) say(ctx, W.V5);
  if (stands.allowance === args.amount) {
    say(ctx, W.V6(amount, at));
    return 0;
  }
  say(ctx, W.V7(usdc(stands.allowance), amount));
  if (args.amount === 0n) say(ctx, W.V9);
  else if (args.amount < stands.allowance) say(ctx, W.V8(usdc(stands.allowance), amount));
  say(ctx, W.V10(amount));
  say(ctx, W.V11);
  say(ctx, W.V11b);
  if (args.amount > stands.allowance) say(ctx, W.V12);

  await sendSetup(ctx, run, node, set, key, args.label, 'approval', 'approve', {
    amount: args.amount,
    done: (block) => W.V13(block, amount),
    differs: (block, allowance) => W.V14(block, allowance, amount),
  });
  return 0;
}
