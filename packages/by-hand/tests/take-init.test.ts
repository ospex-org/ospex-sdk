import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createDecipheriv, scryptSync } from 'node:crypto';
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { keccak256, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Context } from '../src/context.js';
import { run } from '../src/main.js';
import { openedAtOnce, writesOf } from './file-door.js';
import { BETTOR_KEY, PASSWORD } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { DIST, reachedBy, TEXTS } from './reach.js';
import { mining } from './runs.js';
import { found } from './scanner.js';
import { withTake } from './take-world.js';
import { command, world, type World } from './world.js';

const LABEL = 'ospex-test-agent';
const SETTING = 'OSPEX_TAKE_PASSWORD_FILE';
/** Whether this system's files have modes. */
const MODES = process.platform !== 'win32';
const MODE_BITS = 0o777;
/** The memory the keystore's scrypt may use here, in bytes. */
const SCRYPT_MEMORY = 1 << 28;
const ONE_LINE = /^\{[^\n]*\}\n$/;
const ANY_ADDRESS = /0x[0-9a-fA-F]{40}/;

interface InitLine {
  state: string;
  refusal: string | null;
  label: string | null;
  address: string | null;
}

interface InitRun {
  code: number;
  line: InitLine;
  stdout: string;
  stderr: string;
  requests: number;
  /** The names of the settings it read. */
  settings: string[];
}

interface InitOptions {
  env?: Record<string, string | undefined>;
  /** Called after each of the two files is made for good: `password`, then `keystore`. */
  after?: (step: string, w: World) => void;
  label?: string;
  /** The arguments, in place of the right ones. */
  argv?: readonly string[];
}

/** The private key inside a version-3 keystore of scrypt and aes-128-ctr, by the format's own steps and none of the package's. */
function keyIn(keystore: string, password: string): Hex {
  const { crypto } = JSON.parse(keystore) as { crypto: { ciphertext: string; mac: string; cipherparams: { iv: string }; kdfparams: { salt: string; n: number; r: number; p: number; dklen: number } } };
  const bytes = (hex: string): Buffer => Buffer.from(hex.replace(/^0x/, ''), 'hex');
  const { salt, n, r, p, dklen } = crypto.kdfparams;
  const derived = scryptSync(password, bytes(salt), dklen, { N: n, r, p, maxmem: SCRYPT_MEMORY });
  const mac = keccak256(Buffer.concat([derived.subarray(16, 32), bytes(crypto.ciphertext)]));
  assert.equal(mac.slice(2), crypto.mac.replace(/^0x/, ''), 'the password opens the keystore');
  const decipher = createDecipheriv('aes-128-ctr', derived.subarray(0, 16), bytes(crypto.cipherparams.iv));
  return `0x${Buffer.concat([decipher.update(bytes(crypto.ciphertext)), decipher.final()]).toString('hex')}`;
}

/** A folder of one test's own, with nothing in it but what the test puts there. */
class Place {
  constructor(readonly root: string) {}

  get keystores(): string {
    return join(this.root, 'keystores');
  }
  get keystore(): string {
    return join(this.keystores, LABEL);
  }
  get password(): string {
    return join(this.root, 'password-file');
  }
  get argv(): string[] {
    return ['take', LABEL, '--init', '--keystores', this.keystores];
  }

  /** Every file and folder here, by its name, with each file's bytes. */
  async all(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const entry of await readdir(this.root, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      out[path.slice(this.root.length + 1).replaceAll('\\', '/')] = entry.isFile() ? await readFile(path, 'hex') : 'not a file';
    }
    return out;
  }

  /** One run with no terminal, its input closed and no network: its stdout is held to one line of JSON, whatever its ending. */
  async init(options: InitOptions = {}): Promise<InitRun> {
    const { env = {}, label = LABEL, after } = options;
    const argv = options.argv ?? ['take', label, '--init', '--keystores', this.keystores];
    const w: World = world({
      env: { [SETTING]: this.password, ...env },
      origins: [],
      tty: false,
      seams: { afterDurable: (step) => after?.(step, w) },
    });
    let requests = 0;
    const settings = new Set<string>();
    const ctx: Context = {
      ...w.ctx,
      env: new Proxy(w.ctx.env, {
        get: (all, name) => {
          settings.add(String(name));
          return Reflect.get(all, name) as string | undefined;
        },
      }),
      fetch: () => {
        requests += 1;
        return Promise.reject(new TypeError('no request is answered here'));
      },
    };
    const code = await run(argv, ctx);
    const stdout = w.stdout();
    assert.match(stdout, ONE_LINE, 'stdout is one line of JSON');
    const line = JSON.parse(stdout) as InitLine;
    assert.deepEqual(Object.keys(line).sort(), ['address', 'label', 'refusal', 'state']);
    assert.equal(w.trace.includes('prompt'), false);
    return { code, line, stdout, stderr: w.stderr(), requests, settings: [...settings] };
  }
}

async function withPlace(body: (p: Place) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'by-hand-init-'));
  try {
    await body(new Place(root));
    assert.deepEqual(refused, [], 'no request leaves the test');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Holds a run to one that made no key, as this refusal. */
function assertRefused(r: InitRun, refusal: string, label: string | null = LABEL): void {
  assert.deepEqual([r.code, r.line], [1, { state: 'refused', refusal, label, address: null }], r.stderr);
  assert.notEqual(r.stderr, '');
}

/** Runs once and holds all that it writes: the password to its own file alone, the encrypted key to the keystore alone, and the key to neither. */
async function assertKept(p: Place, failing: string | null, options: InitOptions, refusal: string | null): Promise<void> {
  const { result: r, written } = await writesOf(failing, () => p.init(options));
  const password = written.get(p.password)!;
  const keystore = written.get(p.keystore);
  const key = keystore === undefined ? [] : [keyIn(keystore, password).slice(2)];
  const encrypted = keystore === undefined ? [] : [(JSON.parse(keystore) as { crypto: { ciphertext: string } }).crypto.ciphertext];
  assert.equal(found(r.stdout + r.stderr, [password, ...key, ...encrypted]).length, 0, 'a secret is in what the run says');
  assert.equal(r.line.refusal, refusal, r.stderr);
  for (const [path, text] of written) {
    assert.ok(path === p.password || path === p.keystore, 'no third file is written');
    assert.equal(found(text, path === p.password ? key : [password, ...key]).length, 0, 'a secret is in a file that is not its own');
  }
  assert.deepEqual(Object.keys(await p.all()).filter((name) => !['keystores', `keystores/${LABEL}`, 'password-file'].includes(name)), []);
}

/** The built command, its input closed: its exit code and its two streams. */
const built = (argv: readonly string[], env: Record<string, string>, options: readonly string[] = []) =>
  spawnSync(process.execPath, [...options, join(DIST, 'main.js'), ...argv], { env, input: '', encoding: 'utf8' });

describe('a key is made', () => {
  it('its two files are there with their modes and nothing else is, and the keystore holds the key of the address on stdout', async () => {
    await withPlace(async (p) => {
      const r = await p.init();
      const password = await readFile(p.password, 'utf8');
      const { address } = privateKeyToAccount(keyIn(await readFile(p.keystore, 'utf8'), password));
      assert.deepEqual([r.code, r.line], [0, { state: 'made', refusal: null, label: LABEL, address }], r.stderr);
      assert.match(password, /^[0-9a-f]{64}$/);
      assert.deepEqual(Object.keys(await p.all()).sort(), ['keystores', `keystores/${LABEL}`, 'password-file']);
      if (!MODES) return;
      const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & MODE_BITS;
      assert.deepEqual([await modeOf(p.password), await modeOf(p.keystore), await modeOf(p.keystores)], [0o400, 0o600, 0o700]);
    });
  });

  it('two accounts share neither a key nor a password', async () => {
    await withPlace(async (p) => {
      const other = join(p.root, 'password-file-2');
      const runs = [await p.init(), await p.init({ label: `${LABEL}-2`, env: { [SETTING]: other } })];
      assert.deepEqual(runs.map((r) => r.line.state), ['made', 'made']);
      assert.notEqual(runs[0]!.line.address, runs[1]!.line.address);
      assert.notEqual(await readFile(p.password, 'utf8'), await readFile(other, 'utf8'));
    });
  });

  it('a run of setup and a run of take each open that key with that file', async () => {
    await withTake(async (t) => {
      const passwordFile = join(t.root, 'made-password-file');
      const keystores = ['--keystores', t.e.keystores.path];
      const w = world({ env: { [SETTING]: passwordFile }, origins: [], tty: false });
      assert.equal(await command(w, ['take', LABEL, '--init', ...keystores]), 0, w.stderr());
      const { address } = JSON.parse(w.stdout()) as { address: Hex };

      t.e.chain.account(address, { pol: 10n ** 18n, coin: 50_000n, allowance: 0n, registered: false });
      const finalize = mining(t.e);
      const s: World = t.e.world(['yes', 'yes'], { onSleep: () => finalize(s) });
      assert.equal(await command(s, ['setup', LABEL, '--password-file', passwordFile, ...keystores]), 0, s.screen());
      assert.deepEqual(t.e.chain.sends.map((sent) => sent.from.toLowerCase()), [address.toLowerCase(), address.toLowerCase()]);

      t.e.chain.account(address, { pol: 10n ** 18n, coin: 50_000n, allowance: 50_000n, registered: true });
      t.crosses = false;
      const r = await t.take({ label: LABEL }, { settings: { [SETTING]: passwordFile } });
      assert.deepEqual([r.result.state, r.result.account, t.posted.map((o) => o.account)], ['not filled', address, [address]], r.stderr);
    });
  });
});

describe('never over anything', () => {
  const ANOTHER_KEYSTORE = keystoreText(BETTOR_KEY, PASSWORD);
  const KEYSTORE_THERE = `There is already a keystore named ${LABEL} in the keystores folder.`;
  const PASSWORD_THERE = `The file named by ${SETTING} is already there`;
  const THERE = [
    { name: 'a keystore of that label', keystore: true, password: false, refusal: 'KEYSTORE_EXISTS' },
    { name: 'the password file', keystore: false, password: true, refusal: 'PASSWORD_FILE_EXISTS' },
    { name: 'a keystore of that label and the password file', keystore: true, password: true, refusal: 'BOTH_EXIST' },
  ];
  for (const there of THERE) {
    it(`${there.name}, there already: refused and named, and every file is what it was`, async () => {
      await withPlace(async (p) => {
        await mkdir(p.keystores);
        if (there.keystore) await writeFile(p.keystore, ANOTHER_KEYSTORE);
        if (there.password) await writeFile(p.password, PASSWORD);
        const before = await p.all();
        const r = await p.init();
        assert.deepEqual(await p.all(), before);
        assertRefused(r, there.refusal);
        assert.deepEqual([r.stderr.includes(KEYSTORE_THERE), r.stderr.includes(PASSWORD_THERE)], [there.keystore, there.password], r.stderr);
      });
    });
  }

  it('a keystore that comes to be there after the look is left as it is, byte for byte', async () => {
    await withPlace(async (p) => {
      const r = await p.init({ after: (step) => step === 'password' && writeFileSync(p.keystore, ANOTHER_KEYSTORE) });
      assert.equal(await readFile(p.keystore, 'utf8'), ANOTHER_KEYSTORE);
      assertRefused(r, 'KEYSTORE_EXISTS');
    });
  });

  it('a link that leads nowhere is not followed, whether it is there already or comes after the look', async () => {
    if (!MODES) return;
    await withPlace(async (p) => {
      const elsewhere = join(p.root, 'elsewhere');
      await symlink(elsewhere, p.password);
      assertRefused(await p.init(), 'PASSWORD_FILE_EXISTS');
      await rm(p.password);
      assertRefused(await p.init({ after: (step) => step === 'password' && symlinkSync(elsewhere, p.keystore) }), 'KEYSTORE_EXISTS');
      await assert.rejects(stat(elsewhere));
    });
  });

  for (const { name, own, refusal } of [
    { name: 'with one password file', own: false, refusal: 'PASSWORD_FILE_EXISTS' },
    { name: 'with a password file each', own: true, refusal: 'KEYSTORE_EXISTS' },
  ]) {
    it(`two runs at once, ${name}, both past the look: one key is made, and the other run refuses`, async () => {
      await withPlace(async (p) => {
        const passwords = [p.password, own ? join(p.root, 'password-file-2') : p.password];
        const runs = await openedAtOnce(own ? p.keystore : p.password, passwords.length, () => Promise.all(passwords.map((path) => p.init({ env: { [SETTING]: path } }))));
        assert.deepEqual(runs.map((r) => r.line.state).sort(), ['made', 'refused']);
        const won = runs[0]!.line.state === 'made' ? 0 : 1;
        assertRefused(runs[1 - won]!, refusal);
        const key = keyIn(await readFile(p.keystore, 'utf8'), await readFile(passwords[won]!, 'utf8'));
        assert.equal(privateKeyToAccount(key).address, runs[won]!.line.address);
        const before = await p.all();
        assertRefused(await p.init({ env: { [SETTING]: passwords[won] } }), 'BOTH_EXIST');
        assert.deepEqual(await p.all(), before);
      });
    });
  }

  it('a run stopped between its two files leaves the password file alone: the next run names it and says when it can be removed, and once it is, a key is made', async () => {
    await withPlace(async (p) => {
      const stop = (): never => {
        throw new Error('stopped');
      };
      assertRefused(await p.init({ after: stop }), 'UNEXPECTED');
      assert.deepEqual(Object.keys(await p.all()).sort(), ['keystores', 'password-file']);
      const next = await p.init();
      assertRefused(next, 'PASSWORD_FILE_EXISTS');
      const said = `${PASSWORD_THERE}, and there is no keystore named ${LABEL}. Nothing was written. If a stopped run of take ${LABEL} --init left that file, it guards nothing and can be removed by hand. If it is another account's, keep it: without it that account is lost.`;
      assert.ok(next.stderr.startsWith(said), next.stderr);
      await rm(p.password, { force: true });
      assert.equal((await p.init()).line.state, 'made');
    });
  });
});

describe('the address told is of a key that opened again', () => {
  const OTHER_PASSWORD = 'another-made-up-password';
  const replace = (path: string, text: string): void => {
    rmSync(path, { force: true });
    writeFileSync(path, text, { mode: 0o600 });
  };
  const CHANGES: Array<{ name: string; modes: boolean; change: (p: Place) => void }> = [
    {
      name: "another account's keystore and password",
      modes: false,
      change: (p) => {
        replace(p.keystore, keystoreText(BETTOR_KEY, OTHER_PASSWORD));
        replace(p.password, OTHER_PASSWORD);
      },
    },
    { name: 'another password', modes: false, change: (p) => replace(p.password, OTHER_PASSWORD) },
    { name: 'no keystore', modes: false, change: (p) => rmSync(p.keystore) },
    { name: 'a password file that others can read', modes: true, change: (p) => chmodSync(p.password, 0o644) },
  ];
  for (const { name, modes, change } of CHANGES) {
    it(`${name}, once both files are made: refused, and no address is told`, async () => {
      if (modes && !MODES) return;
      await withPlace(async (p) => {
        const r = await p.init({ after: (step) => step === 'keystore' && change(p) });
        assertRefused(r, 'NOT_PROVED');
        assert.doesNotMatch(r.stdout + r.stderr, ANY_ADDRESS);
      });
    });
  }
});

describe('never a secret', () => {
  it('a key that is made', async () => {
    await withPlace((p) => assertKept(p, null, {}, null));
  });

  it('a password file that cannot be written, its error holding the password', async () => {
    await withPlace((p) => assertKept(p, p.password, {}, 'PASSWORD_FILE'));
  });

  it('a keystore that cannot be written, its error holding the keystore', async () => {
    await withPlace((p) => assertKept(p, p.keystore, {}, 'KEYSTORE'));
  });

  it('an error that no step expects, holding the password and the key', async () => {
    await withPlace(async (p) => {
      const after = (step: string): void => {
        if (step !== 'keystore') return;
        const password = readFileSync(p.password, 'utf8');
        throw new Error(`${password} ${keyIn(readFileSync(p.keystore, 'utf8'), password)}`);
      };
      await assertKept(p, null, { after }, 'UNEXPECTED');
    });
  });
});

describe('one line', () => {
  const PICK = [
    ['--game', '1'],
    ['--market', 'moneyline'],
    ['--side', 'home'],
    ['--line-ticks', '0'],
    ['--stake', '0.01'],
    ['--decision', 'd'],
  ];
  const ARGUMENTS: Array<{ name: string; argv: (p: Place) => string[] }> = [
    ...PICK.map((flag) => ({ name: `${flag[0]} beside --init`, argv: (p: Place) => [...p.argv, ...flag] })),
    { name: 'a whole pick beside --init', argv: (p) => [...p.argv, ...PICK.flat()] },
    { name: "a pick's flag with no value", argv: (p) => [...p.argv, '--game'] },
    { name: 'no label', argv: () => ['take', '--init'] },
    { name: 'a label that is a path', argv: () => ['take', '../other', '--init'] },
    { name: 'a second label', argv: (p) => [...p.argv, 'again'] },
    { name: 'an unknown flag', argv: (p) => [...p.argv, '--yes'] },
    { name: 'a password file in the arguments', argv: (p) => [...p.argv, '--password-file', p.password] },
    { name: '--init twice', argv: (p) => [...p.argv, '--init'] },
    { name: '--keystores with no folder', argv: () => ['take', LABEL, '--init', '--keystores'] },
    { name: '--keystores that takes --init for its folder', argv: () => ['take', LABEL, '--keystores', '--init'] },
  ];
  for (const { name, argv } of ARGUMENTS) {
    it(`${name}: refused as arguments, exit 1, and nothing is written`, async () => {
      await withPlace(async (p) => {
        assertRefused(await p.init({ argv: argv(p) }), 'ARGUMENTS', null);
        assert.deepEqual(await p.all(), {});
      });
    });
  }

  it('a setting that is missing or is not a full path is named, and nothing is written', async () => {
    await withPlace(async (p) => {
      for (const value of [undefined, '', 'password-file']) {
        const r = await p.init({ env: { [SETTING]: value } });
        assertRefused(r, 'SETTINGS');
        assert.ok(r.stderr.includes(SETTING), r.stderr);
      }
      assert.deepEqual(await p.all(), {});
    });
  });

  it("a password file at the keystore's own path is refused, and nothing is written", async () => {
    await withPlace(async (p) => {
      assertRefused(await p.init({ env: { [SETTING]: p.keystore } }), 'ONE_PATH');
      assert.deepEqual(await p.all(), {});
    });
  });

  it('a keystores folder that is a file, and a password file whose folder is not there', async () => {
    await withPlace(async (p) => {
      await writeFile(p.keystores, '');
      assertRefused(await p.init(), 'KEYSTORES_FOLDER');
      assert.deepEqual(await p.all(), { keystores: '' });
      await rm(p.keystores);
      assertRefused(await p.init({ env: { [SETTING]: join(p.root, 'not-there', 'password-file') } }), 'PASSWORD_FILE');
      assert.deepEqual(await p.all(), { keystores: 'not a file' });
    });
  });

  it('Ctrl+C between the two files does not cut the run: the key is made and told', async () => {
    await withPlace(async (p) => {
      const r = await p.init({ after: (_, w) => w.controller.abort() });
      const key = keyIn(await readFile(p.keystore, 'utf8'), await readFile(p.password, 'utf8'));
      assert.deepEqual([r.code, r.line.state, r.line.address], [0, 'made', privateKeyToAccount(key).address]);
    });
  });

  it('the built command makes a key with exit 0, and the second time refuses with exit 1', async () => {
    await withPlace(async (p) => {
      const ends = [1, 2].map(() => built(p.argv, { [SETTING]: p.password }));
      assert.deepEqual(ends.map((r) => r.status), [0, 1], ends.map((r) => r.stderr).join('\n'));
      for (const r of ends) assert.match(r.stdout, ONE_LINE);
      const { address } = privateKeyToAccount(keyIn(await readFile(p.keystore, 'utf8'), await readFile(p.password, 'utf8')));
      assert.deepEqual(
        ends.map((r) => JSON.parse(r.stdout) as InitLine),
        [
          { state: 'made', refusal: null, label: LABEL, address },
          { state: 'refused', refusal: 'BOTH_EXIST', label: LABEL, address: null },
        ],
      );
    });
  });

  it("an error that nothing catches is one line of --init's own form, exit 1; a run of take without it keeps its own; and neither holds the error's text", () => {
    const crash = `process.on('newListener', (name) => name === 'uncaughtException' && queueMicrotask(() => { throw new Error('${PASSWORD}'); }))`;
    const options = ['--import', `data:text/javascript,${encodeURIComponent(crash)}`];
    const init = built(['take', LABEL, '--init'], {}, options);
    assert.deepEqual([init.status, init.stdout], [1, '{"state":"refused","refusal":"UNEXPECTED","label":null,"address":null}\n'], init.stderr);
    const take = built(['take', LABEL], {}, options);
    assert.deepEqual([take.status, (JSON.parse(take.stdout) as InitLine).state, (JSON.parse(take.stdout) as InitLine).refusal], [2, 'not known', 'UNEXPECTED'], take.stderr);
    for (const r of [init, take]) assert.equal((r.stdout + r.stderr).includes(PASSWORD), false);
  });
});

describe('no node, and nobody asked', () => {
  it('with the node and the courier gone it makes the key, sends no request, and reads one setting and no other', async () => {
    await withPlace(async (p) => {
      const gone = 'http://127.0.0.1:9';
      const r = await p.init({ env: { POLYGON_RPC_URL: gone, OSPEX_COURIER_URL: gone, OSPEX_TAKE_STATE: p.root } });
      assert.deepEqual([r.line.state, r.requests, r.settings], ['made', 0, [SETTING]], r.stderr);
    });
  });

  for (const { name, read } of TEXTS) {
    it(`it reaches no code of this package that signs or sends a transaction, and none that asks for anything, by ${name}`, async () => {
      const sends = /eth_sendRawTransaction|sendRaw|signTransaction|serializeTransaction/;
      const asks = /(?:ctx|process)\.stdin|setRawMode|readline/;
      const reached = await reachedBy('take-init.js', read);
      for (const needed of ['new-account.js', 'payout-state.js', 'unlock.js']) assert.ok(reached.has(needed), needed);
      for (const [file, text] of reached) assert.deepEqual([sends.test(text), asks.test(text)], [false, false], file);
      const other = await reachedBy('setup.js', read);
      assert.deepEqual([sends.test(other.get('transaction.js') ?? ''), asks.test(other.get('prompt.js') ?? '')], [true, true], 'the search finds both where they are');
    });
  }
});
