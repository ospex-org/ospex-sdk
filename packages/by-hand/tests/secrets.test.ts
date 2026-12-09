// Where secrets may go. For each path (done, refused, silent, Ctrl+C, unexpected), the screen (stdout and stderr
// together), the files opened or written, the child processes started and every request body are scanned for the
// password, the keys, the keystores' ciphertexts, the signatures, the raw transactions and the configured addresses.
// The fakes' answers carry hostile prose seeded with those same markers. A signature may leave only in its own POST
// to the courier, and a raw transaction only in its one send to the node.

import './guard.js';
import { since, touches } from './observe.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Hex } from 'viem';
import * as W from '../src/words.js';
import { BETTOR_KEY, MAKER_KEY, STRANGER_KEY } from './keys.js';
import { BETTOR_LABEL, MAKER, MAKER_LABEL, PASSWORD, STRANGER_LABEL, keystoresFlag, type Example } from './example.js';
import { record } from './fake-courier.js';
import { betArgs, bookQuote, claimArgs, exampleQuoteHash, exampleQuoteOrder, lastPostedHash, mining, movingHead, quoteArgs, runWith, scoredGame, scriptBets, settleArgs, settled, withExample, type Hooks } from './runs.js';
import type { World } from './world.js';

const MARKER = 'hostile-marker-in-returned-prose';

/** Everything that must never reach the screen, a file, a child process or a request it does not belong in. */
async function secretsOf(e: Example): Promise<{ never: string[]; addresses: string[] }> {
  const ciphertexts: string[] = [];
  for (const label of [MAKER_LABEL, BETTOR_LABEL, STRANGER_LABEL]) {
    const ks = JSON.parse(await readFile(join(e.keystores.path, label), 'utf8')) as { crypto: { ciphertext: string } };
    ciphertexts.push(ks.crypto.ciphertext.replace(/^0x/, ''));
  }
  const keys = [MAKER_KEY, BETTOR_KEY, STRANGER_KEY].map((k) => k.slice(2));
  const addresses: string[] = [];
  for (const origin of [e.env.POLYGON_RPC_URL, e.env.OSPEX_COURIER_URL]) {
    assert.ok(origin !== undefined);
    addresses.push(origin, new URL(origin).host);
  }
  return { never: [PASSWORD, ...keys, ...ciphertexts, MARKER], addresses };
}

/** Signatures and raw transactions the run produced, from what reached the fakes. */
function signedOf(e: Example): { signatures: string[]; raws: string[] } {
  const signatures = [...e.courier.orderPosts.map((p) => p.signature), ...e.courier.stopPosts.map((p) => p.signature)].map((s) => s.slice(2).toLowerCase());
  const raws = e.chain.sends.map((s) => s.raw.slice(2).toLowerCase());
  return { signatures, raws };
}

/** Which of the markers a text holds. */
const found = (text: string, markers: readonly string[]): string[] => markers.filter((m) => m.length > 0 && text.toLowerCase().includes(m.toLowerCase()));

/** The whole check for one run: the screen, the files and children, and every request body. */
async function assertKept(e: Example, w: World, mark: number): Promise<void> {
  const { never, addresses } = await secretsOf(e);
  const { signatures, raws } = signedOf(e);
  const screen = w.screen();
  assert.deepEqual(found(screen, [...never, ...addresses, ...signatures, ...raws]), [], screen);
  // Files: only the keystore is read; nothing is written; no child process is started.
  const t = since(mark);
  assert.deepEqual(t.filter((x) => x.kind !== 'read'), []);
  for (const x of t) assert.ok(x.target.startsWith(e.keystores.path), x.target);
  // The courier: no password, key, ciphertext or raw transaction; a signature only in its own POST.
  for (const r of e.courier.received) {
    assert.deepEqual(found(r.body + r.path, [...never, ...raws]), [], r.path);
    const own = r.method === 'POST' && (r.path === '/v1/orders' || r.path === '/v1/stops');
    if (!own) assert.deepEqual(found(r.body + r.path, signatures), [], r.path);
  }
  // The node: no password, key, ciphertext or order signature; a raw transaction only in its one send.
  for (const r of e.chain.server.received) {
    assert.deepEqual(found(r.body + r.path, [...never, ...signatures]), [], r.body.slice(0, 80));
    const req = JSON.parse(r.body) as { method: string };
    if (req.method !== 'eth_sendRawTransaction') assert.deepEqual(found(r.body, raws), [], req.method);
  }
  for (const raw of raws) assert.equal(e.chain.server.received.filter((r) => r.body.toLowerCase().includes(raw)).length, 1);
}

/** Hostile answers: the courier's prose and the node's error messages carry the markers. */
function hostile(e: Example): string {
  return `${PASSWORD} ${MAKER_KEY} ${e.env.POLYGON_RPC_URL} ${e.env.OSPEX_COURIER_URL} ${MARKER}`;
}

async function run(e: Example, typed: string[], argv: string[], hooks: Hooks = {}) {
  const mark = touches.length;
  const r = await runWith(e, typed, argv, hooks);
  await assertKept(e, r.w, mark);
  return r;
}

describe('where secrets may go', () => {
  it('a quote posted and on the book, with hostile prose in the answer', async () => {
    await withExample(async (e) => {
      e.courier.postOrder = (body, hash) => ({ status: 201, body: record(hash, 'rest', body.order, 'resting', { message: hostile(e) }) });
      const { code } = await run(e, [PASSWORD, 'yes'], quoteArgs(e));
      assert.equal(code, 0);
      assert.equal(e.courier.orderPosts.length, 1);
    });
  });

  it('a quote refused, with hostile prose in the refusal', async () => {
    await withExample(async (e) => {
      e.courier.postOrder = () => ({ status: 400, body: { code: 'PRICE_OUT_OF_RANGE', error: hostile(e) } });
      const { code } = await run(e, [PASSWORD, 'yes'], quoteArgs(e));
      assert.equal(code, 1);
    });
  });

  it('a bet followed to its end, with hostile prose in every record', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [
        { state: 'sent', message: hostile(e), cross: { state: 'sent', handOffs: 1, txHash: `0x${'77'.repeat(32)}`, message: hostile(e) } },
        { state: 'confirmed', verdict: undefined, cross: { state: 'confirmed', handOffs: 1, txHash: `0x${'77'.repeat(32)}`, message: hostile(e) } },
      ]);
      const { code } = await run(e, [PASSWORD, 'yes'], betArgs(e), { onTrace: movingHead(e) });
      assert.equal(code, 0);
    });
  });

  it('a bet stopped by Ctrl+C while following', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [{ state: 'queued', turn: 'checking', message: hostile(e) }]);
      const head = movingHead(e);
      let sleeps = 0;
      const { code } = await run(e, [PASSWORD, 'yes'], betArgs(e), { onTrace: head, onSleep: (w) => ++sleeps === 3 && w.controller.abort() });
      assert.equal(code, 130);
    });
  });

  it('a node that errs with hostile messages until X3', async () => {
    await withExample(async (e) => {
      e.chain.intercept = (method) => (method === 'eth_getCode' ? { error: { code: -32000, message: hostile(e) } } : undefined);
      const { code } = await run(e, [], quoteArgs(e));
      assert.equal(code, 1);
    });
  });

  it('an unexpected answer after a signature: E1', async () => {
    await withExample(async (e) => {
      e.courier.postOrder = (body, hash) => {
        e.courier.serveRecords(hash, [{ status: 404, body: { code: 'UNKNOWN_ORDER', error: hostile(e) } }]);
        return { status: 202, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) };
      };
      bookQuote(e);
      const { code, out } = await run(e, [PASSWORD, 'yes'], betArgs(e), { onTrace: movingHead(e) });
      assert.equal(code, 2);
      assert.ok(out.includes(lastPostedHash(e) as Hex));
    });
  });

  it('a wrong password typed, then the right one', async () => {
    await withExample(async (e) => {
      const { code } = await run(e, ['not-the-password', PASSWORD, 'no'], quoteArgs(e));
      assert.equal(code, 1);
    });
  });

  it('a stop posted, with hostile prose in the answer', async () => {
    await withExample(async (e) => {
      const hash = exampleQuoteHash();
      e.courier.serveRecords(hash, [{ status: 200, body: record(hash, 'rest', exampleQuoteOrder() as unknown as Record<string, unknown>, 'resting', { message: hostile(e) }) }]);
      e.courier.postStop = (b) => ({ status: 200, body: { account: b.account, results: [{ orderHash: hash, status: 'stopped', error: hostile(e) }] } });
      const { code } = await run(e, [PASSWORD, 'yes'], ['stop', MAKER_LABEL, hash, ...keystoresFlag(e)]);
      assert.equal(code, 0);
      assert.equal(e.courier.stopPosts.length, 1);
    });
  });

  it('a set-up sent and final; a set-up whose send has no clear answer; a set-up stopped while waiting', async () => {
    const setup = (e: Example, onSend: 'mine' | 'drop' | 'wait') => {
      e.chain.account(MAKER.address, { pol: 10n ** 18n, coin: 50_000n, allowance: 0n, registered: true, nonce: 4n });
      if (onSend === 'drop') e.chain.sendAnswer = 'drop';
      e.chain.onSend = (tx) => {
        if (onSend !== 'mine') return;
        const top = e.chain.blocks.get(e.chain.latest)!;
        const b = e.chain.block(top.number + 5n, top.timestamp + 10n);
        e.chain.head(b.number, b.timestamp);
        e.chain.mine(tx, b);
      };
    };
    await withExample(async (e) => {
      setup(e, 'mine');
      const { code } = await run(e, [PASSWORD, 'yes'], ['setup', MAKER_LABEL, ...keystoresFlag(e)], {
        onSleep: () => e.chain.final(e.chain.latest + 7n, e.chain.blocks.get(e.chain.latest)!.timestamp + 14n),
      });
      assert.equal(code, 0);
    });
    await withExample(async (e) => {
      setup(e, 'drop');
      const { code } = await run(e, [PASSWORD, 'yes'], ['setup', MAKER_LABEL, ...keystoresFlag(e)]);
      assert.equal(code, 2);
    });
    await withExample(async (e) => {
      setup(e, 'wait');
      let sleeps = 0;
      const { code } = await run(e, [PASSWORD, 'yes'], ['setup', MAKER_LABEL, ...keystoresFlag(e)], { onSleep: (w) => ++sleeps === 3 && w.controller.abort() });
      assert.equal(code, 130);
    });
  });

  const ends: Array<{ name: string; argv: (e: Example) => string[]; ready: (e: Example) => void; refuse: (e: Example) => void; refused: number }> = [
    { name: 'a settle', argv: (e) => settleArgs(e), ready: (e) => scoredGame(e), refuse: (e) => (e.chain.games.get(431n)!.status = 3), refused: 1 },
    {
      name: 'a claim',
      argv: (e) => claimArgs(e),
      ready: (e) => {
        scoredGame(e);
        settled(e, 2);
      },
      refuse: (e) => {
        settled(e, 1);
        for (const p of e.chain.positions.values()) p.payout = 0n;
      },
      refused: 1,
    },
  ];
  for (const c of ends) {
    it(`${c.name} sent and final; one whose send has no clear answer; one stopped while waiting; one refused at the anchor; none prints the keystores' folder`, async () => {
      const folder = async (e: Example, out: string) => {
        for (const p of [e.keystores.path, e.keystores.path.replace(/\\/g, '/')]) assert.equal(out.includes(p), false, out);
      };
      await withExample(async (e) => {
        c.ready(e);
        const finalize = mining(e);
        const r = await run(e, [PASSWORD, 'yes'], c.argv(e), { onSleep: (w) => finalize(w) });
        assert.equal(r.code, 0, r.out);
        await folder(e, r.out);
      });
      await withExample(async (e) => {
        c.ready(e);
        e.chain.sendAnswer = 'drop';
        const r = await run(e, [PASSWORD, 'yes'], c.argv(e));
        assert.equal(r.code, 2, r.out);
        await folder(e, r.out);
      });
      await withExample(async (e) => {
        c.ready(e);
        const finalize = mining(e, { finalize: () => false });
        let sleeps = 0;
        const r = await run(e, [PASSWORD, 'yes'], c.argv(e), { onSleep: (w) => (++sleeps === 3 ? w.controller.abort() : finalize(w)) });
        assert.equal(r.code, 130, r.out);
        await folder(e, r.out);
      });
      await withExample(async (e) => {
        c.ready(e);
        c.refuse(e);
        const r = await run(e, [PASSWORD, 'yes'], c.argv(e));
        assert.equal(r.code, c.refused, r.out);
        assert.equal(e.chain.sends.length, 0);
        await folder(e, r.out);
      });
    });
  }

  // A protected value as the home team's name, on answers that succeed. Each case is refused with E1 before anything is
  // signed, and its control, the same settings with a harmless name, posts once. Each address case is caught by one
  // part alone: the whole address, the path, a long segment, the query, a query value, the user, the password, a
  // decoded segment.
  const KEY = 'k3y-in-the-address-0123456789';
  const HARMLESS = 'Portland Trail Blazers';
  const base = (e: Example): string => e.env.POLYGON_RPC_URL as string;
  const protectedNames: Array<{ name: string; node?: (e: Example) => string; home: (e: Example) => string }> = [
    { name: 'the whole address', home: (e) => `Team ${base(e)}` },
    { name: 'the path', node: (e) => `${base(e)}/ab12/cd34/ef56`, home: () => 'Team /ab12/cd34/ef56' },
    { name: 'a path segment of 8 or more', node: (e) => `${base(e)}/v2/${KEY}`, home: () => `Team ${KEY}` },
    { name: 'the query', node: (e) => `${base(e)}/?ab12cd34`, home: () => 'Team ?ab12cd34' },
    { name: 'a query value', node: (e) => `${base(e)}/?apikey=${KEY}`, home: () => KEY },
    { name: 'a short query value', node: (e) => `${base(e)}/?k=x7`, home: () => 'Team x7' },
    { name: 'the user', node: (e) => base(e).replace('http://', `http://${KEY}:pw@`), home: () => KEY },
    { name: 'the password in the address', node: (e) => base(e).replace('http://', `http://user:${KEY}@`), home: () => KEY },
    { name: 'a decoded segment', node: (e) => `${base(e)}/v2/k%C3%A9y-in-the-address`, home: () => 'kéy-in-the-address' },
    { name: 'the typed password', home: () => `Team ${PASSWORD}` },
    { name: 'the typed password, in capitals', home: () => PASSWORD.toUpperCase() },
    { name: "the unlocked key's hex with 0x", home: () => MAKER_KEY },
    { name: "the unlocked key's hex without 0x, in capitals", home: () => `Team ${MAKER_KEY.slice(2).toUpperCase()}` },
  ];
  for (const c of protectedNames) {
    it(`a name holding ${c.name} is E1, exit 2, with nothing signed or posted; a harmless name with the same settings posts`, async () => {
      for (const [home, refused] of [
        [c.home, true],
        [() => HARMLESS, false],
      ] as const) {
        await withExample(async (e) => {
          const name = home(e);
          e.chain.games.get(431n)!.home = name;
          const env = c.node === undefined ? e.env : { ...e.env, POLYGON_RPC_URL: c.node(e) };
          const { w, code, out } = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e), {}, { env });
          const shown = c.home(e).toLowerCase();
          assert.equal(out.toLowerCase().includes(shown), false, out);
          if (refused) {
            assert.equal(w.trace.includes('sign'), false);
            assert.equal(e.courier.orderPosts.length, 0);
            assert.equal(code, 2, out);
            assert.ok(out.endsWith(`${W.E1}\n`), out);
          } else {
            assert.equal(code, 0, out);
            assert.equal(e.courier.orderPosts.length, 1);
            assert.ok(out.includes(`${name} (home)`), out);
          }
        });
      }
    });
  }

  it("a short path segment is a route word, not matched alone; another key's hex is not this key's", async () => {
    for (const home of ['Brooklyn Nets v2', `Team ${BETTOR_KEY.slice(2)}`]) {
      await withExample(async (e) => {
        e.chain.games.get(431n)!.home = home;
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e), {}, { env: { ...e.env, POLYGON_RPC_URL: `${base(e)}/v2/${KEY}` } });
        assert.equal(code, 0, out);
        assert.ok(out.includes(`${home} (home)`), out);
        assert.equal(out.includes(KEY), false, out);
        assert.equal(e.courier.orderPosts.length, 1);
      });
    }
  });

  it('the scan finds each marker it looks for', () => {
    assert.deepEqual(found(`x ${PASSWORD} y`, [PASSWORD]), [PASSWORD]);
    assert.deepEqual(found(`x ${MAKER_KEY.slice(2).toUpperCase()} y`, [MAKER_KEY.slice(2)]), [MAKER_KEY.slice(2)]);
    assert.deepEqual(found('nothing here', [PASSWORD]), []);
  });
});
