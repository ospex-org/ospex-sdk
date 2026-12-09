// Fixture probes. Each fixture family the tool reads, the cross-check's extractor reads, or the fakes serve gets two
// probes: one required field the tool actually consumes is renamed, and the tool must refuse it by name; the objects'
// keys are reversed, and the tool must give the same result. Arrays whose order has meaning are never reversed as a
// harmless change.
//
// The ledger:
// - order body and the record's `order`: here (record and readOrderShape);
// - typed-data message, stop message: here (digests);
// - status: here; book: here; order record with its verdict and Cross: here; stop result: here;
// - signpost: here (the entry's decoder) and in tests/set.test.ts (swapped hashes, permutation, a moved core, missing,
//   duplicate and empty-code contracts);
// - set-up transaction: the 13 wrong-bytes cases in tests/setup.test.ts, and here (the shown values' key order);
// - keystore JSON: here, and the malformed cases in tests/keystore.test.ts;
// - JSON-RPC envelope, block, receipt and call result: here;
// - courier source extraction and the rules package's vectors: here.

import './guard.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { orderHash as rulesOrderHash } from '@ospex/rules';
import ts from 'typescript';
import { encodeFunctionData, hashTypedData, toFunctionSelector, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ORDER_TYPES, hashOf, readOrderShape } from '../src/order.js';
import type { BettingSet } from '../src/set.js';
import { signedIsShown, type Shown } from '../src/setup.js';
import { STOP_TYPES, stopDomain } from '../src/stop.js';
import * as W from '../src/words.js';
import { FROZEN, FROZEN_STOP, sourceDrift, textsFromCopies, vectorDrift, type SourceTexts } from './courier-copies.js';
import { constant, parse } from './courier-source.js';
import { MAKER, MAKER_LABEL, PASSWORD, SET, keystoresFlag, type Example } from './example.js';
import { FAKE_ABI } from './fake-chain.js';
import { record, statusSet } from './fake-courier.js';
import { MAKER_KEY } from './keys.js';
import { makeKeystore } from './keystore-maker.js';
import { betArgs, bookQuote, exampleQuoteHash, exampleQuoteOrder, lastPostedHash, quoteArgs, rawSends, runWith, signatures, withExample } from './runs.js';
import type { Reply } from './server.js';

type Json = { [key: string]: unknown };
type Path = ReadonlyArray<string | number>;

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x))) as T;

/** The value with the key at `path` renamed to `to`, keeping its place among its siblings. */
function renamed(v: unknown, path: Path, to: string): unknown {
  const out = copy(v);
  let at: unknown = out;
  for (const step of path.slice(0, -1)) at = (at as Json)[step as string];
  const last = path[path.length - 1] as string;
  const obj = at as Json;
  assert.ok(Object.hasOwn(obj, last), `the probe's field ${path.join('.')} is in the fixture`);
  const entries = Object.entries(obj);
  for (const k of Object.keys(obj)) delete obj[k];
  for (const [k, x] of entries) obj[k === last ? to : k] = x;
  return out;
}

/** The value without the key at `path`. */
function without(v: unknown, path: Path): unknown {
  const out = copy(v);
  let at: unknown = out;
  for (const step of path.slice(0, -1)) at = (at as Json)[step as string];
  delete (at as Json)[path[path.length - 1] as string];
  return out;
}

/** Every object's keys in reverse order, at every depth; arrays keep their order. */
function reversed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reversed);
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)]));
  return v;
}

const withBody = (r: Reply, f: (b: unknown) => unknown): Reply => ('body' in r && 'status' in r ? { status: r.status, body: f(r.body) } : r);

// ── The order record, its verdict and its Cross, through `record` ─────────────────────────────────────────────────

const HASH = `0x${'ab'.repeat(32)}` as Hex;
const TX = `0x${'77'.repeat(32)}` as Hex;
const QUOTE = exampleQuoteOrder() as unknown as Json;
const BET = { ...QUOTE, positionType: 0, oddsTick: 249, riskAmount: 10_000n, expiry: 1_796_180_742n };
const RECORD_X6 = `${W.X6('GET /v1/orders/{hash}')}\n${W.X6Read(HASH)}\n`;

const RECORDS: Record<string, Json> = {
  resting: record(HASH, 'rest', QUOTE, 'resting'),
  queued: record(HASH, 'take', BET, 'queued', { turn: 'waiting' }),
  refused: record(HASH, 'take', BET, 'refused', { verdict: { code: 'EXPIRED', block: null, at: '2026-12-02T05:00:00.000Z' } }),
  stopped: record(HASH, 'take', BET, 'stopped', { verdict: { code: 'STOPPED', block: null, at: '2026-12-02T05:00:00.000Z' } }),
  'not sent': record(HASH, 'take', BET, 'not sent', { cross: { state: 'not sent', handOffs: 0, reason: 'COURIER_RESTARTED', reconciled: true, legs: [] } }),
  sent: record(HASH, 'take', BET, 'sent', { cross: { state: 'sent', handOffs: 1, txHash: TX, answer: { kind: 'taken' }, reconciled: true, legs: [] } }),
};

async function readRecord(e: Example, body: unknown) {
  e.courier.serveRecords(HASH, [{ status: 200, body }]);
  return runWith(e, [], ['record', HASH], {}, { env: { OSPEX_COURIER_URL: e.env.OSPEX_COURIER_URL }, tty: false });
}

describe('probes: the order record, its verdict and its Cross', () => {
  const probes: Array<[string, Path]> = [
    ['resting', ['orderHash']],
    ['resting', ['role']],
    ['resting', ['state']],
    ['resting', ['ended']],
    ['resting', ['order']],
    ['resting', ['order', 'minFill']],
    ['queued', ['turn']],
    ['refused', ['verdict']],
    ['refused', ['verdict', 'code']],
    ['stopped', ['verdict']],
    ['not sent', ['cross']],
    ['not sent', ['cross', 'state']],
    ['not sent', ['cross', 'handOffs']],
    ['not sent', ['cross', 'reason']],
    ['sent', ['cross', 'txHash']],
    ['sent', ['cross', 'answer']],
  ];
  for (const [name, path] of probes) {
    it(`a ${name} record with ${path.join('.')} renamed is X6, exit 2`, async () => {
      await withExample(async (e) => {
        const clean = await readRecord(e, RECORDS[name]);
        assert.equal(clean.code, 0, clean.out);
      });
      await withExample(async (e) => {
        const { code, out } = await readRecord(e, renamed(RECORDS[name], path, `${String(path[path.length - 1])}Renamed`));
        assert.equal(code, 2);
        assert.equal(out, RECORD_X6);
      });
    });
  }

  for (const [name, path] of [
    ['not sent', ['cross', 'handOffs']],
    ['refused', ['verdict', 'code']],
    ['refused', ['verdict']],
    ['sent', ['cross']],
  ] as Array<[string, Path]>) {
    it(`a ${name} record without ${path.join('.')} is X6`, async () => {
      await withExample(async (e) => {
        const { code, out } = await readRecord(e, without(RECORDS[name], path));
        assert.equal(code, 2);
        assert.equal(out, RECORD_X6);
      });
    });
  }

  it('a bet whose Cross is null reads: the record is the refusal', async () => {
    await withExample(async (e) => {
      const { code, out } = await readRecord(e, RECORDS.refused);
      assert.equal(code, 0);
      assert.equal(out, `${W.R1(HASH, 'bet', '431', 'refused')}\n`);
    });
  });

  for (const name of Object.keys(RECORDS)) {
    it(`a ${name} record with every object's keys reversed reads the same`, async () => {
      let clean = '';
      await withExample(async (e) => {
        const r = await readRecord(e, RECORDS[name]);
        assert.equal(r.code, 0);
        clean = r.out;
      });
      await withExample(async (e) => {
        const r = await readRecord(e, reversed(RECORDS[name]));
        assert.equal(r.code, 0);
        assert.equal(r.out, clean);
      });
    });
  }
});

// ── The order body and the typed-data message ──────────────────────────────────────────────────────────────────

describe('probes: the order body and the typed-data message', () => {
  const order = exampleQuoteOrder();
  const wire = copy(order) as unknown as Json;

  it("the body's minFill renamed is no order; its ten keys reversed are the same order and hash", () => {
    assert.equal(readOrderShape(renamed(wire, ['minFill'], 'minfill')), null);
    const back = readOrderShape(reversed(wire));
    assert.ok(back !== null);
    assert.equal(hashOf(back, SET.matching), hashOf(order, SET.matching));
  });

  it("the message's riskAmount renamed is refused; its keys reversed give the digest; its type's fields reordered do not", () => {
    const digest = hashTypedData({ domain: { name: 'Ospex', version: '3', chainId: 137, verifyingContract: SET.matching }, types: ORDER_TYPES, primaryType: 'OspexOrder', message: order });
    const moved = renamed(order, ['riskAmount'], 'stake') as typeof order;
    assert.throws(() => rulesOrderHash(moved, 137, SET.matching));
    assert.throws(() => hashTypedData({ domain: { name: 'Ospex', version: '3', chainId: 137, verifyingContract: SET.matching }, types: ORDER_TYPES, primaryType: 'OspexOrder', message: moved }));
    const backwards = Object.fromEntries(Object.entries(order).reverse()) as typeof order;
    assert.equal(rulesOrderHash(backwards, 137, SET.matching), digest);
    const swapped = { OspexOrder: [ORDER_TYPES.OspexOrder[1], ORDER_TYPES.OspexOrder[0], ...ORDER_TYPES.OspexOrder.slice(2)] };
    assert.notEqual(hashTypedData({ domain: { name: 'Ospex', version: '3', chainId: 137, verifyingContract: SET.matching }, types: swapped, primaryType: 'OspexOrder', message: order }), digest);
  });

  it("the stop message's orderHashes renamed is refused; its keys reversed give the digest; its hashes reversed do not", () => {
    const relay = FROZEN_STOP.relay as Address;
    const message = { account: FROZEN_STOP.message.account as Address, orderHashes: [...FROZEN_STOP.message.orderHashes] as Hex[] };
    const digest = (m: unknown) => hashTypedData({ domain: stopDomain(relay), types: STOP_TYPES, primaryType: 'OspexStop', message: m as typeof message });
    assert.equal(digest(message), FROZEN_STOP.digest);
    assert.throws(() => digest(renamed(message, ['orderHashes'], 'hashes')));
    assert.equal(digest({ orderHashes: message.orderHashes, account: message.account }), FROZEN_STOP.digest);
    assert.notEqual(digest({ ...message, orderHashes: [...message.orderHashes].reverse() }), FROZEN_STOP.digest);
  });

  it("a quote's 201 record whose order has minFill renamed is X4, exit 2; its keys reversed post and end as the clean run", async () => {
    let clean = '';
    await withExample(async (e) => {
      const r = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      assert.equal(r.code, 0, r.out);
      clean = r.out;
    });
    await withExample(async (e) => {
      const base = e.courier.postOrder;
      e.courier.postOrder = (b, h) => withBody(base(b, h), (x) => renamed(x, ['order', 'minFill'], 'minfill'));
      const r = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      assert.equal(r.code, 2);
      assert.ok(r.out.includes(W.X4(lastPostedHash(e) as Hex)), r.out);
      assert.equal(e.courier.orderPosts.length, 1);
    });
    await withExample(async (e) => {
      const base = e.courier.postOrder;
      e.courier.postOrder = (b, h) => withBody(base(b, h), reversed);
      const r = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      assert.equal(r.code, 0);
      assert.equal(r.out, clean);
    });
  });
});

// ── The status and the book ──────────────────────────────────────────────────────────────────────────────────────

describe('probes: the status', () => {
  const statusBody = (): Json => ({ run: null, set: statusSet() });
  for (const [path, to] of [
    [['set'], 'deployment'],
    [['set', 'relay'], 'relayer'],
    [['set', 'chainId'], 'chainID'],
    [['set', 'coinDecimals'], 'decimals'],
  ] as Array<[Path, string]>) {
    it(`a status with ${path.join('.')} renamed to ${to} is X6, before the password`, async () => {
      await withExample(async (e) => {
        e.courier.status = () => ({ status: 200, body: renamed(statusBody(), path, to) });
        const { w, code, out } = await runWith(e, [], quoteArgs(e));
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('GET /v1/status')}\n`), out);
        assert.equal(w.terminal.hiddenReads, 0);
      });
    });
  }
  it('a status with a decimal string where a number belongs, or a number where a decimal string belongs, is X6', async () => {
    for (const set of [{ ...statusSet(), coinDecimals: '6' }, { ...statusSet(), entryId: 2 }]) {
      await withExample(async (e) => {
        e.courier.status = () => ({ status: 200, body: { run: null, set } });
        const { code, out } = await runWith(e, [], quoteArgs(e));
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('GET /v1/status')}\n`), out);
      });
    }
  });
  it("a status with its keys reversed at both levels is the same set: the run is the clean run's", async () => {
    let clean = '';
    await withExample(async (e) => {
      clean = (await runWith(e, [PASSWORD, 'no'], quoteArgs(e))).out;
    });
    await withExample(async (e) => {
      e.courier.status = () => ({ status: 200, body: reversed(statusBody()) });
      const r = await runWith(e, [PASSWORD, 'no'], quoteArgs(e));
      assert.equal(r.code, 1);
      assert.equal(r.out, clean);
    });
  });
});

describe('probes: the book', () => {
  async function bet(e: Example, change: ((b: unknown) => unknown) | null) {
    bookQuote(e);
    if (change !== null) {
      const base = e.courier.book;
      e.courier.book = (q) => withBody(base(q), change);
    }
    return runWith(e, [PASSWORD, 'no'], betArgs(e));
  }
  const probes: Array<Path> = [
    ['sides'],
    ['sides', 'B'],
    ['sides', 'B', 'quotes'],
    ['sides', 'B', 'next'],
    ['block'],
    ['block', 'number'],
    ['gameId'],
    ['market', 'scorer'],
    ['market', 'lineTicks'],
  ];
  for (const path of probes) {
    it(`a book with ${path.join('.')} renamed is X6, with nothing signed`, async () => {
      await withExample(async (e) => {
        const { w, code, out } = await bet(e, (b) => renamed(b, path, `${String(path[path.length - 1])}Renamed`));
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('GET /v1/book')}\n`), out);
        assert.equal(signatures(w), 0);
      });
    });
  }
  for (const field of ['orderHash', 'account', 'positionType', 'oddsTick', 'remaining', 'payable', 'recordNumber']) {
    it(`a book quote with ${field} renamed is X6, with nothing signed`, async () => {
      await withExample(async (e) => {
        const { w, code, out } = await bet(e, (b) => {
          const out = copy(b) as { sides: { B: { quotes: Json[] } } };
          out.sides.B.quotes = out.sides.B.quotes.map((q) => renamed(q, [field], `${field}Renamed`) as Json);
          return out;
        });
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('GET /v1/book')}\n`), out);
        assert.equal(signatures(w), 0);
      });
    });
  }
  it("a book with every object's keys reversed, its quotes in their order, gives the clean screen", async () => {
    let clean = '';
    await withExample(async (e) => {
      const r = await bet(e, null);
      assert.equal(r.code, 1, r.out);
      clean = r.out;
    });
    await withExample(async (e) => {
      const r = await bet(e, reversed);
      assert.equal(r.code, 1);
      assert.equal(r.out, clean);
    });
  });
});

// ── The stop result ──────────────────────────────────────────────────────────────────────────────────────────────

describe('probes: the stop result', () => {
  const STOPPED = exampleQuoteHash();
  async function stop(e: Example, change: ((b: unknown) => unknown) | null, handOff = false) {
    e.courier.serveRecords(STOPPED, [{ status: 200, body: record(STOPPED, 'rest', QUOTE, 'resting') }]);
    e.courier.postStop = (b) => {
      const body = { account: b.account, results: [{ orderHash: STOPPED, status: 'stopped', ...(handOff ? { handOff: { kind: 'taken', txHash: TX } } : {}) }] };
      return { status: 200, body: change === null ? body : change(body) };
    };
    return runWith(e, [PASSWORD, 'yes'], ['stop', MAKER_LABEL, STOPPED, ...keystoresFlag(e)]);
  }
  for (const [path, handOff] of [
    [['results'], false],
    [['account'], false],
    [['results', 0, 'orderHash'], false],
    [['results', 0, 'status'], false],
    [['results', 0, 'handOff'], true],
  ] as Array<[Path, boolean]>) {
    it(`a stop answer with ${path.join('.')} renamed is X6, exit 2`, async () => {
      await withExample(async (e) => {
        const r = await stop(e, null, handOff);
        assert.equal(r.code, 0, r.out);
      });
      await withExample(async (e) => {
        const { code, out } = await stop(e, (b) => renamed(b, path, `${String(path[path.length - 1])}Renamed`), handOff);
        assert.equal(code, 2);
        assert.ok(out.includes(W.X6('POST /v1/stops')), out);
      });
    });
  }
  it("a stop answer with every object's keys reversed reads the same, and its hand-off still shows", async () => {
    for (const handOff of [false, true]) {
      let clean = '';
      await withExample(async (e) => {
        clean = (await stop(e, null, handOff)).out;
      });
      await withExample(async (e) => {
        const r = await stop(e, reversed, handOff);
        assert.equal(r.code, 0);
        assert.equal(r.out, clean);
      });
    }
  });
});

// ── The signpost's decoder ───────────────────────────────────────────────────────────────────────────────────────

describe("probes: the signpost entry's decoder", () => {
  it('an entry answer cut short is X1, before the password; the whole answer passes', async () => {
    const selector = toFunctionSelector('getEntry(uint256)');
    await withExample(async (e) => {
      const { code, out } = await runWith(e, [PASSWORD, 'no'], quoteArgs(e));
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.Q11}
`), out);
    });
    await withExample(async (e) => {
      // The fake answers each request in turn: the intercept marks the entry's read, the reshape cuts its answer.
      let entryRead = false;
      e.chain.intercept = (method, params) => {
        entryRead = method === 'eth_call' && ((params[0] as { data?: string }).data ?? '').startsWith(selector);
        return undefined;
      };
      e.chain.reshape = (_method, body) => {
        const r = body.result;
        return entryRead && typeof r === 'string' ? { ...body, result: r.slice(0, 2 + 64 * 3) } : body;
      };
      const { w, code, out } = await runWith(e, [], quoteArgs(e));
      assert.equal(code, 1, out);
      assert.equal(out, `${W.X1('getEntry')}
`);
      assert.equal(w.terminal.hiddenReads, 0);
      assert.ok(e.chain.requests.some((r) => r.method === 'eth_call' && ((r.params[0] as { data: string }).data ?? '').startsWith(selector)));
    });
  });
});

// ── The node's answers ───────────────────────────────────────────────────────────────────────────────────────────

describe("probes: the node's answers", () => {
  const renameIn = (method: string, path: Path, to: string) => (m: string, body: Json) => (m === method ? (renamed(body, path, to) as Json) : body);
  for (const [method, path, to] of [
    ['eth_chainId', ['result'], 'results'],
    ['eth_getBlockByNumber', ['result', 'hash'], 'blockHash'],
    ['eth_getBlockByNumber', ['result', 'timestamp'], 'time'],
    ['eth_getBlockByNumber', ['result', 'number'], 'height'],
    ['eth_call', ['result'], 'output'],
    ['eth_getCode', ['result'], 'code'],
  ] as Array<[string, Path, string]>) {
    it(`${method} with ${path.join('.')} renamed is X3 for ${method} after two requests, before the password`, async () => {
      await withExample(async (e) => {
        e.chain.reshape = renameIn(method, path, to);
        const { w, code, out } = await runWith(e, [], quoteArgs(e));
        assert.equal(code, 1);
        assert.equal(out, `${W.X3(method)}\n`);
        assert.equal(w.terminal.hiddenReads, 0);
      });
    });
  }
  it("every answer with its objects' keys reversed gives the clean run", async () => {
    let clean = '';
    await withExample(async (e) => {
      clean = (await runWith(e, [PASSWORD, 'yes'], quoteArgs(e))).out;
    });
    await withExample(async (e) => {
      e.chain.reshape = (_m, body) => reversed(body) as Json;
      const r = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      assert.equal(r.code, 0);
      assert.equal(r.out, clean);
    });
  });
  it("a receipt with transactionHash renamed is unresolved, never an outcome: the wait goes on, Ctrl+C is S17; the clean receipt is final", async () => {
    const setup = (e: Example) => {
      e.chain.account(MAKER.address, { pol: 10n ** 18n, coin: 50_000n, allowance: 0n, registered: true, nonce: 4n });
      const mined: bigint[] = [];
      e.chain.onSend = (tx) => {
        const top = e.chain.blocks.get(e.chain.latest)!;
        const b = e.chain.block(top.number + 5n, top.timestamp + 10n);
        e.chain.head(b.number, b.timestamp);
        e.chain.mine(tx, b);
        mined.push(b.number);
      };
      return () => {
        const last = mined[mined.length - 1];
        if (last === undefined || e.chain.finalized >= last) return;
        e.chain.final(last + 7n, e.chain.blocks.get(e.chain.latest)!.timestamp + 14n);
      };
    };
    await withExample(async (e) => {
      const finalize = setup(e);
      const r = await runWith(e, [PASSWORD, 'yes'], ['setup', MAKER_LABEL, ...keystoresFlag(e)], { onSleep: finalize });
      assert.equal(r.code, 0, r.out);
    });
    await withExample(async (e) => {
      const finalize = setup(e);
      e.chain.reshape = (m, body) => (m === 'eth_getTransactionReceipt' && body.result !== null ? (renamed(body, ['result', 'transactionHash'], 'txHash') as Json) : body);
      let sleeps = 0;
      const r = await runWith(e, [PASSWORD, 'yes'], ['setup', MAKER_LABEL, ...keystoresFlag(e)], {
        onSleep: (w) => {
          finalize();
          if (++sleeps === 6) w.controller.abort();
        },
      });
      assert.equal(r.code, 130, r.out);
      assert.equal(rawSends(e), 1);
      const hash = e.chain.sends[0]?.hash as Hex;
      assert.ok(r.out.endsWith(`${W.S17(hash, 'setup')}\n`), r.out);
      assert.equal(/In final block|not registered|reads .* USDC, not/.test(r.out), false);
    });
  });
});

// ── The set-up's shown values ────────────────────────────────────────────────────────────────────────────────────

describe("probes: the set-up's shown values", () => {
  it("the shown values with their keys reversed hold the same signed approval; a wrong value does not", async () => {
    const maker = privateKeyToAccount(MAKER_KEY);
    const data = encodeFunctionData({ abi: FAKE_ABI.COIN, functionName: 'approve', args: [SET.positions, 50_000n] });
    const serialized = await maker.signTransaction({ type: 'eip1559', chainId: 137, to: SET.coin, data, value: 0n, gas: 70_000n, nonce: 4, maxFeePerGas: 61_000_000_000n, maxPriorityFeePerGas: 30_000_000_000n });
    const shown: Shown = { kind: 'approval', from: MAKER.address, to: SET.coin, data, nonce: 4, gas: 70_000n, maxFeePerGas: 61_000_000_000n, maxPriorityFeePerGas: 30_000_000_000n };
    const set = { ...SET } as unknown as BettingSet;
    assert.equal(await signedIsShown(serialized, shown, set), true);
    assert.equal(await signedIsShown(serialized, Object.fromEntries(Object.entries(shown).reverse()) as unknown as Shown, set), true);
    assert.equal(await signedIsShown(serialized, { ...shown, nonce: 5 }, set), false);
  });
});

// ── The keystore ─────────────────────────────────────────────────────────────────────────────────────────────────

describe('probes: the keystore', () => {
  for (const path of [['crypto'], ['crypto', 'ciphertext'], ['crypto', 'kdfparams', 'salt'], ['crypto', 'kdf'], ['crypto', 'mac'], ['version']] as Path[]) {
    it(`a keystore with ${path.join('.')} renamed is U6, with nothing signed`, async () => {
      await withExample(async (e) => {
        await e.keystores.write(MAKER_LABEL, JSON.stringify(renamed(makeKeystore(MAKER_KEY, PASSWORD), path, `${String(path[path.length - 1])}Renamed`)));
        const { w, code, out } = await runWith(e, [PASSWORD], quoteArgs(e));
        assert.equal(code, 1, out);
        assert.ok(out.endsWith(`${W.U6(MAKER_LABEL)}\n`), out);
        assert.equal(signatures(w), 0);
      });
    });
  }
  it("a keystore with every object's keys reversed opens to the same account", async () => {
    let clean = '';
    await withExample(async (e) => {
      clean = (await runWith(e, [PASSWORD, 'no'], quoteArgs(e))).out;
    });
    await withExample(async (e) => {
      await e.keystores.write(MAKER_LABEL, JSON.stringify(reversed(makeKeystore(MAKER_KEY, PASSWORD))));
      const r = await runWith(e, [PASSWORD, 'no'], quoteArgs(e));
      assert.equal(r.code, 1);
      assert.equal(r.out, clean);
    });
  });
});

// ── The courier's source, read as text ───────────────────────────────────────────────────────────────────────────

/** The node at a path inside a top-level constant: a property assignment for a key, an element for an index. */
function nodeAt(source: ts.SourceFile, name: string, path: Path): ts.Node {
  let found: ts.Expression | undefined;
  for (const s of source.statements) {
    if (!ts.isVariableStatement(s)) continue;
    for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) found = d.initializer;
  }
  assert.ok(found !== undefined, name);
  let at: ts.Node = found;
  for (const step of path) {
    let e = at as ts.Expression;
    if (ts.isPropertyAssignment(at)) e = at.initializer;
    while (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
    if (typeof step === 'number') {
      assert.ok(ts.isArrayLiteralExpression(e), `${name}: ${path.join('.')}`);
      at = e.elements[step] as ts.Node;
    } else {
      assert.ok(ts.isObjectLiteralExpression(e), `${name}: ${path.join('.')}`);
      const p = e.properties.find((x) => ts.isPropertyAssignment(x) && (ts.isIdentifier(x.name) || ts.isStringLiteral(x.name)) && x.name.text === step);
      assert.ok(p !== undefined, `${name}: ${path.join('.')}`);
      at = p;
    }
  }
  return at;
}

type FileKey = keyof SourceTexts;

function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

/** The text with one property's key renamed. */
function renameKey(texts: SourceTexts, file: FileKey, name: string, path: Path, to: string): SourceTexts {
  const source = parse(texts[file], file);
  const p = nodeAt(source, name, path) as ts.PropertyAssignment;
  return { ...texts, [file]: splice(texts[file], p.name.getStart(source), p.name.getEnd(), to) };
}

/** The text with one value replaced by other source text. */
function replaceValue(texts: SourceTexts, file: FileKey, name: string, path: Path, to: string): SourceTexts {
  const source = parse(texts[file], file);
  const n = nodeAt(source, name, path);
  const value = ts.isPropertyAssignment(n) ? n.initializer : n;
  return { ...texts, [file]: splice(texts[file], value.getStart(source), value.getEnd(), to) };
}

/** The text with one object literal's properties, or one array's elements, in reverse order. */
function reverseAt(texts: SourceTexts, file: FileKey, name: string, path: Path): SourceTexts {
  const source = parse(texts[file], file);
  let n = path.length === 0 ? nodeAt(source, name, []) : nodeAt(source, name, path);
  if (ts.isPropertyAssignment(n)) n = n.initializer;
  let e = n as ts.Expression;
  while (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
  const items: readonly ts.Node[] = ts.isObjectLiteralExpression(e) ? e.properties : ts.isArrayLiteralExpression(e) ? e.elements : [];
  assert.ok(items.length > 1, `${name}: ${path.join('.')}`);
  const parts = items.map((x) => texts[file].slice(x.getStart(source), x.getEnd()));
  const first = items[0] as ts.Node;
  const last = items[items.length - 1] as ts.Node;
  return { ...texts, [file]: splice(texts[file], first.getStart(source), last.getEnd(), parts.reverse().join(', ')) };
}

/** The text with a top-level function's object member key renamed. */
function renameDomainMember(texts: SourceTexts, file: FileKey, fn: string, member: string, to: string): SourceTexts {
  const at = texts[file].indexOf(`function ${fn}(`);
  assert.ok(at >= 0);
  const key = texts[file].indexOf(`${member}:`, at);
  assert.ok(key > at);
  return { ...texts, [file]: splice(texts[file], key, key + member.length, to) };
}

async function sourceSets(): Promise<Array<{ name: string; texts: SourceTexts }>> {
  const sets = [{ name: 'made from the copies', texts: textsFromCopies() }];
  const dir = process.env.OSPEX_COURIER_DIR;
  if (dir !== undefined && dir !== '') {
    sets.push({
      name: 'the checkout',
      texts: {
        frozen: await readFile(join(dir, 'tests/orders.test.ts'), 'utf8'),
        order: await readFile(join(dir, 'courier/orders/order.ts'), 'utf8'),
        stop: await readFile(join(dir, 'courier/orders/stop.ts'), 'utf8'),
      },
    });
  }
  return sets;
}

describe("probes: the courier's source, read as text", () => {
  it('each named change is drift by its field; each harmless reorder is none', async () => {
    for (const { name, texts } of await sourceSets()) {
      assert.equal(sourceDrift(texts), null, name);
      const differs = (field: string) => ({ kind: 'differs', field });
      const unreadable = (field: string) => ({ kind: 'unreadable', field });
      const cases: Array<[string, SourceTexts, ReturnType<typeof differs>]> = [
        ['FROZEN.order.minFill renamed', renameKey(texts, 'frozen', 'FROZEN', ['order', 'minFill'], 'minfill'), differs('FROZEN.order.minFill')],
        ['FROZEN.digest renamed', renameKey(texts, 'frozen', 'FROZEN', ['digest'], 'dijest'), differs('FROZEN.digest')],
        ['FROZEN_STOP.message.orderHashes renamed', renameKey(texts, 'frozen', 'FROZEN_STOP', ['message', 'orderHashes'], 'hashes'), differs('FROZEN_STOP.message.orderHashes')],
        ['FROZEN.order.oddsTick changed', replaceValue(texts, 'frozen', 'FROZEN', ['order', 'oddsTick'], '201'), differs('FROZEN.order.oddsTick')],
        ['FROZEN.order.riskAmount as a number', replaceValue(texts, 'frozen', 'FROZEN', ['order', 'riskAmount'], '10_000'), differs('FROZEN.order.riskAmount')],
        ['FROZEN_STOP.withAHashChanged changed', replaceValue(texts, 'frozen', 'FROZEN_STOP', ['withAHashChanged'], `'0x${'00'.repeat(32)}'`), differs('FROZEN_STOP.withAHashChanged')],
        ['an ORDER_TYPES field renamed', replaceValue(texts, 'order', 'ORDER_TYPES', ['OspexOrder', 9, 'name'], "'minfill'"), differs('ORDER_TYPES.OspexOrder[9].name')],
        ['the ORDER_TYPES fields reversed', reverseAt(texts, 'order', 'ORDER_TYPES', ['OspexOrder']), differs('ORDER_TYPES.OspexOrder[0].name')],
        ['the stop message hashes reversed', reverseAt(texts, 'frozen', 'FROZEN_STOP', ['message', 'orderHashes']), differs('FROZEN_STOP.message.orderHashes[0]')],
        ['the order domain version changed', replaceDomain(texts, 'order', 'orderDomain', "version: '3'", "version: '4'"), differs('orderDomain.version')],
        ['the stop domain name changed', replaceDomain(texts, 'stop', 'stopDomain', "name: 'Ospex Courier'", "name: 'Ospex'"), differs('stopDomain.name')],
      ];
      for (const [what, changed, expected] of cases) assert.deepEqual(sourceDrift(changed), expected, `${name}: ${what}`);
      const broken: Array<[string, SourceTexts, ReturnType<typeof unreadable>]> = [
        ['the order domain version key renamed', renameDomainMember(texts, 'order', 'orderDomain', 'version', 'versin'), unreadable('orderDomain.version')],
        ['FROZEN.digest an expression', replaceValue(texts, 'frozen', 'FROZEN', ['digest'], 'someName'), unreadable('FROZEN.digest')],
        ['FROZEN_STOP gone', { ...texts, frozen: texts.frozen.replace('const FROZEN_STOP =', 'const FROZEN_GONE =') }, unreadable('FROZEN_STOP')],
        ['a spread in FROZEN.order', replaceValue(texts, 'frozen', 'FROZEN', ['order'], '{ ...base }'), unreadable('FROZEN.order')],
      ];
      for (const [what, changed, expected] of broken) assert.deepEqual(sourceDrift(changed), expected, `${name}: ${what}`);
      for (const [what, changed] of [
        ['FROZEN.order reversed', reverseAt(texts, 'frozen', 'FROZEN', ['order'])],
        ['FROZEN reversed', reverseAt(texts, 'frozen', 'FROZEN', [])],
        ['FROZEN_STOP.message reversed', reverseAt(texts, 'frozen', 'FROZEN_STOP', ['message'])],
        ['an ORDER_TYPES field object reversed', reverseAt(texts, 'order', 'ORDER_TYPES', ['OspexOrder', 0])],
      ] as Array<[string, SourceTexts]>) {
        assert.equal(sourceDrift(changed), null, `${name}: ${what}`);
      }
    }
  });

  it("the nested order read back from a reversed source hashes to FROZEN.digest", () => {
    const texts = reverseAt(textsFromCopies(), 'frozen', 'FROZEN', ['order']);
    const value = constant(parse(texts.frozen, 'frozen'), 'FROZEN').value as { order: Record<string, unknown> };
    const o = value.order;
    const order = {
      account: o.account as Address,
      gameId: o.gameId as bigint,
      scorer: o.scorer as Address,
      lineTicks: o.lineTicks as number,
      positionType: o.positionType as 0 | 1,
      oddsTick: o.oddsTick as number,
      riskAmount: o.riskAmount as bigint,
      nonce: o.nonce as bigint,
      expiry: o.expiry as bigint,
      minFill: o.minFill as bigint,
    };
    assert.deepEqual(Object.keys(o), [...Object.keys(FROZEN.order)].reverse());
    assert.equal(hashOf(order, FROZEN.matching as Address), FROZEN.digest);
  });
});

/** The text with one literal member of a top-level function's returned object replaced. */
function replaceDomain(texts: SourceTexts, file: FileKey, fn: string, from: string, to: string): SourceTexts {
  const at = texts[file].indexOf(`function ${fn}(`);
  const i = texts[file].indexOf(from, at);
  assert.ok(at >= 0 && i > at, `${fn}: ${from}`);
  return { ...texts, [file]: splice(texts[file], i, i + from.length, to) };
}

// ── The rules package's vectors ──────────────────────────────────────────────────────────────────────────────────

describe("probes: the rules package's courier-frozen vectors", () => {
  const require = createRequire(import.meta.url);
  const load = async (name: string): Promise<{ cases: Json[] }> => JSON.parse(await readFile(require.resolve(`@ospex/rules/vectors/${name}.json`), 'utf8')) as { cases: Json[] };
  const frozenIndex = (file: { cases: Json[] }, n: number): number => {
    let seen = -1;
    return file.cases.findIndex((c) => c.source === 'courier-frozen' && ++seen === n);
  };
  it('a renamed field is named; reversed keys are none; a missing case is counted', async () => {
    const orders = await load('orders');
    const stops = await load('stops');
    assert.equal(vectorDrift(orders, stops), null);
    const oi = frozenIndex(orders, 0);
    const si = frozenIndex(stops, 2);
    assert.equal(vectorDrift(renamed(orders, ['cases', String(oi), 'digest'] as Path, 'hash'), stops), 'orders.courier-frozen[0].digest');
    assert.equal(vectorDrift(renamed(orders, ['cases', String(oi), 'typeHash'] as Path, 'typehash'), stops), 'orders.courier-frozen[0].typeHash');
    assert.equal(vectorDrift(renamed(orders, ['cases', String(oi), 'order', 'minFill'] as Path, 'minfill'), stops), 'orders.courier-frozen[0].order.minFill');
    assert.equal(vectorDrift(orders, renamed(stops, ['cases', String(si), 'digest'] as Path, 'hash')), 'stops.courier-frozen[2].digest');
    assert.equal(vectorDrift(reversed(orders), reversed(stops)), null);
    const fewer = { ...stops, cases: stops.cases.filter((_c, i) => i !== si) };
    assert.equal(vectorDrift(orders, fewer), 'stops.courier-frozen (3 cases)');
  });
});

// ── The fixture keys used above are the labelled public test keys ────────────────────────────────────────────────

it('the probes use only the labelled test keys and password', () => {
  assert.equal(privateKeyToAccount(MAKER_KEY).address, MAKER.address);
  assert.equal(PASSWORD, 'a-made-up-password-for-tests');
  assert.equal(rulesOrderHash(exampleQuoteOrder(), 137, SET.matching), hashOf(exampleQuoteOrder(), SET.matching));
  assert.equal(typeof FROZEN.digest, 'string');
});
