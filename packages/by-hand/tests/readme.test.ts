// The two READMEs against their expected text. The package README's source escapes a "<" that opens a paragraph's
// placeholder, so the page shows "<label>" rather than dropping it as markup; the comparison removes that escape.

import './guard.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const lines = (text: string): string[] => text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');

const PACKAGE_README = [
  '# @ospex/by-hand',
  '',
  "A small command for one v3 order, by hand. It shows the order in plain words, signs it from a keystore after a hidden password prompt, checks the signature and the matching contract's hash, posts it to a courier, and follows a bet's record to its end. It also makes an account's two set-up transactions: the approval to the positions contract and the registration of the relay. After a game is scored, it settles the game's moneyline market and claims an account's own position. It also has one command that runs with nobody there: payout settles the markets of scored games and pays every position that is owed to its owner, using a dedicated key for fees. Unsolicited assets or grants do not expand the two calls this command permits. It is not released to a registry. Run the reviewed merge commit from a checkout; install and build it before opening a real keystore.",
  '',
  '## Run it',
  '',
  '    yarn install --frozen-lockfile',
  '    yarn workspace @ospex/sdk build',
  '    yarn workspace @ospex/rules build',
  '    yarn workspace @ospex/by-hand build',
  '    node packages/by-hand/dist/main.js <command>',
  '',
  'Set two things in the window first: POLYGON_RPC_URL, your node, and OSPEX_COURIER_URL, the courier. Run it in a window that can hide your typing: on Windows, PowerShell.',
  '',
  '## The commands',
  '',
  '    setup <label>',
  '    quote <label> --game <id> --team home|away --price <price> --stake <USDC> [--odds american|decimal]',
  '    bet <label> --game <id> --team home|away --price <price> --stake <USDC> [--odds american|decimal]',
  '    record <order hash> [--follow]',
  '    stop <label> <order hash> [--odds american|decimal]',
  '    settle <label> --game <id>',
  '    claim <label> --game <id> --team home|away',
  '    approve <label> <USDC>',
  '',
  "<label> is a keystore's file name in ~/ospex-keystores, or in the folder given by --keystores. Make one with: cast wallet new ~/ospex-keystores <label>",
  '',
  '--team and --price describe the bet, on both commands. A quote offers that bet to a bettor; its account holds the other team.',
  '',
  "settle closes the game's moneyline market from its score on the chain. claim pays this account's own position on that team once the market is closed; the amount on its screen is the positions contract's own answer.",
  '',
  '## payout',
  '',
  '    payout <label> [--keystores <folder>] [--show | --clear <id> | --init]',
  '',
  "One pass: it lists, from the chain alone, each open market whose game is scored and each position whose claim pays, then sends settleMarket and claimPositionFor for each, one at a time, each read back at a final block. The contract pays every claim to the position's owner. Set five things: POLYGON_RPC_URL, OSPEX_PAYOUT_PASSWORD_FILE, OSPEX_PAYOUT_STATE, OSPEX_PAYOUT_TELL and OSPEX_PAYOUT_DAY_CAP. Anyone can still send both calls: settle and claim above do it from your own account.",
  '',
  "Run payout <label> --init once, first. It makes payout's dedicated key and saves it as an encrypted keystore plus a file holding its random password, which each pass reads because nobody is there to type it. It refuses if a keystore, a password file or a payout state is already there.",
  '',
  '## Prices',
  '',
  'Ospex never shows a price better than it is. A bet\'s limit is rounded down to the nearest step, and you see it before you sign.',
  '',
  '--price is American odds, such as -110 or +150. With --odds decimal it is decimal odds with at most two places, such as 1.91 or 2.50. Before you type yes, a bet shows two lines: You take, the price at the quote it meets in the book now, and Never worse than, the worst price its limit can meet.',
  '',
  '## What it does not do',
  '',
  "Except for the keystore and password file that payout --init makes, the command does not print, write or log keys, passwords or keystore contents, and the by-hand commands take a password only at their hidden prompt. The unlocked signing key remains in this process's memory until it exits; a compromised runtime or host can read that memory. A bet ends 30 seconds after the chain block read after your yes. Unlock comes before that build. Every new signature of a by-hand command waits for its typed yes; payout signs with nobody there, one transaction at a time. An unanswered setup, settle, claim or approve send must be reconciled by its original hash before another run of that command.",
  '',
  '## Reporting',
  '',
  'If a message says to report something, open an issue on this repository.',
];

const ROOT_LINE = '- [`@ospex/by-hand`](./packages/by-hand) — a small command that shows, signs and posts one v3 order by hand, from a keystore, and pays winners with nobody there. Not released.';

describe('the READMEs', () => {
  it("the package README is the expected text, its last section Reporting, as a page shows it", async () => {
    const source = await readFile(join(here, '..', 'README.md'), 'utf8');
    // Only a "<" that opens a paragraph's placeholder is escaped; code blocks show their text as written.
    const shown = lines(source).map((l) => (l.startsWith('    ') ? l : l.replace(/\\</g, '<')));
    assert.deepEqual(shown, PACKAGE_README);
    assert.deepEqual(shown.slice(-3), ['## Reporting', '', 'If a message says to report something, open an issue on this repository.']);
    for (const l of lines(source)) {
      if (!l.startsWith('    ')) assert.equal(/(^|[^\\])<[a-z]/.test(l), false, l);
    }
  });

  it('the package README names the two variables and never a value', async () => {
    const source = await readFile(join(here, '..', 'README.md'), 'utf8');
    assert.ok(source.includes('POLYGON_RPC_URL') && source.includes('OSPEX_COURIER_URL'));
    assert.equal(/:\/\/|127\.0\.0\.1|\.invalid|localhost/i.test(source), false);
  });

  it("the root README's package list holds the package's one line", async () => {
    const root = lines(await readFile(join(here, '..', '..', '..', 'README.md'), 'utf8'));
    assert.equal(root.filter((l) => l === ROOT_LINE).length, 1);
    const at = root.indexOf(ROOT_LINE);
    assert.ok(root[at - 1]!.startsWith('- [`@ospex/rules`]'), root[at - 1]);
  });
});
