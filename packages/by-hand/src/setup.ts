// `setup <label>`: the two set-up transactions of one account, the approval and the registration, each shown, signed
// after its own yes, checked in its signed bytes before the one send, and read back at a final block after it.

import { decodeFunctionData, encodeFunctionData, getAddress, type Address, type Hex } from 'viem';
import type { Block, Node } from './chain.js';
import type { Context, RunState } from './context.js';
import type { Unlocked } from './keystore.js';
import type { Args } from './main.js';
import { openSigning } from './main.js';
import { commas, pol, say, usdc } from './render.js';
import { COIN_ABI, MATCHING_ABI, type BettingSet } from './set.js';
import { atFinal, sendOne, signedMatches, type Call, type Fixed } from './send.js';
import * as W from './words.js';

type SetupArgs = Extract<Args, { command: 'setup' }>;

/** The approval's amount: 50,000 units, 0.05 USDC. It sets the allowance; it does not add to it. */
export const APPROVAL = 50_000n;

/** An account's balances, allowance and registration, read at one final block. */
export interface Standing {
  block: Block;
  pol: bigint;
  coin: bigint;
  allowance: bigint;
  registered: boolean;
}

/** The account's balances, allowance and registration, all at one final block, whose hash is read again after. */
export async function standing(node: Node, set: BettingSet, account: Address): Promise<Standing> {
  const { block, value } = await atFinal(node, async (at) => {
    const polBalance = await node.balance(account, at);
    const coin = await node.view<bigint>(COIN_ABI, set.coin, 'balanceOf', [account], at);
    const allowance = await node.view<bigint>(COIN_ABI, set.coin, 'allowance', [account, set.positions], at);
    const registered = await node.view<boolean>(MATCHING_ABI, set.matching, 'isCourier', [account, set.relay], at);
    return { pol: polBalance, coin, allowance, registered };
  });
  return { block, ...value };
}

/** One set-up transaction's fixed values, with its kind: what is shown, signed and then compared with the signed bytes. */
export interface Shown extends Fixed {
  kind: 'approval' | 'registration';
}

/** An approval to send: its amount in units, and the two lines its read-back at a final block prints. */
export interface Approval {
  amount: bigint;
  done(block: string): string;
  differs(block: string, allowance: string): string;
}

/** Set-up's approval: the constant, and its own two lines. */
const SETUP_APPROVAL: Approval = { amount: APPROVAL, done: W.S11Approval, differs: W.S18Approval };

/** The approval of `amount` units to the verified positions contract, on the verified coin: its destination and calldata. */
export function approvalData(set: BettingSet, amount: bigint): { to: Address; data: Hex } {
  return { to: set.coin, data: encodeFunctionData({ abi: COIN_ABI, functionName: 'approve', args: [set.positions, amount] }) };
}

/** Whether a calldata is the approval of `amount` units to the verified positions contract, decoded: its function and its arguments. */
export function isApproval(set: BettingSet, amount: bigint, data: Hex): boolean {
  const call = decodeFunctionData({ abi: COIN_ABI, data });
  return call.functionName === 'approve' && getAddress(call.args[0]) === set.positions && call.args[1] === amount;
}

/** The call's data, encoded from the verified set's addresses and the constant. */
export function callData(kind: 'approval' | 'registration', set: BettingSet): { to: Address; data: Hex } {
  if (kind === 'approval') return approvalData(set, APPROVAL);
  return { to: set.matching, data: encodeFunctionData({ abi: MATCHING_ABI, functionName: 'registerCourier', args: [set.relay] }) };
}

/** Whether a calldata is the set-up call of this kind, decoded: its function and its arguments. */
function isSetupCall(kind: 'approval' | 'registration', set: BettingSet, data: Hex): boolean {
  if (kind === 'approval') return isApproval(set, APPROVAL, data);
  const call = decodeFunctionData({ abi: MATCHING_ABI, data });
  return call.functionName === 'registerCourier' && getAddress(call.args[0]) === set.relay;
}

/** The set-up call of this kind, for the send path: the approval of `amount`, or the registration. */
function setupCall(kind: 'approval' | 'registration', set: BettingSet, amount: bigint): Call {
  if (kind === 'approval') return { ...approvalData(set, amount), isThisCall: (data) => isApproval(set, amount, data) };
  return { ...callData(kind, set), isThisCall: (data) => isSetupCall(kind, set, data) };
}

/**
 * The signed envelope against the values shown: type 2, chain 137, the recovered account, the destination, zero
 * value, the whole calldata with its function and arguments, the nonce, the gas and both fee fields. Local: no read.
 */
export async function signedIsShown(serialized: Hex, shown: Shown, set: BettingSet): Promise<boolean> {
  return signedMatches(serialized, shown, (data) => isSetupCall(shown.kind, set, data));
}

export async function setup(ctx: Context, run: RunState, args: SetupArgs): Promise<number> {
  const { node, set, key } = await openSigning(ctx, args.label, args.keystores, args.passwordFile);
  const stands = await standing(node, set, key.address);
  const at = commas(stands.block.number);

  say(ctx, '');
  say(ctx, W.S1(args.label, key.address));
  say(ctx, W.S2(at, pol(stands.pol), usdc(stands.coin), usdc(stands.allowance), stands.registered ? 'yes' : 'no'));

  say(ctx, '');
  say(ctx, W.S3Approval);
  if (stands.allowance === APPROVAL) say(ctx, W.S12Approval(at));
  else {
    say(ctx, W.S4(set.positions));
    say(ctx, W.S5);
    await sendSetup(ctx, run, node, set, key, args.label, 'approval');
  }

  say(ctx, '');
  say(ctx, W.S3Registration);
  if (stands.registered) say(ctx, W.S12Registration(at));
  else {
    say(ctx, W.S6(set.relay));
    say(ctx, W.S7);
    await sendSetup(ctx, run, node, set, key, args.label, 'registration');
  }

  say(ctx, W.S13(args.label));
  return 0;
}

/**
 * One set-up transaction through the send path, and its read-back: the allowance or the registration at the final
 * block. An approval is set-up's own unless one is given; `sender` names the command that sends it.
 */
export async function sendSetup(
  ctx: Context,
  run: RunState,
  node: Node,
  set: BettingSet,
  key: Unlocked,
  label: string,
  kind: 'approval' | 'registration',
  sender: W.Sender = 'setup',
  approval: Approval = SETUP_APPROVAL,
): Promise<void> {
  const amount = approval.amount;
  const effectAt = async (at: { hash: Hex }) => {
    const allowance = await node.view<bigint>(COIN_ABI, set.coin, 'allowance', [key.address, set.positions], at);
    const registered = await node.view<boolean>(MATCHING_ABI, set.matching, 'isCourier', [key.address, set.relay], at);
    return { allowance, registered };
  };
  await sendOne(ctx, run, node, key, label, sender, setupCall(kind, set, amount), effectAt, (final) => {
    const n = commas(final.block.number);
    if (kind === 'approval') {
      if (final.effect.allowance !== amount) {
        say(ctx, approval.differs(n, usdc(final.effect.allowance)));
        return 1;
      }
      say(ctx, approval.done(n));
      return 0;
    }
    if (!final.effect.registered) {
      say(ctx, W.S18Registration(n));
      return 1;
    }
    say(ctx, W.S11Registration(n));
    return 0;
  });
}
