import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, encodeFunctionData, getAddress, keccak256, toFunctionSelector, type Hex } from 'viem';
import { parseAmount } from '../src/main.js';
import * as W from '../src/words.js';
import { refused } from './guard.js';
import { MAKER, MAKER_LABEL, PASSWORD, SET, STRANGER, keystoresFlag, type Example } from './example.js';
import { FAKE_ABI } from './fake-chain.js';
import { mining, rawSends, runWith, signatures, withExample } from './runs.js';
import { command, world, type World } from './world.js';

const GWEI = 1_000_000_000n;
const POL = 10n ** 18n;
const AMOUNT = 1_234_567n;
const TYPED = '1.234567';
const READ_AT_NUMBER = 98_321_520n;
const READ_AT = '98,321,520';
const UINT256_MAX = 2n ** 256n - 1n;
const MOST = '115792089237316195423570985008687907853269984665640564039457584007913129.639935';
const ABOVE_MOST = '115792089237316195423570985008687907853269984665640564039457584007913129.639936';
const ALLOWANCE = toFunctionSelector('allowance(address,address)');
const IS_COURIER = toFunctionSelector('isCourier(address,address)');

interface Account {
  pol: bigint;
  coin: bigint;
  allowance: bigint;
  registered: boolean;
}

describe('approve', () => {
  it('a valid approve is a command: its arguments pass, and it goes on to the settings', async () => {
    const w = world({ env: {}, origins: [] });
    const code = await command(w, ['approve', MAKER_LABEL, '1.234567']);
    assert.equal(w.screen(), `${W.A1('POLYGON_RPC_URL')}\n`);
    assert.equal(code, 1);
  });

  it('signs the target spender and 1.234567 USDC', async () => {
    await withExample(async (e) => {
      standing(e);
      const finalize = mining(e);
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => finalize(x) });
      assert.equal(rawSends(e), 1, out);
      const sent = e.chain.sends[0]!;
      const call = decodeFunctionData({ abi: FAKE_ABI.COIN, data: sent.input });
      assert.deepEqual([sent.to, call.functionName, getAddress(call.args![0] as string), call.args![1]], [SET.coin, 'approve', SET.positions, AMOUNT]);
      assert.equal(sent.from, MAKER.address);
      assert.equal((e.chain.transactions.get(sent.hash) as { value: string }).value, '0x0');
      assert.equal(signatures(w), 1);
      assert.equal(code, 0, out);
      assert.equal(e.chain.sends.some((s) => s.to === SET.matching), false);
      assert.equal(maker(e).coin, 50_000n);
      assert.equal(maker(e).allowance, AMOUNT);
      assert.deepEqual(reads(e, IS_COURIER), [atBlock(e, READ_AT_NUMBER), atBlock(e, e.chain.finalized)]);
      assert.deepEqual(reads(e, ALLOWANCE), [atBlock(e, READ_AT_NUMBER), atBlock(e, e.chain.finalized)]);
      const tail = [
        '',
        W.V1(MAKER_LABEL, MAKER.address),
        W.C2(READ_AT, '0.5', '0.05'),
        W.V1b(READ_AT, e.chain.blocks.get(READ_AT_NUMBER)!.hash),
        W.V2('137', SET.coin),
        W.V3(SET.positions),
        W.V4('yes'),
        W.V7('0.05', TYPED),
        W.V10(TYPED),
        W.V11,
        W.V11b,
        W.V12,
        W.S8('61', '30', '70,000', '0.00427'),
        W.S9,
        'yes',
        W.S10a(sent.hash),
        W.S10(sent.hash),
        W.V13(finalShown(e), TYPED),
        W.S20('0.002275'),
      ].join('\n');
      assert.ok(out.endsWith(`${tail}\n`), out);
    });
  });

  it('equal allowance signs and sends nothing', async () => {
    await withExample(async (e) => {
      standing(e, { allowance: AMOUNT });
      const { w, code, out } = await runWith(e, [PASSWORD], args(e));
      assert.equal(code, 0, out);
      assert.equal(signatures(w), 0);
      assert.equal(rawSends(e), 0);
      assert.ok(out.endsWith(`${W.V4('yes')}\n${W.V6(TYPED, READ_AT)}\n`), out);
      assert.deepEqual(reads(e, ALLOWANCE), [atBlock(e, READ_AT_NUMBER)]);
    });
  });

  const controls: Array<{ name: string; typed: string; units: bigint; values: Partial<Account>; shown: string[]; hidden: string[] }> = [
    { name: 'zero', typed: '0', units: 0n, values: {}, shown: [W.V9], hidden: [W.V8('0.05', '0'), W.V12] },
    { name: 'a lower amount', typed: TYPED, units: AMOUNT, values: { allowance: 2_000_000n }, shown: [W.V8('2', TYPED)], hidden: [W.V9, W.V12] },
    { name: 'an account that is not registered', typed: TYPED, units: AMOUNT, values: { registered: false }, shown: [W.V4('no'), W.V5, W.V12], hidden: [W.V9] },
  ];
  for (const c of controls) {
    it(`${c.name} passes, with its own line before yes, and never registers`, async () => {
      await withExample(async (e) => {
        standing(e, c.values);
        const finalize = mining(e);
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e, c.typed), { onSleep: (x) => finalize(x) });
        assert.equal(code, 0, out);
        assert.equal(rawSends(e), 1);
        assert.equal(e.chain.sends[0]!.input, approvalTo(SET.positions, c.units));
        const before = out.slice(0, out.indexOf(W.S9)).split('\n');
        for (const line of c.shown) assert.ok(before.includes(line), `${line}\n${out}`);
        for (const line of c.hidden) assert.equal(before.includes(line), false, `${line}\n${out}`);
        assert.equal(maker(e).allowance, c.units);
        assert.equal(maker(e).registered, c.values.registered ?? true);
        assert.equal(e.chain.sends.some((s) => s.to === SET.matching), false);
        assert.ok(out.includes(`\n${W.V13(finalShown(e), c.typed)}\n`), out);
      });
    });
  }

  it('reads an amount exactly, in units, with no floating point', () => {
    assert.equal(parseAmount(TYPED), AMOUNT);
    assert.equal(parseAmount('0'), 0n);
    assert.equal(parseAmount('0.000001'), 1n);
    assert.equal(parseAmount('007.5'), 7_500_000n);
    assert.equal(parseAmount(MOST), UINT256_MAX);
    assert.equal(parseAmount(ABOVE_MOST), 'large');
    for (const bad of ['-1', '+1', '1e3', '1E3', '1,000', '1 000', ' 1', '1 ', '', '1.', '.5', '1.2345678', '0x10', 'max', 'all']) assert.equal(parseAmount(bad), null, bad);
  });

  const amounts: Array<{ name: string; refuse: string; line: string; right: string }> = [
    { name: 'a sign', refuse: '-1', line: W.A11, right: '1' },
    { name: 'an exponent', refuse: '1e3', line: W.A11, right: '1000' },
    { name: 'a comma', refuse: '1,000', line: W.A11, right: '1000' },
    { name: 'seven places', refuse: '1.2345678', line: W.A11, right: TYPED },
    { name: 'a blank', refuse: '1 000', line: W.A11, right: '1000' },
    { name: 'an empty amount', refuse: '', line: W.A11, right: '0' },
    { name: 'max', refuse: 'max', line: W.A11, right: MOST },
    { name: 'an amount too large', refuse: ABOVE_MOST, line: W.A12, right: MOST },
  ];
  for (const c of amounts) {
    it(`refuses ${c.name} before reading anything; the amount put right passes`, async () => {
      const before = refused.length;
      const no = await settingsOnly(['approve', MAKER_LABEL, c.refuse]);
      assert.equal(no.out, `${c.line}\n`);
      assert.equal(no.code, 1);
      const yes = await settingsOnly(['approve', MAKER_LABEL, c.right]);
      assert.equal(yes.out, `${W.A1('POLYGON_RPC_URL')}\n`);
      assert.equal(refused.length, before);
    });
  }

  const argv: Array<{ name: string; refuse: string[]; line: string; right: string[] }> = [
    { name: 'no amount', refuse: ['approve', MAKER_LABEL], line: W.A11, right: ['approve', MAKER_LABEL, TYPED] },
    { name: 'a flag that names a spender', refuse: ['approve', MAKER_LABEL, TYPED, '--spender', SET.matching], line: W.A10, right: ['approve', MAKER_LABEL, TYPED] },
    { name: 'a flag that names a coin', refuse: ['approve', MAKER_LABEL, TYPED, '--coin', SET.coin], line: W.A10, right: ['approve', MAKER_LABEL, TYPED] },
    { name: 'a spender where nothing goes', refuse: ['approve', MAKER_LABEL, TYPED, SET.matching], line: W.A10, right: ['approve', MAKER_LABEL, TYPED] },
    { name: '--keystores with no folder', refuse: ['approve', MAKER_LABEL, TYPED, '--keystores'], line: W.A10, right: ['approve', MAKER_LABEL, TYPED, '--keystores', 'k'] },
  ];
  for (const c of argv) {
    it(`refuses ${c.name} before reading anything; without it the arguments pass`, async () => {
      const before = refused.length;
      const no = await settingsOnly(c.refuse);
      assert.equal(no.out, `${c.line}\n`);
      assert.equal(no.code, 1);
      const yes = await settingsOnly(c.right);
      assert.equal(yes.out, `${W.A1('POLYGON_RPC_URL')}\n`);
      assert.equal(refused.length, before);
    });
  }

  it('a set that fails its checks is X1, with nothing signed or sent; the verified set passes', async () => {
    await withExample(async (e) => {
      standing(e);
      e.chain.modules.POSITION_MODULE = '0x0000000000000000000000000000000000000000';
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => x.controller.abort() });
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.X1('core.getModule(positions)')}\n`), out);
      assert.equal(signatures(w), 0);
      assert.equal(rawSends(e), 0);
    });
    await sendsOnce(standing);
  });

  it('no terminal is U3, with nothing signed or sent; a terminal passes', async () => {
    await withExample(async (e) => {
      standing(e);
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), {}, { tty: false });
      assert.equal(code, 1, out);
      assert.equal(out, `${W.U3}\n`);
      assert.equal(signatures(w), 0);
      assert.equal(rawSends(e), 0);
    });
    await sendsOnce(standing);
  });

  it('anything but yes signs and sends nothing; yes sends once', async () => {
    for (const answer of ['y', 'no', 'YES']) {
      await withExample(async (e) => {
        standing(e);
        const { w, code, out } = await runWith(e, [PASSWORD, answer], args(e), { onSleep: (x) => x.controller.abort() });
        assert.equal(signatures(w), 0, answer);
        assert.equal(rawSends(e), 0, answer);
        assert.equal(code, 1, answer);
        assert.ok(out.endsWith(`${W.S9}\n${answer}\n${W.Q11}\n`), out);
      });
    }
    await sendsOnce(standing);
  });

  it('too little POL for the most it can cost is S14, with nothing signed or sent; exactly enough sends', async () => {
    await withExample(async (e) => {
      standing(e, { pol: 4_269_999_999_999_999n });
      const { w, code, out } = await runWith(e, [PASSWORD], args(e));
      assert.equal(code, 1, out);
      assert.ok(out.endsWith(`${W.S14(MAKER_LABEL, '0.004269999999999999', '0.00427')}\n`), out);
      assert.equal(signatures(w), 0);
      assert.equal(rawSends(e), 0);
    });
    await sendsOnce((e) => standing(e, { pol: 4_270_000_000_000_000n }));
  });

  const wrongs: Array<{ name: string; tx: () => Promise<Hex> }> = [
    { name: 'another account', tx: () => STRANGER.signTransaction(approval()) },
    { name: 'another coin', tx: () => MAKER.signTransaction(approval({ to: SET.matching })) },
    { name: 'another spender', tx: () => MAKER.signTransaction(approval({ data: approvalTo(SET.matching, AMOUNT) })) },
    { name: 'another amount', tx: () => MAKER.signTransaction(approval({ data: approvalTo(SET.positions, AMOUNT + 1n) })) },
    { name: 'another chain', tx: () => MAKER.signTransaction(approval({ chainId: 80_002 })) },
    { name: 'a value', tx: () => MAKER.signTransaction(approval({ value: 1n })) },
  ];
  for (const wrong of wrongs) {
    it(`a signed call with ${wrong.name} is S19, with nothing sent; the call shown, signed the same way, sends once`, async () => {
      const replaced = await wrong.tx();
      const right = await MAKER.signTransaction(approval());
      await withExample(async (e) => {
        standing(e);
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => x.controller.abort() }, { seams: { afterTransactionSignature: () => replaced } });
        assert.equal(rawSends(e), 0);
        assert.equal(code, 1, out);
        assert.ok(out.endsWith(`${W.S9}\nyes\n${W.S19}\n`), out);
      });
      await withExample(async (e) => {
        standing(e);
        const finalize = mining(e);
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => finalize(x) }, { seams: { afterTransactionSignature: () => right } });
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
  ];
  for (const u of unclear) {
    it(`a send with ${u.name} is S16 naming approve, exit 2, after exactly one send`, async () => {
      await withExample(async (e) => {
        standing(e);
        u.set(e);
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e));
        assert.equal(code, 2, out);
        const hash = (out.match(/Prepared transaction (0x[0-9a-f]{64})\./) as RegExpMatchArray)[1] as Hex;
        assert.ok(out.endsWith(`${W.S10a(hash)}\n${W.S16(hash, 'approve')}\n`), out);
        assert.equal(rawSends(e), 1);
      });
    });
  }

  it('Ctrl+C while waiting for a final block is S17 naming approve, exit 130, after one send', async () => {
    await withExample(async (e) => {
      standing(e);
      mining(e, { finalize: () => false });
      let sleeps = 0;
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => ++sleeps === 4 && x.controller.abort() });
      assert.equal(code, 130, out);
      assert.equal(rawSends(e), 1);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.S10(hash)}\n${W.S17(hash, 'approve')}\n`), out);
    });
  });

  it('Ctrl+C while the send is in flight is S17 naming approve, exit 130, after one send', async () => {
    await withExample(async (e) => {
      standing(e);
      let w1!: World;
      e.chain.onSend = () => w1.controller.abort();
      const { w, code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onTrace: (x, ev) => ev === 'send' && (w1 = x) });
      assert.equal(code, 130, out);
      assert.equal(rawSends(e), 1);
      assert.equal(w.trace.filter((t) => t === 'send').length, 1);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.S10a(hash)}\n${W.S17(hash, 'approve')}\n`), out);
    });
  });

  it('a different final allowance is not success', async () => {
    await withExample(async (e) => {
      standing(e);
      const finalize = mining(e, { after: () => (maker(e).allowance = AMOUNT - 1n) });
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => finalize(x) });
      assert.equal(code, 1, out);
      assert.equal(rawSends(e), 1);
      assert.ok(out.endsWith(`${W.V14(finalShown(e), '1.234566', TYPED)}\n${W.S20('0.002275')}\n`), out);
      assert.equal(out.includes(W.V13(finalShown(e), TYPED)), false, out);
      assert.deepEqual(reads(e, ALLOWANCE), [atBlock(e, READ_AT_NUMBER), atBlock(e, e.chain.finalized)]);
    });
  });

  it('a receipt with status 0 is S15 naming approve, not success, even with the allowance equal; status 1 is success', async () => {
    await withExample(async (e) => {
      standing(e);
      const finalize = mining(e, { status: 0, after: () => (maker(e).allowance = AMOUNT) });
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => finalize(x) });
      assert.equal(code, 1, out);
      assert.equal(rawSends(e), 1);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.S15(hash, finalShown(e), 'approve')}\n${W.S20('0.002275')}\n`), out);
      assert.equal(out.includes(W.V13(finalShown(e), TYPED)), false, out);
    });
    await sendsOnce(standing);
  });

  it('a final read that fails is E1 with its transaction line, exit 2, claiming nothing and sending nothing again', async () => {
    await withExample(async (e) => {
      standing(e);
      const finalize = mining(e);
      e.chain.intercept = (method, params) => (method === 'eth_call' && isFinalAllowanceRead(e, params) ? { result: '0x1234' } : undefined);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => finalize(x) });
      assert.equal(code, 2, out);
      assert.equal(rawSends(e), 1);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.E1}\n${W.E1Transaction(hash)}\n`), out);
      assert.equal(out.includes('In final block'), false, out);
    });
  });

  it('a final read that never comes claims nothing and sends nothing again: Ctrl+C there is S17; when it comes, success', async () => {
    await withExample(async (e) => {
      standing(e);
      const finalize = mining(e);
      e.chain.intercept = (method, params) => (method === 'eth_call' && isFinalAllowanceRead(e, params) ? { reply: { drop: true } } : undefined);
      let sleeps = 0;
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), {
        onSleep: (x) => {
          finalize(x);
          if (++sleeps === 30) x.controller.abort();
        },
      });
      assert.equal(code, 130, out);
      assert.equal(rawSends(e), 1);
      const hash = e.chain.sends[0]!.hash;
      assert.ok(out.endsWith(`${W.S10(hash)}\n${W.S17(hash, 'approve')}\n`), out);
      assert.equal(out.includes('In final block'), false, out);
    });
    await withExample(async (e) => {
      standing(e);
      const finalize = mining(e);
      let missed = 0;
      e.chain.intercept = (method, params) => (method === 'eth_call' && isFinalAllowanceRead(e, params) && missed++ < 6 ? { reply: { drop: true } } : undefined);
      const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => finalize(x) });
      assert.equal(code, 0, out);
      assert.equal(rawSends(e), 1);
      assert.ok(missed > 6, String(missed));
      assert.ok(out.endsWith(`${W.V13(finalShown(e), TYPED)}\n${W.S20('0.002275')}\n`), out);
    });
  });
});

function standing(e: Example, values: Partial<Account> = {}): void {
  e.chain.account(MAKER.address, { pol: POL / 2n, coin: 50_000n, allowance: 50_000n, registered: true, nonce: 4n, ...values });
}

function args(e: Example, amount = TYPED): string[] {
  return ['approve', MAKER_LABEL, amount, ...keystoresFlag(e)];
}

function maker(e: Example) {
  return e.chain.accounts.get(MAKER.address.toLowerCase())!;
}

function finalShown(e: Example): string {
  return e.chain.finalized.toLocaleString('en-US');
}

function approvalTo(spender: Hex, amount: bigint): Hex {
  return encodeFunctionData({ abi: FAKE_ABI.COIN, functionName: 'approve', args: [spender, amount] });
}

function approval(over: Record<string, unknown> = {}) {
  return {
    type: 'eip1559' as const,
    chainId: 137,
    to: SET.coin,
    data: approvalTo(SET.positions, AMOUNT),
    value: 0n,
    gas: 70_000n,
    nonce: 4,
    maxFeePerGas: 61n * GWEI,
    maxPriorityFeePerGas: 30n * GWEI,
    ...over,
  };
}

function atBlock(e: Example, n: bigint): { blockHash: Hex; requireCanonical: true } {
  return { blockHash: e.chain.blocks.get(n)!.hash, requireCanonical: true };
}

function reads(e: Example, selector: Hex): unknown[] {
  return e.chain.requests.filter((r) => r.method === 'eth_call' && (r.params[0] as { data: string }).data.startsWith(selector)).map((r) => r.params[1]);
}

function isFinalAllowanceRead(e: Example, params: unknown[]): boolean {
  const call = params[0] as { to?: string; data?: string };
  return e.chain.sends.length > 0 && call.to !== undefined && getAddress(call.to) === SET.coin && call.data?.startsWith(ALLOWANCE) === true;
}

async function settingsOnly(argv: string[]): Promise<{ code: number; out: string }> {
  const w = world({ env: {}, origins: [] });
  const code = await command(w, argv);
  return { code, out: w.screen() };
}

async function sendsOnce(set: (e: Example) => void): Promise<void> {
  await withExample(async (e) => {
    set(e);
    const finalize = mining(e);
    const { code, out } = await runWith(e, [PASSWORD, 'yes'], args(e), { onSleep: (x) => finalize(x) });
    assert.equal(code, 0, out);
    assert.equal(rawSends(e), 1);
    assert.ok(out.endsWith(`${W.V13(finalShown(e), TYPED)}\n${W.S20('0.002275')}\n`), out);
  });
}
