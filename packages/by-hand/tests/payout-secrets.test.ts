// Where the payout command's secrets may go. Each run's sinks are scanned: the state folder's files, the tell's input
// and environment, the screen, and every request body the node received. The password may sit only in its own file
// and the private key only inside the keystore's ciphertext; the signed bytes only in the node's one send. Refusals
// and the node's errors carry hostile text holding the markers.

import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FILES } from '../src/payout-state.js';
import { leaks, type Sink } from './scanner.js';
import { BETTOR, PAYOUT, PAYOUT_KEY, PAYOUT_LABEL, PAYOUT_PASSWORD, payoutMining, payoutSends, tuesday, withPayout, type PayoutRun, type PayoutWorld } from './payout-world.js';

const MARKER = 'hostile-payout-marker-in-returned-prose';

/** Every sink of a payout world after its runs, by name. */
async function sinks(pw: PayoutWorld, runs: readonly PayoutRun[]): Promise<Sink[]> {
  const out: Sink[] = [];
  for (const f of await readdir(pw.state)) out.push({ name: `state/${f}`, text: await readFile(join(pw.state, f), 'utf8') });
  out.push({ name: 'password file', text: await readFile(pw.passwordFile, 'utf8').catch(() => '') });
  out.push({ name: 'keystore', text: await readFile(join(pw.e.keystores.path, PAYOUT_LABEL), 'utf8') });
  pw.told.forEach((t, i) => out.push({ name: `tell ${i}`, text: `${t.file} ${t.input} ${JSON.stringify(t.env)}` }));
  runs.forEach((r, i) => out.push({ name: `screen ${i}`, text: r.screen }));
  for (const r of pw.e.chain.server.received) {
    const method = (JSON.parse(r.body) as { method: string }).method;
    out.push({ name: method === 'eth_sendRawTransaction' ? 'the one send' : `node ${method}`, text: r.body + r.path });
  }
  return out;
}

/** The markers: the password, the key, the keystore's ciphertext, the node's address, the hostile marker; and the signed bytes. */
async function markers(pw: PayoutWorld): Promise<{ never: string[]; raws: string[]; ciphertext: string }> {
  const ks = JSON.parse(await readFile(join(pw.e.keystores.path, PAYOUT_LABEL), 'utf8')) as { crypto: { ciphertext: string } };
  const node = pw.e.env.POLYGON_RPC_URL;
  assert.ok(node !== undefined);
  const ciphertext = ks.crypto.ciphertext.replace(/^0x/, '');
  return { never: [PAYOUT_PASSWORD, PAYOUT_KEY.slice(2), ciphertext, node, new URL(node).host, MARKER], raws: payoutSends(pw).map((s) => s.raw.slice(2)), ciphertext };
}

async function assertKept(pw: PayoutWorld, runs: readonly PayoutRun[]): Promise<void> {
  const { never, raws, ciphertext } = await markers(pw);
  const all = await sinks(pw, runs);
  const allowed = { 'password file': [PAYOUT_PASSWORD], keystore: [ciphertext], 'the one send': raws };
  assert.deepEqual(leaks(all, [...never, ...raws], allowed), []);
  for (const raw of raws) assert.equal(all.filter((s) => s.name === 'the one send' && s.text.toLowerCase().includes(raw.toLowerCase())).length, 1);
}

/** Hostile text: what a refusal or a node error may carry back. */
const hostile = (pw: PayoutWorld): string => `${PAYOUT_PASSWORD} ${PAYOUT_KEY} ${pw.e.env.POLYGON_RPC_URL} ${MARKER}`;

describe('where the payout secrets may go', () => {
  it('a pass that pays, with hostile text in the node errors it reads past; the key\'s public address appears', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      // A stranger's 1 unit of USDC to the key: told once ([FYI]) and recorded (R20), each naming the key's address.
      pw.e.chain.accounts.get(PAYOUT.address.toLowerCase())!.coin = 1n;
      let once = true;
      const inner = pw.e.chain.intercept;
      pw.e.chain.intercept = (method, params) => {
        if (method === 'eth_getLogs' && once) {
          once = false;
          return { error: { code: -32000, message: hostile(pw) } };
        }
        return inner?.(method, params);
      };
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 2);
      await assertKept(pw, [r]);
      assert.ok((await pw.record()).some((l) => l.includes(PAYOUT.address)), "the key's public address appears in the record");
      assert.ok(pw.told.some((t) => t.input.includes(PAYOUT.address)), "the key's public address appears in what is told");
      assert.ok((await pw.record()).some((l) => l.includes(BETTOR.address)), "the owner's public address appears");
      assert.deepEqual(refused, []);
    });
  });

  it('a held claim, a halt and a state failure, with hostile text in each refusal', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const m = pw.e.chain.markets.get(1n)!;
      m.status = 1;
      m.outcome = 2;
      const mine = payoutMining(pw, { status: () => 0 });
      const runs = [await pw.payout([], { onSleep: mine }), await pw.payout([], { onSleep: mine })];
      pw.fake.foreign(PAYOUT.address, pw.e.chain.finalized);
      runs.push(await pw.payout([], { onSleep: mine }));
      await rm(join(pw.state, FILES.checkpoint));
      runs.push(await pw.payout([], { onSleep: mine }));
      runs.push(await pw.payout([], { onSleep: mine, env: { OSPEX_PAYOUT_ORIGIN: 'failure' } }));
      assert.ok(pw.told.length >= 2);
      await assertKept(pw, runs);
    });
  });

  it('a node that errs with hostile messages until the pass gives up on it', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const inner = pw.e.chain.intercept;
      pw.e.chain.intercept = (method, params) => (method === 'eth_getLogs' ? { error: { code: -32000, message: hostile(pw) } } : inner?.(method, params));
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      await assertKept(pw, [r]);
    });
  });
});
