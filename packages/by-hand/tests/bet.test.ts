// The bet command against the fakes: its expiry and nonce, the order of the password and the build, the book's
// estimate and prices, the game and account checks, and the answers to its POST. Every refusal sits beside the input
// that passes.

import './guard.js';
import { since, touches } from './observe.js';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { packNonce } from '@ospex/rules';
import { estimate } from '../src/bet.js';
import * as W from '../src/words.js';
import { BETTOR, BETTOR_LABEL, PASSWORD, START, type Example } from './example.js';
import { record, wireQuote } from './fake-courier.js';
import { BOOK_QUOTE, betArgs, bookQuote, go, scriptBets, signatures, withExample } from './runs.js';
import { BETTOR_KEY, MAKER } from './keys.js';
import { keystoreText } from './keystore-maker.js';

const TX = `0x${'77'.repeat(32)}`;
const CONFIRMED = { state: 'confirmed', cross: { state: 'confirmed', handOffs: 1, txHash: TX } };

/** Runs the example bet with a password and a yes; the after-yes block is 98,321,590 at 1796180712 unless moved. */
async function runBet(e: Example, options: Parameters<Example['world']>[1] = {}, typed: Parameters<Example['world']>[0] = [PASSWORD, 'yes'], argv?: string[]) {
  const onTrace = options.onTrace;
  const w = e.world(typed, {
    ...options,
    onTrace: (ev) => {
      if (ev === 'read-after-yes') e.chain.head(98_321_590n, 1_796_180_712n);
      onTrace?.(ev);
    },
  });
  const code = await go(w, argv ?? betArgs(e));
  return { w, code, out: w.screen() };
}

describe('bet', () => {
  it('signs with the expiry of the block read after the yes plus exactly 30 seconds, never the machine clock', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [CONFIRMED]);
      // The machine clock is hours away from the chain's, and not on a whole second.
      const { w, code, out } = await runBet(e, { startMs: 1_796_190_000_123 });
      assert.equal(code, 0, out);
      assert.equal(signatures(w), 1);
      const order = e.courier.orderPosts[0]!.order;
      assert.equal(order.expiry, '1796180742');
      assert.equal(order.nonce, packNonce(0n, 0, 1_796_180_712n).toString());
      assert.ok(out.includes(`${W.B9('98,321,590', 'Tue 12/1 9:05:12 PM CST', '9:05:42 PM CST', '1796180742')}\n`), out);
    });
  });

  it('takes the floor for the order number where it is larger, and still ends 30 seconds after the block', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [CONFIRMED]);
      e.chain.accounts.get(BETTOR.address.toLowerCase())!.floor = 1_796_181_000n;
      const { code, out } = await runBet(e);
      assert.equal(code, 0, out);
      const order = e.courier.orderPosts[0]!.order;
      assert.equal(order.nonce, packNonce(0n, 0, 1_796_181_000n).toString());
      assert.equal(order.expiry, '1796180742');
    });
  });

  it('asks for the password and unlocks before anything is built, and reads the block only after the yes', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [CONFIRMED]);
      const { w, code } = await runBet(e);
      assert.equal(code, 0);
      assert.deepEqual(w.trace, ['prompt', 'unlock', 'build', 'read-after-yes', 'sign', 'post']);
    });
  });

  it('asks at the hidden prompt even when a password is set in the environment', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [CONFIRMED]);
      const w = e.world([PASSWORD, 'yes'], {
        env: { ...e.env, ETH_PASSWORD: PASSWORD },
        onTrace: (ev) => {
          if (ev === 'read-after-yes') e.chain.head(98_321_590n, 1_796_180_712n);
        },
      });
      const code = await go(w, betArgs(e));
      assert.equal(w.terminal.hiddenReads, 1);
      assert.equal(w.trace.filter((t) => t === 'prompt').length, 1);
      assert.equal(code, 0);
    });
  });

  it('asks for the password and unlocks before anything is built, with a keystore that names its address too', async () => {
    await withExample(async (e) => {
      await e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, PASSWORD, { address: BETTOR.address.slice(2).toLowerCase() }));
      bookQuote(e);
      scriptBets(e, () => [CONFIRMED]);
      const { w, code } = await runBet(e);
      assert.deepEqual(w.trace.slice(0, 3), ['prompt', 'unlock', 'build']);
      assert.deepEqual(w.trace, ['prompt', 'unlock', 'build', 'read-after-yes', 'sign', 'post']);
      assert.equal(code, 0);
    });
  });

  it('asks at the hidden prompt and never opens a password file named in the environment', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'by-hand-password-'));
    const file = join(folder, 'password.txt');
    await writeFile(file, PASSWORD);
    try {
      await withExample(async (e) => {
        bookQuote(e);
        scriptBets(e, () => [CONFIRMED]);
        const mark = touches.length;
        const w = e.world([PASSWORD, 'yes'], {
          env: { ...e.env, OSPEX_PASSWORD_FILE: file, ETH_PASSWORD_FILE: file },
          onTrace: (ev) => {
            if (ev === 'read-after-yes') e.chain.head(98_321_590n, 1_796_180_712n);
          },
        });
        const code = await go(w, betArgs(e));
        assert.deepEqual(
          since(mark).filter((t) => t.target.includes('password')),
          [],
        );
        assert.equal(w.terminal.hiddenReads, 1);
        assert.equal(code, 0);
        // The one file the run reads is the keystore.
        assert.deepEqual(
          since(mark).map((t) => `${t.kind} ${t.target}`),
          [`read ${join(e.keystores.path, BETTOR_LABEL)}`],
        );
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('anything but exactly yes signs nothing and posts nothing; yes signs once', async () => {
    for (const answer of ['y', 'Y', 'yes!', 'ok']) {
      await withExample(async (e) => {
        bookQuote(e);
        const { w, code, out } = await runBet(e, {}, [PASSWORD, answer]);
        assert.equal(signatures(w), 0);
        assert.equal(e.courier.orderPosts.length, 0);
        assert.equal(w.trace.includes('read-after-yes'), false);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.B8}\n${answer}\n${W.Q11}\n`), out);
      });
    }
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [CONFIRMED]);
      const { w, code } = await runBet(e);
      assert.equal(code, 0);
      assert.equal(signatures(w), 1);
      assert.equal(e.courier.orderPosts.length, 1);
    });
  });

  describe('the book', () => {
    it('skips a quote too small to fill 100 units and goes on: 9983 of 10000 fill against the second, to win 14900', () => {
      assert.deepEqual(
        estimate(
          [
            { oddsTick: 167, payable: 100n },
            { oddsTick: 167, payable: 30_000n },
          ],
          10_000n,
        ),
        { filled: 9_983n, win: 14_900n, worstTick: 167 },
      );
    });

    it('fills across quotes and names the worst tick filled; stops when under 100 units are left', () => {
      assert.deepEqual(
        estimate(
          [
            { oddsTick: 150, payable: 200n },
            { oddsTick: 160, payable: 100_000n },
            { oddsTick: 170, payable: 100_000n },
          ],
          200n,
        ),
        { filled: 100n, win: 200n, worstTick: 150 },
      );
      assert.deepEqual(estimate([{ oddsTick: 150, payable: 200n }, { oddsTick: 160, payable: 100_000n }], 300n), { filled: 280n, win: 500n, worstTick: 160 });
      assert.deepEqual(estimate([{ oddsTick: 167, payable: 50n }], 10_000n), { filled: 0n, win: 0n, worstTick: null });
    });

    it('prints the estimate in the screen order: B20, B21, B5, its remainder, B6, B7', async () => {
      await withExample(async (e) => {
        e.courier.quotes.B = [
          wireQuote({ orderHash: `0x${'61'.repeat(32)}`, account: MAKER.address, positionType: 1, oddsTick: 167, remaining: 100n, payable: 100n, recordNumber: 1 }),
          wireQuote({ orderHash: `0x${'62'.repeat(32)}`, account: MAKER.address, positionType: 1, oddsTick: 167, remaining: 30_000n, payable: 30_000n, recordNumber: 2 }),
        ];
        const { out } = await runBet(e, {}, [PASSWORD, 'no']);
        assert.ok(
          out.includes(
            [
              W.B4('98,321,581', '+149', '0.0001'),
              W.B20('+149'),
              W.B21('+149'),
              W.B5('0.009983', '0.0149', 'Portland Trail Blazers'),
              W.B5Rest('0.000017'),
              W.B6,
              W.B7,
            ].join('\n'),
          ),
          out,
        );
      });
    });

    it('when nothing can fill, B20 is the first meeting quote, as a reference', async () => {
      await withExample(async (e) => {
        bookQuote(e, { payable: 50n });
        const { out } = await runBet(e, {}, [PASSWORD, 'no']);
        assert.ok(out.includes([W.B20('+149'), W.B21('+149'), W.B5('0', '0', 'Portland Trail Blazers'), W.B5Rest('0.01'), W.B6].join('\n')), out);
      });
    });

    it('a book that holds no quote for the team is K8b; one that does goes on', async () => {
      await withExample(async (e) => {
        const { w, code, out } = await runBet(e, {}, [PASSWORD]);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.K8b('Portland Trail Blazers')}\n`), out);
        assert.equal(signatures(w), 0);
      });
    });

    it('a price no quote meets is K8, naming what to type; typing it goes on', async () => {
      await withExample(async (e) => {
        bookQuote(e);
        const { w, code, out } = await runBet(e, {}, [PASSWORD], betArgs(e, [], '+150'));
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.K8('Portland Trail Blazers', '+150', '+149', '+149')}\n`), out);
        assert.equal(signatures(w), 0);
      });
      await withExample(async (e) => {
        bookQuote(e);
        const { out } = await runBet(e, {}, [PASSWORD, 'no'], betArgs(e, ['--odds', 'decimal'], '2.50'));
        assert.ok(out.endsWith(`${W.K8('Portland Trail Blazers', '2.50', '2.492', '2.49')}\n`), out);
      });
      await withExample(async (e) => {
        bookQuote(e);
        const { out } = await runBet(e, {}, [PASSWORD, 'no'], betArgs(e, ['--odds', 'decimal'], '2.49'));
        assert.ok(out.includes(W.B20('2.492')), out);
      });
    });

    it('a book page with a quote for the wrong side is X6', async () => {
      await withExample(async (e) => {
        e.courier.quotes.B = [wireQuote({ orderHash: BOOK_QUOTE, account: MAKER.address, positionType: 0, oddsTick: 167, remaining: 1n, payable: 1n, recordNumber: 1 })];
        const { code, out } = await runBet(e, {}, [PASSWORD]);
        assert.equal(code, 2);
        assert.ok(out.endsWith(`${W.X6('GET /v1/book')}\n`), out);
      });
    });
  });

  describe('the game and account checks', () => {
    it('a stake above the taking cap is K7; the cap itself, or a lifted cap, goes on', async () => {
      await withExample(async (e) => {
        bookQuote(e);
        const { code, out } = await runBet(e, {}, [PASSWORD], betArgs(e, [], '+149', '0.0101'));
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.K7('0.01')}\n`), out);
      });
      await withExample(async (e) => {
        bookQuote(e);
        e.chain.capLifted = true;
        const { out } = await runBet(e, {}, [PASSWORD, 'no'], betArgs(e, [], '+149', '0.0101'));
        assert.ok(out.includes(W.B1), out);
      });
    });

    it('a game whose bets close one second after the latest block is K3b; two seconds goes on', async () => {
      const closes = START + 10_800n;
      await withExample(async (e) => {
        bookQuote(e);
        e.chain.head(98_330_000n, closes - 1n);
        const { code, out } = await runBet(e, {}, [PASSWORD]);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.K3b('431', 'Wed 12/2 1:00 AM CST')}\n`), out);
      });
      await withExample(async (e) => {
        bookQuote(e);
        e.chain.head(98_330_000n, closes - 2n);
        const { out } = await runBet(e, {}, [PASSWORD, 'no']);
        assert.ok(out.includes(W.B1), out);
      });
    });
  });

  describe('the answers to the POST', () => {
    it('a busy answer is posted once more, identically, two seconds later', async () => {
      for (const [status, code] of [
        [503, 'QUEUE_FULL'],
        [503, 'NOT_TAKING_BETS'],
        [503, 'NODE_UNUSABLE'],
        [503, 'CHAIN_UNREACHABLE'],
        [429, 'RATE_LIMIT_EXCEEDED'],
      ] as const) {
        await withExample(async (e) => {
          bookQuote(e);
          const hashes = scriptBets(e, () => [CONFIRMED]);
          const accept = e.courier.postOrder;
          let posts = 0;
          e.courier.postOrder = (body, hash) => (posts++ === 0 ? { status, body: { code } } : accept(body, hash));
          const waits: number[] = [];
          const { w, code: exit, out } = await runBet(e, { onSleep: (ms) => waits.push(ms) });
          assert.equal(exit, 0, out);
          assert.equal(signatures(w), 1);
          const bodies = e.courier.received.filter((r) => r.method === 'POST').map((r) => r.body);
          assert.equal(bodies.length, 2);
          assert.equal(bodies[0], bodies[1]);
          assert.equal(waits[0], 2000);
          assert.equal(hashes.length, 1);
        });
      }
    });

    it('a refusal that is not busy is not posted again: B13 and the proof line, exit 1', async () => {
      for (const [status, code] of [
        [400, 'STAKE_NOT_IN_LOTS'],
        [503, 'COURIER_FAULT'],
        [429, 'QUEUE_FULL'],
      ] as const) {
        await withExample(async (e) => {
          bookQuote(e);
          e.courier.postOrder = () => ({ status, body: { code } });
          const { w, code: exit, out } = await runBet(e);
          assert.equal(exit, 1, out);
          assert.ok(out.endsWith(`${W.B13Code(code)}\n${W.B13Proof}\n`), out);
          assert.equal(e.courier.orderPosts.length, 1);
          assert.equal(signatures(w), 1);
        });
      }
    });

    it('a busy answer twice, then the courier holding no record, is not a new signature until the final-block proof', async () => {
      await withExample(async (e) => {
        bookQuote(e);
        e.courier.postOrder = () => ({ status: 503, body: { code: 'QUEUE_FULL' } });
        // The final block never reaches the end: the proof waits, and Ctrl+C ends the wait.
        let sleeps = 0;
        const w = e.world([PASSWORD, 'yes'], {
          onTrace: (ev) => {
            if (ev === 'read-after-yes') e.chain.head(98_321_590n, 1_796_180_712n);
          },
          onSleep: () => {
            if (++sleeps === 5) w.controller.abort();
          },
        });
        const code = await go(w, betArgs(e));
        const out = w.screen();
        assert.equal(code, 130, out);
        assert.ok(out.endsWith(`${W.B14('9:05:42 PM CST')}\n${W.B18(e.courier.orderPosts.length > 0 ? (w.screen().match(/order hash {4}(0x[0-9a-f]{64})/)?.[1] as string) : '')}\n`), out);
        assert.ok(out.includes(`${W.B13Code('QUEUE_FULL')}\n${W.B13Proof}\n${W.B14('9:05:42 PM CST')}\n`), out);
        assert.equal(signatures(w), 1);
        assert.equal(e.courier.orderPosts.length, 2);
      });
    });

    it('no answer is B17, exit 2: one signature, one POST', async () => {
      await withExample(async (e) => {
        bookQuote(e);
        e.courier.postOrder = () => ({ drop: true });
        const { w, code, out } = await runBet(e);
        assert.equal(code, 2);
        assert.match(out, /The courier's answer did not arrive\. The bet may be on record\. Do not sign another bet\. Read its record: ospex-by-hand record 0x[0-9a-f]{64}\n$/);
        assert.equal(signatures(w), 1);
        assert.equal(e.courier.orderPosts.length, 1);
      });
    });

    it('200: the courier had it already: B10Had, then its record is followed', async () => {
      await withExample(async (e) => {
        bookQuote(e);
        scriptBets(e, () => [CONFIRMED]);
        e.courier.postOrder = (body, hash) => {
          e.courier.serveRecords(hash, [{ status: 200, body: record(hash, 'take', body.order, 'confirmed', { cross: CONFIRMED.cross }) }]);
          return { status: 200, body: record(hash, 'take', body.order, 'pending', { cross: { state: 'pending', handOffs: 1, txHash: TX } }) };
        };
        const { code, out } = await runBet(e);
        assert.equal(code, 0, out);
        assert.ok(out.includes(`${W.B10Had('pending')}\n`), out);
        assert.ok(out.endsWith(`${W.B12('confirmed')}\n`), out);
      });
    });

    it('a 201 for a bet, or a record of another role, is not one this tool reads', async () => {
      await withExample(async (e) => {
        bookQuote(e);
        e.courier.postOrder = (body, hash) => ({ status: 201, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) });
        const { code, out } = await runBet(e);
        assert.equal(code, 2);
        assert.match(out, /The courier's answer to POST \/v1\/orders is not one this tool can read\. Nothing more will be signed\.\nRead the record before signing again: ospex-by-hand record 0x[0-9a-f]{64}\n$/);
      });
      await withExample(async (e) => {
        bookQuote(e);
        e.courier.postOrder = (body, hash) => ({ status: 202, body: record(hash, 'rest', body.order, 'resting') });
        const { code, out } = await runBet(e);
        assert.equal(code, 2);
        assert.match(out, /The courier's record does not match this order's hash or fields\. Do not sign again\. Read its record: ospex-by-hand record 0x[0-9a-f]{64}\n$/);
      });
    });
  });
});
