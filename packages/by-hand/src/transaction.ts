import { getAddress, keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex } from 'viem';
import { NO_DEADLINE, NodeSilent, parseHash, pause, Unexpected, type Block, type ChainTransaction, type Node, type Receipt } from './chain.js';
import type { Context } from './context.js';
import type { Unlocked } from './key.js';
import { CHAIN_ID } from './set.js';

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

/** A final block's outcome of the one send: its receipt, the effect read at the final block, and the fee paid. */
export interface Final<T> {
  hash: Hex;
  block: Block;
  receipt: Receipt;
  effect: T;
  /** What the sender paid, from the final receipt: gas used times the effective gas price, in wei. */
  fee: bigint;
}

/** A prepared transaction: its fixed values, the most it can cost, and the sender's balance at the latest block. */
export interface Prepared {
  fixed: Fixed;
  most: bigint;
  balance: bigint;
}

/** A signed transaction whose bytes matched the prepared values, and its hash. */
export interface Signed {
  serialized: Hex;
  hash: Hex;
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

/**
 * Reads made at one final block named by its hash, whose hash is read again after them; the reads again if it
 * changed. The reads are given the block too.
 */
export async function atFinal<T>(node: Node, read: (at: { hash: Hex }, block: Block) => Promise<T>): Promise<{ block: Block; value: T }> {
  for (;;) {
    const f = await node.block('finalized');
    const value = await read({ hash: f.hash }, f);
    const again = await node.block(f.number);
    if (again.hash === f.hash) return { block: f, value };
  }
}

/**
 * How a transaction read back by its hash must show its chain: `required`, chain 137 in the node's answer; or
 * `orAbsent`, chain 137 or no chain id. A caller passes `orAbsent` only for a hash of bytes that were checked as chain
 * 137 when signed: the chain id is among the bytes the hash is taken over, so no other chain's transaction has it. A
 * chain id that is there and is not 137 refuses under both.
 */
export type ChainIdShown = 'required' | 'orAbsent';

/** Whether the chain's transaction is the one sent: its hash, sender, nonce, chain as `chain` has it, recipient, value and calldata. */
export function isOurs(t: ChainTransaction, hash: Hex, fixed: Fixed, chain: ChainIdShown = 'required'): boolean {
  return (
    t.hash === hash &&
    t.from === fixed.from &&
    t.nonce === BigInt(fixed.nonce) &&
    (t.chainId === BigInt(CHAIN_ID) || (chain === 'orAbsent' && t.chainId === null)) &&
    t.to !== null &&
    t.to === getAddress(fixed.to) &&
    t.value === 0n &&
    t.input === fixed.data.toLowerCase()
  );
}

/** Whether a balance covers the most a transaction can cost. */
export function coversMost(balance: bigint, most: bigint): boolean {
  return balance >= most;
}

/** Rounds a quotient up. */
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** The gas limit: the node's estimate plus a quarter, rounded up. */
const GAS_MARGIN = { times: 125n, per: 100n } as const;

/** A transaction's two fee fields. */
export type Fee = Pick<Fixed, 'maxFeePerGas' | 'maxPriorityFeePerGas'>;

/** The fee now: the latest block's base fee twice over plus the node's tip, and that tip. */
export async function feeNow(node: Node): Promise<Fee> {
  const latest = await node.block('latest');
  if (latest.baseFeePerGas === null) throw new Unexpected('baseFeePerGas');
  const tip = await node.maxPriorityFee();
  return { maxFeePerGas: 2n * latest.baseFeePerGas + tip, maxPriorityFeePerGas: tip };
}

/**
 * The fee, by feeNow; the gas limit, the estimate plus a quarter; the most it can cost; the balance; then
 * `beforeNonce` with the balance and that most; then the pending nonce. `beforeNonce` may throw to stop before the
 * nonce is read.
 */
export async function prepare(node: Node, from: Address, call: Call, beforeNonce: (balance: bigint, most: bigint) => void): Promise<Prepared> {
  const { to, data } = call;
  const { maxFeePerGas, maxPriorityFeePerGas } = await feeNow(node);
  const gas = ceilDiv((await node.estimateGas(from, to, data)) * GAS_MARGIN.times, GAS_MARGIN.per);
  const most = gas * maxFeePerGas;
  const balance = await node.balance(from, 'latest');
  beforeNonce(balance, most);
  const nonce = Number(await node.pendingNonce(from));
  return { fixed: { from, to, data, nonce, gas, maxFeePerGas, maxPriorityFeePerGas }, most, balance };
}

/** The signature, the seam after it, and the check of the signed bytes against the prepared values: null when they differ. */
export async function signChecked(ctx: Context, key: Unlocked, fixed: Fixed, call: Call): Promise<Signed | null> {
  ctx.trace?.('sign');
  const { to, data, nonce, gas, maxFeePerGas, maxPriorityFeePerGas } = fixed;
  let serialized = await key.signTransaction({ chainId: CHAIN_ID, to, data, value: 0n, gas, nonce, maxFeePerGas, maxPriorityFeePerGas });
  if (ctx.seams?.afterTransactionSignature !== undefined) serialized = ctx.seams.afterTransactionSignature(serialized);
  if (!(await signedMatches(serialized, fixed, (d) => call.isThisCall(d)))) return null;
  return { serialized, hash: keccak256(serialized) };
}

/**
 * The one raw send: exactly one physical eth_sendRawTransaction, never repeated. Its answer is the returned hash, or
 * null for an error, a lost answer or a malformed one. The node's deadline does not reach it: a transaction signed
 * before the deadline is sent.
 */
async function sendRaw(node: Node, serialized: Hex): Promise<Hex | null> {
  const answer = await node.once('eth_sendRawTransaction', [serialized], NO_DEADLINE);
  if (answer === null || (answer.error !== undefined && answer.error !== null)) return null;
  return parseHash(answer.result) ?? null;
}

/** The one send: 'sent' when the node answered with this transaction's hash, 'unclear' for any other answer or none. */
export async function sendOnce(ctx: Context, node: Node, signed: Signed): Promise<'sent' | 'unclear'> {
  ctx.trace?.('send');
  const returned = await sendRaw(node, signed.serialized);
  return returned !== null && returned === signed.hash ? 'sent' : 'unclear';
}

/** The wait between two looks at a transaction, in milliseconds. */
export const LOOK_EVERY = 2000;

/**
 * Waits for the transaction in a final block: the transaction bound to the one sent, its receipt bound to its hash,
 * the inclusion block's hash matching at a height no later than the final header F, the effect read at F, and F's
 * hash read again. A missing receipt, a disagreement or a failed read is read again: it is never a reason to send
 * again. The receipt is read every 2 seconds and the final header every 4. It ends at the node's deadline, with
 * DeadlinePassed; for a node with none, it waits with no limit. `chain` is how the transaction must show its chain,
 * `required` unless the caller passes otherwise.
 */
export async function waitForFinal<T>(ctx: Context, node: Node, hash: Hex, fixed: Fixed, effectAt: (at: { hash: Hex }) => Promise<T>, chain: ChainIdShown = 'required'): Promise<Final<T>> {
  let final: Block | null = null;
  let tick = 0;
  for (;; tick++) {
    if (tick > 0) await pause(ctx, node.within(LOOK_EVERY));
    try {
      const receipt = await node.receipt(hash);
      if (receipt === null || receipt.transactionHash !== hash) continue;
      const tx = await node.transaction(hash);
      if (tx === null || !isOurs(tx, hash, fixed, chain)) continue;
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
