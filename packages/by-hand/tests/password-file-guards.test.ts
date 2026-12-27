import { refused } from './guard.js';
import { since, touches } from './observe.js';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isOwnFile } from '../src/headless.js';
import { keystoresFlag, MAKER, MAKER_LABEL, PASSWORD, SET, type Example } from './example.js';
import { readsOf } from './file-door.js';
import { MAKER_KEY } from './keys.js';
import { mining, rawSends, runWith, signatures, withExample } from './runs.js';
import { keystoreMarks, leaks, shapes } from './scanner.js';
import type { Transaction } from './signer-door.js';
import type { TerminalPart, Typed, World, WorldOptions } from './world.js';

const POL = 10n ** 18n;
const YES = 'yes';
const INTERRUPTED = 130;
/** The line that shows what a transaction can cost, before its yes is asked for. */
const FEE = /^Fee: max .* gas limit ([\d,]+)\. The most it can cost: .* POL\.$/gm;

/** The two commands that take the flag, and for each transaction they have to send, in order, the address its call names. */
const COMMANDS = [
  { name: 'setup', words: ['setup', MAKER_LABEL], names: [SET.positions, SET.relay] },
  { name: 'approve', words: ['approve', MAKER_LABEL, '0.05'], names: [SET.positions] },
];
type Command = (typeof COMMANDS)[number];
/** The most questions that one of them asks. */
const MOST_QUESTIONS = 2;

const PARTS: readonly TerminalPart[] = ['stdin.isTTY', 'stderr.isTTY', 'stdin.setRawMode'];

/** What can come in place of a yes, with the code the run then ends with. */
const NOT_YES: ReadonlyArray<{ name: string; typed: readonly Typed[]; code: number }> = [
  ...['no', '', 'y', 'YES', 'Yes', 'yes please'].map((answer) => ({ name: JSON.stringify(answer), typed: [answer], code: 1 })),
  { name: 'the password', typed: [PASSWORD], code: 1 },
  { name: 'an input that closes', typed: [], code: 1 },
  { name: 'Ctrl+C', typed: [{ ctrlC: true }], code: INTERRUPTED },
];

const yeses = (count: number): string[] => Array.from({ length: count }, () => YES);

/** What is typed where `count` transactions get their yes and the next one gets this instead, with a yes for every question after it. */
const typedInstead = (count: number, typed: readonly Typed[]): Typed[] => [...yeses(count), ...typed, ...(typed.length === 0 ? [] : yeses(MOST_QUESTIONS))];

interface Files {
  e: Example;
  root: string;
  /** A good password file. */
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
      await body({ e, root, file });
      assert.deepEqual(refused, [], 'no request leaves the fakes');
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** One call of the signer: the transaction, and at that moment each answer read so far, with what was written before it. */
interface Signing {
  tx: Transaction;
  answers: Array<{ answer: string; before: string }>;
}

/** Each answer that the run has read, with what it had written since the answer before it. */
function answersIn(w: World): Signing['answers'] {
  const answers: Signing['answers'] = [];
  let before = '';
  for (const { stream, text } of w.events) {
    if (stream === 'stdin') {
      answers.push({ answer: text, before });
      before = '';
    } else before += text;
  }
  return answers;
}

interface FlagRun {
  code: number;
  out: string;
  w: World;
  signings: Signing[];
  sent: number;
}

/** One run of a command with the flag, on a chain that mines what it is sent. */
async function withFlag(e: Example, file: string, c: Command, typed: readonly Typed[], options: Partial<WorldOptions> = {}): Promise<FlagRun> {
  const finalize = mining(e);
  const before = rawSends(e);
  const signings: Signing[] = [];
  const hooks = { onSleep: (w: World) => finalize(w), onSigning: (w: World, tx: Transaction) => void signings.push({ tx, answers: answersIn(w) }) };
  const { w, code, out } = await runWith(e, typed, [...c.words, '--password-file', file, ...keystoresFlag(e)], hooks, options);
  return { code, out, w, signings, sent: rawSends(e) - before };
}

/** Holds a run to one that signed and sent this many transactions, by the signer's own count, the trace's and the node's. */
function assertSigned(r: FlagRun, count: number, code: number): void {
  assert.deepEqual([r.signings.length, signatures(r.w), r.sent, r.code], [count, count, count, code], r.out);
}

describe('a terminal, whole', () => {
  for (const c of COMMANDS) {
    for (const lacks of PARTS) {
      it(`${c.name}: with ${lacks} alone missing the password file is not read and nothing is signed or sent, though the input says yes; with it, every transaction is`, async () => {
        await withFile(async ({ e, file }) => {
          const runs: FlagRun[] = [];
          const reads = await readsOf(file, async () => void runs.push(await withFlag(e, file, c, yeses(c.names.length), { lacks })));
          assertSigned(runs[0]!, 0, 1);
          assert.equal(reads, 0, 'the password file is read');
          assertSigned(await withFlag(e, file, c, yeses(c.names.length)), c.names.length, 0);
        });
      });
    }
  }
});

describe('signed after its own yes, and never before', () => {
  for (const c of COMMANDS) {
    it(`${c.name}: each time the signer is called, that transaction has been shown and its yes has been read`, async () => {
      await withFile(async ({ e, file }) => {
        const r = await withFlag(e, file, c, yeses(c.names.length));
        assertSigned(r, c.names.length, 0);
        for (const [at, { tx, answers }] of r.signings.entries()) {
          assert.deepEqual(answers.map((a) => a.answer), yeses(at + 1).map((yes) => `${yes}\n`));
          const { before } = answers[at]!;
          assert.deepEqual([...before.matchAll(FEE)].map((line) => line[1]), [Number(tx.gas).toLocaleString('en-US')], before);
          const named = c.names[at]!;
          assert.deepEqual([before.includes(named), String(tx.data).toLowerCase().includes(named.slice(2).toLowerCase())], [true, true], before);
        }
      });
    });

    for (const at of c.names.keys()) {
      for (const { name, typed, code } of NOT_YES) {
        it(`${c.name}, transaction ${at + 1}: ${name} in place of its yes, and the signer is not called for it`, async () => {
          await withFile(async ({ e, file }) => {
            const r = await withFlag(e, file, c, typedInstead(at, typed));
            assertSigned(r, at, code);
            assert.equal([...r.out.matchAll(FEE)].length, at + 1, 'the transaction was shown');
          });
        });
      }
    }
  }
});

describe('a password file is a file', () => {
  const ownFolder = async (root: string): Promise<string> => {
    const folder = join(root, 'folder');
    await mkdir(folder, { mode: 0o700 });
    return folder;
  };

  it('a folder that only its owner can enter is not one, and a file that only its owner can read is', async () => {
    await withFile(async ({ root, file }) => {
      assert.deepEqual([await isOwnFile(await ownFolder(root)), await isOwnFile(file)], [false, true]);
    });
  });

  for (const c of COMMANDS) {
    it(`${c.name}: with that folder in place of the file nothing is signed or sent, and with the file every transaction is`, async () => {
      await withFile(async ({ e, root, file }) => {
        const r = await withFlag(e, await ownFolder(root), c, yeses(c.names.length));
        assertSigned(r, 0, 1);
        assert.ok(r.out.includes('The file named by --password-file could not be used'), r.out);
        assertSigned(await withFlag(e, file, c, yeses(c.names.length)), c.names.length, 0);
      });
    });
  }
});

describe('never a secret', () => {
  for (const c of COMMANDS) {
    it(`${c.name}: on every answer to every question the key, its keystore and the password are in nothing the run writes or sends`, async () => {
      const answered = c.names.flatMap((_, at) => NOT_YES.map(({ typed, code }) => ({ typed: typedInstead(at, typed), signed: at, code })));
      for (const { typed, signed, code } of [{ typed: yeses(c.names.length), signed: c.names.length, code: 0 }, ...answered]) {
        await withFile(async ({ e, file }) => {
          const secrets = [...shapes(MAKER_KEY.slice(2)), ...shapes(PASSWORD), ...keystoreMarks(await readFile(join(e.keystores.path, MAKER_LABEL), 'utf8'))];
          const mark = touches.length;
          const r = await withFlag(e, file, c, typed);
          assertSigned(r, signed, code);
          const requests = [...e.chain.server.received, ...e.courier.received].map(({ path, body }) => ({ name: 'a request', text: `${path} ${body}` }));
          assert.deepEqual(leaks([{ name: 'stdout', text: r.w.stdout() }, { name: 'stderr', text: r.w.stderr() }, ...requests], secrets), []);
          assert.deepEqual(since(mark).filter((t) => t.kind !== 'read'), [], 'the run writes no file and starts no program');
        });
      }
    });
  }
});
