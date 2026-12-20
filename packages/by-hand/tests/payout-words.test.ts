import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as W from '../src/words.js';
import { BETTOR } from './keys.js';

// The sentences as they must read, frozen here, with each place written {name}. Each sentence of the words
// file is rendered with a marker in each place and compared with this text with the same markers put in, so a
// sentence is checked against an independent copy and never against itself.

type Render = (...args: string[]) => string;

/** One frozen sentence: its text, and the names of its places in the order the words file takes them. */
interface Frozen {
  text: string;
  places: readonly string[];
}

const RECORD: Record<keyof typeof W.PAYOUT_RECORD, Frozen> = {
  R1: { text: '{time} settle market {m} (game {g}): sent {hash}, nonce {n}, at most {cost} POL', places: ['time', 'm', 'g', 'hash', 'n', 'cost'] },
  R2: { text: '{time} settle market {m} (game {g}): final at block {b}: {status}, outcome {outcome}; fee {fee} POL', places: ['time', 'm', 'g', 'b', 'status', 'outcome', 'fee'] },
  R3: { text: '{time} claim market {m}, {owner} side {A|B}: sent {hash}, nonce {n}, at most {cost} POL', places: ['time', 'm', 'owner', 'A|B', 'hash', 'n', 'cost'] },
  R4: { text: '{time} claim market {m}, {owner} side {A|B}: final at block {b}: paid {amount} USDC to its owner; fee {fee} POL', places: ['time', 'm', 'owner', 'A|B', 'b', 'amount', 'fee'] },
  R5: { text: '{time} {id}: refused in final block {b}: {refusal}; fee {fee} POL; strike {k} of 2', places: ['time', 'id', 'b', 'refusal', 'fee', 'k'] },
  R6: { text: '{time} {id}: refused before sending, at block {b}: {refusal}; strike {k} of 2', places: ['time', 'id', 'b', 'refusal', 'k'] },
  R7: { text: '{time} {id}: held after its retry; notification pending.', places: ['time', 'id'] },
  R8: { text: '{time} {id}: cleared by hand', places: ['time', 'id'] },
  R9: { text: "{time} transaction {hash}: this pass's ten-minute deadline passed; its final outcome is not yet recorded; read again at the next pass", places: ['time', 'hash'] },
  R10: { text: '{time} transaction {hash}: outcome unknown; nonce {n} and its maximum fee remain reserved; no new transaction is signed.', places: ['time', 'hash', 'n'] },
  R11: { text: '{time} {id}: already paid at block {b}, not by this program', places: ['time', 'id', 'b'] },
  R12: { text: '{time} stopped: {cause}', places: ['time', 'cause'] },
  R13: { text: '{time} going again: {condition}', places: ['time', 'condition'] },
  R14: { text: '{time} told the operator: {sentence id}', places: ['time', 'sentence id'] },
  R15: { text: '{time} could not tell the operator: the tell program ended with {code}; tried again at the next pass', places: ['time', 'code'] },
  R16: { text: '{time} the node did not answer {method}; the pass sent nothing more', places: ['time', 'method'] },
  R21: { text: "{time} this pass's ten-minute deadline passed; no transaction is now in flight; the pass sent nothing more", places: ['time'] },
  R17: {
    text: '{time} market {m}: unpaid total {total} USDC; payout coverage incomplete at final block {b}; known unresolved records {records-or-none-found}.',
    places: ['time', 'm', 'total', 'b', 'records-or-none-found'],
  },
  R18: { text: '{time} made: settlement wallet {address}, nonce 0, at final block {b}', places: ['time', 'address', 'b'] },
  R19: { text: '{time} halted: cleared by hand', places: ['time'] },
  R20: { text: '{time} the settlement wallet {address} {finding}, read at final block {b}; this finding does not stop payouts', places: ['time', 'address', 'finding', 'b'] },
};

const TELL: Record<Exclude<keyof typeof W.PAYOUT_TELL, 'P10'>, Frozen> = {
  P1: {
    text: '[ACTION] Payout stuck: market {m} of game {game} is scored and not closed, so its winners are not paid. Its settle failed twice: {reason}. It is not sent again until you clear it; every other payout goes on. To try it once more, tell your agent: payout clear settle-{m}',
    places: ['m', 'game', 'reason'],
  },
  P2: {
    text: '[ACTION] Payout stuck: {amount} USDC owed to {owner} on market {m} of game {game} is not paid. Its claim failed twice: {reason}. It stays owed and is not sent again until you clear it; every other payout goes on. To try it once more, tell your agent: payout clear {id}',
    places: ['amount', 'owner', 'm', 'game', 'reason', 'id'],
  },
  P3: {
    text: '[ACTION] Payout waiting: transaction {hash}, the {what}, was prepared at {time} UTC and has no reconciled final outcome after two looks. Nothing else is signed while it remains unresolved. It is at https://polygonscan.com/tx/{hash}; that page may not yet show it. Tell your agent: reconcile payout transaction {hash} and its nonce {n}, then report.',
    places: ['hash', 'what', 'time', 'n'],
  },
  P4: {
    text: "[ACTION] Payouts stopped: the settlement wallet holds {pol} POL, less than the next payout's most possible fee of {cost} POL. Waiting: {waiting_summary}. Send 1 POL to the settlement wallet {address} on Polygon. The next pass rechecks funds and the remaining safety checks before sending.",
    places: ['pol', 'cost', 'waiting_summary', 'address'],
  },
  P5: {
    text: '[ACTION] Payouts stopped at the fee cap for {day} UTC: {spent} POL paid and {reserved} POL reserved against {cap} POL. The next eligible send would exceed that budget. Waiting: {waiting_summary}. Eligible payouts are reconsidered after 00:00 UTC, {local} CT; a new day does not clear an unresolved transaction. To change the cap, tell your agent: set the payout cap to {cap+1} POL.',
    places: ['day', 'spent', 'reserved', 'cap', 'waiting_summary', 'local', 'cap+1'],
  },
  P6: {
    text: "[ACTION] Payouts stopped: the settlement wallet {address} {finding}, read at final block {b}. This finding stops payouts, and nothing more is sent while it stands. Waiting: {waiting_summary}. Nothing for you to do on the box. Tell your agent: read the settlement wallet {address} and report what it did and what it was given",
    places: ['address', 'finding', 'b', 'waiting_summary'],
  },
  FYI: {
    text: '[FYI] The settlement wallet {address} {finding}, read at final block {b}. Payouts go on. The program still sends only its two calls. Nothing for you to do.',
    places: ['address', 'finding', 'b'],
  },
  P7: {
    text: '[ACTION] Payouts stopped: {what}. Nothing more is sent until this is read and cleared. Waiting: {waiting_summary}. Nothing for you to do on the box. Tell your agent: read the payout record at {time} UTC and report.',
    places: ['what', 'waiting_summary', 'time'],
  },
  P8: {
    text: "[ACTION] Payouts paused: the Polygon node did not answer {method} at two passes in a row. Nothing is lost; payouts go on when it answers. Nothing for you to do on the box. Tell your agent: check the payout program's Polygon node",
    places: ['method'],
  },
  P9: { text: '[FYI] Payout checks can run again: {condition}. Eligible payouts will be reconsidered; held or unresolved items remain waiting.', places: ['condition'] },
  P11: {
    text: "[ACTION] Payout check incomplete on market {m} of game {game}: the positions contract holds {total} USDC, and the records read at final block {b} do not account for every unpaid amount. Known unresolved records: {records-or-none-found}. Proven payouts may go on; this market is not recorded as complete. Tell your agent: read market {m}'s records and its unpaid total, and report.",
    places: ['m', 'game', 'total', 'b', 'records-or-none-found'],
  },
};

const P10 =
  '[ACTION] The payout program stopped on an error and did not finish its pass. Some payouts may wait. Nothing for you to do on the box. Tell your agent: the payout program failed; read journalctl --user -u ospex-payout.service and report';

const INIT: Record<keyof typeof W.PAYOUT_INIT, Frozen> = {
  I1: {
    text: "Made the settlement wallet {address}. Its keystore and its password file can be read by this user account and root; processes with this account's access share that access.",
    places: ['address'],
  },
  I2: { text: 'Read at final block {b}: POL {pol}, USDC {usdc}, games credit {credit}, permit count {permits}, code {none|present}, nonce {n}.', places: ['b', 'pol', 'usdc', 'credit', 'permits', 'none|present', 'n'] },
  I3: {
    text: 'Relay sender: {not this wallet|THIS WALLET}. Timelock roles: {none|<names>}. Approvals to it: {none|<count>}. Courier, agent or reporter grants to it: {none|<count>}.',
    places: ['not this wallet|THIS WALLET', 'none|<names>', 'none|<count>', 'none|<count> grants'],
  },
  I4: { text: 'Send 1 POL to the settlement wallet {address} on Polygon.', places: ['address'] },
  I5: { text: 'Not made: {what already exists}. Nothing was written.', places: ['what already exists'] },
  I6: {
    text: 'Initialization incomplete for {address}. Do not fund it. Its staged files are retained; tell your agent to read the initialization status and report. No state is ready for sending.',
    places: ['address'],
  },
};

/** The frozen findings, causes and conditions: each the passed text, with its own places. */
const PARTS: Array<{ name: string; render: Render; frozen: Frozen }> = [
  { name: 'permit', render: () => W.PAYOUT_PARTS.permit, frozen: { text: 'has given a USDC approval by signature', places: [] } },
  { name: 'code', render: () => W.PAYOUT_PARTS.code, frozen: { text: 'has code', places: [] } },
  { name: 'sender', render: () => W.PAYOUT_PARTS.sender, frozen: { text: "is the relay's sender", places: [] } },
  { name: 'role', render: W.PAYOUT_PARTS.role, frozen: { text: "holds the timelock's {role} role", places: ['role'] } },
  { name: 'reporter', render: () => W.PAYOUT_PARTS.reporter, frozen: { text: 'was approved as a reporter', places: [] } },
  { name: 'credit', render: W.PAYOUT_PARTS.credit, frozen: { text: 'holds a games credit of {x} USDC', places: ['x'] } },
  { name: 'usdc', render: W.PAYOUT_PARTS.usdc, frozen: { text: 'holds {x} USDC', places: ['x'] } },
  { name: 'approval', render: W.PAYOUT_PARTS.approval, frozen: { text: 'was given a USDC approval by {account}', places: ['account'] } },
  { name: 'courier', render: W.PAYOUT_PARTS.courier, frozen: { text: 'was registered as a courier by {account}', places: ['account'] } },
  { name: 'agent', render: W.PAYOUT_PARTS.agent, frozen: { text: 'was granted as an agent by {account}', places: ['account'] } },
  { name: 'foreign', render: W.PAYOUT_PARTS.foreign, frozen: { text: 'the settlement wallet sent a transaction this program did not send (nonce {n})', places: ['n'] } },
  { name: 'claimReadBack', render: W.PAYOUT_PARTS.claimReadBack, frozen: { text: 'the claim {hash} is final, but its receipt does not show {amount} USDC paid to {owner} alone', places: ['hash', 'amount', 'owner'] } },
  { name: 'settleReadBack', render: W.PAYOUT_PARTS.settleReadBack, frozen: { text: 'the settle {hash} is final, but market {m} does not read closed', places: ['hash', 'm'] } },
  { name: 'signed', render: () => W.PAYOUT_PARTS.signed, frozen: { text: 'the signed transaction is not the one prepared', places: [] } },
  { name: 'stateMissing', render: () => W.PAYOUT_PARTS.stateMissing, frozen: { text: "the program's state file is missing", places: [] } },
  { name: 'stateUnread', render: () => W.PAYOUT_PARTS.stateUnread, frozen: { text: "the program's safety state could not be read or verified", places: [] } },
  { name: 'stateUncommitted', render: () => W.PAYOUT_PARTS.stateUncommitted, frozen: { text: "the program's safety state could not be committed", places: [] } },
  { name: 'stateOlder', render: () => W.PAYOUT_PARTS.stateOlder, frozen: { text: "the program's state is older than its safety checkpoint", places: [] } },
  { name: 'set', render: W.PAYOUT_PARTS.set, frozen: { text: 'the betting set does not match its signpost entry: {check}', places: ['check'] } },
  { name: 'wrongKey', render: W.PAYOUT_PARTS.wrongKey, frozen: { text: 'the keystore {label} is not the settlement wallet', places: ['label'] } },
  { name: 'holdsPol', render: W.PAYOUT_PARTS.holdsPol, frozen: { text: 'the settlement wallet holds {pol} POL', places: ['pol'] } },
  { name: 'answers', render: () => W.PAYOUT_PARTS.answers, frozen: { text: 'the Polygon node answers', places: [] } },
  { name: 'final', render: W.PAYOUT_PARTS.final, frozen: { text: 'transaction {hash} is in final block {b}', places: ['hash', 'b'] } },
  { name: 'findingGone', render: () => W.PAYOUT_PARTS.findingGone, frozen: { text: "the settlement wallet's stop finding no longer reads", places: [] } },
  { name: 'refusedFinal', render: W.PAYOUT_PARTS.refusedFinal, frozen: { text: 'refused in final block {b}: {refusal}', places: ['b', 'refusal'] } },
  { name: 'refusedBefore', render: W.PAYOUT_PARTS.refusedBefore, frozen: { text: 'refused before sending: {refusal}', places: ['refusal'] } },
  { name: 'complete', render: W.PAYOUT_PARTS.complete, frozen: { text: '{c} payouts of {total} USDC in all to {k} accounts, and {s} markets to close', places: ['c', 'total', 'k', 's'] } },
  {
    name: 'partial',
    render: W.PAYOUT_PARTS.partial,
    frozen: { text: 'at least {c} payouts of {total} USDC in all to {k} accounts, and {s} markets to close; the rest is not yet known, because the chain census could not finish', places: ['c', 'total', 'k', 's'] },
  },
  { name: 'incomplete', render: () => W.PAYOUT_PARTS.incomplete, frozen: { text: 'not yet known, because the chain census could not finish', places: [] } },
];

/** The place's name: a second place of one name carries a note after a space. */
const nameOf = (place: string): string => (place.endsWith(' grants') ? place.slice(0, -' grants'.length) : place);

/**
 * The frozen text with each place's marker put in, by the place's name: a name the words file takes once fills every
 * place of that name; a name it takes twice fills its places in order.
 */
function filled(frozen: Frozen, markers: readonly string[]): string {
  let text = frozen.text;
  frozen.places.forEach((place, i) => {
    const name = nameOf(place);
    const marker = markers[i] as string;
    const shared = frozen.places.filter((p) => nameOf(p) === name).length > 1;
    text = shared ? text.replace(`{${name}}`, marker) : text.split(`{${name}}`).join(marker);
  });
  return text;
}

function check(name: string, render: Render, frozen: Frozen): void {
  const markers = frozen.places.map((_, i) => `<${name}:${i}>`);
  const rendered = render(...markers);
  assert.equal(rendered, filled(frozen, markers), name);
  assert.doesNotMatch(rendered, /\{[^}]*\}/, `${name} keeps no place unfilled`);
}

describe('the payout words, against their frozen copy', () => {
  it('R1 to R21, each word for word', () => {
    for (const [name, frozen] of Object.entries(RECORD)) check(name, W.PAYOUT_RECORD[name as keyof typeof W.PAYOUT_RECORD] as Render, frozen);
    assert.equal(Object.keys(W.PAYOUT_RECORD).length, 21);
  });

  it('P1 to P11 and the [FYI] sentence, each word for word', () => {
    for (const [name, frozen] of Object.entries(TELL)) check(name, W.PAYOUT_TELL[name as keyof typeof TELL] as Render, frozen);
    assert.equal(W.PAYOUT_TELL.P10, P10);
    assert.equal(Object.keys(W.PAYOUT_TELL).length, 12);
  });

  it('I1 to I6, each word for word', () => {
    for (const [name, frozen] of Object.entries(INIT)) check(name, W.PAYOUT_INIT[name as keyof typeof W.PAYOUT_INIT] as Render, frozen);
  });

  it('the findings, causes, conditions and reasons, each word for word', () => {
    for (const part of PARTS) check(part.name, part.render, part.frozen);
  });

  it('one is singular: 1 payout, 1 account and 1 market to close; every other count is plural, zero included', () => {
    assert.equal(W.PAYOUT_PARTS.complete('1', '0.02', '1', '1'), '1 payout of 0.02 USDC in all to 1 account, and 1 market to close');
    assert.equal(W.PAYOUT_PARTS.complete('0', '0', '0', '0'), '0 payouts of 0 USDC in all to 0 accounts, and 0 markets to close');
    assert.equal(W.PAYOUT_PARTS.complete('2', '0.05', '1', '0'), '2 payouts of 0.05 USDC in all to 1 account, and 0 markets to close');
    assert.equal(W.PAYOUT_PARTS.complete('11', '1', '21', '101'), '11 payouts of 1 USDC in all to 21 accounts, and 101 markets to close');
    assert.equal(
      W.PAYOUT_PARTS.partial('1', '0.02', '1', '1'),
      'at least 1 payout of 0.02 USDC in all to 1 account, and 1 market to close; the rest is not yet known, because the chain census could not finish',
    );
    assert.equal(
      W.PAYOUT_PARTS.partial('0', '0', '0', '2'),
      'at least 0 payouts of 0 USDC in all to 0 accounts, and 2 markets to close; the rest is not yet known, because the chain census could not finish',
    );
  });

  it('no abbreviations: each sentence that carries a hash or an address carries it whole, 0x and every digit', () => {
    const hash = `0x${'ab12'.repeat(16)}`;
    const address = BETTOR.address;
    const whole = (text: string, value: string) => assert.ok(text.includes(value) && !text.includes('…'), text);
    whole(W.PAYOUT_RECORD.R1('t', '1', '2', hash, '0', '1'), hash);
    whole(W.PAYOUT_RECORD.R3('t', '1', address, 'A', hash, '0', '1'), hash);
    whole(W.PAYOUT_RECORD.R3('t', '1', address, 'A', hash, '0', '1'), address);
    whole(W.PAYOUT_RECORD.R4('t', '1', address, 'A', '9', '1', '1'), address);
    whole(W.PAYOUT_RECORD.R9('t', hash), hash);
    whole(W.PAYOUT_RECORD.R10('t', hash, '3'), hash);
    whole(W.PAYOUT_RECORD.R18('t', address, '9'), address);
    whole(W.PAYOUT_RECORD.R20('t', address, W.PAYOUT_PARTS.approval(address), '9'), address);
    whole(W.PAYOUT_TELL.P2('1', address, '1', 'g', 'r', `claim-1-${address}-A`), address);
    whole(W.PAYOUT_TELL.P3(hash, 'w', 't', '3'), hash);
    whole(W.PAYOUT_TELL.P4('1', '1', 'w', address), address);
    whole(W.PAYOUT_TELL.P6(address, 'f', '9', 'w'), address);
    whole(W.PAYOUT_TELL.FYI(address, W.PAYOUT_PARTS.courier(address), '9'), address);
    whole(W.PAYOUT_TELL.P7(W.PAYOUT_PARTS.claimReadBack(hash, '1', address), 'w', 't'), hash);
    whole(W.PAYOUT_TELL.P7(W.PAYOUT_PARTS.claimReadBack(hash, '1', address), 'w', 't'), address);
    whole(W.PAYOUT_TELL.P7(W.PAYOUT_PARTS.settleReadBack(hash, '1'), 'w', 't'), hash);
    whole(W.PAYOUT_TELL.P9(W.PAYOUT_PARTS.final(hash, '9')), hash);
    whole(W.PAYOUT_INIT.I1(address), address);
    whole(W.PAYOUT_INIT.I4(address), address);
    whole(W.PAYOUT_INIT.I6(address), address);
  });

  it('a place with two of its name keeps each in its own place', () => {
    const markers = ['<a>', '<b>', '<c>', '<d>'];
    assert.equal(W.PAYOUT_INIT.I3('<a>', '<b>', '<c>', '<d>'), filled(INIT.I3, markers));
    assert.match(W.PAYOUT_TELL.P1('<m>', '<g>', '<r>'), /payout clear settle-<m>$/);
  });
});
