// The ten fields, and the three checks before anything is posted.
//
// One frozen object is shown, signed and serialized. Before the POST: the signature is in the chain's form and
// recovers the account under this tool's own copy of the order's type; the rules package's hash, the matching
// contract's getOrderHash and the hash on the screen are one; and the body, parsed back by the courier's shape rules,
// holds the fields shown. After the POST every answer is held to the same hash, role and fields.

import { orderHash as rulesOrderHash, signOrder, type OspexOrder } from '@ospex/rules';
import { getAddress, isAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import type { Node } from './chain.js';
import { Halt, type Context, type RunState } from './context.js';
import type { Unlocked } from './keystore.js';
import { say } from './render.js';
import { CHAIN_ID, MATCHING_ABI, type BettingSet } from './set.js';
import { Q12, Q13, X7, X8, X9 } from './words.js';

/** The order's type, this tool's own copy of the courier's ORDER_TYPES. */
export const ORDER_TYPES = {
  OspexOrder: [
    { name: 'account', type: 'address' },
    { name: 'gameId', type: 'uint256' },
    { name: 'scorer', type: 'address' },
    { name: 'lineTicks', type: 'int32' },
    { name: 'positionType', type: 'uint8' },
    { name: 'oddsTick', type: 'uint16' },
    { name: 'riskAmount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
    { name: 'minFill', type: 'uint256' },
  ],
} as const;

export const ORDER_KEYS = ['account', 'expiry', 'gameId', 'lineTicks', 'minFill', 'nonce', 'oddsTick', 'positionType', 'riskAmount', 'scorer'] as const;

export function orderDomain(matching: Address) {
  return { name: 'Ospex', version: '3', chainId: CHAIN_ID, verifyingContract: getAddress(matching) } as const;
}

/** The hash `quote` and `bet` use: the rules package's, on chain 137 under the set's matching contract. */
export function hashOf(order: OspexOrder, matching: Address): Hex {
  return rulesOrderHash(order, CHAIN_ID, matching);
}

/** Freezes the ten fields: the one object shown, signed and serialized. */
export function freezeOrder(order: OspexOrder): Readonly<OspexOrder> {
  return Object.freeze({ ...order, account: getAddress(order.account), scorer: getAddress(order.scorer) });
}

/** The body's order: numbers as decimal strings, lineTicks, positionType and oddsTick as JSON numbers, addresses checksummed. */
export function serializeOrder(order: Readonly<OspexOrder>): Record<string, unknown> {
  return {
    account: getAddress(order.account),
    gameId: order.gameId.toString(),
    scorer: getAddress(order.scorer),
    lineTicks: order.lineTicks,
    positionType: order.positionType,
    oddsTick: order.oddsTick,
    riskAmount: order.riskAmount.toString(),
    nonce: order.nonce.toString(),
    expiry: order.expiry.toString(),
    minFill: order.minFill.toString(),
  };
}

/** The POST body of an order: its role, its ten fields as serialized, and its signature. */
export function orderBody(role: 'rest' | 'take', wire: Record<string, unknown>, signature: Hex): string {
  return JSON.stringify({ role, order: wire, signature });
}

const UINT256_MAX = 2n ** 256n - 1n;

function uint(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[0-9]{1,78}$/.test(value)) return null;
  const n = BigInt(value);
  return n > UINT256_MAX ? null : n;
}

/** The courier's readOrderShape rules: exactly the ten keys, each of its type. Null for anything else. */
export function readOrderShape(raw: unknown): OspexOrder | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  if (keys.length !== 10 || keys.some((k, i) => k !== ORDER_KEYS[i])) return null;
  if (typeof o.account !== 'string' || !isAddress(o.account, { strict: false })) return null;
  if (typeof o.scorer !== 'string' || !isAddress(o.scorer, { strict: false })) return null;
  if (typeof o.lineTicks !== 'number' || !Number.isInteger(o.lineTicks) || o.lineTicks < -2_147_483_648 || o.lineTicks > 2_147_483_647) return null;
  if (o.positionType !== 0 && o.positionType !== 1) return null;
  if (typeof o.oddsTick !== 'number' || !Number.isInteger(o.oddsTick) || o.oddsTick < 0 || o.oddsTick > 65_535) return null;
  const gameId = uint(o.gameId);
  const riskAmount = uint(o.riskAmount);
  const nonce = uint(o.nonce);
  const expiry = uint(o.expiry);
  const minFill = uint(o.minFill);
  if (gameId === null || riskAmount === null || nonce === null || expiry === null || minFill === null) return null;
  return {
    account: getAddress(o.account),
    gameId,
    scorer: getAddress(o.scorer),
    lineTicks: o.lineTicks,
    positionType: o.positionType,
    oddsTick: o.oddsTick,
    riskAmount,
    nonce,
    expiry,
    minFill,
  };
}

/** Whether two orders hold the same ten values. */
export function sameOrder(a: Readonly<OspexOrder>, b: Readonly<OspexOrder>): boolean {
  return (
    getAddress(a.account) === getAddress(b.account) &&
    a.gameId === b.gameId &&
    getAddress(a.scorer) === getAddress(b.scorer) &&
    a.lineTicks === b.lineTicks &&
    a.positionType === b.positionType &&
    a.oddsTick === b.oddsTick &&
    a.riskAmount === b.riskAmount &&
    a.nonce === b.nonce &&
    a.expiry === b.expiry &&
    a.minFill === b.minFill
  );
}

const HALF_CURVE_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

/** The chain's form of a signature: 65 bytes, v 27 or 28, s in the lower half of the curve's order. */
export function isChainSignature(signature: string): boolean {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return false;
  const v = Number.parseInt(signature.slice(130), 16);
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  return (v === 27 || v === 28) && s <= HALF_CURVE_ORDER;
}

/** The signer of an order's signature under this tool's own type, or null where none recovers in the chain's form. */
export async function orderSigner(order: Readonly<OspexOrder>, signature: Hex, matching: Address): Promise<Address | null> {
  if (!isChainSignature(signature)) return null;
  try {
    return getAddress(await recoverTypedDataAddress({ domain: orderDomain(matching), types: ORDER_TYPES, primaryType: 'OspexOrder', message: order, signature }));
  } catch {
    return null;
  }
}

/** A signed order that passed the three checks: its body is ready to post. */
export interface Checked {
  hash: Hex;
  signature: Hex;
  body: string;
}

/**
 * Signs the frozen order and runs the three checks. Q12 after the account check, Q13 after the contract's hash; X7,
 * X8 or X9 stop it with nothing posted. The run records the signed order's hash as soon as the signature exists.
 */
export async function signAndCheck(
  ctx: Context,
  run: RunState,
  node: Node,
  set: BettingSet,
  key: Pick<Unlocked, 'typed'>,
  label: string,
  role: 'rest' | 'take',
  order: Readonly<OspexOrder>,
  shownHash: Hex,
): Promise<Checked> {
  ctx.trace?.('sign');
  let signature = await signOrder(order, CHAIN_ID, set.matching, key.typed);
  run.signedOrder = shownHash;
  run.knownHash = shownHash;
  if (ctx.seams?.afterOrderSignature !== undefined) signature = ctx.seams.afterOrderSignature(signature);

  // 1. The signature recovers the account, in the chain's form.
  const signer = await orderSigner(order, signature, set.matching);
  if (signer === null || signer !== getAddress(order.account)) {
    say(ctx, X7);
    throw new Halt(1, 'SIGNATURE_DIFFERS');
  }
  say(ctx, Q12(label));

  // 2. The hash is the contract's, and the screen's.
  const ours = hashOf(order, set.matching);
  const theirs = (await node.view<Hex>(MATCHING_ABI, set.matching, 'getOrderHash', [order], 'latest')).toLowerCase() as Hex;
  if (theirs !== ours.toLowerCase() || ours.toLowerCase() !== shownHash.toLowerCase()) {
    say(ctx, X8(theirs, shownHash));
    throw new Halt(1, 'HASH_DIFFERS');
  }
  say(ctx, Q13(theirs));

  // 3. The fields to post are the fields shown.
  let wire = serializeOrder(order);
  if (ctx.seams?.afterSerialize !== undefined) wire = ctx.seams.afterSerialize(wire);
  const body = orderBody(role, wire, signature);
  const back = readOrderShape((JSON.parse(body) as { order: unknown }).order);
  if (back === null || !sameOrder(back, order)) {
    say(ctx, X9);
    throw new Halt(1, 'FIELDS_DIFFER');
  }
  return { hash: shownHash, signature, body };
}

/** Whether a record is this order's: its hash, its role and its ten fields. */
export function recordIsOurs(record: { orderHash: Hex; role: string; order: unknown }, hash: Hex, role: 'rest' | 'take', order: Readonly<OspexOrder>): boolean {
  if (record.orderHash.toLowerCase() !== hash.toLowerCase() || record.role !== role) return false;
  const fields = readOrderShape(record.order);
  return fields !== null && sameOrder(fields, order);
}
