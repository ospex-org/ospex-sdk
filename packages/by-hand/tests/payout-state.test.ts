import './guard.js';
import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isSupportedKeystore } from '../src/key.js';
import { openKey, makeKeystore } from '../src/key.js';
import { flockLocker, spawnExec } from '../src/payout.js';
import { FILES } from '../src/payout-state.js';
import { Protected } from '../src/render.js';
import * as W from '../src/words.js';
import { BETTOR, PAYOUT, PAYOUT_LABEL, payoutMining, payoutSends, POL, tuesday, withPayout, type PayoutWorld } from './payout-world.js';

const POSIX = process.platform !== 'win32';

/** The sentences told that begin with this text. */
const toldOf = (pw: PayoutWorld, start: string): string[] => pw.told.map((t) => t.input).filter((s) => s.startsWith(start));
const paidBettor = (pw: PayoutWorld): boolean => pw.e.chain.positions.get(`1:${BETTOR.address.toLowerCase()}:0`)?.claimed === true;

describe('the state and its checkpoint', () => {
  it('a stray temporary file from a write killed before its rename changes nothing', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      await writeFile(join(pw.state, `${FILES.state}.0badc0ffee00.tmp`), '{"torn', 'utf8');
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.ok(paidBettor(pw));
    });
  });

  for (const step of ['journal', 'checkpoint', 'state'] as const) {
    it(`a run stopped after the ${step} of a commit: the next run reads a verified state and pays once`, async () => {
      await withPayout(async (pw) => {
        tuesday(pw);
        const mine = payoutMining(pw);
        let stops = 0;
        const r1 = await pw.payout([], {
          onSleep: mine,
          seams: {
            afterDurable: (s) => {
              if (s === step && stops++ === 2) throw new Error('killed');
            },
          },
        });
        assert.equal(r1.code, 2);
        pw.told.length = 0;
        const r2 = await pw.payout([], { onSleep: mine });
        assert.equal(r2.code, 0, r2.screen);
        await pw.payout([], { onSleep: mine });
        assert.ok(paidBettor(pw));
        assert.equal(payoutSends(pw).length, 2);
        assert.deepEqual(toldOf(pw, '[ACTION]'), []);
      });
    });
  }

  it('a valid older state with the same on-chain nonce halts with P7 and sends nothing', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const older = join(pw.root, 'older.json');
      await copyFile(join(pw.state, FILES.state), older);
      pw.e.chain.games.get(431n)!.status = 2;
      await pw.payout();
      await pw.payout();
      await copyFile(older, join(pw.state, FILES.state));
      pw.e.chain.games.get(431n)!.status = 4;
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 2);
      assert.equal(payoutSends(pw).length, 0);
      assert.equal(toldOf(pw, `[ACTION] Payouts stopped: ${W.PAYOUT_PARTS.stateOlder}.`).length, 1);
    });
  });

  it('a state for another key halts the program', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const { createState, newState } = await import('../src/payout-state.js');
      await rm(join(pw.state, FILES.state));
      await rm(join(pw.state, FILES.checkpoint));
      await createState(pw.state, newState(BETTOR.address));
      const r = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r.code, 0, r.screen);
      assert.equal(payoutSends(pw).length, 0);
      assert.equal(toldOf(pw, `[ACTION] Payouts stopped: ${W.PAYOUT_PARTS.wrongKey(PAYOUT_LABEL)}.`).length, 1);
    });
  });

  it('a quiet pass, ten times: nothing sent, the same files, the record byte for byte, and nothing grows', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const mine = payoutMining(pw);
      await pw.payout([], { onSleep: mine });
      await pw.payout([], { onSleep: mine });
      const files = (await readdir(pw.state)).sort();
      const record = await readFile(join(pw.state, FILES.record));
      const sizes = await Promise.all(files.map(async (f) => (await stat(join(pw.state, f))).size));
      const sends = payoutSends(pw).length;
      for (let i = 0; i < 10; i++) {
        const r = await pw.payout([], { onSleep: mine });
        assert.equal(r.code, 0, r.screen);
      }
      assert.equal(payoutSends(pw).length, sends);
      assert.deepEqual((await readdir(pw.state)).sort(), files);
      assert.deepEqual(await readFile(join(pw.state, FILES.record)), record);
      const after = await Promise.all(files.map(async (f) => (await stat(join(pw.state, f))).size));
      after.forEach((size, i) => assert.ok(size <= (sizes[i] as number) + 64, `${files[i]} grew`));
      assert.deepEqual(pw.told, []);
    });
  });
});

describe('the failure path', () => {
  it('a missing state: the first tell fails, the next run tells the identified P7 without repairing anything; nothing is signed', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      await rm(join(pw.state, FILES.state));
      await rm(join(pw.state, FILES.checkpoint));
      pw.tellCode = () => 1;
      const r1 = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r1.code, 2);
      pw.tellCode = () => 0;
      const r2 = await pw.payout([], { onSleep: payoutMining(pw) });
      assert.equal(r2.code, 2);
      const p7 = `[ACTION] Payouts stopped: ${W.PAYOUT_PARTS.stateMissing}. Nothing more is sent until this is read and cleared. Waiting: ${W.PAYOUT_PARTS.incomplete}.`;
      assert.equal(pw.told.length, 2);
      for (const t of pw.told) assert.ok(t.input.startsWith(p7), t.input);
      assert.equal(payoutSends(pw).length, 0);
      assert.deepEqual((await readdir(pw.state)).filter((f) => f === FILES.state || f === FILES.checkpoint), []);
      const lines = await pw.record();
      assert.ok(lines.some((l) => l.endsWith('could not tell the operator: the tell program ended with 1; tried again at the next pass')));
      assert.ok(lines.some((l) => l.endsWith('told the operator: P7')));
      const r3 = await pw.payout();
      assert.equal(r3.code, 2);
      assert.equal(pw.told.length, 2);
    });
  });

  it('the same, by the service failure path: OnFailure tells the identified incident, then nothing more', async () => {
    await withPayout(async (pw) => {
      await rm(join(pw.state, FILES.state));
      await rm(join(pw.state, FILES.checkpoint));
      pw.tellCode = () => 1;
      await pw.payout();
      pw.tellCode = () => 0;
      const r = await pw.payout([], { env: { OSPEX_PAYOUT_ORIGIN: 'failure' } });
      assert.equal(r.code, 0);
      assert.equal(pw.told.length, 2);
      assert.ok(pw.told[1]!.input.startsWith(`[ACTION] Payouts stopped: ${W.PAYOUT_PARTS.stateMissing}.`));
      await pw.payout([], { env: { OSPEX_PAYOUT_ORIGIN: 'failure' } });
      assert.equal(pw.told.length, 2);
    });
  });

  it('an ambiguous delivery (no exit code) is not told; a verified one is', async () => {
    await withPayout(async (pw) => {
      await rm(join(pw.state, FILES.checkpoint));
      pw.tellCode = () => null;
      await pw.payout();
      assert.ok((await pw.record()).some((l) => l.endsWith('could not tell the operator: the tell program ended with no exit code; tried again at the next pass')));
      pw.tellCode = () => 0;
      await pw.payout();
      await pw.payout();
      assert.equal(pw.told.length, 2);
    });
  });

  it('an earlier delivered generic failure does not suppress a new incident', async () => {
    await withPayout(async (pw) => {
      await rm(pw.passwordFile);
      const r1 = await pw.payout();
      assert.equal(r1.code, 2);
      assert.deepEqual(
        pw.told.map((t) => t.input),
        [W.PAYOUT_TELL.P10],
      );
      await rm(join(pw.state, FILES.checkpoint));
      const r2 = await pw.payout();
      assert.equal(r2.code, 2);
      assert.equal(pw.told.length, 2);
      assert.ok(pw.told[1]!.input.startsWith(`[ACTION] Payouts stopped: ${W.PAYOUT_PARTS.stateUnread}.`));
    });
  });

  it('the generic fallback: an unexpected error tells P10, prints E1 and exits 2; OnFailure with no incident tells P10', async () => {
    await withPayout(async (pw) => {
      await rm(pw.passwordFile);
      const r = await pw.payout();
      assert.equal(r.code, 2);
      assert.match(r.screen, new RegExp(W.E1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.deepEqual(pw.told.map((t) => t.input), [W.PAYOUT_TELL.P10]);
    });
    await withPayout(async (pw) => {
      const r = await pw.payout([], { env: { OSPEX_PAYOUT_ORIGIN: 'failure' } });
      assert.equal(r.code, 0);
      assert.deepEqual(pw.told.map((t) => t.input), [W.PAYOUT_TELL.P10]);
    });
  });

  it('a failing tell stays pending and is tried again first at the next pass, before the stop returns', async () => {
    await withPayout(
      async (pw) => {
        tuesday(pw);
        const m = pw.e.chain.markets.get(1n)!;
        m.status = 1;
        m.outcome = 2;
        pw.tellCode = () => 3;
        await pw.payout([], { onSleep: payoutMining(pw) });
        assert.ok((await pw.record()).some((l) => l.endsWith('could not tell the operator: the tell program ended with 3; tried again at the next pass')));
        pw.tellCode = () => 0;
        await pw.payout([], { onSleep: payoutMining(pw) });
        assert.equal(toldOf(pw, '[ACTION] Payouts stopped: the settlement wallet holds ').length, 2);
        assert.ok((await pw.record()).at(-1)!.endsWith('told the operator: P4'));
        await pw.payout([], { onSleep: payoutMining(pw) });
        assert.equal(toldOf(pw, '[ACTION] Payouts stopped: the settlement wallet holds ').length, 2);
      },
      { pol: POL / 1000n },
    );
  });

  it('the tell is given the sentence on its input, no arguments, and only the allowed environment', async () => {
    await withPayout(async (pw) => {
      await rm(join(pw.state, FILES.checkpoint));
      await pw.payout([], { env: { SECRET_LOOKING_NAME: 'kept-out', LANG: 'C.UTF-8' } });
      assert.equal(pw.told.length, 1);
      assert.equal(pw.told[0]!.file, pw.tellFile);
      assert.deepEqual(Object.keys(pw.told[0]!.env).sort(), ['HOME', 'LANG', 'PATH']);
    });
  });
});

describe('the lock', () => {
  it('a timer run that finds the lock held ends at once with 0, reading and sending nothing; a run by hand says so and exits 1', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      pw.locks.add(join(pw.state, FILES.lock));
      const before = pw.e.chain.server.received.length;
      const t = await pw.payout([], { env: { OSPEX_PAYOUT_ORIGIN: 'timer' } });
      assert.equal(t.code, 0);
      assert.equal(pw.e.chain.server.received.length, before);
      const m = await pw.payout();
      assert.equal(m.code, 1);
      assert.match(m.screen, /Another payout run held the lock/);
      assert.equal(payoutSends(pw).length, 0);
    });
  });

  it('the system lock: a second taker is refused while the first holds it, and takes it once released', { skip: !POSIX }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'by-hand-flock-'));
    try {
      const path = join(dir, FILES.lock);
      const first = await flockLocker(path, 0);
      assert.notEqual(first, null);
      assert.equal(await flockLocker(path, 0), null);
      await first!.release();
      const third = await flockLocker(path, 0);
      assert.notEqual(third, null);
      await third!.release();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('the real tell: a program run with the sentence on its input, its exit code read', { skip: !POSIX }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'by-hand-tell-'));
    try {
      const script = join(dir, 'tell');
      const out = join(dir, 'out');
      await writeFile(script, `#!/bin/sh\ncat > '${out}'\necho "$#" >> '${out}'\nexit 7\n`, 'utf8');
      await chmod(script, 0o700);
      const code = await spawnExec(script, 'the sentence', { PATH: '/usr/bin:/bin' }, 5000);
      assert.equal(code, 7);
      assert.equal(await readFile(out, 'utf8'), 'the sentence0\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('--init', () => {
  it('makes the key and the state once: I1 to I4, R18; the keystore opens with the password file', async () => {
    await withPayout(
      async (pw) => {
        const r = await pw.payout(['--init']);
        assert.equal(r.code, 0, r.screen);
        const address = /Made the settlement wallet (0x[0-9a-fA-F]{40})\./.exec(r.screen)?.[1];
        assert.ok(address !== undefined, r.screen);
        assert.ok(r.screen.includes(W.PAYOUT_INIT.I4(address)));
        assert.ok(r.screen.includes(', code none, nonce 0.'));
        assert.ok(r.screen.includes(W.PAYOUT_INIT.I3('not this wallet', 'none', 'none', 'none')));
        const state = await pw.readState();
        assert.equal(state.key, address);
        assert.equal(state.nonce, 0);
        assert.match((await pw.record())[0]!, new RegExp(`made: settlement wallet ${address}, nonce 0, at final block `));
        const keystore = await readFile(join(pw.e.keystores.path, PAYOUT_LABEL), 'utf8');
        assert.ok(isSupportedKeystore(keystore));
        const password = (await readFile(pw.passwordFile, 'utf8')).replace(/\n$/, '');
        assert.match(password, /^[0-9a-f]{64}$/);
        const opened = await openKey(keystore, password, new Protected([]));
        assert.ok(opened.ok && opened.key.address === address);
        assert.deepEqual(await readdir(pw.state).then((f) => f.includes(FILES.init)), false);
        if (POSIX) assert.equal((await stat(pw.passwordFile)).mode & 0o777, 0o400);
      },
      { fresh: true },
    );
  });

  it('refuses when a state exists, writing nothing (I5), and never resets it, for a nonce-zero key too', async () => {
    await withPayout(async (pw) => {
      const before = await readFile(join(pw.state, FILES.state), 'utf8');
      const r = await pw.payout(['--init']);
      assert.equal(r.code, 1);
      assert.ok(r.screen.includes(W.PAYOUT_INIT.I5('a state, a keystore, a password file')), r.screen);
      assert.equal(await readFile(join(pw.state, FILES.state), 'utf8'), before);
    });
  });

  for (const step of ['marker', 'password', 'keystore', 'reads'] as const) {
    it(`a stop after the ${step}: the rerun names the incomplete initialization (I6) and overwrites nothing`, async () => {
      await withPayout(
        async (pw) => {
          const r1 = await pw.payout(['--init'], {
            seams: {
              afterDurable: (s) => {
                if (s === step) throw new Error('stopped');
              },
            },
          });
          assert.equal(r1.code, 2);
          const files = async () => {
            const out: Record<string, string> = {};
            for (const f of await readdir(pw.state)) out[f] = await readFile(join(pw.state, f), 'utf8');
            for (const f of [pw.passwordFile, join(pw.e.keystores.path, PAYOUT_LABEL)]) out[f] = await readFile(f, 'utf8').catch(() => '');
            return out;
          };
          const before = await files();
          const r2 = await pw.payout(['--init']);
          assert.equal(r2.code, 2);
          assert.match(r2.screen, /^Initialization incomplete for 0x[0-9a-fA-F]{40}\. Do not fund it\./m);
          assert.doesNotMatch(r2.screen, /Send 1 POL/);
          assert.deepEqual(await files(), before);
        },
        { fresh: true },
      );
    });
  }

  it('a read that is not clean: I1 to I3 and I6, no I4, no state, exit 2', async () => {
    await withPayout(
      async (pw) => {
        pw.fake.refuseLogs = () => true;
        const r = await pw.payout(['--init']);
        assert.equal(r.code, 2, r.screen);
        assert.match(r.screen, /^Made the settlement wallet /m);
        assert.match(r.screen, /^Initialization incomplete for /m);
        assert.doesNotMatch(r.screen, /Send 1 POL/);
        assert.equal((await readdir(pw.state)).includes(FILES.state), false);
      },
      { fresh: true },
    );
  });
});

describe('the keystore a new key is written to', () => {
  it('makeKeystore writes a supported keystore that openKey opens', async () => {
    const text = await makeKeystore('a-made-up-password');
    assert.ok(isSupportedKeystore(text));
    const opened = await openKey(text, 'a-made-up-password', new Protected([]));
    assert.ok(opened.ok);
    const wrong = await openKey(text, 'another-password', new Protected([]));
    assert.equal(wrong.ok, false);
    assert.deepEqual(refused, []);
  });
});

describe('--show and the arguments', () => {
  it('--show prints what is owed, held and in flight, and the fees, and sends nothing', async () => {
    await withPayout(async (pw) => {
      tuesday(pw);
      const r = await pw.payout(['--show']);
      assert.equal(r.code, 0, r.screen);
      assert.match(r.screen, /^Owed: settle-1\.$/m);
      assert.match(r.screen, /^Held: none\.$/m);
      assert.match(r.screen, /^In flight: none\.$/m);
      assert.match(r.screen, /^Fees for \d{4}-\d{2}-\d{2} UTC: 0 POL paid and 0 POL reserved, of 2 POL\.$/m);
      assert.match(r.screen, /^Halted: none\.$/m);
      assert.equal(payoutSends(pw).length, 0);
      assert.deepEqual(await pw.record(), []);
    });
  });

  it('two of --show, --clear and --init, or a --clear id of no debt shape, are refused with the commands line and the usage; no label is the label line', async () => {
    await withPayout(async (pw) => {
      for (const extra of [['--show', '--init'], ['--clear', 'settle-1', '--show'], ['--clear', 'not-an-id'], ['--clear']]) {
        const r = await pw.payout(extra);
        assert.equal(r.code, 1, extra.join(' '));
        assert.equal(r.screen, `${W.A10}\n${W.PAYOUT_USAGE}\n`);
      }
      const label = await pw.argv(['payout']);
      assert.equal(label.code, 1);
      assert.equal(label.screen, `${W.A7}\n`);
      const none = await pw.argv([]);
      assert.equal(none.screen, `${W.A10}\n`, 'no command: A10 alone, as before');
    });
  });

  it('a setting missing or malformed is its line, exit 1, nothing read', async () => {
    await withPayout(async (pw) => {
      const before = pw.e.chain.server.received.length;
      const cases: Array<[Record<string, string | undefined>, string]> = [
        [{ OSPEX_PAYOUT_DAY_CAP: undefined }, W.A1('OSPEX_PAYOUT_DAY_CAP')],
        [{ OSPEX_PAYOUT_DAY_CAP: '2 POL' }, W.PAYOUT_SCREEN.cap('OSPEX_PAYOUT_DAY_CAP')],
        [{ OSPEX_PAYOUT_STATE: 'relative/state' }, W.PAYOUT_SCREEN.path('OSPEX_PAYOUT_STATE')],
        [{ OSPEX_PAYOUT_ORIGIN: 'cron' }, W.PAYOUT_SCREEN.origin('OSPEX_PAYOUT_ORIGIN')],
      ];
      for (const [env, line] of cases) {
        const r = await pw.payout([], { env });
        assert.equal(r.code, 1);
        assert.equal(r.screen, `${line}\n`);
      }
      assert.equal(pw.e.chain.server.received.length, before);
      assert.equal(PAYOUT.address.length, 42);
    });
  });
});
