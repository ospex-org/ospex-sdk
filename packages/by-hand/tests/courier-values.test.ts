// The courier's frozen values against this tool's own paths. The copies (tests/courier-copies.ts) give the expected
// digests; the tool's hash, recovery, type and body paths must give them. The rules package's courier-frozen vectors
// are held to the copies field by field, and its 29 contract-source order cases to the tool's hash path. Then, where a
// courier checkout is named by OSPEX_COURIER_DIR, the copies are held to its source, read as text.
//
// The 29 contract cases were produced by the matching contract's getOrderHash on a local chain, from a contracts
// commit older than the deployed one; the order hash and getOrderHash are the same code at the two. They are not
// results read from the deployed chain.

import './guard.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { orderHash as rulesOrderHash, packNonce, stopDigest, type OspexOrder } from '@ospex/rules';
import { getAddress, hashTypedData, keccak256, toBytes, type Address, type Hex } from 'viem';
import { ORDER_KEYS, ORDER_TYPES, hashOf, isChainSignature, orderBody, orderDomain, orderSigner, serializeOrder } from '../src/order.js';
import { STOP_TYPES, stopBody, stopDomain, stopSigner } from '../src/stop.js';
import * as W from '../src/words.js';
import {
  CHANGED_HASHES,
  FROZEN,
  FROZEN_STOP,
  ORDER_DOMAIN_WORDS,
  ORDER_TYPES as COPIED_ORDER_TYPES,
  SOURCE_FILES,
  STOP_DOMAIN_WORDS,
  STOP_TYPES as COPIED_STOP_TYPES,
  sourceDrift,
  vectorDrift,
  type SourceTexts,
} from './courier-copies.js';

/** The ten-field order, from FROZEN.order's explicitly named nested properties. */
export const frozenOrder: OspexOrder = {
  account: FROZEN.order.account,
  gameId: FROZEN.order.gameId,
  scorer: FROZEN.order.scorer,
  lineTicks: FROZEN.order.lineTicks,
  positionType: FROZEN.order.positionType,
  oddsTick: FROZEN.order.oddsTick,
  riskAmount: FROZEN.order.riskAmount,
  nonce: FROZEN.order.nonce,
  expiry: FROZEN.order.expiry,
  minFill: FROZEN.order.minFill,
};

const message = { account: FROZEN_STOP.message.account as Address, orderHashes: [...FROZEN_STOP.message.orderHashes] as Hex[] };

/** The type string of a type's fields, in order. */
const typeString = (name: string, fields: readonly { name: string; type: string }[]): string => `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;

const require = createRequire(import.meta.url);
async function vectors(name: 'orders' | 'stops'): Promise<unknown> {
  return JSON.parse(await readFile(require.resolve(`@ospex/rules/vectors/${name}.json`), 'utf8')) as unknown;
}

interface VectorOrder {
  account: string;
  gameId: string;
  scorer: string;
  lineTicks: number;
  positionType: 0 | 1;
  oddsTick: number;
  riskAmount: string;
  nonce: string;
  expiry: string;
  minFill: string;
}

const toOrder = (o: VectorOrder): OspexOrder => ({
  account: o.account as Address,
  gameId: BigInt(o.gameId),
  scorer: o.scorer as Address,
  lineTicks: o.lineTicks,
  positionType: o.positionType,
  oddsTick: o.oddsTick,
  riskAmount: BigInt(o.riskAmount),
  nonce: BigInt(o.nonce),
  expiry: BigInt(o.expiry),
  minFill: BigInt(o.minFill),
});

describe("the courier's frozen values", () => {
  it("the order's hash: the tool's path and the rules package's give FROZEN.digest, never oldDigest", () => {
    const matching = FROZEN.matching as Address;
    assert.equal(hashOf(frozenOrder, matching), FROZEN.digest);
    assert.equal(rulesOrderHash(frozenOrder, 137, matching), FROZEN.digest);
    assert.equal(hashTypedData({ domain: orderDomain(matching), types: ORDER_TYPES, primaryType: 'OspexOrder', message: frozenOrder }), FROZEN.digest);
    assert.notEqual(hashOf(frozenOrder, matching), FROZEN.oldDigest);
    assert.notEqual(hashOf({ ...frozenOrder, minFill: 9_899n }, matching), FROZEN.digest);
  });

  it("recovery: the tool's check recovers FROZEN.account from FROZEN.signature, in the chain's form", async () => {
    assert.equal(isChainSignature(FROZEN.signature), true);
    assert.equal(await orderSigner(frozenOrder, FROZEN.signature, FROZEN.matching as Address), getAddress(FROZEN.account));
    assert.notEqual(await orderSigner({ ...frozenOrder, nonce: 8n }, FROZEN.signature, FROZEN.matching as Address), getAddress(FROZEN.account));
  });

  it("the type: the tool's ORDER_TYPES and STOP_TYPES are the copies, and their strings hash to the typehashes", () => {
    assert.deepEqual(ORDER_TYPES, COPIED_ORDER_TYPES);
    assert.deepEqual(STOP_TYPES, COPIED_STOP_TYPES);
    assert.equal(keccak256(toBytes(typeString('OspexOrder', ORDER_TYPES.OspexOrder))), FROZEN.typehash);
    assert.equal(keccak256(toBytes(typeString('OspexStop', STOP_TYPES.OspexStop))), FROZEN_STOP.typehash);
    const od = orderDomain(FROZEN.matching as Address);
    const sd = stopDomain(FROZEN_STOP.relay as Address);
    assert.deepEqual({ name: od.name, version: od.version }, ORDER_DOMAIN_WORDS);
    assert.deepEqual({ name: sd.name, version: sd.version }, STOP_DOMAIN_WORDS);
    assert.equal(od.chainId, 137);
    assert.equal(sd.chainId, 137);
  });

  it("the stop: the tool's path gives the digest and recovers the account; another chain, the orders' domain and a changed hash give their own digests", async () => {
    const relay = FROZEN_STOP.relay as Address;
    const digest = (chainId: number, orderHashes: readonly Hex[]) =>
      hashTypedData({ domain: { ...stopDomain(relay), chainId }, types: STOP_TYPES, primaryType: 'OspexStop', message: { account: message.account, orderHashes } });
    assert.equal(digest(137, message.orderHashes), FROZEN_STOP.digest);
    assert.equal(stopDigest(message.account, message.orderHashes, 137, relay), FROZEN_STOP.digest);
    assert.equal(await stopSigner(message.account, message.orderHashes, FROZEN_STOP.signature, relay), getAddress(message.account));
    assert.equal(digest(31337, message.orderHashes), FROZEN_STOP.onAnotherChain);
    assert.equal(stopDigest(message.account, message.orderHashes, 31337, relay), FROZEN_STOP.onAnotherChain);
    assert.equal(
      hashTypedData({ domain: orderDomain(FROZEN.matching as Address), types: STOP_TYPES, primaryType: 'OspexStop', message }),
      FROZEN_STOP.underTheOrdersDomain,
    );
    assert.equal(digest(137, [...CHANGED_HASHES]), FROZEN_STOP.withAHashChanged);
    assert.notEqual(await stopSigner(message.account, [...CHANGED_HASHES], FROZEN_STOP.signature, relay), getAddress(message.account));
    assert.equal(await stopSigner(message.account, message.orderHashes, FROZEN.signature, relay) === getAddress(message.account), false);
  });

  it("the bodies: an order's ten keys are the courier's; a stop's are exactly account, orderHashes and signature", () => {
    const wire = serializeOrder(frozenOrder);
    assert.deepEqual(Object.keys(wire).sort(), [...ORDER_KEYS]);
    assert.deepEqual(Object.keys(wire).sort(), COPIED_ORDER_TYPES.OspexOrder.map((f) => f.name).sort());
    assert.deepEqual([...ORDER_KEYS], ['account', 'expiry', 'gameId', 'lineTicks', 'minFill', 'nonce', 'oddsTick', 'positionType', 'riskAmount', 'scorer']);
    const order = JSON.parse(orderBody('rest', wire, FROZEN.signature)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(order).sort(), ['order', 'role', 'signature']);
    assert.deepEqual(Object.keys(order.order as object).sort(), [...ORDER_KEYS]);
    const stop = JSON.parse(stopBody(message.account, message.orderHashes, FROZEN_STOP.signature)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(stop).sort(), ['account', 'orderHashes', 'signature']);
    assert.deepEqual(stop.orderHashes, message.orderHashes);
  });

  it("the rules package's courier-frozen vectors are the copies, through the field mapping", async () => {
    assert.equal(vectorDrift(await vectors('orders'), await vectors('stops')), null);
  });

  it("the tool's hash path gives each of the 29 contract-source order cases, and its nonce packing their nonces", async () => {
    const file = (await vectors('orders')) as { cases: Array<{ source: string; label: string; chainId: number; matching: Address; order: VectorOrder; digest: Hex; nonceParts?: { version: string; grant: number; orderNumber: string } }> };
    const cases = file.cases.filter((c) => c.source === 'contract');
    assert.equal(cases.length, 29);
    for (const c of cases) {
      const order = toOrder(c.order);
      assert.equal(rulesOrderHash(order, c.chainId, c.matching), c.digest, c.label);
      assert.equal(hashTypedData({ domain: { ...orderDomain(c.matching), chainId: c.chainId }, types: ORDER_TYPES, primaryType: 'OspexOrder', message: order }), c.digest, c.label);
      if (c.nonceParts !== undefined) {
        assert.equal(packNonce(BigInt(c.nonceParts.version), c.nonceParts.grant, BigInt(c.nonceParts.orderNumber)), order.nonce, c.label);
      }
    }
  });
});

/** The courier checkout named by OSPEX_COURIER_DIR: CI sets it; a local run without it skips. */
const dir = process.env.OSPEX_COURIER_DIR;
const inCI = process.env.CI === 'true';

describe("the courier's source, read as text", () => {
  if (dir === undefined || dir === '') {
    if (inCI) {
      it('is present in CI', () => assert.fail(W.D3));
    } else {
      it('is skipped: no checkout is named', { skip: W.D3 }, () => undefined);
    }
    return;
  }
  it('holds the copied values: drift is named by its field', async () => {
    let texts: SourceTexts;
    try {
      texts = {
        frozen: await readFile(join(dir, SOURCE_FILES.frozen), 'utf8'),
        order: await readFile(join(dir, SOURCE_FILES.order), 'utf8'),
        stop: await readFile(join(dir, SOURCE_FILES.stop), 'utf8'),
      };
    } catch {
      assert.fail(W.D3);
    }
    const drift = sourceDrift(texts);
    if (drift !== null) assert.fail(drift.kind === 'differs' ? W.D1(drift.field) : W.D2(drift.field));
  });
});
