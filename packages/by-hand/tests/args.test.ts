// The arguments, checked before anything is read: each refusal beside the input that passes.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArgs, parseStake } from '../src/main.js';
import * as W from '../src/words.js';
import { refused } from './guard.js';
import { command, world } from './world.js';

const HASH = `0x${'ab'.repeat(32)}`;
const PRICED = ['--game', '431', '--team', 'home', '--price', '+150', '--stake', '0.03'];
const swap = (from: string, to: string): string[] => PRICED.map((v) => (v === from ? to : v));

/** Runs the arguments with no settings: an argument refusal prints its line; arguments that pass reach A1. */
async function screen(argv: string[]): Promise<{ code: number; out: string }> {
  const w = world({ env: {}, origins: [] });
  const code = await command(w, argv);
  return { code, out: w.screen() };
}

describe('arguments', () => {
  const cases: Array<{ name: string; refuse: string[]; line: string; pass: string[] }> = [
    { name: 'no command', refuse: [], line: W.A8, pass: ['record', HASH] },
    { name: 'an unknown command', refuse: ['quotes', 'x'], line: W.A8, pass: ['quote', 'x', ...PRICED] },
    { name: 'an unknown flag', refuse: ['quote', 'x', ...PRICED, '--yes'], line: W.A8, pass: ['quote', 'x', ...PRICED] },
    { name: 'a flag given twice', refuse: ['quote', 'x', ...PRICED, '--team', 'away'], line: W.A8, pass: ['quote', 'x', ...PRICED] },
    { name: 'an extra argument', refuse: ['setup', 'x', 'y'], line: W.A8, pass: ['setup', 'x'] },
    { name: 'a malformed hash', refuse: ['record', '0x1234'], line: W.A8, pass: ['record', HASH] },
    { name: 'a malformed hash to stop', refuse: ['stop', 'x', `${HASH}0`], line: W.A8, pass: ['stop', 'x', HASH] },
    { name: 'a label with a slash', refuse: ['setup', '../x'], line: W.A7, pass: ['setup', 'ospex-test-maker'] },
    { name: 'a label too long', refuse: ['setup', 'a'.repeat(65)], line: W.A7, pass: ['setup', 'a'.repeat(64)] },
    { name: 'no label', refuse: ['setup'], line: W.A7, pass: ['setup', 'a'] },
    { name: 'a game of zero', refuse: ['quote', 'x', ...swap('431', '0')], line: W.A6, pass: ['quote', 'x', ...PRICED] },
    { name: 'a game that is not digits', refuse: ['quote', 'x', ...swap('431', '12a')], line: W.A6, pass: ['quote', 'x', ...PRICED] },
    { name: 'no game', refuse: ['quote', 'x', '--team', 'home', '--price', '+150', '--stake', '0.03'], line: W.A6, pass: ['quote', 'x', ...PRICED] },
    { name: 'a team that is neither', refuse: ['bet', 'x', ...swap('home', 'Home')], line: W.A5, pass: ['bet', 'x', ...PRICED] },
    { name: 'an American price out of range', refuse: ['bet', 'x', ...swap('+150', '+99')], line: W.A3, pass: ['bet', 'x', ...swap('+150', '+100')] },
    { name: 'a decimal price under American odds', refuse: ['bet', 'x', ...swap('+150', '2.50')], line: W.A3, pass: ['bet', 'x', ...PRICED] },
    { name: 'a decimal price with three places', refuse: ['bet', 'x', ...swap('+150', '2.505'), '--odds', 'decimal'], line: W.A3d, pass: ['bet', 'x', ...swap('+150', '2.50'), '--odds', 'decimal'] },
    { name: 'an American price under decimal odds', refuse: ['bet', 'x', ...PRICED, '--odds', 'decimal'], line: W.A3d, pass: ['bet', 'x', ...swap('+150', '2.5'), '--odds', 'decimal'] },
    { name: 'odds that are neither', refuse: ['bet', 'x', ...PRICED, '--odds', 'fractional'], line: W.A9, pass: ['bet', 'x', ...PRICED, '--odds', 'american'] },
    { name: 'odds to stop that are neither', refuse: ['stop', 'x', HASH, '--odds', 'Decimal'], line: W.A9, pass: ['stop', 'x', HASH, '--odds', 'decimal'] },
    { name: 'a stake with five places', refuse: ['quote', 'x', ...swap('0.03', '0.00001')], line: W.A4, pass: ['quote', 'x', ...swap('0.03', '0.0001')] },
    { name: 'a stake of zero', refuse: ['quote', 'x', ...swap('0.03', '0')], line: W.A4, pass: ['quote', 'x', ...PRICED] },
    { name: 'no stake', refuse: ['quote', 'x', '--game', '431', '--team', 'home', '--price', '+150'], line: W.A4, pass: ['quote', 'x', ...PRICED] },
  ];
  for (const c of cases) {
    it(`refuses ${c.name} before reading anything, and the corrected arguments pass`, async () => {
      const before = refused.length;
      const no = await screen(c.refuse);
      assert.equal(no.code, 1);
      assert.equal(no.out, `${c.line}\n`);
      const yes = await screen(c.pass);
      // Arguments that pass go on to the settings: with none set, the first missing one is named.
      assert.equal(yes.code, 1);
      assert.equal(yes.out, `${c.pass[0] === 'record' ? W.A1('OSPEX_COURIER_URL') : W.A1('POLYGON_RPC_URL')}\n`);
      assert.equal(refused.length, before);
    });
  }

  it('reads a stake exactly, in units, with no floating point', () => {
    assert.equal(parseStake('0.03'), 30_000n);
    assert.equal(parseStake('0.0001'), 100n);
    assert.equal(parseStake('1'), 1_000_000n);
    assert.equal(parseStake('12345678901234567890.1234'), 12_345_678_901_234_567_890_123_400n);
    for (const bad of ['0', '0.0000', '-1', '1.', '.5', '0.00001', '1e3', '0x10', ' 1']) assert.equal(parseStake(bad), null, bad);
  });

  it('gives --team and --price to both a quote and a bet, and reads decimal prices as hundredths', () => {
    const q = parseArgs(['quote', 'm', '--game', '7', '--team', 'away', '--price', '1.9', '--stake', '1', '--odds', 'decimal']);
    assert.ok(q.ok && q.args.command === 'quote');
    if (q.ok && q.args.command === 'quote') {
      assert.deepEqual(q.args.typed, { odds: 'decimal', hundredths: 190 });
      assert.equal(q.args.team, 'away');
      assert.equal(q.args.game, 7n);
    }
    const b = parseArgs(['bet', 'b', '--game', '7', '--team', 'home', '--price', '-110', '--stake', '0.01']);
    assert.ok(b.ok && b.args.command === 'bet' && b.args.odds === 'american');
  });

  it('takes --follow on record only, and --keystores on the signing commands only', () => {
    assert.ok(parseArgs(['record', HASH, '--follow']).ok);
    assert.equal(parseArgs(['record', HASH, '--keystores', 'k']).ok, false);
    assert.ok(parseArgs(['setup', 'x', '--keystores', 'k']).ok);
    assert.equal(parseArgs(['setup', 'x', '--follow']).ok, false);
  });
});
