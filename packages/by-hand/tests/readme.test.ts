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
  "A small command for one v3 order, by hand. It shows the order in plain words, signs it from a keystore after a hidden password prompt, checks the signature and the matching contract's hash, posts it to a courier, and follows a bet's record to its end. It also makes an account's two set-up transactions: the approval to the positions contract and the registration of the relay. After a game is scored, it settles the game's moneyline market and claims an account's own position. It also has four commands that run with nobody there. payout settles the markets of scored games and pays every position that is owed to its owner, using a dedicated key for fees; unsolicited assets or grants do not expand the two calls it permits. take places one bet for one decision. sign-entry signs one pick's entry for the recorder, and sends nothing. send-entries sends such entries to the recorder and proves what became of each. It is not released to a registry. Run the reviewed merge commit from a checkout; install and build it before opening a real keystore.",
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
  '    setup <label> [--password-file <full path>]',
  '    quote <label> --game <id> --team home|away --price <price> --stake <USDC> [--odds american|decimal]',
  '    bet <label> --game <id> --team home|away --price <price> --stake <USDC> [--odds american|decimal]',
  '    record <order hash> [--follow]',
  '    stop <label> <order hash> [--odds american|decimal]',
  '    settle <label> --game <id>',
  '    claim <label> --game <id> --team home|away',
  '    approve <label> <USDC> [--password-file <full path>]',
  '',
  "<label> is a keystore's file name in ~/ospex-keystores, or in the folder given by --keystores. Make one with: cast wallet new ~/ospex-keystores <label>",
  '',
  "--password-file is for setup and approve alone. It is the full path of a file that holds the keystore's password, such as the one that take --init makes, and the command reads the password there and does not ask you for it. The file is held to the checks that take holds its own to, below: if it fails one, it is not read and nothing is signed. All else is as without the flag: it still needs a window that can hide your typing, it still shows each transaction, and each still waits for its own typed yes.",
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
  '## take',
  '',
  '    take <label> --game <id> --market moneyline|spread|total --side home|away|over|under [--line-ticks <whole number>] --stake <USDC> --decision <name> [--keystores <folder>]',
  '    take <label> --init [--keystores <folder>]',
  '',
  "One bet for one decision, with nobody there. It checks the game and the account, reads the best quote on the other side of that market at that line, signs one order against it and posts it to the courier. Then it reads at a final block what the bet filled. It asks nothing, and it sends no transaction: run setup by hand first. If the account's USDC, its approval to the positions contract or its registration of the relay is short, it says which and signs nothing.",
  '',
  "--line-ticks is the contract's own line in tenths: the home team's handicap for a spread, the total for a total. An away team at +3.5 is --market spread --side away --line-ticks -35. A moneyline takes none. If the book holds no quote at that line on the other side, there is no bet: take never moves to another line, side, market or game.",
  '',
  "--decision is the decision's name: letters, digits, points, underscores and hyphens, 100 at most. One name is one pick, and it gets one bet for good. Run the same command again as often as you like: it first settles the earlier order from the chain, and it signs another only when every earlier one is proved to have filled nothing. A known name with another account, game, market, side, line or stake is refused. If a run ends as not known, run the same name again. A new name is a new bet.",
  '',
  'Run take <label> --init once, first, for an account that has no keystore yet. It asks nothing and needs neither a node nor a courier. It reads one setting, OSPEX_TAKE_PASSWORD_FILE: here, the full path of the password file to make. It makes a new key and a random password, and writes two files: the password file, and the encrypted keystore, <label> in the keystores folder. Then it opens the key again from the two and says its address. Give each account a password file of its own, and keep both files: without either, the account and all that it holds is lost. After that, send the account its USDC and some POL, and run setup <label> with --password-file.',
  '',
  "It never writes over anything. If a keystore of that name or the password file is already there, it writes nothing and says which. A run that is stopped between the two files leaves a password file with no keystore, and the next run says so. Such a file guards nothing and can be removed by hand, but first be sure that it is not another account's: without its password file, that account is lost. If a run was stopped before it said made, send no money to the account until setup has opened it.",
  '',
  "Where the system has file modes, only the files' owner can read them. Windows has none: there, whoever can read the folders that hold the two files can read the files.",
  '',
  "It writes one line to stdout, a JSON object, and everything else to stderr. state is made, with exit code 0, or refused, with exit code 1. refusal is a name, or null. label is the account's label, or null where the arguments are refused. address is null unless state is made.",
  '',
  "Set four things: POLYGON_RPC_URL, OSPEX_COURIER_URL, OSPEX_TAKE_PASSWORD_FILE and OSPEX_TAKE_STATE. The last two are full paths: the file that holds the keystore's password, and a folder that is already there, where take keeps its record of each decision. The password file is a regular file of 1 KiB at most. Where the system has file modes, neither its group nor others may be able to read it; otherwise take does not read it and signs nothing. Use one folder for all of an account's bets, on one machine: runs take their turns by a lock in it, made with the flock program, and where the system gives no lock take says so and signs nothing. take does not check who can write to the folder. Whoever can write to it can make take forget a bet and place it again, and whoever can read the password file and the keystore has the key.",
  '',
  "The order lives 30 seconds from the block it is built at, or to the game's written start when that is sooner. Where that start is one second after the block or earlier, no later block can hold the bet, and nothing is signed. There is no price flag, and take adds no cap: the contract's own cap for a bet is one cent, for as long as its switch has not been lifted.",
  '',
  "The best quote is the best one in the courier's answer, and the order does not hold it: another quote, or several, can fill the bet within the order's limit and minimum. The limit is the closest one the contract can hold to the quote that was read: a fill can be worse than that quote only by less than 0.01 in decimal odds. The minimum is the most of the stake that whole lots fill at that quote's price, whatever that quote can pay. A Cross that would fill less fills nothing, unless it leaves less than one lot, 0.0001 USDC, of the stake. So a filled bet can put less than the stake at risk.",
  '',
  'A run has 15 minutes, from its start, for all that it waits for: the lock, an earlier order, the node, the courier and a final block. When they are over, a bet that is not proved is not known, which says nothing of whether it filled.',
  '',
  "Each run that comes to its end writes one line to stdout, a JSON object, and everything else to stderr. Its state is filled, with exit code 0; refused, not filled, no quote or started, with exit code 1; or not known, with exit code 2. If a run is stopped after its bet's ending is saved and before its line is written, the next run of that name writes that ending and signs nothing.",
  '',
  "What a line does not know is null: account before the password has opened the key, start before the game is read, quote before the book is read, order before an order is saved, and filled, wins, odds and final before a final block proves them. Amounts are whole units of 0.000001 USDC, and a block's time is in seconds. quote is what was read, order is what was signed, and filled is what the chain shows at risk. wins is what that much wins if the bet does, its own stake not counted; it is not a payout. odds is the decimal odds of the two, rounded down. crosses names each transaction that filled the order, with its block and its amounts. refusal is a name, never a sentence, and short names what the account lacks.",
  '',
  "take's own files reach no code that signs or sends a transaction, and none that asks a person for anything. The key take holds has two members: its address, and its signature of typed data. The SDK's keystore library, which opens the key, can do more inside itself, and this promise is not about it.",
  '',
  '## sign-entry',
  '',
  '    sign-entry <label> <entry file> [--keystores <folder>]',
  '',
  "One pick's entry, signed for the recorder with nobody there. The entry file holds the entry's bytes and nothing else: 1 to 4,096 bytes of UTF-8 text, a JSON object. sign-entry reads three things from those bytes and takes none of them from anywhere else: format, which is ospex.model-pick.v1, ospex.rule-pick.v1 or ospex.person-pick.v1; game.id, the game's number; and author, the address of the keystore's key, in lower case. It does not check the rest of the entry's form, so a file that is no good entry of its format can still be signed.",
  '',
  "It signs one kind of typed data, the recorder's Open on Polygon. The signature is good until the game's start, which is read from the games set that the recorder names. The start is no part of the entry, so where a signature is lost, run the command again: it signs the same bytes. It sends nothing and writes no file.",
  '',
  "It signs nothing where the bytes do not come back the same after they are read as text, where the entry holds the keystore's password or key, or where the entry's author is not that key's address.",
  '',
  "Set two things: POLYGON_RPC_URL and OSPEX_ENTRY_PASSWORD_FILE, the full path of the file that holds the keystore's password. That file is held to the checks that take holds its own to, above. It signs for the recorder at 0xDc27b8506FBDef5722611711aD619a622606c1EE and for no other. That contract is a candidate, and the first entries that Ospex sends to it are tests.",
  '',
  "This command, send-entries and read-entries each hold the address of the recorder's games set to the one named by the signpost, Ospex's public list of each set of contracts, and are refused with GAMES_DIFFER where the two addresses differ.",
  '',
  "It writes one line to stdout, a JSON object, and everything else to stderr. state is signed, with exit code 0, or refused, with exit code 1. refusal is a name, or null. The rest is null unless state is signed: author, game and format are the entry's own, commitment is the recorder's hash of the entry, expiry is the game's start in seconds, signature is the author's, and block is the one that the start was read at.",
  '',
  "Before a run writes a line to either stream (the lines of a wrong call and of an error that nothing caught are fixed texts that name no value), the line is checked against the node's address, and against the keystore's password and its key from the moment the run has read each. A line that holds any of them is left out. If the result is left out, the command prints a line with state refused and the refusal RESULT_HOLDS_SECRET, and a signature that was made is not given out.",
  '',
  '## send-entries',
  '',
  '    send-entries <label> [<entry file>...] [--keystores <folder>]',
  '',
  "One pass that sends entries to the recorder with nobody there, from one wallet that pays the network's fee, whoever their authors are. Each entry's file is named <entrant>.<game>.<market>.entry: the entrant in 1 to 64 lower-case letters, digits and dashes, the game's number, and moneyline, spread or total. Beside it, a file with the same name that ends in .signed holds the line that sign-entry wrote for it.",
  '',
  'Before it asks the node anything, the pass opens the wallet and keeps each new entry that it was given, with its signature, in its own folder. Where the wallet cannot be opened, such an entry has its line and is not kept, so a later pass knows of it only when it is given again. The wallet is opened in a pass that has a new file to keep, and in one that still has a signed entry to send or to follow, and in no other. Each later pass goes on with all that is there, whether it is given the files again or not, until the entry is proved: so a pass can be given no file. An entry that was given with no signature waits for one: give its file again with the .signed file beside it.',
  '',
  "It makes one call, the recorder's openFor on Polygon, one transaction at a time, the soonest game first. Each signed transaction is saved in the pass's own folder before it is sent, and a later pass sends the same bytes again. After a minute with no block, the same call is sent at the same nonce with a higher fee, saved beside the first. The next entry goes after the receipt of the one before. Where the network counts a transaction's nonce as taken and gives no receipt for it, no fee is raised and nothing goes behind it until a final block counts that nonce as taken too. With no receipt then, another transaction took the nonce, and the entry goes out again at a new one. After a stop at any point, run the command again.",
  '',
  "An entry is recorded only when the recorder's getRecord says open at a final block. It is not recorded only when getRecord says otherwise at a final block whose time is the game's start or later. A failed transaction proves neither, and nor does the pass's own folder: each pass asks the chain again. When every signature that an entry was sent with has expired at a final block and the recorder does not have it, that attempt is over: the entry waits with ATTEMPT_OVER, and goes out again only with a new signature.",
  '',
  "The end of an entry, recorded or not recorded, is in the lines of two passes: the one that proves it, and the next one, whether that is given the file or not. So one stop loses no end, of this command or of a program that reads its line: run the command again. The second pass asks the chain again. Where that shows the end, nothing is sent or signed for the entry, and the wallet is not opened for it. In the pass's own folder, open has a file for each entry that there is still work with, and ended has one for each entry that is proved. An entry is in both after the first of the two lines, and in ended alone after the second. Where the line cannot be written out whole, or the disk refuses that move, a line on stderr says so, and the next pass says the end again.",
  '',
  "Set four things. POLYGON_RPC_URL. OSPEX_SENDER_PASSWORD_FILE, the full path of the file that holds the wallet's password, which is held to the checks that take holds its own to, above. OSPEX_SENDER_STATE, the full path of a folder that is already there, for the pass's own files: keep one folder for one wallet, and send nothing else from that wallet. OSPEX_ENTRY_COST_CAP, the most POL that one entry may cost, such as 0.05, with its earlier transactions counted: each nonce at what it cost, once its receipt is in a final block, at nothing where a final block shows that another transaction took it, and until then at the most that its dearest transaction can cost. A fee above the cap is not paid: the entry waits, a line says so and names the entries that wait behind it, and the next pass tries again.",
  '',
  "Each file that the pass keeps must hold together: the entry's own bytes, its author's signature, and transactions that are the recorder's openFor of that entry. One that does not, or that cannot be read, is left as it is and has a line with KEPT_FILE, and nothing is signed for its entry. That is the entry whose bytes are in the file, whatever the file is named, the pass's own temporary files apart, and the one that its name is the hash of: one that has another name and is too damaged to say whose it is holds back none. The other entries go on. Put back a good copy of it. Or, once you have settled what became of its transactions, move the file out of the folder: what the entry cost before is then not counted. An entry with a saved transaction of another wallet is left in the same way, with OTHER_WALLET.",
  '',
  'It takes a lock in that folder with flock, so it runs on Linux, and a second pass at the same time is refused. A pass has 10 minutes for all that it reads from the chain and waits for there. A send that is on its way is not cut off. It sends to the recorder at 0xDc27b8506FBDef5722611711aD619a622606c1EE and to no other. That contract is a candidate, and the first entries that Ospex sends to it are tests.',
  '',
  'It writes one line to stdout, a JSON object, and everything else to stderr. state is done, with exit code 0, when the pass came to its end, whatever became of each entry; refused, with exit code 1, when it ended before it could send anything; or stopped, with exit code 2. refusal is a name, or null. sender is the wallet, or null where it was not opened. complete is true when the pass read its own folder, and false when it ended before that, so that entries has no line for what earlier passes left. entries has a line for each file that was given, in order, then for each entry that earlier passes left, and then for each file in the folder that cannot be read:',
  '',
  "- entry: the name of its file, without its folder and its ending. Where that name is not of the form above, or holds the wallet's password or key or the node's address, it is the entry's place, such as entry 2. For a file in the folder that cannot be read it is the hash that names the file, or a place, such as file 1.",
  '- state: recorded or not recorded, which are proved; sent, when a transaction for it is signed and saved and has not failed; waiting; or not known, when the pass could not read its own file on the entry, or ended before it read its folder.',
  "- reason: why an entry is not further, as a name, or null. ENTRY_NAME is a file whose name is not of the form above, or holds the wallet's password or the node's address: it is not taken. ENTRY_HOLDS_SECRET is an entry whose text holds the wallet's password or key or the node's address: it is not kept, and nothing of it is signed or sent. A key that lay in a file is a key to change. An entry that an earlier pass kept can have this reason too, for example after a new password: the file that was kept is not taken away for this, and stays among the pass's own files. Where a transaction of it is signed already and is in no block yet, that is not sent again, and the entries behind it wait. To free its place, take the entry's file and the pass's own file on it away: the next pass uses that place. END_NOT_SHOWN is an entry that this pass was not given and whose end an earlier one proved, while the final block that the node gives now does not show it: nothing is sent or signed for it, and the next pass looks again.",
  "- author, game, format and commitment: the entry's own, or null where its file could not be read as one, or where it is not kept because its text holds a secret. commitment is null too where the pass ended before the chain gave the recorder's games set.",
  '- transactions: the hashes of the transactions that were signed for it, the first one first.',
  '- block: the final block that proves its state, or that shows its attempt to be over, or null.',
  '',
  "Each line that a pass writes to either stream (the lines of a wrong call and of an error that nothing caught are fixed texts that name no value) is first held to the node's address, the wallet's password and, once the wallet is open, its key. One that holds any of them is left out, and a fixed line stands in its place. For the result that is a line with the refusal RESULT_HOLDS_SECRET: state is stopped, complete is false, and entries has only the files that were given, each by its place. The pass has done its work all the same, and its own files keep it. No end counts as said by that line: give the wallet another password, or use another address for the node, and run the command again.",
  '',
  '## read-entries',
  '',
  '    read-entries <entrants file> --from <block>',
  '',
  'Reads every entry of the recorder from a block to the final one, and checks each. It opens no key, sends nothing and writes no file. The entrants file is a JSON list with four things for each entrant: entrant, its name; address, its address in lower case; first, the block from which that address counts; and last, the last block in which it counts, or null while it is in use. An entrant that changed its address has a row for each.',
  '',
  'Set POLYGON_RPC_URL and nothing else. It reads the recorder at 0xDc27b8506FBDef5722611711aD619a622606c1EE and no other. That contract is a candidate, and the first entries that Ospex sends to it are tests.',
  '',
  "It writes one line to stdout, a JSON object, and everything else to stderr. Anyone can write an answer, so the line is ASCII: any other character is in it as an escape, which JSON reads back as it was. state is whole, with exit code 0, when every event up to the final block was read; incomplete, with exit code 2, when the node left a range unread or gave an event of a block that is not on its chain; or refused, with exit code 1. Which events there are is the node's word: one that it leaves out without an error is not noticed. refusal is a name, or null. recorder is the recorder's address. from is the first block that was read, and through the last one up to which every event was read, or null when there is none: each has its number, hash and time. Start the next read at the number of through. The hash of its from then shows whether that block still stands, and an event that both reads give has the same block, transaction and log in both. entries has every entry, and none is left out, whatever is wrong with it:",
  '',
  '- author, game, formatId and commitment: what the recorder keeps the entry under. A seal and its reveal have the same four, and are one entry.',
  '- entrant: the entrant whose address the author was, in the block of the open or the seal, or null.',
  '- format: the name of the format, or null for one that this version does not know.',
  '- record: what getRecord says of the entry at the final block. state is absent, open, sealed or opened, and start is the start that was saved with it.',
  '- faults: the names of what is wrong with the entry, or an empty list.',
  "- events: the entry's events as the chain has them, each with its block, its transaction, log, which is its place in the block, and says: its action, its start, its answer as text, or in bytes where it is no UTF-8 text, and its salt. Where an event does not decode, says is null and raw has its topics and its data.",
  '',
  "The faults are NOT_DECODED, the event does not decode; EVENTS, the events are no open, no seal and no seal with its reveal, as when a seal is before the first block that was read; FORM, an answer or a salt that the action does not have; COMMITMENT, the commitment is not the answer's; NO_RECORD, getRecord does not have the entry as its events say; TIME, an open or a seal at or after the start, or a reveal before it; UNKNOWN_ADDRESS, no entrant had the author's address in that block; UNKNOWN_FORMAT, a format that this version does not know, or an answer that does not read by it; NOT_ITS_AUTHOR, the answer names another author; and NOT_ITS_GAME, the answer names another game. The rest of a format is not checked.",
  '',
  '## Prices',
  '',
  'Ospex never shows a price better than it is. A bet\'s limit is rounded down to the nearest step, and you see it before you sign.',
  '',
  '--price is American odds, such as -110 or +150. With --odds decimal it is decimal odds with at most two places, such as 1.91 or 2.50. Before you type yes, a bet shows two lines: You take, the price at the quote it meets in the book now, and Never worse than, the worst price its limit can meet.',
  '',
  "## The courier's answers",
  '',
  'The tool takes in at most 1,048,576 bytes of one answer, counted after they are unpacked, and it does not go by the length that the answer names. It takes at most 50 quotes on each side of a book, and no more results to a stop than the orders it asked about. An answer over one of these is refused whole before anything of it is used, and it is never cut short: the command says what was refused, and it signs nothing more. So a stop that is answered with two results for its one order is refused, whatever they say. A read is asked for once more after no answer or a server error (a 5xx), but not after an answer over the bound of bytes, whatever its status.',
  '',
  "One honest answer can pass the bound of bytes: the courier's status. It lists every key that the courier has ever had to send with (sender.lanes), and every reporter, with no limit on the count of either, and it holds the facts of up to five open conditions, with no limit on their size. By themselves, about 12,300 keys with nothing open fill the bound, or about 3,900 keys that are each shut with a transaction open, or about 23,300 reporters. With the rest of the status beside them, fewer do. Over the bound it is refused as any other answer is: setup, approve, quote, bet, stop, settle, claim and take each stop before they sign. Running them again does not help. Report it.",
  '',
  "If a command stops after it posted, what it posted may have been taken all the same. Before you do anything else, read the order's record by its hash: ospex-by-hand record <order hash>. While a command runs, it makes no second order until the first is proved to have filled nothing. A quote or a bet that you run again is a new command: it signs a new order, and both can fill. take is the exception: run again with the same decision, it first settles its earlier order from the chain.",
  '',
  '## What it does not do',
  '',
  "Except for the keystore and password file that payout --init and take --init each make, the command does not print, write or log keys, passwords or keystore contents. The by-hand commands take a password only at their hidden prompt, or, for setup and approve, from the file that --password-file names; payout, take, sign-entry and send-entries read theirs from a file. The unlocked signing key remains in this process's memory until it exits; a compromised runtime or host can read that memory. A bet ends 30 seconds after the chain block read after your yes. Unlock comes before that build. Every new signature of a by-hand command waits for its typed yes. payout, take and sign-entry sign with nobody there: payout its two calls, one transaction at a time; take one order in a run and never a transaction, an approval, a registration or a transfer; and sign-entry one entry in a run and nothing else. send-entries signs its one call with nobody there, one transaction at a time. An unanswered setup, settle, claim or approve send must be reconciled by its original hash before another run of that command.",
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
