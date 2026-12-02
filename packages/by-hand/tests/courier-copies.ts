// Copied from ospex-org/ospex-courier at 37585ae3dbb57ffa214c826fc99fa6bcb423257d: FROZEN and FROZEN_STOP in tests/orders.test.ts; ORDER_TYPES and orderDomain in courier/orders/order.ts; STOP_TYPES and stopDomain in courier/orders/stop.ts.
//
// The copies are text: every value as the courier's source writes it, uint256 values as bigints and the smaller
// integers as numbers. Below them, the reading of the same values out of a courier checkout, and the mapping of the
// copies onto the rules package's courier-frozen vectors. Drift is named by the copy's own field path.

import { constant, domainWords, difference, parse, render, Unreadable, type Literal } from './courier-source.js';

export const FROZEN = {
  matching: '0x00000000000000000000000000000000C0550001',
  account: '0xe05fcC23807536bEe418f142D19fa0d21BB0cfF7',
  order: {
    account: '0xe05fcC23807536bEe418f142D19fa0d21BB0cfF7',
    gameId: 1n,
    scorer: '0x00000000000000000000000000000000c0550002',
    lineTicks: 0,
    positionType: 0,
    oddsTick: 200,
    riskAmount: 10_000n,
    nonce: 7n,
    expiry: 1_900_000_000n,
    minFill: 9_900n,
  },
  digest: '0x9af8958f00563f5d9c4bd30f85953c0d0a67df62efffbccdfa9b4a7cbc3aaae0',
  signature: '0x834021ff982e27711ee8f07cf27b2901be8b8c1c359688742df735c10973ed593fcae360612d264bd2a84d5ce07fe9a2a4f2cd25a52e8ab6c6ed79624d4a877d1b',
  typehash: '0x9f84ebcb32dbe12642da2b9008bc0ec2e6332472ec69f27f13e8abebbb92934c',
  oldDigest: '0x428d170f2fc43ee0a5b21f7433a1a99bba76a4203d2985a47cbc3b5f83549219',
} as const;

export const FROZEN_STOP = {
  relay: '0x00000000000000000000000000000000C0550003',
  message: {
    account: '0xe05fcC23807536bEe418f142D19fa0d21BB0cfF7',
    orderHashes: ['0x9af8958f00563f5d9c4bd30f85953c0d0a67df62efffbccdfa9b4a7cbc3aaae0', '0x00000000000000000000000000000000000000000000000000000000c0550004'],
  },
  typehash: '0xe8387a8d87d95608f191b3aa03821158d5c2ff4cc2f81a78a82ccd80993c6cc4',
  digest: '0x87113a6336fa483a775793135563268f89e0253589be67a13665a147ad0cf361',
  signature: '0xe9053f0bd2dc91e05efd6476e35478548d318fb0a23ce61331700a96d747f05a5780266696107820ee05869e5068a884a321ea7b78716cc7ff7060b62032d7fc1b',
  onAnotherChain: '0x83f1325c1f7ab4a90521f834eac77794c1a0cd0d586a2b18891da3acac97833f',
  underTheOrdersDomain: '0xcc1ca41ae6450c4df889927d42ef51decfb8e8b9fdb57b6ca25d586a18db2bfd',
  withAHashChanged: '0xd9f695f9a20d4af79b328389657ba34c3fd4a6b58b6aa122107d087cac9830e0',
} as const;

/** The message with its second hash's last digit changed, 4 to 5: the message `withAHashChanged` is the digest of. */
export const CHANGED_HASHES = [FROZEN_STOP.message.orderHashes[0], '0x00000000000000000000000000000000000000000000000000000000c0550005'] as const;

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

export const STOP_TYPES = {
  OspexStop: [
    { name: 'account', type: 'address' },
    { name: 'orderHashes', type: 'bytes32[]' },
  ],
} as const;

export const ORDER_DOMAIN_WORDS = { name: 'Ospex', version: '3' } as const;
export const STOP_DOMAIN_WORDS = { name: 'Ospex Courier', version: '1' } as const;

/** Everything selected from the courier, under the names the drift report uses. */
export const COPIES: { [name: string]: Literal } = {
  FROZEN: FROZEN as unknown as Literal,
  FROZEN_STOP: FROZEN_STOP as unknown as Literal,
  ORDER_TYPES: ORDER_TYPES as unknown as Literal,
  STOP_TYPES: STOP_TYPES as unknown as Literal,
  orderDomain: ORDER_DOMAIN_WORDS,
  stopDomain: STOP_DOMAIN_WORDS,
};

/** The three files the values are read from, by their paths in the courier's repository. */
export const SOURCE_FILES = { frozen: 'tests/orders.test.ts', order: 'courier/orders/order.ts', stop: 'courier/orders/stop.ts' } as const;
export type SourceTexts = Record<keyof typeof SOURCE_FILES, string>;

/** Reads the selected values out of the three source texts, as text. Throws Unreadable with the field's name. */
export function readSelected(texts: SourceTexts): { [name: string]: Literal } {
  const frozen = parse(texts.frozen, SOURCE_FILES.frozen);
  const order = parse(texts.order, SOURCE_FILES.order);
  const stop = parse(texts.stop, SOURCE_FILES.stop);
  return {
    FROZEN: constant(frozen, 'FROZEN').value,
    FROZEN_STOP: constant(frozen, 'FROZEN_STOP').value,
    ORDER_TYPES: constant(order, 'ORDER_TYPES').value,
    STOP_TYPES: constant(stop, 'STOP_TYPES').value,
    orderDomain: domainWords(order, 'orderDomain'),
    stopDomain: domainWords(stop, 'stopDomain'),
  };
}

export type Drift = { kind: 'differs' | 'unreadable'; field: string } | null;

/** The first selected field at which the source differs from the copies, or cannot be read; null when they agree. */
export function sourceDrift(texts: SourceTexts): Drift {
  let read: { [name: string]: Literal };
  try {
    read = readSelected(texts);
  } catch (err) {
    if (err instanceof Unreadable) return { kind: 'unreadable', field: err.field };
    return { kind: 'unreadable', field: 'source' };
  }
  for (const name of Object.keys(COPIES)) {
    const d = difference(COPIES[name] as Literal, read[name] as Literal, name);
    if (d !== null) return { kind: 'differs', field: d };
  }
  return null;
}

/**
 * Source texts made from the copies alone, in the courier's own forms: the fixture probes' material when no checkout
 * is present. Read back, they are the copies.
 */
export function textsFromCopies(): SourceTexts {
  const domainFn = (name: string, words: { name: string; version: string }, contract: string) =>
    `export function ${name}(chainId: bigint, ${contract}: Address) {\n  return { name: ${render(words.name)}, version: ${render(words.version)}, chainId: Number(chainId), verifyingContract: getAddress(${contract}) } as const;\n}\n`;
  return {
    frozen: `const FROZEN = ${render(COPIES.FROZEN as Literal)};\n\nconst FROZEN_STOP = ${render(COPIES.FROZEN_STOP as Literal)};\n`,
    order: `export const ORDER_TYPES = ${render(COPIES.ORDER_TYPES as Literal)} as const;\n\n${domainFn('orderDomain', ORDER_DOMAIN_WORDS, 'matching')}`,
    stop: `export const STOP_TYPES = ${render(COPIES.STOP_TYPES as Literal)} as const;\n\n${domainFn('stopDomain', STOP_DOMAIN_WORDS, 'relay')}`,
  };
}

// ── The rules package's courier-frozen vectors, mapped field by field ────────────────────────────────────────────────

type Json = { [key: string]: unknown };

const str = (v: bigint | number): string => v.toString();

/** The order vector the copies map to: FROZEN.matching, FROZEN.order (uint256 values as decimal strings), digest, typehash, oldDigest. */
export function expectedOrderCase(): Json {
  const o = FROZEN.order;
  return {
    chainId: 137,
    matching: FROZEN.matching,
    order: {
      account: o.account,
      gameId: str(o.gameId),
      scorer: o.scorer,
      lineTicks: o.lineTicks,
      positionType: o.positionType,
      oddsTick: o.oddsTick,
      riskAmount: str(o.riskAmount),
      nonce: str(o.nonce),
      expiry: str(o.expiry),
      minFill: str(o.minFill),
    },
    digest: FROZEN.digest,
    typeHash: FROZEN.typehash,
    oldDigest: FROZEN.oldDigest,
  };
}

/** The four stop vectors the copies map to, in the order the JSON lists them. */
export function expectedStopCases(): Json[] {
  const m = FROZEN_STOP.message;
  return [
    { chainId: 137, relay: FROZEN_STOP.relay, account: m.account, orderHashes: [...m.orderHashes], digest: FROZEN_STOP.digest, typeHash: FROZEN_STOP.typehash },
    { chainId: 31337, relay: FROZEN_STOP.relay, account: m.account, orderHashes: [...m.orderHashes], digest: FROZEN_STOP.onAnotherChain },
    { chainId: 137, relay: FROZEN_STOP.relay, account: m.account, orderHashes: [...CHANGED_HASHES], digest: FROZEN_STOP.withAHashChanged },
    {
      notTheStopsDomain: true,
      domain: { name: ORDER_DOMAIN_WORDS.name, version: ORDER_DOMAIN_WORDS.version, chainId: 137, verifyingContract: FROZEN.matching },
      account: m.account,
      orderHashes: [...m.orderHashes],
      digest: FROZEN_STOP.underTheOrdersDomain,
    },
  ];
}

/** The first mapped field at which a vector differs from the copies: every mapped field must be present and equal. */
function mappedDifference(expected: unknown, actual: unknown, path: string): string | null {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return path;
    for (let i = 0; i < expected.length; i++) {
      const d = mappedDifference(expected[i], actual[i], `${path}[${i}]`);
      if (d !== null) return d;
    }
    return null;
  }
  if (typeof expected === 'object' && expected !== null) {
    if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) return path;
    for (const [k, v] of Object.entries(expected)) {
      if (!Object.hasOwn(actual, k)) return `${path}.${k}`;
      const d = mappedDifference(v, (actual as Json)[k], `${path}.${k}`);
      if (d !== null) return d;
    }
    return null;
  }
  return expected === actual ? null : path;
}

/**
 * Holds the rules package's courier-frozen cases to the copies: exactly one order case and four stop cases, each
 * mapped field present and equal. Fields the JSON adds (label, note, source) are not part of the mapping.
 */
export function vectorDrift(orders: unknown, stops: unknown): string | null {
  const cases = (file: unknown, name: string): Json[] | string => {
    if (typeof file !== 'object' || file === null || !Array.isArray((file as Json).cases)) return `${name}.cases`;
    return ((file as Json).cases as unknown[]).filter((c): c is Json => typeof c === 'object' && c !== null && (c as Json).source === 'courier-frozen');
  };
  const orderCases = cases(orders, 'orders');
  if (typeof orderCases === 'string') return orderCases;
  if (orderCases.length !== 1) return `orders.courier-frozen (${orderCases.length} cases)`;
  const o = mappedDifference(expectedOrderCase(), orderCases[0], 'orders.courier-frozen[0]');
  if (o !== null) return o;
  const stopCases = cases(stops, 'stops');
  if (typeof stopCases === 'string') return stopCases;
  const expected = expectedStopCases();
  if (stopCases.length !== expected.length) return `stops.courier-frozen (${stopCases.length} cases)`;
  for (let i = 0; i < expected.length; i++) {
    const d = mappedDifference(expected[i], stopCases[i], `stops.courier-frozen[${i}]`);
    if (d !== null) return d;
  }
  return null;
}
