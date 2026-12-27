import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cutShort, openedAtOnce, stepsOf, writesOf } from './file-door.js';
import { InitFolder, LABEL, lineOf, withInitFolder, type Done, type InitLine, type InitRun } from './init-world.js';
import { BETTOR_KEY, PASSWORD } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { DIST, reachedBy, TEXTS } from './reach.js';
import { found, keystoreMarks, leaks, shapes, type Sink } from './scanner.js';
import type { MadeKey } from './signer-door.js';

/** Whether this system's files have modes, and its folders can be flushed. */
const POSIX = process.platform !== 'win32';
const ANY_ADDRESS = /0x[0-9a-fA-F]{40}/;
const KEYSTORE = `keystores/${LABEL}`;
const PASSWORD_FILE = 'password-file';

async function withFolder(body: (p: InitFolder) => Promise<void>): Promise<void> {
  await withInitFolder(body);
  assert.deepEqual(refused, [], 'no request leaves the test');
}

const refusal = (name: string): InitLine => ({ state: 'refused', refusal: name, label: LABEL, address: null });

/** An account that a test puts in place of the one a run made. */
const ANOTHER_PASSWORD = 'another-made-up-password';
const ANOTHER: MadeKey = { key: BETTOR_KEY, password: ANOTHER_PASSWORD, keystore: keystoreText(BETTOR_KEY, ANOTHER_PASSWORD) };

const replace = (path: string, text: string): void => {
  rmSync(path, { force: true });
  writeFileSync(path, text, { mode: 0o600 });
};

/** What can happen to the two files once both are made, so that they do not open as the key that was made; and the refusal of the run after. */
const CHANGES: ReadonlyArray<{ name: string; change: (p: InitFolder) => void; next: string }> = [
  {
    name: "another account's keystore and password",
    change: (p) => {
      replace(p.keystore, ANOTHER.keystore);
      replace(p.password, ANOTHER.password);
    },
    next: 'BOTH_EXIST',
  },
  { name: 'another password', change: (p) => replace(p.password, ANOTHER.password), next: 'BOTH_EXIST' },
  { name: 'no keystore', change: (p) => rmSync(p.keystore), next: 'PASSWORD_FILE_EXISTS' },
  {
    name: 'a password file that fails its check',
    change: (p) => {
      if (POSIX) return chmodSync(p.password, 0o644);
      rmSync(p.password, { force: true });
      mkdirSync(p.password);
    },
    next: 'BOTH_EXIST',
  },
];

/** One run whose two files are changed once both are made, and what the folder held after the change. */
async function changed(p: InitFolder, change: (p: InitFolder) => void): Promise<{ run: InitRun; held: Record<string, string> }> {
  let held: Record<string, string> = {};
  const after = (step: string): void => {
    if (step !== 'keystore') return;
    change(p);
    held = p.files();
  };
  return { run: await p.init({ after }), held };
}

/** Holds the run after a stop to one that refuses, tells no address, makes no key and leaves every file as it is; and, once those files are removed by hand, the next one to a run that makes a key. */
async function assertNextRefuses(p: InitFolder, name: string): Promise<void> {
  const before = p.files();
  const { result, made, outside } = await p.watch(() => p.init());
  assert.deepEqual([result.code, lineOf(result)], [1, refusal(name)], result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, ANY_ADDRESS);
  assert.equal(made.length, 0, 'a key is made');
  assert.deepEqual([p.files(), outside], [before, []]);
  for (const path of [p.password, p.keystore]) rmSync(path, { recursive: true, force: true });
  assert.equal(lineOf(await p.init()).state, 'made');
}

describe('after a stop, the next run refuses and every file stays as it is', () => {
  const FEW = 10;
  const SHORT = [
    { name: 'a password file of no bytes', path: (p: InitFolder) => p.password, length: 0, next: 'PASSWORD_FILE_EXISTS' },
    { name: 'a password file that was cut short', path: (p: InitFolder) => p.password, length: FEW, next: 'PASSWORD_FILE_EXISTS' },
    { name: 'a keystore of no bytes beside a whole password file', path: (p: InitFolder) => p.keystore, length: 0, next: 'BOTH_EXIST' },
  ];
  for (const { name, path, length, next } of SHORT) {
    it(name, async () => {
      await withFolder(async (p) => {
        const { made } = await p.watch(() => cutShort(path(p), length, () => p.init()));
        const [{ password }] = made as [MadeKey];
        const files = path(p) === p.password ? { [PASSWORD_FILE]: password.slice(0, length) } : { [PASSWORD_FILE]: password, [KEYSTORE]: '' };
        assert.deepEqual(Object.fromEntries(p.texts().filter((f) => f.name !== 'keystores').map((f) => [f.name, f.text])), files);
        await assertNextRefuses(p, next);
      });
    });
  }

  /** Holds the two files to the whole of the one key that was made: the password, and every field of the keystore as the encryption gave it, whose part `Crypto` is saved as `crypto`. */
  function assertWhole(p: InitFolder, made: readonly MadeKey[]): void {
    assert.equal(made.length, 1);
    const texts = new Map(p.texts().map((f) => [f.name, f.text]));
    assert.equal(texts.get(PASSWORD_FILE), made[0]!.password);
    const { Crypto: sealed, ...rest } = JSON.parse(made[0]!.keystore) as Record<string, unknown>;
    assert.deepEqual(JSON.parse(texts.get(KEYSTORE)!), { ...rest, crypto: sealed });
  }

  it('a stop once the keystore is written and before it is opened again', async () => {
    await withFolder(async (p) => {
      const after = (step: string): void => {
        if (step === 'keystore') throw new Error('stopped');
      };
      const { made } = await p.watch(() => p.init({ after }));
      assertWhole(p, made);
      await assertNextRefuses(p, 'BOTH_EXIST');
    });
  });

  for (const { name, change, next } of CHANGES) {
    it(`${name}, so that the run ends as not proved`, async () => {
      await withFolder(async (p) => {
        const { run, held } = await changed(p, change);
        assert.deepEqual([run.code, lineOf(run)], [1, refusal('NOT_PROVED')], run.stderr);
        assert.deepEqual(p.files(), held);
        await assertNextRefuses(p, next);
      });
    });
  }

  it('a stdout that fails when the result is written: the key was made, and its two files are whole', async () => {
    await withFolder(async (p) => {
      const onStdout = (): never => {
        throw new Error('stdout is closed');
      };
      const { result, made } = await p.watch(() => p.init({ onStdout }));
      assert.notEqual(result.code, 0);
      assertWhole(p, made);
      await assertNextRefuses(p, 'BOTH_EXIST');
    });
  });
});

describe('on the disk for good', () => {
  for (const { name, path } of [
    { name: 'the password file', path: (p: InitFolder) => p.password },
    { name: 'the keystore', path: (p: InitFolder) => p.keystore },
  ]) {
    it(`${name} is flushed after its text is written and before it is closed, and nothing is renamed`, async () => {
      await withFolder(async (p) => {
        const { result, steps } = await stepsOf(() => p.init());
        assert.equal(lineOf(result).state, 'made', result.stderr);
        assert.deepEqual(steps.filter((s) => s.path === path(p)).map((s) => s.did), ['open', 'write', 'flush', 'close']);
        assert.deepEqual(steps.filter((s) => s.did === 'rename'), []);
      });
    });
  }

  it("each file's folder is flushed once the file is closed, and before the next file is opened", async (t) => {
    if (!POSIX) return t.skip('Windows does not flush a folder');
    await withFolder(async (p) => {
      const { steps } = await stepsOf(() => p.init());
      const forGood = (file: string, folder: string): string[] => [...['open', 'write', 'flush', 'close'].map((did) => `${file} ${did}`), ...['open', 'flush', 'close'].map((did) => `${folder} ${did}`)];
      assert.deepEqual(steps.map((s) => `${s.path} ${s.did}`), [...forGood(p.password, p.root), ...forGood(p.keystore, p.keystores)]);
    });
  });
});

describe('never a secret', () => {
  /** Holds runs to having made keys and kept them: a password is in a password file alone, a keystore in the keystores folder alone, and a key in neither. */
  function assertKept(p: InitFolder, { result, made, outside }: Done<InitRun[]>, others: readonly MadeKey[] = []): void {
    assert.equal(made.length, result.length, 'each run made a key');
    const all = [...made, ...others];
    const passwords = all.flatMap((k) => shapes(k.password));
    const keystores = all.flatMap((k) => keystoreMarks(k.keystore));
    const streams: Sink[] = result.flatMap((r) => [
      { name: 'stdout', text: r.stdout },
      { name: 'stderr', text: r.stderr },
    ]);
    const allowed = { [PASSWORD_FILE]: passwords, [`${PASSWORD_FILE}-2`]: passwords, [KEYSTORE]: keystores };
    assert.deepEqual(leaks([...streams, ...p.texts()], [...all.flatMap((k) => shapes(k.key.slice(2))), ...passwords, ...keystores], allowed), []);
    assert.deepEqual(outside, [], 'nothing outside the folder is written, opened or started');
  }

  const ENDINGS: ReadonlyArray<{ name: string; run: (p: InitFolder) => Promise<InitRun>; ends: string | null }> = [
    { name: 'a key that is made', run: (p) => p.init(), ends: null },
    ...CHANGES.map(({ name, change }) => ({ name: `not proved: ${name}`, run: async (p: InitFolder) => (await changed(p, change)).run, ends: 'NOT_PROVED' })),
    { name: 'a password file whose folder is not there', run: (p) => p.init({ password: join(p.root, 'not-there', PASSWORD_FILE) }), ends: 'PASSWORD_FILE' },
    { name: 'a password file that cannot be written, its error holding the password', run: async (p) => (await writesOf(p.password, () => p.init())).result, ends: 'PASSWORD_FILE' },
  ];
  for (const { name, run, ends } of ENDINGS) {
    it(name, async () => {
      await withFolder(async (p) => {
        const done = await p.watch(async () => [await run(p)]);
        assert.equal(lineOf(done.result[0]!).refusal, ends, done.result[0]!.stderr);
        assertKept(p, done, [ANOTHER]);
      });
    });
  }

  for (const { name, files, ends } of [
    { name: 'one password file', files: [PASSWORD_FILE, PASSWORD_FILE], ends: 'PASSWORD_FILE_EXISTS' },
    { name: 'a password file each', files: [PASSWORD_FILE, `${PASSWORD_FILE}-2`], ends: 'KEYSTORE_EXISTS' },
  ]) {
    it(`two runs at once with ${name}, both past the look: neither says a secret of its own or of the other`, async () => {
      await withFolder(async (p) => {
        const contended = ends === 'KEYSTORE_EXISTS' ? p.keystore : p.password;
        const done = await p.watch(() => openedAtOnce(contended, files.length, () => Promise.all(files.map((file) => p.init({ password: join(p.root, file) })))));
        assert.deepEqual(done.result.map((r) => lineOf(r).refusal ?? 'none').sort(), [ends, 'none'].sort());
        assertKept(p, done);
      });
    });
  }

  it('a file copied or renamed from the folder to a place outside it is seen, and one that stays in the folder is not', async () => {
    await withFolder(async (p) => {
      const inner = new InitFolder(join(p.root, 'inner'));
      await mkdir(inner.root);
      const [beside, away] = [join(inner.root, 'beside'), join(p.root, 'away')];
      const taken = async (take: (from: string, to: string) => Promise<void>, to: string): Promise<string[]> => {
        await writeFile(inner.password, PASSWORD);
        return (await inner.watch(() => take(inner.password, to))).outside;
      };
      for (const [name, take] of Object.entries({ copyFile, rename })) {
        assert.deepEqual([await taken(take, beside), await taken(take, away)], [[], [`write ${inner.password} ${away}`]], name);
      }
    });
  });

  it("the built command's line for an error that nothing catches holds none of the error's text, in either case of its letters", () => {
    const crash = `process.on('newListener', (name) => name === 'uncaughtException' && queueMicrotask(() => { throw new Error('${PASSWORD}'); }))`;
    const options = ['--import', `data:text/javascript,${encodeURIComponent(crash)}`];
    for (const argv of [['take', LABEL, '--init'], ['take', LABEL]]) {
      const r = spawnSync(process.execPath, [...options, join(DIST, 'main.js'), ...argv], { env: {}, input: '', encoding: 'utf8' });
      assert.equal((JSON.parse(r.stdout) as InitLine).refusal, 'UNEXPECTED', r.stderr);
      assert.deepEqual(found(r.stdout + r.stderr, shapes(PASSWORD)), []);
    }
  });
});

describe('no key without --init', () => {
  const MAKES = /generatePrivateKey|KeystoreSigner\s*\.\s*encrypt/;
  const MAKERS = ['new-account.js', 'take-init.js'];
  for (const { name, read } of TEXTS) {
    it(`take reaches no code of this package that can make a key, by ${name}`, async () => {
      const reached = await reachedBy('take.js', read);
      assert.ok(reached.has('unlock.js') && reached.has('take-record.js'), [...reached.keys()].join(' '));
      assert.deepEqual([...reached].filter(([file, text]) => MAKERS.includes(file) || MAKES.test(text)).map(([file]) => file), []);
      const init = await reachedBy('take-init.js', read);
      assert.ok(init.has('new-account.js') && MAKES.test(init.get('new-account.js') ?? ''), 'the search finds the maker where it is');
    });
  }
});
