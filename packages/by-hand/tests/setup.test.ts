// `setup`: each transaction is shown, signed after its own yes, checked in its signed bytes, sent exactly once, and
// read back at a final block. Every refusal sits beside the input that passes.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, encodeFunctionData, getAddress, keccak256, toHex, type Hex } from 'viem';
import * as W from '../src/words.js';
import { MAKER, MAKER_LABEL, PASSWORD, SET, STRANGER, keystoresFlag, type Example } from './example.js';
import { FAKE_ABI, type SentTransaction } from './fake-chain.js';
import { rawSends, runWith, withExample } from './runs.js';
import type { World } from './world.js';

const GWEI = 1_000_000_000n;
const POL = 10n ** 18n;

interface Mining {
  /** Mines each send a few blocks after the head, with this status. */
  status?: 0 | 1;
  /** Called after a send is mined: a test changes what the chain then reads. */
  after?: (tx: SentTransaction) => void;
  /** Whether sleeps make the mined block final (true by default). */
  finalize?: (w: World) => boolean;
}

/** Mines each send and, on the following waits, makes its block final. */
function mining(e: Example, m: Mining = {}): (w: World) => void {
  const mined: bigint[] = [];
  e.chain.onSend = (tx) => {
    const top = e.chain.blocks.get(e.chain.latest)!;
    const b = e.chain.block(top.number + 5n, top.timestamp + 10n);
    e.chain.head(b.number, b.timestamp);
    e.chain.mine(tx, b, m.status ?? 1);
    mined.push(b.number);
    m.after?.(tx);
  };
  return (w) => {
    const last = mined[mined.length - 1];
    if (last === undefined || e.chain.finalized >= last) return;
    if (m.finalize !== undefined && !m.finalize(w)) return;
    const top = e.chain.blocks.get(e.chain.latest)!;
    e.chain.final(last + 7n, top.timestamp + 14n);
  };
}

function fresh(e: Example, values: Partial<{ pol: bigint; coin: bigint; allowance: bigint; registered: boolean; nonce: bigint }> = {}): void {
  e.chain.account(MAKER.address, { pol: POL / 2n, coin: 50_000n, allowance: 0n, registered: false, nonce: 4n, ...values });
}

const args = (e: Example): string[] => ['setup', MAKER_LABEL, ...keystoresFlag(e)];

/** The approval the tool should sign at the example's fees: 61 gwei max, 30 gwei tip, gas 70,000, nonce 4. */
const approval = (over: Record<string, unknown> = {}) => ({
  type: 'eip1559' as const,
  chainId: 137,
  to: SET.coin,
  data: encodeFunctionData({ abi: FAKE_ABI.COIN, functionName: 'approve', args: [SET.positions, 50_000n] }),
  value: 0n,
  gas: 70_000n,
  nonce: 4,
  maxFeePerGas: 61n * GWEI,
  maxPriorityFeePerGas: 30n * GWEI,
  ...over,
});

describe('setup', () => {
  it('sends the approval and the registration once each, with the calldata of the verified set', async () => {
    await withExample(async (e) => {
      fresh(e);
      const finalize = mining(e);
      const { code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 2);
      const [a, r] = e.chain.sends;
      // Decoded with the fake's own copies of the contracts' interfaces, not the tool's.
      const approve = decodeFunctionData({ abi: FAKE_ABI.COIN, data: a!.input });
      assert.equal(a!.to, SET.coin);
      assert.equal(approve.functionName, 'approve');
      assert.deepEqual([getAddress(approve.args![0] as string), approve.args![1]], [SET.positions, 50_000n]);
      const register = decodeFunctionData({ abi: FAKE_ABI.MATCHING, data: r!.input });
      assert.equal(r!.to, SET.matching);
      assert.equal(register.functionName, 'registerCourier');
      assert.equal(getAddress(register.args![0] as string), SET.relay);
      assert.equal(a!.from, MAKER.address);
      assert.equal(a!.nonce, 4n);
      assert.equal(r!.nonce, 5n);
    });
  });

  it('skips what is in place, from one final block: S12 for each, no send', async () => {
    await withExample(async (e) => {
      fresh(e, { allowance: 50_000n, registered: true });
      const { code, out } = await runWith(e, [PASSWORD], args(e));
      assert.equal(code, 0);
      assert.ok(out.endsWith([W.S3Approval, W.S12Approval('98,321,520'), '', W.S3Registration, W.S12Registration('98,321,520'), W.S13(MAKER_LABEL)].join('\n') + '\n'), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      fresh(e, { allowance: 50_000n });
      const finalize = mining(e);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
      assert.equal(e.chain.sends[0]!.to, SET.matching);
    });
  });

  it('too little POL for the most the transaction can cost is S14, with nothing sent; exactly enough sends', async () => {
    await withExample(async (e) => {
      fresh(e, { pol: 4_269_999_999_999_999n });
      const { code, out } = await runWith(e, [PASSWORD], args(e));
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.S14(MAKER_LABEL, '0.004269999999999999', '0.00427')}\n`), out);
      assert.equal(rawSends(e), 0);
    });
    await withExample(async (e) => {
      fresh(e, { pol: 4_270_000_000_000_000n, registered: true });
      const finalize = mining(e);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
    });
  });

  const wrongs: Array<{ name: string; tx: () => Promise<Hex> }> = [
    { name: 'a spender other than the verified positions contract', tx: () => MAKER.signTransaction(approval({ data: encodeFunctionData({ abi: FAKE_ABI.COIN, functionName: 'approve', args: [SET.matching, 50_000n] }) })) },
    { name: 'another amount', tx: () => MAKER.signTransaction(approval({ data: encodeFunctionData({ abi: FAKE_ABI.COIN, functionName: 'approve', args: [SET.positions, 50_001n] }) })) },
    { name: 'another function', tx: () => MAKER.signTransaction(approval({ data: encodeFunctionData({ abi: FAKE_ABI.MATCHING, functionName: 'registerCourier', args: [SET.relay] }) })) },
    { name: 'another destination', tx: () => MAKER.signTransaction(approval({ to: SET.matching })) },
    { name: 'another chain', tx: () => MAKER.signTransaction(approval({ chainId: 80_002 })) },
    { name: 'a value', tx: () => MAKER.signTransaction(approval({ value: 1n })) },
    { name: 'another nonce', tx: () => MAKER.signTransaction(approval({ nonce: 5 })) },
    { name: 'another gas limit', tx: () => MAKER.signTransaction(approval({ gas: 70_001n })) },
    { name: 'another fee', tx: () => MAKER.signTransaction(approval({ maxFeePerGas: 62n * GWEI })) },
    { name: 'another tip', tx: () => MAKER.signTransaction(approval({ maxPriorityFeePerGas: 31n * GWEI })) },
    { name: 'an access list', tx: () => MAKER.signTransaction(approval({ accessList: [{ address: SET.coin, storageKeys: [] }] })) },
    { name: 'another type', tx: () => MAKER.signTransaction({ type: 'legacy', chainId: 137, to: SET.coin, data: approval().data, value: 0n, gas: 70_000n, nonce: 4, gasPrice: 61n * GWEI }) },
    { name: 'another signer', tx: () => STRANGER.signTransaction(approval()) },
  ];
  for (const wrong of wrongs) {
    it(`signed bytes with ${wrong.name} are S19, with nothing sent; the bytes shown send once`, async () => {
      const replaced = await wrong.tx();
      const right = await MAKER.signTransaction(approval());
      await withExample(async (e) => {
        fresh(e);
        // Nothing is sent, so nothing is waited for: a wait would follow a send, and is stopped at once.
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => w.controller.abort() }, { seams: { afterTransactionSignature: () => replaced } });
        assert.equal(rawSends(e), 0);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.S9}\nyes\n${W.S19}\n`), out);
      });
      await withExample(async (e) => {
        fresh(e, { registered: true });
        const finalize = mining(e);
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) }, { seams: { afterTransactionSignature: () => right } });
        assert.equal(code, 0, out);
        assert.equal(rawSends(e), 1);
        assert.equal(e.chain.sends[0]!.hash, keccak256(right));
      });
    });
  }

  const unclear: Array<{ name: string; set: (e: Example) => void }> = [
    { name: 'a lost answer', set: (e) => (e.chain.sendAnswer = 'drop') },
    { name: 'an error answer', set: (e) => (e.chain.sendAnswer = 'error') },
    { name: 'another hash', set: (e) => (e.chain.sendAnswer = 'other hash') },
    {
      name: 'a 503 answer',
      set: (e) => (e.chain.intercept = (method) => (method === 'eth_sendRawTransaction' ? { reply: { status: 503, raw: 'busy' } } : undefined)),
    },
    {
      name: 'a malformed answer',
      set: (e) => (e.chain.intercept = (method) => (method === 'eth_sendRawTransaction' ? { result: 'not a hash' } : undefined)),
    },
  ];
  for (const kind of ['approval', 'registration'] as const) {
    for (const u of unclear) {
      it(`the ${kind}'s send with ${u.name} is S16, exit 2, after exactly one physical send`, async () => {
        await withExample(async (e) => {
          fresh(e, kind === 'registration' ? { allowance: 50_000n } : {});
          u.set(e);
          const { code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], args(e));
          assert.equal(code, 2, out);
          const hash = (out.match(/Prepared transaction (0x[0-9a-f]{64})\./) as RegExpMatchArray)[1] as Hex;
          assert.ok(out.endsWith(`${W.S10a(hash)}\n${W.S16(hash)}\n`), out);
          assert.equal(rawSends(e), 1);
          assert.equal(/ospex-by-hand setup|[Rr]un setup/.test(W.S16(hash)), false);
        });
      });
    }
  }

  it('a final receipt of status 0 is S15, exit 1; a status-0 receipt not yet final is no outcome', async () => {
    await withExample(async (e) => {
      fresh(e, { registered: true });
      const finalize = mining(e, { status: 0 });
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 1, out);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.S10(hash)}\n${W.S15(hash, e.chain.finalized.toLocaleString('en-US'))}\n${W.S20('0.002275')}\n`), out);
    });
    await withExample(async (e) => {
      fresh(e, { registered: true });
      // Mined first with status 0 at a block that never becomes final; then the block is replaced and the transaction
      // lands with status 1 in a block that does.
      let sleeps = 0;
      let sent: SentTransaction | null = null;
      e.chain.onSend = (tx) => {
        sent = tx;
        const top = e.chain.blocks.get(e.chain.latest)!;
        const b = e.chain.block(top.number + 5n, top.timestamp + 10n);
        e.chain.head(b.number, b.timestamp);
        e.chain.mine(tx, b, 0);
      };
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), {
        onSleep: () => {
          sleeps++;
          if (sleeps === 3 && sent !== null) {
            const top = e.chain.blocks.get(e.chain.latest)!;
            e.chain.reorg(top.number);
            const b = e.chain.block(top.number + 1n, top.timestamp + 2n);
            e.chain.head(b.number, b.timestamp);
            e.chain.mine(sent, b, 1);
          }
          if (sleeps === 5) e.chain.final(e.chain.latest + 3n, e.chain.blocks.get(e.chain.latest)!.timestamp + 6n);
        },
      });
      assert.equal(out.includes('the chain refused it'), false);
      assert.equal(code, 0, out);
      assert.ok(out.includes(W.S11Approval(e.chain.finalized.toLocaleString('en-US'))), out);
    });
  });

  it('after each final-block outcome, the fee its receipt shows: gas used times the effective price, exact; none where nothing was sent', async () => {
    await withExample(async (e) => {
      fresh(e);
      const finalize = mining(e, {
        after: (tx) => {
          const r = e.chain.receipts.get(tx.hash)!;
          r.gasUsed = toHex(46_321n);
          r.effectiveGasPrice = toHex(33_123_456_789n);
        },
      });
      const { code, out } = await runWith(e, [PASSWORD, 'yes', 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(rawSends(e), 2);
      assert.equal(code, 0, out);
      const fee = W.S20('0.001534311641923269');
      const lines = out.split('\n');
      const outcomes = lines.flatMap((l, i) => (l.startsWith('In final block ') ? [i] : []));
      assert.equal(outcomes.length, 2, out);
      for (const i of outcomes) assert.equal(lines[i + 1], fee, out);
      assert.equal(lines.filter((l) => l.startsWith('Fee paid')).length, 2, out);
    });
    await withExample(async (e) => {
      fresh(e, { allowance: 50_000n, registered: true });
      const { code, out } = await runWith(e, [PASSWORD], args(e));
      assert.equal(rawSends(e), 0);
      assert.equal(code, 0, out);
      assert.equal(out.includes('Fee paid'), false, out);
    });
  });

  it('a final block that does not show the effect is S18, exit 1', async () => {
    await withExample(async (e) => {
      fresh(e, { registered: true });
      const finalize = mining(e, { after: () => (e.chain.accounts.get(MAKER.address.toLowerCase())!.allowance = 49_999n) });
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.S18Approval(e.chain.finalized.toLocaleString('en-US'), '0.049999')}\n${W.S20('0.002275')}\n`), out);
    });
    await withExample(async (e) => {
      fresh(e, { allowance: 50_000n });
      const finalize = mining(e, { after: () => (e.chain.accounts.get(MAKER.address.toLowerCase())!.registered = false) });
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 1);
      assert.ok(out.endsWith(`${W.S18Registration(e.chain.finalized.toLocaleString('en-US'))}\n${W.S20('0.002275')}\n`), out);
    });
  });

  it('the wait for finality reads again after a silent node, and has no timer', async () => {
    await withExample(async (e) => {
      fresh(e, { registered: true });
      let silent = 6;
      e.chain.intercept = (method) => (method === 'eth_getTransactionReceipt' && silent-- > 0 ? { reply: { drop: true } } : undefined);
      let sleeps = 0;
      const finalize = mining(e, { finalize: () => ++sleeps > 20 });
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 0, out);
      assert.ok(sleeps > 20);
      assert.equal(rawSends(e), 1);
      assert.equal(out.includes('did not give a usable answer'), false);
    });
  });

  it('Ctrl+C while waiting for finality is S17, exit 130; S17 does not say to run setup again', async () => {
    await withExample(async (e) => {
      fresh(e, { registered: true });
      mining(e, { finalize: () => false });
      let sleeps = 0;
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => ++sleeps === 4 && w.controller.abort() });
      assert.equal(code, 130);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.S10(hash)}\n${W.S17(hash)}\n`), out);
      assert.equal(/ospex-by-hand setup|[Rr]un setup/.test(W.S17(hash)), false);
    });
  });

  it('Ctrl+C while the send is in flight is S17, exit 130, after one physical send; Ctrl+C at the yes sends nothing and prints no S17', async () => {
    await withExample(async (e) => {
      fresh(e, { registered: true });
      let w1!: World;
      e.chain.onSend = () => w1.controller.abort();
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onTrace: (x, ev) => ev === 'send' && (w1 = x) });
      assert.equal(rawSends(e), 1);
      assert.equal(w.trace.filter((t) => t === 'send').length, 1);
      assert.equal(code, 130);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.S10a(hash)}\n${W.S17(hash)}\n`), out);
    });
    await withExample(async (e) => {
      fresh(e, { registered: true });
      const { w, code, out } = await runWith(e, [PASSWORD, { ctrlC: true }], args(e));
      assert.equal(rawSends(e), 0);
      assert.equal(w.trace.includes('sign'), false);
      assert.equal(code, 130);
      assert.equal(out.includes('Stopped waiting.'), false, out);
    });
  });

  it('something unexpected after a send is E1 with its transaction line, exit 2', async () => {
    await withExample(async (e) => {
      fresh(e, { registered: true });
      const finalize = mining(e);
      e.chain.intercept = (method, params) => {
        const call = params[0] as { data?: string; to?: string } | undefined;
        const final = e.chain.blocks.get(e.chain.finalized)!;
        const atFinal = (params[1] as { blockHash?: string } | undefined)?.blockHash === final.hash;
        return method === 'eth_call' && call?.to !== undefined && getAddress(call.to) === SET.coin && atFinal && e.chain.sends.length > 0 ? { result: '0x1234' } : undefined;
      };
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (w) => finalize(w) });
      assert.equal(code, 2, out);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.E1}\n${W.E1Transaction(hash)}\n`), out);
    });
  });

  it('anything but yes signs and sends nothing', async () => {
    for (const answer of ['y', 'no']) {
      await withExample(async (e) => {
        fresh(e);
        // Nothing is sent, so nothing is waited for: a wait would follow a send, and is stopped at once.
        const { w, code, out } = await runWith(e, [PASSWORD, answer], args(e), { onSleep: (x) => x.controller.abort() });
        assert.equal(w.trace.includes('sign'), false);
        assert.equal(rawSends(e), 0);
        assert.equal(code, 1);
        assert.ok(out.endsWith(`${W.S9}\n${answer}\n${W.Q11}\n`), out);
      });
    }
  });
});
