// `record`: read-only, the courier alone. It names the order, follows it with --follow, and never signs or reads the
// node.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Hex } from 'viem';
import * as W from '../src/words.js';
import { type Example } from './example.js';
import { record } from './fake-courier.js';
import { exampleQuoteOrder, recordReads, runWith, withExample } from './runs.js';
import type { Reply } from './server.js';

const HASH = `0x${'ab'.repeat(32)}` as Hex;
const TX = `0x${'77'.repeat(32)}` as Hex;
const QUOTE = exampleQuoteOrder() as unknown as Record<string, unknown>;
const BET = { ...QUOTE, positionType: 0, oddsTick: 249, riskAmount: 10_000n, expiry: 1_796_180_742n };

const ok = (body: Record<string, unknown>): Reply => ({ status: 200, body });

async function read(e: Example, replies: Reply[], follow = false) {
  e.courier.serveRecords(HASH, replies);
  const run = await runWith(e, [], ['record', HASH, ...(follow ? ['--follow'] : [])], {}, { env: { OSPEX_COURIER_URL: e.env.OSPEX_COURIER_URL }, tty: false });
  assert.equal(e.chain.requests.length, 0);
  return run;
}

describe('record', () => {
  it('names the order and its state, exit 0; a hash the courier does not hold is R3, exit 1', async () => {
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'rest', QUOTE, 'resting'))]);
      assert.equal(code, 0);
      assert.equal(out, `${W.R1(HASH, 'quote', '431', 'resting')}\n`);
    });
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'take', BET, 'pending', { cross: { state: 'pending', handOffs: 1, txHash: TX } }))]);
      assert.equal(code, 0);
      assert.equal(out, `${W.R1(HASH, 'bet', '431', 'pending')}\n`);
    });
    await withExample(async (e) => {
      const { code, out } = await read(e, []);
      assert.equal(code, 1);
      assert.equal(out, `${W.R3(HASH)}\n`);
    });
  });

  it('a record naming another hash is X4; fields it cannot read are X6; both exit 2', async () => {
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(`0x${'cd'.repeat(32)}`, 'rest', QUOTE, 'resting'))]);
      assert.equal(code, 2);
      assert.equal(out, `${W.X4(HASH)}\n`);
    });
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'rest', { ...QUOTE, oddsTick: 'many' }, 'resting'))]);
      assert.equal(code, 2);
      assert.equal(out, `${W.X6('GET /v1/orders/{hash}')}\n${W.X6Read(HASH)}\n`);
    });
  });

  it('needs only the courier setting, and no terminal', async () => {
    await withExample(async (e) => {
      const { code, out } = await runWith(e, [], ['record', HASH], {}, { env: {}, tty: false });
      assert.equal(code, 1);
      assert.equal(out, `${W.A1('OSPEX_COURIER_URL')}\n`);
    });
  });

  it('--follow on a quote ends when the record ends: R2, exit 0', async () => {
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'rest', QUOTE, 'resting')), ok(record(HASH, 'rest', QUOTE, 'filled', { ended: 'filled' }))], true);
      assert.equal(code, 0, out);
      assert.ok(out.endsWith(`filled.\n${W.R2('filled')}\n`), out);
    });
  });

  it('--follow on a bet keeps its codes: confirmed 0, another end 1, unknown 2 with B19', async () => {
    for (const [state, exit] of [
      ['confirmed', 0],
      ['reverted', 1],
      ['refused', 1],
    ] as const) {
      await withExample(async (e) => {
        const last = state === 'refused' ? { verdict: { code: 'EXPIRED' } } : { cross: { state, handOffs: 1, txHash: TX } };
        const { code, out } = await read(e, [ok(record(HASH, 'take', BET, 'queued', { turn: 'checking' })), ok(record(HASH, 'take', BET, state, last))], true);
        assert.equal(code, exit, out);
        assert.ok(out.endsWith(`${W.R2(state)}\n`), out);
      });
    }
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'take', BET, 'queued', { turn: 'checking' })), ok(record(HASH, 'take', BET, 'unknown', { cross: { state: 'unknown', handOffs: 1 } }))], true);
      assert.equal(code, 2, out);
      assert.ok(out.endsWith(`${W.B19(HASH)}\n`), out);
      assert.equal(recordReads(e, HASH), 2);
    });
  });

  it('--follow stops at X4 when a later read changes the role or a field', async () => {
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'rest', QUOTE, 'resting')), ok(record(HASH, 'rest', { ...QUOTE, riskAmount: '1' }, 'resting'))], true);
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.X4(HASH)}\n`), out);
    });
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'take', BET, 'queued', { turn: 'waiting' })), ok({ ...record(HASH, 'rest', BET, 'resting') })], true);
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.X4(HASH)}\n`), out);
    });
  });

  it('--follow: a read that fails both requests is X3b with the read line, exit 2, and nothing more is read', async () => {
    await withExample(async (e) => {
      const { code, out } = await read(e, [ok(record(HASH, 'rest', QUOTE, 'resting')), { drop: true }, { drop: true }, ok(record(HASH, 'rest', QUOTE, 'filled', { ended: 'filled' }))], true);
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.X3b('GET /v1/orders/{hash}')}\n${W.X3bRead(HASH)}\n`), out);
      assert.equal(recordReads(e, HASH), 3);
    });
  });

  it('--follow: Ctrl+C is B18, exit 130', async () => {
    await withExample(async (e) => {
      e.courier.serveRecords(HASH, [ok(record(HASH, 'rest', QUOTE, 'resting'))]);
      const { code, out } = await runWith(e, [], ['record', HASH, '--follow'], { onSleep: (w) => recordReads(e, HASH) >= 3 && w.controller.abort() }, { tty: false });
      assert.equal(code, 130);
      assert.ok(out.endsWith(`${W.B18(HASH)}\n`), out);
    });
  });
});
