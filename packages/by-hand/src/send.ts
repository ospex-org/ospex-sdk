import { getAddress, keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex } from 'viem';
import { NodeSilent, pause, Unexpected, type Block, type ChainTransaction, type Node, type Receipt } from './chain.js';
import { Halt, type Context, type RunState } from './context.js';
import type { Unlocked } from './keystore.js';
import { promptYes } from './prompt.js';
import { commas, gwei, pol, say } from './render.js';
import { CHAIN_ID } from './set.js';
import * as W from './words.js';

/** One transaction's fixed values: what is shown, signed and then compared with the signed bytes. */
export interface Fixed {
  from: Address;
  to: Address;
  data: Hex;
  nonce: number;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

/** A transaction a command sends: its destination, its calldata, and whether a signed calldata is this call, decoded. */
export interface Call {
  to: Address;
  data: Hex;
  isThisCall(data: Hex): boolean;
}

/** What a command's read-back answers: 0 the effect expected, 1 another effect, 2 a value it cannot read. */
export type Reported = 0 | 1 | 2;

/** A final block's outcome of the one send: its receipt, the effect read at the final block, and the fee paid. */
export interface Final<T> {
  hash: Hex;
  block: Block;
  receipt: Receipt;
  effect: T;
  /** What the sender paid, from the final receipt: gas used times the effective gas price, in wei. */
  fee: bigint;
}

/**
 * The signed envelope against the values shown: type 2, chain 137, the recovered account, the destination, zero
 * value, the whole calldata with `isThisCall`'s decode of it, the nonce, the gas and both fee fields. Local: no read.
 */
export async function signedMatches(serialized: Hex, fixed: Fixed, isThisCall: (data: Hex) => boolean): Promise<boolean> {
  try {
    const tx = parseTransaction(serialized);
    if (tx.type !== 'eip1559' || tx.chainId !== CHAIN_ID) return false;
    if (tx.to === undefined || tx.to === null || getAddress(tx.to) !== getAddress(fixed.to)) return false;
    if ((tx.value ?? 0n) !== 0n || tx.data === undefined || tx.data.toLowerCase() !== fixed.data.toLowerCase()) return false;
    if (tx.nonce !== fixed.nonce || tx.gas !== fixed.gas || tx.maxFeePerGas !== fixed.maxFeePerGas || tx.maxPriorityFeePerGas !== fixed.maxPriorityFeePerGas) return false;
    if (tx.accessList !== undefined && tx.accessList.length !== 0) return false;
    if (!isThisCall(tx.data)) return false;
    const from = getAddress(await recoverTransactionAddress({ serializedTransaction: serialized as Parameters<typeof recoverTransactionAddress>[0]['serializedTransaction'] }));
    return from === fixed.from;
  } catch {
    return false;
  }
}

/** Reads made at one final block named by its hash, whose hash is read again after them; the reads again if it changed. */
export async function atFinal<T>(node: Node, read: (at: { hash: Hex }) => Promise<T>): Promise<{ block: Block; value: T }> {
  for (;;) {
    const f = await node.block('finalized');
    const value = await read({ hash: f.hash });
    const again = await node.block(f.number);
    if (again.hash === f.hash) return { block: f, value };
  }
}

/** Whether the chain's transaction is the one sent: its hash, sender, nonce, chain, recipient, value and calldata. */
function isOurs(t: ChainTransaction, hash: Hex, fixed: Fixed): boolean {
  return (
    t.hash === hash &&
    t.from === fixed.from &&
    t.nonce === BigInt(fixed.nonce) &&
    t.chainId === BigInt(CHAIN_ID) &&
    t.to !== null &&
    t.to === getAddress(fixed.to) &&
    t.value === 0n &&
    t.input === fixed.data.toLowerCase()
  );
}

/** Rounds a quotient up. */
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** The gas limit: the node's estimate plus a quarter, rounded up. */
const GAS_MARGIN = { times: 125n, per: 100n } as const;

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
  const { to, data } = call;
  const latest = await node.block('latest');
  if (latest.baseFeePerGas === null) throw new Unexpected('baseFeePerGas');
  const tip = await node.maxPriorityFee();
  const maxFeePerGas = 2n * latest.baseFeePerGas + tip;
  const gas = ceilDiv((await node.estimateGas(key.address, to, data)) * GAS_MARGIN.times, GAS_MARGIN.per);
  const most = gas * maxFeePerGas;
  const balance = await node.balance(key.address, 'latest');
  if (balance < most) {
    say(ctx, W.S14(label, pol(balance), pol(most)));
    throw new Halt(1);
  }
  const nonce = Number(await node.pendingNonce(key.address));
  const fixed: Fixed = { from: key.address, to, data, nonce, gas, maxFeePerGas, maxPriorityFeePerGas: tip };
  say(ctx, W.S8(gwei(maxFeePerGas), gwei(tip), commas(gas), pol(most)));
  if (!(await promptYes(ctx, ctx.stdout, W.S9))) {
    say(ctx, W.Q11);
    throw new Halt(1);
  }

  ctx.trace?.('sign');
  let serialized = await key.signTransaction({ chainId: CHAIN_ID, to, data, value: 0n, gas, nonce, maxFeePerGas, maxPriorityFeePerGas: tip });
  if (ctx.seams?.afterTransactionSignature !== undefined) serialized = ctx.seams.afterTransactionSignature(serialized);
  if (!(await signedMatches(serialized, fixed, (d) => call.isThisCall(d)))) {
    say(ctx, W.S19);
    throw new Halt(1);
  }
  const hash = keccak256(serialized);
  say(ctx, W.S10a(hash));

  ctx.trace?.('send');
  run.sentTransaction = hash;
  const returned = await node.sendRaw(serialized);
  if (returned === null || returned !== hash) {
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

/**
 * Waits, without a timer, for the transaction in a final block: the transaction bound to the one sent, its receipt
 * bound to its hash, the inclusion block's hash matching at a height no later than the final header F, the effect
 * read at F, and F's hash read again. A missing receipt, a disagreement or a failed read is read again: it is never
 * a reason to send again. The receipt is read every 2 seconds and the final header every 4.
 */
async function waitForFinal<T>(ctx: Context, node: Node, hash: Hex, fixed: Fixed, effectAt: (at: { hash: Hex }) => Promise<T>): Promise<Final<T>> {
  let final: Block | null = null;
  let tick = 0;
  for (;; tick++) {
    if (tick > 0) await pause(ctx, 2000);
    try {
      const receipt = await node.receipt(hash);
      if (receipt === null || receipt.transactionHash !== hash) continue;
      const tx = await node.transaction(hash);
      if (tx === null || !isOurs(tx, hash, fixed)) continue;
      if (final === null || tick % 2 === 0) final = await node.block('finalized');
      if (receipt.blockNumber > final.number) continue;
      const inclusion = await node.block(receipt.blockNumber);
      if (inclusion.hash !== receipt.blockHash) continue;
      const effect = await effectAt({ hash: final.hash });
      const again = await node.block(final.number);
      if (again.hash !== final.hash) {
        final = null;
        continue;
      }
      return { hash, block: final, receipt, effect, fee: receipt.gasUsed * receipt.effectiveGasPrice };
    } catch (err) {
      if (err instanceof NodeSilent) continue;
      throw err;
    }
  }
}
