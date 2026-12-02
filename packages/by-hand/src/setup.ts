// `setup <label>`: the two set-up transactions of one account, the approval and the registration, each shown, signed
// after its own yes, checked in its signed bytes before the one send, and read back at a final block after it.

import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  type Address,
  type Hex,
} from 'viem';
import { NodeSilent, pause, Unexpected, type Block, type ChainTransaction, type Node } from './chain.js';
import { Halt, type Context, type RunState } from './context.js';
import type { Unlocked } from './keystore.js';
import type { Args } from './main.js';
import { openSigning } from './main.js';
import { promptYes } from './prompt.js';
import { commas, gwei, pol, say, usdc } from './render.js';
import { CHAIN_ID, COIN_ABI, MATCHING_ABI, type BettingSet } from './set.js';
import * as W from './words.js';

type SetupArgs = Extract<Args, { command: 'setup' }>;

/** The approval's amount: 50,000 units, 0.05 USDC. It sets the allowance; it does not add to it. */
export const APPROVAL = 50_000n;

interface Standing {
  block: Block;
  pol: bigint;
  coin: bigint;
  allowance: bigint;
  registered: boolean;
}

/** The account's balances, allowance and registration, all at one final block, whose hash is read again after. */
async function standing(node: Node, set: BettingSet, account: Address): Promise<Standing> {
  for (;;) {
    const f = await node.block('finalized');
    const at = { hash: f.hash };
    const polBalance = await node.balance(account, at);
    const coin = await node.view<bigint>(COIN_ABI, set.coin, 'balanceOf', [account], at);
    const allowance = await node.view<bigint>(COIN_ABI, set.coin, 'allowance', [account, set.positions], at);
    const registered = await node.view<boolean>(MATCHING_ABI, set.matching, 'isCourier', [account, set.relay], at);
    const again = await node.block(f.number);
    if (again.hash === f.hash) return { block: f, pol: polBalance, coin, allowance, registered };
  }
}

/** One transaction's fixed values: what is shown, signed and then compared with the signed bytes. */
export interface Shown {
  kind: 'approval' | 'registration';
  from: Address;
  to: Address;
  data: Hex;
  nonce: number;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

/** The call's data, encoded from the verified set's addresses and the constant. */
export function callData(kind: 'approval' | 'registration', set: BettingSet): { to: Address; data: Hex } {
  if (kind === 'approval') return { to: set.coin, data: encodeFunctionData({ abi: COIN_ABI, functionName: 'approve', args: [set.positions, APPROVAL] }) };
  return { to: set.matching, data: encodeFunctionData({ abi: MATCHING_ABI, functionName: 'registerCourier', args: [set.relay] }) };
}

/**
 * The signed envelope against the values shown: type 2, chain 137, the recovered account, the destination, zero
 * value, the whole calldata with its function and arguments, the nonce, the gas and both fee fields. Local: no read.
 */
export async function signedIsShown(serialized: Hex, shown: Shown, set: BettingSet): Promise<boolean> {
  try {
    const tx = parseTransaction(serialized);
    if (tx.type !== 'eip1559' || tx.chainId !== CHAIN_ID) return false;
    if (tx.to === undefined || tx.to === null || getAddress(tx.to) !== getAddress(shown.to)) return false;
    if ((tx.value ?? 0n) !== 0n || tx.data === undefined || tx.data.toLowerCase() !== shown.data.toLowerCase()) return false;
    if (tx.nonce !== shown.nonce || tx.gas !== shown.gas || tx.maxFeePerGas !== shown.maxFeePerGas || tx.maxPriorityFeePerGas !== shown.maxPriorityFeePerGas) return false;
    if (tx.accessList !== undefined && tx.accessList.length !== 0) return false;
    if (shown.kind === 'approval') {
      const call = decodeFunctionData({ abi: COIN_ABI, data: tx.data });
      if (call.functionName !== 'approve' || getAddress(call.args[0]) !== set.positions || call.args[1] !== APPROVAL) return false;
    } else {
      const call = decodeFunctionData({ abi: MATCHING_ABI, data: tx.data });
      if (call.functionName !== 'registerCourier' || getAddress(call.args[0]) !== set.relay) return false;
    }
    const from = getAddress(await recoverTransactionAddress({ serializedTransaction: serialized as Parameters<typeof recoverTransactionAddress>[0]['serializedTransaction'] }));
    return from === shown.from;
  } catch {
    return false;
  }
}

/** Whether the chain's transaction is the one sent: its hash, sender, nonce, chain, recipient, value and calldata. */
function isOurs(t: ChainTransaction, hash: Hex, shown: Shown): boolean {
  return (
    t.hash === hash &&
    t.from === shown.from &&
    t.nonce === BigInt(shown.nonce) &&
    t.chainId === BigInt(CHAIN_ID) &&
    t.to !== null &&
    t.to === getAddress(shown.to) &&
    t.value === 0n &&
    t.input === shown.data.toLowerCase()
  );
}

/** Rounds a quotient up. */
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

export async function setup(ctx: Context, run: RunState, args: SetupArgs): Promise<number> {
  const { node, set, key } = await openSigning(ctx, args.label, args.keystores);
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
    await sendOne(ctx, run, node, set, key, args.label, 'approval');
  }

  say(ctx, '');
  say(ctx, W.S3Registration);
  if (stands.registered) say(ctx, W.S12Registration(at));
  else {
    say(ctx, W.S6(set.relay));
    say(ctx, W.S7);
    await sendOne(ctx, run, node, set, key, args.label, 'registration');
  }

  say(ctx, W.S13(args.label));
  return 0;
}

/** One transaction: its fee, its yes, its signature and check, the one send, and its final outcome. */
async function sendOne(ctx: Context, run: RunState, node: Node, set: BettingSet, key: Unlocked, label: string, kind: 'approval' | 'registration'): Promise<void> {
  const { to, data } = callData(kind, set);
  const latest = await node.block('latest');
  if (latest.baseFeePerGas === null) throw new Unexpected('baseFeePerGas');
  const tip = await node.maxPriorityFee();
  const maxFeePerGas = 2n * latest.baseFeePerGas + tip;
  const gas = ceilDiv((await node.estimateGas(key.address, to, data)) * 125n, 100n);
  const most = gas * maxFeePerGas;
  const balance = await node.balance(key.address, 'latest');
  if (balance < most) {
    say(ctx, W.S14(label, pol(balance), pol(most)));
    throw new Halt(1);
  }
  const nonce = Number(await node.pendingNonce(key.address));
  const shown: Shown = { kind, from: key.address, to, data, nonce, gas, maxFeePerGas, maxPriorityFeePerGas: tip };
  say(ctx, W.S8(gwei(maxFeePerGas), gwei(tip), commas(gas), pol(most)));
  if (!(await promptYes(ctx, ctx.stdout, W.S9))) {
    say(ctx, W.Q11);
    throw new Halt(1);
  }

  ctx.trace?.('sign');
  let serialized = await key.signTransaction({ chainId: CHAIN_ID, to, data, value: 0n, gas, nonce, maxFeePerGas, maxPriorityFeePerGas: tip });
  if (ctx.seams?.afterTransactionSignature !== undefined) serialized = ctx.seams.afterTransactionSignature(serialized);
  if (!(await signedIsShown(serialized, shown, set))) {
    say(ctx, W.S19);
    throw new Halt(1);
  }
  const hash = keccak256(serialized);
  say(ctx, W.S10a(hash));

  ctx.trace?.('send');
  run.sentTransaction = hash;
  const returned = await node.sendRaw(serialized);
  if (returned === null || returned !== hash) {
    say(ctx, W.S16(hash));
    throw new Halt(2);
  }
  say(ctx, W.S10(hash));

  const final = await waitForFinal(ctx, node, set, hash, shown);
  run.sentTransaction = null;
  const n = commas(final.block.number);
  // Each final-block outcome is followed by the fee its receipt shows was paid.
  const fee = W.S20(pol(final.fee));
  if (final.status === 0) {
    say(ctx, W.S15(hash, n));
    say(ctx, fee);
    throw new Halt(1);
  }
  if (kind === 'approval') {
    if (final.allowance !== APPROVAL) {
      say(ctx, W.S18Approval(n, usdc(final.allowance)));
      say(ctx, fee);
      throw new Halt(1);
    }
    say(ctx, W.S11Approval(n));
  } else {
    if (!final.registered) {
      say(ctx, W.S18Registration(n));
      say(ctx, fee);
      throw new Halt(1);
    }
    say(ctx, W.S11Registration(n));
  }
  say(ctx, fee);
}

interface Final {
  block: Block;
  status: 0 | 1;
  allowance: bigint;
  registered: boolean;
  /** What the sender paid, from the final receipt: gas used times the effective gas price, in wei. */
  fee: bigint;
}

/**
 * Waits, without a timer, for the transaction in a final block: the transaction bound to the one sent, its receipt
 * bound to its hash, the inclusion block's hash matching at a height no later than the final header F, the effect
 * read at F, and F's hash read again. A missing receipt, a disagreement or a failed read is read again: it is never
 * a reason to send again. The receipt is read every 2 seconds and the final header every 4.
 */
async function waitForFinal(ctx: Context, node: Node, set: BettingSet, hash: Hex, shown: Shown): Promise<Final> {
  let final: Block | null = null;
  let tick = 0;
  for (;; tick++) {
    if (tick > 0) await pause(ctx, 2000);
    try {
      const receipt = await node.receipt(hash);
      if (receipt === null || receipt.transactionHash !== hash) continue;
      const tx = await node.transaction(hash);
      if (tx === null || !isOurs(tx, hash, shown)) continue;
      if (final === null || tick % 2 === 0) final = await node.block('finalized');
      if (receipt.blockNumber > final.number) continue;
      const inclusion = await node.block(receipt.blockNumber);
      if (inclusion.hash !== receipt.blockHash) continue;
      const at = { hash: final.hash };
      const allowance = await node.view<bigint>(COIN_ABI, set.coin, 'allowance', [shown.from, set.positions], at);
      const registered = await node.view<boolean>(MATCHING_ABI, set.matching, 'isCourier', [shown.from, set.relay], at);
      const again = await node.block(final.number);
      if (again.hash !== final.hash) {
        final = null;
        continue;
      }
      return { block: final, status: receipt.status, allowance, registered, fee: receipt.gasUsed * receipt.effectiveGasPrice };
    } catch (err) {
      if (err instanceof NodeSilent) continue;
      throw err;
    }
  }
}
