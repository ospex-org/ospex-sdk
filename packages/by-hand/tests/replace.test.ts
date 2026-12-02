// A second bet in one run: offered only after a refusal of the bet's own clock, or a lapse or a not-sent Cross closed
// before the hand-off gate, with nothing in the run's history showing it may have been sent, and only after a final
// block at or past its end shows it unfilled. Each eligible case sits beside the ones that are not.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toFunctionSelector, type Hex } from 'viem';
import * as W from '../src/words.js';
import { PASSWORD, type Example } from './example.js';
import { afterYesBlock, betArgs, bookQuote, finalPastEnd, movingHead, runWith, scriptBets, signatures, withExample, type Step } from './runs.js';
import type { Typed } from './world.js';

const TX = `0x${'77'.repeat(32)}` as Hex;
const CONFIRMED: Step = { state: 'confirmed', cross: { state: 'confirmed', handOffs: 1, txHash: TX } };
const FILLED_RISK = toFunctionSelector('s_filledRisk(bytes32)');
const GET_ORDER_HASH = toFunctionSelector('getOrderHash((address,uint256,address,int32,uint8,uint16,uint256,uint256,uint256,uint256))');

/** The first bet ends as `first` says; any second bet is confirmed. */
async function replaceRun(e: Example, first: Step[], typed: Typed[] = [PASSWORD, 'yes', 'yes'], filled?: (h: Hex) => bigint) {
  bookQuote(e);
  const hashes = scriptBets(e, (n) => (n === 0 ? first : [CONFIRMED]));
  const proof = finalPastEnd(e, filled);
  const run = await runWith(e, typed, betArgs(e), { onTrace: movingHead(e), onSleep: (w) => proof(w) });
  return { ...run, hashes };
}

const eligible: Array<{ name: string; steps: Step[]; said: string }> = [
  { name: 'refused for its expiry: EXPIRED, with no Cross', steps: [{ state: 'refused', verdict: { code: 'EXPIRED' } }], said: W.B13Code('EXPIRED') },
  { name: 'refused for its expiry: EXPIRY_TOO_FAR, with no Cross', steps: [{ state: 'refused', verdict: { code: 'EXPIRY_TOO_FAR' } }], said: W.B13Code('EXPIRY_TOO_FAR') },
  { name: 'lapsed, with no Cross', steps: [{ state: 'lapsed', verdict: { code: 'BET_LAPSED' } }], said: W.B13State('lapsed') },
  {
    name: 'not sent, stopped at the gate, no hand-off',
    steps: [{ state: 'not sent', cross: { state: 'not sent', handOffs: 0, reason: 'STOPPED_AT_GATE' } }],
    said: W.B13State('not sent'),
  },
  {
    name: 'not sent, the courier restarted, no hand-off',
    steps: [{ state: 'not sent', cross: { state: 'not sent', handOffs: 0, reason: 'COURIER_RESTARTED' } }],
    said: W.B13State('not sent'),
  },
];

const ineligible: Array<{ name: string; steps: Step[] }> = [
  { name: 'refused for another reason', steps: [{ state: 'refused', verdict: { code: 'STAKE_NOT_IN_LOTS' } }] },
  { name: 'refused for its expiry, with a Cross', steps: [{ state: 'refused', verdict: { code: 'EXPIRED' }, cross: { state: 'not sent', handOffs: 0, reason: 'STOPPED_AT_GATE' } }] },
  { name: 'lapsed, with a Cross', steps: [{ state: 'lapsed', verdict: { code: 'BET_LAPSED' }, cross: { state: 'not sent', handOffs: 0, reason: 'STOPPED_AT_GATE' } }] },
  { name: 'not sent for a reason after the gate', steps: [{ state: 'not sent', cross: { state: 'not sent', handOffs: 0, reason: 'NODE_REFUSED' } }] },
  { name: 'not sent after a hand-off', steps: [{ state: 'not sent', cross: { state: 'not sent', handOffs: 1, reason: 'STOPPED_AT_GATE' } }] },
  { name: 'not sent with a transaction hash', steps: [{ state: 'not sent', cross: { state: 'not sent', handOffs: 0, reason: 'STOPPED_AT_GATE', txHash: TX } }] },
  { name: 'not sent with a recorded answer', steps: [{ state: 'not sent', cross: { state: 'not sent', handOffs: 0, reason: 'STOPPED_AT_GATE', answer: { code: -32000 } } }] },
  { name: 'not sent with no reason', steps: [{ state: 'not sent', cross: { state: 'not sent', handOffs: 0 } }] },
  { name: 'reverted', steps: [{ state: 'reverted', cross: { state: 'reverted', handOffs: 1, txHash: TX } }] },
  { name: 'expired unmined', steps: [{ state: 'expired unmined', cross: { state: 'expired unmined', handOffs: 1, txHash: TX } }] },
  { name: 'stopped', steps: [{ state: 'stopped' }] },
];

describe('the replacement bet', () => {
  for (const c of eligible) {
    it(`${c.name}: after the final-block proof and a second yes, a second bet with its own 30 seconds`, async () => {
      await withExample(async (e) => {
        const { w, code, out, hashes } = await replaceRun(e, c.steps);
        assert.equal(code, 0, out);
        assert.equal(signatures(w), 2);
        assert.equal(e.courier.orderPosts.length, 2);
        const [first, second] = e.courier.orderPosts.map((p) => p.order);
        assert.equal(first!.expiry, (afterYesBlock(0).time + 30n).toString());
        assert.equal(second!.expiry, (afterYesBlock(1).time + 30n).toString());
        assert.notEqual(hashes[0], hashes[1]);
        const final = e.chain.blocks.get(e.chain.finalized)!;
        assert.ok(
          out.includes(
            [
              c.said,
              W.B13Proof,
              W.B14('9:05:42 PM CST'),
              W.B15(final.number.toLocaleString('en-US'), '9:05:50 PM CST', '0'),
              '',
              W.B1,
            ].join('\n'),
          ),
          out,
        );
        assert.ok(out.includes(`${W.B16}\nyes\n`), out);
        // The proof read the refused bet's fill at that final block's own hash.
        const fill = e.chain.requests.filter((r) => r.method === 'eth_call' && (r.params[0] as { data: string }).data.startsWith(FILLED_RISK));
        assert.equal(fill.length, 1);
        assert.deepEqual(fill[0]!.params[1], { blockHash: final.hash, requireCanonical: true });
      });
    });
  }

  for (const c of ineligible) {
    it(`${c.name}: the bet's end, exit 1, no second signature`, async () => {
      await withExample(async (e) => {
        const { w, code, out } = await replaceRun(e, c.steps);
        assert.equal(signatures(w), 1);
        assert.equal(e.courier.orderPosts.length, 1);
        assert.equal(out.includes(W.B14('9:05:42 PM CST')), false);
        assert.equal(code, 1, out);
        assert.ok(out.endsWith(`${W.B12((c.steps[0] as { state: string }).state)}\n`), out);
      });
    });
  }

  it('a door refusal for its expiry, with the courier holding no record, is proved and replaced', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      const accept = scriptBets(e, () => [CONFIRMED]);
      let posts = 0;
      const confirm = e.courier.postOrder;
      e.courier.postOrder = (body, hash) => (posts++ === 0 ? { status: 400, body: { code: 'EXPIRED' } } : confirm(body, hash));
      const proof = finalPastEnd(e);
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e), { onTrace: movingHead(e), onSleep: (x) => proof(x) });
      assert.equal(code, 0, out);
      assert.equal(signatures(w), 2);
      assert.ok(out.includes(`${W.B13Code('EXPIRED')}\n${W.B13Proof}\n${W.B14('9:05:42 PM CST')}\n`), out);
      void accept;
    });
  });

  it('after the proof, only the new bet is named, and only once posted: Ctrl+C and an error, before and after the new POST', async () => {
    await withExample(async (e) => {
      const { w, code, out } = await replaceRun(e, [{ state: 'refused', verdict: { code: 'EXPIRED' } }], [PASSWORD, 'yes', { ctrlC: true }]);
      assert.equal(signatures(w), 1);
      assert.equal(e.courier.orderPosts.length, 1);
      assert.equal(code, 130);
      assert.ok(out.endsWith(`${W.B16}\n`), out);
    });
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [{ state: 'refused', verdict: { code: 'EXPIRED' } }]);
      const proof = finalPastEnd(e);
      let checks = 0;
      e.chain.intercept = (method, params) =>
        method === 'eth_call' && (params[0] as { data: string }).data.startsWith(GET_ORDER_HASH) && ++checks === 2
          ? { error: { code: 3, message: 'execution reverted', data: '0xdeadbeef' } }
          : undefined;
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e), { onTrace: movingHead(e), onSleep: (x) => proof(x) });
      assert.equal(signatures(w), 2);
      assert.equal(e.courier.orderPosts.length, 1);
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.E1}\n`), out);
    });
    await withExample(async (e) => {
      bookQuote(e);
      const hashes = scriptBets(e, (n) => (n === 0 ? [{ state: 'refused', verdict: { code: 'EXPIRED' } }] : [{ state: 'queued', turn: 'waiting' }]));
      const proof = finalPastEnd(e);
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e), {
        onTrace: movingHead(e),
        onSleep: (x) => {
          proof(x);
          if (e.courier.orderPosts.length === 2) x.controller.abort();
        },
      });
      assert.equal(signatures(w), 2);
      assert.equal(e.courier.orderPosts.length, 2);
      assert.equal(code, 130);
      assert.ok(out.endsWith(`${W.B18(hashes[1]!)}\n`), out);
    });
    await withExample(async (e) => {
      bookQuote(e);
      const hashes = scriptBets(e, (n) => (n === 0 ? [{ state: 'refused', verdict: { code: 'EXPIRED' } }] : [{ status: 404, body: { code: 'UNKNOWN_ORDER' } }]));
      const proof = finalPastEnd(e);
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e), { onTrace: movingHead(e), onSleep: (x) => proof(x) });
      assert.equal(signatures(w), 2);
      assert.equal(e.courier.orderPosts.length, 2);
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.E1}\n${W.E1Order(hashes[1]!)}\n`), out);
    });
  });

  it('after the proof, anything but yes signs nothing more', async () => {
    await withExample(async (e) => {
      const { w, code, out } = await replaceRun(e, [{ state: 'refused', verdict: { code: 'EXPIRED' } }], [PASSWORD, 'yes', 'y']);
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.B16}\ny\n${W.Q11}\n`), out);
      assert.equal(signatures(w), 1);
    });
  });

  it('a POST with no answer is never replaced, even with the chain past its end and nothing filled', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      e.courier.postOrder = () => ({ drop: true });
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e), {
        onTrace: (x, ev) => {
          movingHead(e)(x, ev);
          if (ev === 'post') e.chain.final(98_321_700n, 1_796_181_000n);
        },
      });
      assert.equal(signatures(w), 1);
      assert.equal(code, 2);
      assert.match(out, /The bet may be on record\. Do not sign another bet\. Read its record: ospex-by-hand record 0x[0-9a-f]{64}\n$/);
      assert.equal(w.terminal.listeners, 0);
    });
  });

  it('a refused bet that shows a fill at the final block is X5: no second signature', async () => {
    await withExample(async (e) => {
      const { w, code, out } = await replaceRun(e, [{ state: 'refused', verdict: { code: 'EXPIRED' } }], [PASSWORD, 'yes', 'yes'], () => 100n);
      assert.equal(signatures(w), 1);
      assert.equal(code, 1, out);
      const final = e.chain.blocks.get(e.chain.finalized)!;
      assert.ok(out.endsWith(`${W.B14('9:05:42 PM CST')}\n${W.X5(final.number.toLocaleString('en-US'), '0.0001')}\n`), out);
    });
  });

  it('a send seen earlier in the run blocks the replacement, though the last record alone would allow it', async () => {
    const restarted: Step = { state: 'not sent', cross: { state: 'not sent', handOffs: 0, reason: 'COURIER_RESTARTED' } };
    await withExample(async (e) => {
      const { w, code, out } = await replaceRun(e, [{ state: 'sent', cross: { state: 'sent', handOffs: 1, txHash: TX } }, restarted]);
      assert.equal(signatures(w), 1);
      assert.equal(e.courier.orderPosts.length, 1);
      assert.equal(out.includes(W.B16), false);
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.B12('not sent')}\n`), out);
    });
    await withExample(async (e) => {
      const { w, code } = await replaceRun(e, [restarted]);
      assert.equal(code, 0);
      assert.equal(signatures(w), 2);
    });
  });

  it('the proof waits for the final block, not the latest: no offer while only the latest is past the end', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, (n) => (n === 0 ? [{ state: 'refused', verdict: { code: 'EXPIRED' } }] : [CONFIRMED]));
      let waiting = 0;
      let offeredEarly = false;
      const end = afterYesBlock(0).time + 30n;
      const head = movingHead(e);
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e), {
        onTrace: (x, ev) => {
          head(x, ev);
          const finalTime = e.chain.blocks.get(e.chain.finalized)!.timestamp;
          if (ev === 'sign' && x.trace.filter((t) => t === 'sign').length > 1 && finalTime < end) offeredEarly = true;
        },
        onSleep: (x) => {
          if (!x.screen().includes('Waiting for a final block')) return;
          const finalTime = e.chain.blocks.get(e.chain.finalized)!.timestamp;
          if (finalTime < end && (x.screen().includes('Final block') || x.trace.filter((t) => t === 'sign').length > 1)) offeredEarly = true;
          waiting++;
          if (waiting < 4) e.chain.head(98_321_700n + BigInt(waiting), end + 100n);
          else if (finalTime < end) e.chain.final(98_321_650n, end + 8n);
        },
      });
      assert.equal(code, 0, out);
      assert.equal(offeredEarly, false);
      assert.ok(waiting >= 4);
      const fill = e.chain.requests.filter((r) => r.method === 'eth_call' && (r.params[0] as { data: string }).data.startsWith(FILLED_RISK));
      assert.equal(fill.length, 1);
      assert.deepEqual(fill[0]!.params[1], { blockHash: e.chain.blocks.get(98_321_650n)!.hash, requireCanonical: true });
      assert.ok(out.includes(W.B15('98,321,650', '9:05:50 PM CST', '0')), out);
      assert.equal(signatures(w), 2);
    });
  });

  it("a final block whose hash changes under the proof is read again: no offer until one read holds together", async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, (n) => (n === 0 ? [{ state: 'refused', verdict: { code: 'EXPIRED' } }] : [CONFIRMED]));
      const proof = finalPastEnd(e);
      let reorged = false;
      e.chain.intercept = (method, params) => {
        if (method !== 'eth_call' || reorged) return undefined;
        if (!(params[0] as { data: string }).data.startsWith(FILLED_RISK)) return undefined;
        // Answer zero at the hash asked for, then change that block's hash before the tool reads it again.
        reorged = true;
        e.chain.reorg(e.chain.finalized);
        return { result: `0x${'00'.repeat(32)}` };
      };
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e), { onTrace: movingHead(e), onSleep: (x) => proof(x) });
      assert.equal(code, 0, out);
      const fill = e.chain.requests.filter((r) => r.method === 'eth_call' && (r.params[0] as { data: string }).data.startsWith(FILLED_RISK));
      assert.equal(fill.length, 2);
      const final = e.chain.blocks.get(e.chain.finalized)!;
      assert.notDeepEqual(fill[0]!.params[1], fill[1]!.params[1]);
      assert.deepEqual(fill[1]!.params[1], { blockHash: final.hash, requireCanonical: true });
      assert.equal(out.split('\n').filter((l) => l.startsWith('Final block')).length, 1);
      assert.equal(signatures(w), 2);
    });
  });
});
