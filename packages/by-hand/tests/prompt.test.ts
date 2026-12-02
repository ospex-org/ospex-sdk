// The hidden password prompt and the yes prompt, on a fake terminal.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Interrupted } from '../src/context.js';
import { canHideTyping, promptHidden, promptYes } from '../src/prompt.js';
import * as W from '../src/words.js';
import { command, world } from './world.js';

const HASH = `0x${'ab'.repeat(32)}`;

describe('prompt', () => {
  it('reads the password with nothing echoed, the prompt on stderr, and leaves the terminal as it was', async () => {
    const w = world({ env: {}, origins: [], typed: ['a-made-up-password-for-tests'] });
    const got = await promptHidden(w.ctx, 'Password for x (it does not show as you type): ');
    assert.equal(got, 'a-made-up-password-for-tests');
    assert.equal(w.stdout(), '');
    assert.equal(w.stderr(), 'Password for x (it does not show as you type): \n');
    assert.equal(w.terminal.isRaw, false);
    assert.equal(w.terminal.listeners, 0);
    assert.equal(w.terminal.hiddenReads, 1);
  });

  it('Backspace removes one character', async () => {
    const w = world({ env: {}, origins: [], typed: [`abcx${String.fromCharCode(127)}d`] });
    assert.equal(await promptHidden(w.ctx, 'p: '), 'abcd');
  });

  it('Ctrl+C at the password stops, and the terminal is restored', async () => {
    const w = world({ env: {}, origins: [], typed: [{ ctrlC: true }] });
    await assert.rejects(promptHidden(w.ctx, 'p: '), (e) => e instanceof Interrupted);
    assert.equal(w.terminal.isRaw, false);
    assert.equal(w.terminal.listeners, 0);
  });

  it('the end of input ends the line, and a later read stops', async () => {
    const w = world({ env: {}, origins: [], typed: [] });
    assert.equal(await promptHidden(w.ctx, 'p: '), '');
    await assert.rejects(promptYes(w.ctx, w.ctx.stdout, 'Type yes.'), (e) => e instanceof Interrupted);
    assert.equal(w.terminal.listeners, 0);
  });

  it('only exactly yes, trimmed, is a yes', async () => {
    for (const [answer, yes] of [
      ['yes', true],
      ['  yes ', true],
      ['y', false],
      ['YES', false],
      ['Yes', false],
      ['yes please', false],
      ['', false],
    ] as const) {
      const w = world({ env: {}, origins: [], typed: [answer] });
      assert.equal(await promptYes(w.ctx, w.ctx.stdout, 'Type yes.'), yes, JSON.stringify(answer));
      assert.equal(w.screen(), `Type yes.\n${answer}\n`);
      assert.equal(w.terminal.listeners, 0);
    }
  });

  it('Ctrl+C at the yes stops', async () => {
    const w = world({ env: {}, origins: [], typed: [{ ctrlC: true }] });
    await assert.rejects(promptYes(w.ctx, w.ctx.stdout, 'Type yes.'), (e) => e instanceof Interrupted);
  });

  it('needs a terminal on stdin and on stderr', () => {
    assert.equal(canHideTyping(world({ env: {}, origins: [] }).ctx), true);
    assert.equal(canHideTyping(world({ env: {}, origins: [], tty: false }).ctx), false);
  });

  for (const argv of [['setup', 'x'], ['quote', 'x', '--game', '1', '--team', 'home', '--price', '+150', '--stake', '1'], ['bet', 'x', '--game', '1', '--team', 'home', '--price', '+150', '--stake', '1'], ['stop', 'x', HASH]]) {
    it(`${argv[0]} without a terminal prints U3 before reading any setting; with one it goes on`, async () => {
      const no = world({ env: {}, origins: [], tty: false });
      assert.equal(await command(no, argv), 1);
      assert.equal(no.screen(), `${W.U3}\n`);
      const yes = world({ env: {}, origins: [] });
      assert.equal(await command(yes, argv), 1);
      assert.equal(yes.screen(), `${W.A1('POLYGON_RPC_URL')}\n`);
    });
  }

  it('record needs no terminal', async () => {
    const w = world({ env: {}, origins: [], tty: false });
    assert.equal(await command(w, ['record', HASH]), 1);
    assert.equal(w.screen(), `${W.A1('OSPEX_COURIER_URL')}\n`);
  });
});
