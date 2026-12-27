import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { keystoresFlag, MAKER, MAKER_LABEL, PASSWORD, type Example } from './example.js';
import { readsOf } from './file-door.js';
import { MAKER_KEY } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { mining, rawSends, runWith, signatures, withExample } from './runs.js';
import { found } from './scanner.js';
import type { Typed, World, WorldOptions } from './world.js';

/** Whether this system's files have modes. */
const MODES = process.platform !== 'win32';
const POL = 10n ** 18n;
const KIB = 1024;
/** The line that shows a transaction before its yes is asked for. */
const SHOWN = /^Fee: max .* The most it can cost: .* POL\.$/gm;
const NOT_USED = 'The file named by --password-file could not be used: it must be a regular file of 1 KiB at most that neither its group nor others can read. Nothing was signed.';

/** The two commands that take the flag, and the transactions each has to send for an account that is not set up. */
const COMMANDS = [
  { name: 'setup', words: ['setup', MAKER_LABEL], sends: 2 },
  { name: 'approve', words: ['approve', MAKER_LABEL, '0.05'], sends: 1 },
];
type Command = (typeof COMMANDS)[number];

const yeses = (count: number): string[] => Array.from({ length: count }, () => 'yes');

interface Files {
  e: Example;
  /** The password file: at first a good one. */
  file: string;
}

/** An example whose maker is not set up and has what it needs for it, and a password file that opens its keystore. */
async function withFile(body: (f: Files) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'by-hand-password-'));
  try {
    await withExample(async (e) => {
      e.chain.account(MAKER.address, { pol: POL / 2n, coin: 50_000n, allowance: 0n, registered: false });
      const file = join(root, 'password-file');
      await writeFile(file, `${PASSWORD}\n`, { mode: 0o600 });
      await body({ e, file });
      assert.deepEqual(refused, [], 'no request leaves the fakes');
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

interface FileRun {
  code: number;
  out: string;
  w: World;
  /** The orders and transactions signed, and the transactions sent, by this run. */
  signed: number;
  sent: number;
  /** At each signature, how many transactions had been shown and how many times yes had been typed. */
  steps: Array<[shown: number, typed: number]>;
}

/** One run of a command with the flag, on a chain that mines what it is sent. */
async function withFlag(f: Files, c: Command, typed: readonly Typed[], options: Partial<WorldOptions> = {}): Promise<FileRun> {
  const finalize = mining(f.e);
  const before = rawSends(f.e);
  const steps: FileRun['steps'] = [];
  const onTrace = (w: World, event: string): void => {
    if (event !== 'sign') return;
    steps.push([[...w.screen().matchAll(SHOWN)].length, w.events.filter((x) => x.stream === 'stdin' && x.text === 'yes\n').length]);
  };
  const { w, code, out } = await runWith(f.e, typed, [...c.words, '--password-file', f.file, ...keystoresFlag(f.e)], { onSleep: (x) => finalize(x), onTrace }, options);
  assert.equal(found(out, [PASSWORD, f.file]).length, 0, 'the password and its path are not shown');
  assert.equal(w.terminal.hiddenReads, 0, 'no password is asked for');
  return { code, out, w, signed: signatures(w), sent: rawSends(f.e) - before, steps };
}

/** A password of this many bytes, and the maker's keystore encrypted with it. */
async function ofLength(f: Files, bytes: number): Promise<void> {
  const password = 'p'.repeat(bytes);
  await f.e.keystores.write(MAKER_LABEL, keystoreText(MAKER_KEY, password));
  await writeFile(f.file, password);
}

describe('the file, and still a yes', () => {
  for (const c of COMMANDS) {
    it(`${c.name}: each transaction is shown, then waits for its own typed yes, then is signed and sent once`, async () => {
      await withFile(async (f) => {
        const r = await withFlag(f, c, yeses(c.sends));
        assert.deepEqual([r.code, r.signed, r.sent], [0, c.sends, c.sends], r.out);
        assert.deepEqual(r.steps, yeses(c.sends).map((_, at) => [at + 1, at + 1]));
        assert.ok(r.out.includes(`${MAKER_LABEL} is ${MAKER.address}.`), r.out);
      });
    });

    for (const answer of ['no', '', 'y', 'YES', 'Yes', 'yes please', PASSWORD, null]) {
      const name = answer === null ? 'an input that closes' : answer === PASSWORD ? 'the password' : JSON.stringify(answer);
      it(`${c.name}: ${name} in place of the yes signs nothing and sends nothing`, async () => {
        await withFile(async (f) => {
          const finalize = mining(f.e);
          const { w, code, out } = await runWith(f.e, answer === null ? [] : [answer, 'yes', 'yes'], [...c.words, '--password-file', f.file, ...keystoresFlag(f.e)], { onSleep: (x) => finalize(x) });
          assert.deepEqual([signatures(w), rawSends(f.e), code], [0, 0, 1], out);
          assert.equal([...out.matchAll(SHOWN)].length, 1, 'the transaction was shown');
        });
      });
    }

    it(`${c.name}: with no terminal nothing is read, signed or sent, though its input says yes`, async () => {
      await withFile(async (f) => {
        const asked = f.e.chain.requests.length;
        const reads = await readsOf(f.file, async () => {
          const r = await withFlag(f, c, yeses(c.sends), { tty: false });
          assert.deepEqual([r.signed, r.sent, r.code], [0, 0, 1], r.out);
          assert.equal(r.out, 'This needs a window that can hide your typing. Run it in PowerShell. Nothing was signed.\n');
        });
        assert.deepEqual([reads, f.e.chain.requests.length], [0, asked]);
      });
    });
  }

  it('setup: a yes to the approval is not one to the registration', async () => {
    await withFile(async (f) => {
      const r = await withFlag(f, COMMANDS[0]!, ['yes', 'no']);
      assert.deepEqual([r.signed, r.sent, r.code], [1, 1, 1], r.out);
      assert.equal([...r.out.matchAll(SHOWN)].length, 2);
    });
  });
});

describe("the file's checks", () => {
  const FAULTS: Array<{ name: string; modes: boolean; fault: (f: Files) => Promise<void>; control: (f: Files) => Promise<void> }> = [
    { name: 'a file that its group can read', modes: true, fault: (f) => chmod(f.file, 0o640), control: (f) => chmod(f.file, 0o600) },
    { name: 'a file that others can read', modes: true, fault: (f) => chmod(f.file, 0o604), control: (f) => chmod(f.file, 0o400) },
    {
      name: 'a folder in its place',
      modes: false,
      fault: async (f) => {
        await rm(f.file);
        await mkdir(f.file, { mode: 0o700 });
      },
      control: async (f) => {
        await rm(f.file, { recursive: true });
        await writeFile(f.file, PASSWORD, { mode: 0o600 });
      },
    },
    { name: 'a file one byte over 1 KiB', modes: false, fault: (f) => ofLength(f, KIB + 1), control: (f) => ofLength(f, KIB) },
  ];
  for (const c of COMMANDS) {
    for (const { name, modes, fault, control } of FAULTS) {
      it(`${c.name}: ${name} is not read, and nothing is signed; once it is right, it is read once and the command goes on`, async () => {
        if (modes && !MODES) return;
        await withFile(async (f) => {
          await fault(f);
          const runs: FileRun[] = [];
          const faulty = await readsOf(f.file, async () => void runs.push(await withFlag(f, c, yeses(c.sends))));
          assert.equal(faulty, 0, 'the content of the file is read');
          const [r] = runs as [FileRun];
          assert.deepEqual([r.signed, r.sent, r.code], [0, 0, 1], r.out);
          assert.ok(r.out.includes(NOT_USED), r.out);
          await control(f);
          const right = await readsOf(f.file, async () => {
            const r = await withFlag(f, c, yeses(c.sends));
            assert.deepEqual([r.signed, r.sent, r.code], [c.sends, c.sends, 0], r.out);
          });
          assert.equal(right, 1);
        });
      });
    }

    it(`${c.name}: a file that is not there, or whose password is another, ends it with no prompt and no second try`, async () => {
      await withFile(async (f) => {
        await writeFile(f.file, 'another-made-up-password');
        const wrong = await withFlag(f, c, [PASSWORD, ...yeses(c.sends)]);
        assert.deepEqual([wrong.signed, wrong.sent, wrong.code, wrong.w.trace.filter((t) => t === 'unlock').length], [0, 0, 1, 1], wrong.out);
        assert.ok(wrong.out.endsWith(`The password in the file named by --password-file does not open ${MAKER_LABEL}. Nothing was signed.\n`), wrong.out);
        await rm(f.file);
        const none = await withFlag(f, c, [PASSWORD, ...yeses(c.sends)]);
        assert.deepEqual([none.signed, none.sent, none.code], [0, 0, 1], none.out);
        assert.ok(none.out.endsWith(`${NOT_USED}\n`), none.out);
      });
    });
  }
});

describe('the flag', () => {
  it('a path that is not full, and a flag with no path, are refused before anything is read', async () => {
    await withFile(async (f) => {
      for (const c of COMMANDS) {
        for (const given of ['password-file', '', '--keystores']) {
          const { code, out } = await runWith(f.e, yeses(c.sends), [...c.words, '--password-file', given]);
          assert.deepEqual([code, out], [1, '--password-file must be an absolute path.\n']);
        }
        const none = await runWith(f.e, yeses(c.sends), [...c.words, '--password-file']);
        assert.equal(none.code, 1);
        assert.match(none.out, /^Commands: setup, /);
      }
      assert.equal(f.e.chain.requests.length, 0);
    });
  });

  it('no other command takes it', async () => {
    await withFile(async (f) => {
      const hash = `0x${'ab'.repeat(32)}`;
      const bet = ['--game', '431', '--team', 'home', '--price', '+149', '--stake', '0.01'];
      const OTHERS = [
        ['quote', MAKER_LABEL, ...bet],
        ['bet', MAKER_LABEL, ...bet],
        ['record', hash],
        ['stop', MAKER_LABEL, hash],
        ['settle', MAKER_LABEL, '--game', '431'],
        ['claim', MAKER_LABEL, '--game', '431', '--team', 'home'],
        ['payout', MAKER_LABEL],
        ['take', MAKER_LABEL, '--game', '431', '--market', 'moneyline', '--side', 'home', '--stake', '0.01', '--decision', 'd'],
      ];
      for (const words of OTHERS) {
        const reads = await readsOf(f.file, async () => {
          const { code, out } = await runWith(f.e, [], [...words, '--password-file', f.file]);
          assert.equal(code, 1, words[0]);
          assert.match(out, /Commands: setup, |^take <label> --game /, words[0]);
        });
        assert.equal(reads, 0, words[0]);
      }
      assert.equal(f.e.chain.requests.length + f.e.courier.received.length, 0);
    });
  });
});
