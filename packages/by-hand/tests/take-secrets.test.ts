import './guard.js';
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BETTOR_LABEL } from './example.js';
import { BETTOR_KEY, STRANGER } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { leaks, type Sink } from './scanner.js';
import { assertNothingSigned, PASSWORD, withTake, type Asked, type TakeWorld } from './take-world.js';

/** Every place the runs wrote to: their two streams, and the name and the text of each file of the state folder. */
async function written(t: TakeWorld): Promise<Sink[]> {
  const sinks = t.runs.flatMap((r, i) => [{ name: `stdout ${i}`, text: r.stdout }, { name: `stderr ${i}`, text: r.stderr }]);
  for (const file of await readdir(t.state)) sinks.push({ name: file, text: `${file}\n${await readFile(join(t.state, file), 'utf8')}` });
  return sinks;
}

/** The bytes of the largest password file that is read. */
const LARGEST = 1_024;

/** A path as it is, and as JSON writes it. */
const spellings = (path: string): string[] => [path, JSON.stringify(path).slice(1, -1)];

/** Holds the next run to a bet that fills, under the one signature of its world. */
async function assertOneBet(t: TakeWorld, asked: Asked = {}): Promise<void> {
  const r = await t.take(asked);
  assert.deepEqual([r.result.state, t.signings.length, t.posted.length], ['filled', 1, 1], r.stderr);
}

describe('a keystore that cannot be used', () => {
  const KEYSTORES: Array<{ name: string; label: string; text: string | null }> = [
    { name: 'that is not there', label: 'no-such-keystore', text: null },
    { name: 'that is not one', label: BETTOR_LABEL, text: '{' },
    { name: "whose address is not its key's", label: BETTOR_LABEL, text: keystoreText(BETTOR_KEY, PASSWORD, { address: STRANGER.address.slice(2) }) },
  ];
  for (const { name, label, text } of KEYSTORES) {
    it(`a keystore ${name} is refused as KEYSTORE, with no path or protected value in what the run writes; the right one signs once`, async () => {
      await withTake(async (t) => {
        if (text !== null) await t.e.keystores.write(label, text);
        const r = await t.take({ label });
        assert.equal(r.code, 1);
        await assertNothingSigned(t, r, 'refused', 'KEYSTORE');
        const hosts = t.e.origins.map((origin) => new URL(origin).host);
        assert.deepEqual(leaks(await written(t), [PASSWORD, BETTOR_KEY.slice(2), ...spellings(t.passwordFile), ...spellings(t.e.keystores.path), ...hosts]), []);

        await t.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, PASSWORD));
        await assertOneBet(t);
      });
    });
  }
});

describe('a password in nothing that a run writes', () => {
  it("a password that is also the decision's name: no record is written and nothing is signed, and it is in no file and on neither stream; another name signs once", async () => {
    await withTake(async (t) => {
      const r = await t.take({ decision: PASSWORD });
      assert.deepEqual(leaks(await written(t), [PASSWORD]), []);
      assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.decision], [1, 'refused', 'WITHHELD', null], r.stderr);
      assert.deepEqual([await readdir(t.state), t.signings.length, t.posted.length], [[], 0, 0]);
      await assertOneBet(t, { decision: 'a-made-up-decision' });
    });
  });

  it('a wrong password is on neither stream and in no file of the state folder; the right one signs once', async () => {
    await withTake(async (t) => {
      const wrong = 'another-made-up-password';
      await writeFile(t.passwordFile, wrong);
      const r = await t.take();
      assert.deepEqual(leaks(await written(t), [wrong]), []);
      await assertNothingSigned(t, r, 'refused', 'WRONG_PASSWORD');

      await writeFile(t.passwordFile, PASSWORD);
      await assertOneBet(t);
      assert.deepEqual(leaks(await written(t), [wrong, PASSWORD]), []);
    });
  });
});

describe("the password file's size", () => {
  it('a password file of exactly 1,024 bytes is read, and the same password with one byte after it is refused', async () => {
    await withTake(async (t) => {
      const password = PASSWORD.padEnd(LARGEST, PASSWORD);
      await t.e.keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, password));
      await writeFile(t.passwordFile, `${password}\n`);
      await assertNothingSigned(t, await t.take(), 'refused', 'PASSWORD_FILE');

      await writeFile(t.passwordFile, password);
      await assertOneBet(t);
    });
  });
});
