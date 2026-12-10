// The payout command waits on nobody: its built files reach no prompt, no courier and not the by-hand dispatch, and
// a pass with no terminal and closed input makes its sends. The by-hand commands keep their typed yes: with no yes,
// a declined yes or closed input, none of them signs.

import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Hex } from 'viem';
import { BETTOR, MAKER, PASSWORD, POL, type Example } from './example.js';
import { record } from './fake-courier.js';
import { betArgs, bookQuote, claimArgs, exampleQuoteHash, exampleQuoteOrder, finalPastEnd, movingHead, quoteArgs, rawSends, runWith, scoredGame, scriptBets, settleArgs, settled, signatures, withExample } from './runs.js';
import { BETTOR as PAID, payoutMining, payoutSends, tuesday, withPayout } from './payout-world.js';
import { keystoresFlag, MAKER_LABEL } from './example.js';
import type { Typed } from './world.js';

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

/** Every file the built module reaches, by its static and dynamic relative imports. */
async function graph(entry: string): Promise<Set<string>> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = await readFile(join(DIST, file), 'utf8');
    for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*|import\s+)['"](\.\/[^'"]+)['"]/g)) queue.push((m[1] as string).slice(2));
  }
  return seen;
}

describe('a pass waits on nobody', () => {
  it("the built payout's import graph reaches neither prompt.js, courier.js nor main.js", async () => {
    const reached = await graph('payout.js');
    assert.ok(reached.has('payout-init.js') && reached.has('owed.js') && reached.has('transaction.js') && reached.has('key.js'), [...reached].join(' '));
    for (const forbidden of ['prompt.js', 'courier.js', 'main.js', 'send.js', 'keystore.js']) assert.equal(reached.has(forbidden), false, forbidden);
    const owed = await graph('owed.js');
    assert.equal(owed.has('transaction.js') && (await readFile(join(DIST, 'owed.js'), 'utf8')).includes('sendRaw'), false);
  });

  it('a pass with no terminal and its input closed ends with its sends made, and nothing prompted', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 2);
      assert.equal(r.world.trace.includes('prompt'), false);
      assert.equal(r.world.terminal.hiddenReads, 0);
      assert.equal(pw.e.chain.positions.get(`1:${PAID.address.toLowerCase()}:0`)?.claimed, true);
    });
  });
});

/** The three ways a typed yes does not come: input closed before the password, closed after it, and declined. */
const NO_YES: Array<{ name: string; typed: Typed[] }> = [
  { name: 'closed input', typed: [] },
  { name: 'no yes', typed: [PASSWORD] },
  { name: 'a declined yes', typed: [PASSWORD, 'no'] },
];

/** Each by-hand path that signs, its world made ready, and the signatures it may make with no yes. */
const PATHS: Array<{ name: string; ready: (e: Example) => void; argv: (e: Example) => string[] }> = [
  { name: 'setup', ready: (e) => void e.chain.account(MAKER.address, { pol: POL / 2n, coin: 50_000n, allowance: 0n, registered: false }), argv: (e) => ['setup', MAKER_LABEL, ...keystoresFlag(e)] },
  { name: 'settle', ready: (e) => scoredGame(e), argv: (e) => settleArgs(e) },
  {
    name: 'claim',
    ready: (e) => {
      scoredGame(e);
      settled(e, 2);
    },
    argv: (e) => claimArgs(e),
  },
  { name: 'quote', ready: () => undefined, argv: (e) => quoteArgs(e) },
  { name: 'bet', ready: (e) => void bookQuote(e), argv: (e) => betArgs(e) },
  {
    name: 'stop',
    ready: (e) => e.courier.serveRecords(exampleQuoteHash(), [{ status: 200, body: record(exampleQuoteHash(), 'rest', exampleQuoteOrder() as unknown as Record<string, unknown>, 'resting') }]),
    argv: (e) => ['stop', MAKER_LABEL, exampleQuoteHash(), ...keystoresFlag(e)],
  },
];

describe('the by-hand commands keep their typed yes', () => {
  for (const path of PATHS) {
    for (const way of NO_YES) {
      it(`${path.name}, ${way.name}: no signature, no post, no send`, async () => {
        await withExample(async (e) => {
          path.ready(e);
          const { w } = await runWith(e, way.typed, path.argv(e));
          assert.equal(signatures(w), 0);
          assert.equal(rawSends(e), 0);
          assert.equal(e.courier.orderPosts.length + e.courier.stopPosts.length, 0);
          assert.deepEqual(refused, []);
        });
      });
    }
  }

  for (const way of [
    { name: 'no second yes', typed: [PASSWORD, 'yes'] },
    { name: 'a declined second yes', typed: [PASSWORD, 'yes', 'no'] },
  ]) {
    it(`the replacement bet, ${way.name}: the first bet's one signature and no second`, async () => {
      await withExample(async (e) => {
        bookQuote(e);
        scriptBets(e, () => [{ state: 'lapsed', verdict: { code: 'BET_LAPSED' } }]);
        const proof = finalPastEnd(e);
        const { w } = await runWith(e, way.typed, betArgs(e), { onTrace: movingHead(e), onSleep: (x) => proof(x) });
        assert.equal(signatures(w), 1);
        assert.equal(e.courier.orderPosts.length, 1);
      });
    });
  }

  it('record never signs', async () => {
    await withExample(async (e) => {
      const hash = exampleQuoteHash();
      e.courier.serveRecords(hash, [{ status: 200, body: record(hash, 'rest', exampleQuoteOrder() as unknown as Record<string, unknown>, 'resting') }]);
      const { w } = await runWith(e, [], ['record', hash as Hex]);
      assert.equal(signatures(w), 0);
      assert.equal(rawSends(e), 0);
      assert.equal(BETTOR.address.length, 42);
    });
  });
});
