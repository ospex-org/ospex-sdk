import './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import files, { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { Protected } from '../src/render.js';
import { openSigner, typedSigner } from '../src/unlock.js';
import { BETTOR_LABEL } from './example.js';
import { BETTOR_KEY } from './keys.js';
import { statusSet } from './fake-courier.js';
import { keystoreText } from './keystore-maker.js';
import { betArgs, bookQuote, runWith, withExample } from './runs.js';
import { leaks, type Sink } from './scanner.js';
import { assertNothingSigned, BETTOR, DECISION, GAME, PASSWORD, SET, STAKE, withTake, type TakeRun, type TakeWorld } from './take-world.js';

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(PACKAGE, 'dist');

/** Where a module's text comes from: the files last built, or the source as it stands now, its types left out. */
const TEXTS: Array<{ name: string; read: (file: string) => Promise<string> }> = [
  { name: 'the built files', read: (file) => readFile(join(DIST, file), 'utf8') },
  {
    name: 'the import statements of the source',
    read: async (file) => {
      const source = await readFile(join(PACKAGE, 'src', file.replace(/\.js$/, '.ts')), 'utf8');
      return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    },
  },
];

/** The package's own files that a module's text imports: by import, by export from, and by import(). */
const importsOf = (text: string): string[] => ts.preProcessFile(text, true, true).importedFiles.flatMap(({ fileName }) => (fileName.startsWith('./') ? [fileName.slice(2)] : []));

/** Every file of the package that a module reaches by those, with its text. */
async function graph(entry: string, read: (file: string) => Promise<string>): Promise<Map<string, string>> {
  const seen = new Map<string, string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    const text = await read(file);
    seen.set(file, text);
    queue.push(...importsOf(text));
  }
  return seen;
}

/** Whether this system's files have modes. */
const MODES = process.platform !== 'win32';

/** Runs a body and counts its reads of one file's content, by the function the package reads its files with. */
async function readsOf(path: string, body: () => Promise<void>): Promise<number> {
  const inner = files.readFile;
  let reads = 0;
  const counted = (...asked: Parameters<typeof inner>): ReturnType<typeof inner> => {
    if (asked[0] === path) reads += 1;
    return inner(...asked);
  };
  Object.assign(files, { readFile: counted });
  syncBuiltinESMExports();
  try {
    await body();
  } finally {
    Object.assign(files, { readFile: inner });
    syncBuiltinESMExports();
  }
  return reads;
}

describe('nobody is asked', () => {
  it('with no terminal and its input closed a run completes, and nothing prompted', async () => {
    await withTake(async (t) => {
      const r = await t.take();
      assert.equal(r.code, 0);
      assert.equal(r.world.trace.includes('prompt'), false);
      assert.deepEqual([r.world.terminal.hiddenReads, r.world.terminal.listeners], [0, 0]);
    });
  });

  for (const { name, read } of TEXTS) {
    it(`take reaches no prompt, by ${name}`, async () => {
      const asks = /(?:ctx|process)\.stdin|setRawMode|readline/;
      const reached = await graph('take.js', read);
      assert.ok(reached.has('courier.js') && reached.has('unlock.js') && reached.has('take-record.js'), [...reached.keys()].join(' '));
      for (const forbidden of ['prompt.js', 'keystore.js', 'main.js', 'bet.js', 'quote.js', 'send.js', 'market.js']) assert.equal(reached.has(forbidden), false, forbidden);
      for (const [file, text] of reached) assert.equal(asks.test(text), false, file);
      assert.ok(asks.test((await graph('bet.js', read)).get('prompt.js') ?? ''), 'the search finds the prompt in a graph that has it');
    });
  }
});

describe('orders only', () => {
  it('the walk follows every way to import, and take names every module it imports in plain text', async () => {
    assert.deepEqual(importsOf("import './a.js'; import { b } from './b.js'; export * from './c.js'; const d = import('./d.js'); import 'viem';"), ['a.js', 'b.js', 'c.js', 'd.js']);
    for (const { read } of TEXTS) for (const [file, text] of await graph('take.js', read)) assert.doesNotMatch(text, /\bimport\s*\((?!\s*['"])/, file);
  });

  for (const { name, read } of TEXTS) {
    it(`take reaches no code of this package that signs or sends a transaction, by ${name}`, async () => {
      const sends = /eth_sendRawTransaction|sendRaw|signTransaction|serializeTransaction/;
      const reached = await graph('take.js', read);
      for (const forbidden of ['transaction.js', 'key.js', 'send.js', 'payout.js', 'payout-init.js', 'owed.js', 'setup.js']) assert.equal(reached.has(forbidden), false, forbidden);
      for (const [file, text] of reached) assert.equal(sends.test(text), false, file);
      assert.ok(sends.test((await graph('payout.js', read)).get('transaction.js') ?? ''), 'the search finds the one sender in a graph that has it');
    });
  }

  it('the key has two members, its address and its typed-data signature, and it is frozen', async () => {
    const opened = await openSigner(keystoreText(BETTOR_KEY, PASSWORD), PASSWORD, new Protected([]));
    assert.ok(opened.ok);
    const key = typedSigner(opened.address, opened.signer);
    assert.deepEqual(Object.getOwnPropertyNames(key).sort(), ['address', 'signTypedData']);
    assert.ok(Object.isFrozen(key));
    assert.equal(Object.getPrototypeOf(key), Object.prototype);
  });

  it('no run sends a transaction', async () => {
    await withTake(async (t) => {
      await t.take();
      t.crosses = false;
      await t.take({ decision: 'second' });
      assert.equal(t.signings.length, 2);
      assert.equal(t.e.chain.requests.some((r) => r.method === 'eth_sendRawTransaction'), false);
    });
  });
});

describe('what is short is said', () => {
  const SHORT: Array<{ name: string; account: { registered?: boolean; coin?: bigint; allowance?: bigint }; refusal: string; short: string[]; says: RegExp }> = [
    { name: 'no registration of the relay', account: { registered: false }, refusal: 'NOT_REGISTERED', short: ['relay'], says: /relay/i },
    { name: 'a balance below the stake', account: { coin: 9_999n }, refusal: 'CANNOT_PAY', short: ['balance'], says: /0\.009999/ },
    { name: 'no allowance', account: { allowance: 0n }, refusal: 'CANNOT_PAY', short: ['allowance'], says: /allows the positions contract 0 USDC/ },
    { name: 'neither balance nor allowance', account: { coin: 0n, allowance: 0n }, refusal: 'CANNOT_PAY', short: ['balance', 'allowance'], says: /allows the positions contract 0 USDC/ },
  ];
  for (const s of SHORT) {
    it(`${s.name}: named, with no signature and no transaction`, async () => {
      await withTake(async (t) => {
        Object.assign(t.e.chain.accounts.get(BETTOR.address.toLowerCase())!, s.account);
        const r = await t.take();
        assert.equal(r.code, 1);
        assert.deepEqual(r.result.short, s.short);
        assert.match(r.stderr, s.says);
        await assertNothingSigned(t, r, 'refused', s.refusal);
        assert.equal(t.e.chain.requests.some((x) => x.method === 'eth_sendRawTransaction'), false);
      });
    });
  }

  it('exactly the stake, held and allowed, is enough', async () => {
    await withTake(async (t) => {
      Object.assign(t.e.chain.accounts.get(BETTOR.address.toLowerCase())!, { coin: STAKE, allowance: STAKE });
      assert.equal((await t.take()).result.state, 'filled');
    });
  });

  it("a stake above the contract's cap is refused, and the cap itself is a bet", async () => {
    await withTake(async (t) => {
      await assertNothingSigned(t, await t.take({ stake: '0.0101' }), 'refused', 'ABOVE_CAP');
      assert.equal((await t.take()).result.state, 'filled');
    });
  });
});

describe('no secret', () => {
  const MARKER = 'hostile-marker-in-returned-prose';

  /** Every place a run writes or sends to, against the values none of them may hold. */
  async function assertKept(t: TakeWorld): Promise<void> {
    const keystore = JSON.parse(await readFile(join(t.e.keystores.path, BETTOR_LABEL), 'utf8')) as { crypto: { ciphertext: string } };
    const hosts = t.e.origins.map((o) => new URL(o).host);
    const never = [PASSWORD, BETTOR_KEY.slice(2), keystore.crypto.ciphertext.replace(/^0x/, ''), t.passwordFile, JSON.stringify(t.passwordFile).slice(1, -1), 'password-file', MARKER];
    const written: Sink[] = t.runs.flatMap((r, i) => [{ name: `stdout ${i}`, text: r.stdout }, { name: `stderr ${i}`, text: r.stderr }]);
    for (const file of await readdir(t.state)) written.push({ name: file, text: await readFile(join(t.state, file), 'utf8') });
    const sent: Sink[] = [...t.e.chain.server.received, ...t.e.courier.received].map((r) => ({ name: 'a request', text: r.path + r.body }));
    const signatures = t.e.courier.orderPosts.map((p) => p.signature.slice(2));
    assert.deepEqual(leaks(written, [...never, ...hosts, ...signatures]), []);
    assert.deepEqual(leaks(sent, never), []);
  }

  it('a bet filled, one not filled, and one stopped by an error with hostile text', async () => {
    await withTake(async (t) => {
      await t.take();
      t.crosses = false;
      await t.take({ decision: 'second' });
      await t.take({ decision: 'third' }, { onSleep: () => { throw new Error(`${PASSWORD} ${MARKER}`); } });
      assert.deepEqual(t.runs.map((r) => r.result.state), ['filled', 'not filled', 'not known']);
      await assertKept(t);
    });
  });

  const PASSWORDS: Array<{ name: string; refusal: string; ready: (path: string) => Promise<void> }> = [
    { name: 'a wrong password', refusal: 'WRONG_PASSWORD', ready: (path) => writeFile(path, 'another-made-up-password') },
    { name: 'an empty password file', refusal: 'WRONG_PASSWORD', ready: (path) => writeFile(path, '') },
    { name: 'no password file', refusal: 'PASSWORD_FILE', ready: (path) => rm(path) },
    { name: 'a folder in its place', refusal: 'PASSWORD_FILE', ready: async (path) => { await rm(path); await mkdir(path); } },
    { name: 'a password file over 1 KiB', refusal: 'PASSWORD_FILE', ready: (path) => writeFile(path, `${PASSWORD}${' '.repeat(1024)}`) },
  ];
  for (const p of PASSWORDS) {
    it(`${p.name}: refused, and no path or password in a word of it`, async () => {
      await withTake(async (t) => {
        await p.ready(t.passwordFile);
        const r = await t.take();
        assert.equal(r.code, 1);
        await assertNothingSigned(t, r, 'refused', p.refusal);
        assert.equal(t.e.chain.server.received.length, 0);
        await assertKept(t);
        assert.equal(r.stderr.includes('another-made-up-password'), false);
      });
    });
  }

  it('where the system has file modes, a password file that its group or others can read is not read, and one that only its user can read is; where it has none, each is read', async () => {
    for (const [mode, own] of [[0o644, false], [0o640, false], [0o604, false], [0o600, true], [0o400, true]] as const) {
      await withTake(async (t) => {
        await chmod(t.passwordFile, mode);
        const reads = await readsOf(t.passwordFile, async () => {
          const r = await t.take();
          if (own || !MODES) assert.equal(r.result.state, 'filled', r.stderr);
          else await assertNothingSigned(t, r, 'refused', 'PASSWORD_FILE');
        });
        assert.equal(reads, own || !MODES ? 1 : 0, `its content, at mode ${mode.toString(8)}`);
      });
    }
  });

  it('a password file that is not a regular one, or is over 1 KiB, is refused with its content never read, and the one that is used is read once', async () => {
    const CONTENTS: Array<{ reads: number; ready: (path: string) => Promise<void> }> = [
      { reads: 0, ready: async (path) => { await rm(path); await mkdir(path); } },
      { reads: 0, ready: (path) => writeFile(path, `${PASSWORD}${' '.repeat(1024)}`) },
      { reads: 1, ready: async () => {} },
    ];
    for (const { reads, ready } of CONTENTS) {
      await withTake(async (t) => {
        await ready(t.passwordFile);
        const seen = await readsOf(t.passwordFile, async () => {
          const r = await t.take();
          if (reads === 1) assert.equal(r.result.state, 'filled', r.stderr);
          else await assertNothingSigned(t, r, 'refused', 'PASSWORD_FILE');
        });
        assert.equal(seen, reads);
      });
    }
  });

  it('hostile text in what the courier and the node answer reaches nothing that is written', async () => {
    await withTake(async (t) => {
      const hostile = `${PASSWORD} ${BETTOR_KEY} ${t.passwordFile} ${MARKER}`;
      t.e.courier.postOrder = () => ({ status: 400, body: { error: hostile, code: hostile } });
      const refusedPost = await t.take();
      assert.deepEqual([refusedPost.result.state, refusedPost.result.refusal], ['not filled', null]);
      t.e.courier.book = () => ({ status: 500, body: { error: hostile, code: hostile } });
      assert.equal((await t.take({ decision: 'second' })).result.state, 'refused');
      t.e.chain.intercept = () => ({ error: { code: -32000, message: hostile } });
      assert.equal((await t.take({ decision: 'third' })).result.state, 'refused');
      await assertKept(t);
    });
  });

  it("a refusal's name that is itself the password is not written", async () => {
    await withTake(async (t) => {
      const password = 'MadeUpPasswordThatReadsAsAName';
      await t.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, password));
      await writeFile(t.passwordFile, password);
      t.e.courier.postOrder = () => ({ status: 403, body: { error: 'Refused.', code: password } });
      const r = await t.take();
      assert.deepEqual([r.result.state, r.result.refusal], ['not filled', null]);
      for (const text of [r.stdout, r.stderr, JSON.stringify(await t.record())]) assert.equal(text.includes(password), false);
    });
  });
});

/** Arguments with one flag's value replaced. */
const replaced = (argv: string[], flag: string, value: string): string[] => argv.map((v, i) => (i === argv.indexOf(flag) + 1 ? value : v));
/** Arguments with one flag and its value left out. */
const without = (argv: string[], flag: string): string[] => argv.filter((_, i) => i !== argv.indexOf(flag) && i !== argv.indexOf(flag) + 1);

describe('one line', () => {
  const ARGUMENTS: Array<{ name: string; argv: (argv: string[]) => string[] }> = [
    { name: 'no arguments', argv: () => ['take'] },
    { name: 'an unknown flag', argv: (a) => [...a, '--yes'] },
    { name: 'a password flag', argv: (a) => [...a, '--password', 'x'] },
    { name: 'a price flag', argv: (a) => [...a, '--price', '+150'] },
    { name: 'a flag given twice', argv: (a) => [...a, '--stake', '0.01'] },
    { name: 'a second positional', argv: (a) => [...a, 'again'] },
    ...['--game', '--market', '--side', '--stake', '--decision'].map((flag) => ({ name: `no ${flag}`, argv: (a: string[]) => without(a, flag) })),
    { name: 'a game that is not a number', argv: (a) => replaced(a, '--game', '0x1') },
    { name: 'a market of another name', argv: (a) => replaced(a, '--market', 'runline') },
    { name: 'a side of another market', argv: (a) => replaced(a, '--side', 'over') },
    { name: 'a line on a moneyline', argv: (a) => [...a, '--line-ticks', '0'] },
    { name: 'a spread with no line', argv: (a) => replaced(a, '--market', 'spread') },
    { name: 'a line with a point', argv: (a) => [...replaced(a, '--market', 'spread'), '--line-ticks', '-3.5'] },
    { name: 'a line past the contract', argv: (a) => [...replaced(a, '--market', 'spread'), '--line-ticks', '1000001'] },
    { name: 'a stake of nothing', argv: (a) => replaced(a, '--stake', '0') },
    { name: 'a name that is a path', argv: (a) => replaced(a, '--decision', '../other') },
    { name: 'a name of 101 letters', argv: (a) => replaced(a, '--decision', 'a'.repeat(101)) },
  ];

  it(`refused arguments, ${ARGUMENTS.length} of them: one line, exit 1, and nothing asked of the node or the courier`, async () => {
    await withTake(async (t) => {
      for (const c of ARGUMENTS) {
        const r = await t.command(c.argv(t.argv()));
        assert.deepEqual([r.code, r.result.state, r.result.refusal], [1, 'refused', 'ARGUMENTS'], c.name);
        assert.notEqual(r.stderr, '', c.name);
      }
      assert.equal(t.e.chain.server.received.length + t.e.courier.received.length, 0);
      assert.equal((await t.take({ decision: 'a'.repeat(100) })).result.state, 'filled');
    });
  });

  it('a setting that is missing or not one: one line, exit 1, and the setting named', async () => {
    await withTake(async (t) => {
      for (const name of ['POLYGON_RPC_URL', 'OSPEX_COURIER_URL', 'OSPEX_TAKE_PASSWORD_FILE', 'OSPEX_TAKE_STATE']) {
        for (const value of [undefined, '', 'neither-an-address-nor-a-path']) {
          const r = await t.take({}, { settings: { [name]: value } });
          assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.decision], [1, 'refused', 'SETTINGS', DECISION], `${name} ${value}`);
          assert.ok(r.stderr.includes(name), name);
        }
      }
      assert.equal(t.signings.length, 0);
    });
  });

  const ENDS: Array<{ name: string; ready: (t: TakeWorld) => void; refusal: string }> = [
    { name: 'a node that never answers', ready: (t) => void (t.e.chain.intercept = () => ({ reply: { drop: true } })), refusal: 'NODE_SILENT' },
    { name: 'a node on another chain', ready: (t) => void (t.e.chain.intercept = (method) => (method === 'eth_chainId' ? { result: '0x1' } : undefined)), refusal: 'WRONG_CHAIN' },
    { name: 'a courier that never answers', ready: (t) => void (t.e.courier.status = () => ({ drop: true })), refusal: 'COURIER_SILENT' },
    { name: 'a courier whose book is not one', ready: (t) => void (t.e.courier.book = () => ({ status: 200, body: {} })), refusal: 'COURIER_UNREADABLE' },
    { name: 'a courier that serves another set', ready: (t) => void (t.e.courier.status = () => ({ status: 200, body: { run: null, set: { ...statusSet(), matching: SET.games } } })), refusal: 'SET_DIFFERS' },
    { name: 'a game the chain does not have', ready: (t) => void t.e.chain.games.delete(GAME), refusal: 'UNKNOWN_GAME' },
    { name: 'a game with no written start', ready: (t) => void (t.e.chain.games.get(GAME)!.status = 1), refusal: 'NO_WRITTEN_START' },
  ];
  for (const end of ENDS) {
    it(`${end.name}: refused, as ${end.refusal}, with nothing signed`, async () => {
      await withTake(async (t) => {
        end.ready(t);
        const r = await t.take();
        assert.equal(r.code, 1);
        await assertNothingSigned(t, r, 'refused', end.refusal);
      });
    });
  }

  it('each ending leaves empty what it does not know, and nothing else', async () => {
    const UNPROVED = ['filled', 'final', 'odds', 'wins'];
    const UNSIGNED = [...UNPROVED, 'order'];
    const PICK = ['decision', 'game', 'lineTicks', 'market', 'side', 'stake'];
    const CASES: Array<{ name: string; run: (t: TakeWorld) => Promise<TakeRun>; empty: string[] }> = [
      { name: 'refused arguments', run: (t) => t.command(['take']), empty: [...UNSIGNED, ...PICK, 'account', 'quote', 'start'] },
      { name: 'a setting', run: (t) => t.take({}, { settings: { OSPEX_COURIER_URL: undefined } }), empty: [...UNSIGNED, 'account', 'quote', 'start'] },
      { name: 'the password', run: async (t) => { await rm(t.passwordFile); return t.take(); }, empty: [...UNSIGNED, 'account', 'quote', 'start'] },
      { name: 'the node', run: (t) => { t.e.chain.intercept = () => ({ reply: { drop: true } }); return t.take(); }, empty: [...UNSIGNED, 'quote', 'start'] },
      { name: 'no quote', run: (t) => t.take({ side: 'away' }), empty: [...UNSIGNED, 'quote', 'refusal'] },
      { name: 'a stake that fits nothing', run: (t) => { t.offer(SET.moneyline, 0, 'B', [{ oddsTick: 10_100 }]); return t.take({ stake: '0.0099' }); }, empty: UNSIGNED },
      { name: 'a bet not proved', run: (t) => { t.finalizes = false; return t.take(); }, empty: UNPROVED },
      { name: 'a bet that filled nothing', run: (t) => { t.crosses = false; return t.take(); }, empty: ['odds', 'refusal'] },
      { name: 'a bet filled', run: (t) => t.take(), empty: ['refusal'] },
    ];
    for (const c of CASES) {
      await withTake(async (t) => {
        const { result } = await c.run(t);
        assert.deepEqual(Object.entries(result).flatMap(([key, value]) => (value === null ? [key] : [])).sort(), [...c.empty].sort(), c.name);
      });
    }
  });

  it('the built command with no settings and its input closed writes one line and exits 1', async () => {
    const args = ['take', 'nobody', '--game', '1', '--market', 'moneyline', '--side', 'home', '--stake', '0.01', '--decision', 'd'];
    const r = spawnSync(process.execPath, [join(DIST, 'main.js'), ...args], { env: {}, input: '', encoding: 'utf8' });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /^\{[^\n]*\}\n$/);
    assert.deepEqual([(JSON.parse(r.stdout) as { state: string }).state, r.stderr.includes('POLYGON_RPC_URL')], ['refused', true]);
  });
});

describe('the others stand', () => {
  it('a post refused for a passing reason is repeated once, the same bytes, under one signature', async () => {
    await withTake(async (t) => {
      const inner = t.e.courier.postOrder;
      t.e.courier.postOrder = () => {
        t.e.courier.postOrder = inner;
        return { status: 503, body: { error: 'Busy.', code: 'CHAIN_UNREACHABLE' } };
      };
      const r = await t.take();
      const bodies = t.e.courier.received.filter((x) => x.method === 'POST').map((x) => x.body);
      assert.deepEqual([r.result.state, bodies.length, bodies[0] === bodies[1], t.signings.length], ['filled', 2, true, 1], r.stderr);
    });
  });

  it("bet reads the moneyline's book, at line 0", async () => {
    await withExample(async (e) => {
      bookQuote(e);
      await runWith(e, [PASSWORD], betArgs(e));
      const reads = e.courier.received.filter((r) => r.path.startsWith('/v1/book')).map((r) => new URL(r.path, 'http://127.0.0.1').searchParams);
      assert.ok(reads.length > 0);
      for (const q of reads) assert.deepEqual([q.get('scorer'), q.get('lineTicks')], [SET.moneyline, '0']);
    });
  });
});
