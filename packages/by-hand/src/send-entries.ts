import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { decodeFunctionData, encodeFunctionData, getAddress, parseTransaction, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { isRevert, pause, type Node, type Receipt } from './chain.js';
import { checkInterrupt, type Context, type HeldLock } from './context.js';
import { formatId, readEntry, type Entry } from './entry.js';
import { Refused, refusalOf } from './entry-refusal.js';
import { DECIMAL, HASH } from './payout-state.js';
import { exists, FINAL_WAIT, flockLocker, MINUTE_MS, ownPassword, readPaths } from './headless.js';
import { openKey, type Unlocked } from './key.js';
import { refusalName } from './market.js';
import { openPolygon } from './open.js';
import { parsePol } from './payout.js';
import type { BlockNamed } from './pick.js';
import { isSignedByAuthor, openCommitment, RECORD_STATES, RECORDER, RECORDER_ABI } from './recorder.js';
import { pol, Protected, say } from './render.js';
import { SEND_ENTRIES_EXIT, sendEntriesLine, sendEntriesRefused, unread, type EntryLine, type SendEntriesArgs, type SendEntriesResult } from './send-result.js';
import { endedSending, endSending, makeSendFolders, newSending, openSendings, saveSending, SEND_LOCK, type Sending, type SentTransaction } from './send-state.js';
import { GAMES_ABI } from './set.js';
import { NODE_SETTING, readSetting } from './settings.js';
import { atFinal, coversMost, feeNow, LOOK_EVERY, prepare, sendOnce, signChecked, type Call, type Fixed } from './transaction.js';
import { keystoresFolder, readKeystore } from './unlock.js';
import * as W from './words.js';

/** The settings of `send-entries`, by name, beside the node's. */
export const SEND_SETTINGS = {
  password: 'OSPEX_SENDER_PASSWORD_FILE',
  state: 'OSPEX_SENDER_STATE',
  cap: 'OSPEX_ENTRY_COST_CAP',
} as const;
/** The ending of an entry's file, and of the file beside it that holds `sign-entry`'s line on it. */
export const ENTRY_FILE = '.entry';
export const SIGNED_FILE = '.signed';
/** How long a transaction may wait for a block before the same call is sent at its nonce with a higher fee. */
export const STUCK_AFTER = MINUTE_MS;
/** How much each fee field of a stuck transaction rises at the least: a quarter. A node takes no rise under a tenth. */
const RISE = { times: 125n, per: 100n } as const;
/** The contract's refusals that a final block settles: the entry is there, or its game has started. */
const SETTLED_BY_FINAL: readonly string[] = ['AlreadyRecorded', 'SignatureExpired', 'TooLate'];
/** Why a transaction waits when the wallet's count is below its nonce. */
const NOT_NEXT = 'NOT_NEXT';
const S = W.SEND_ENTRIES;

const SIGNED = z.object({ state: z.literal('signed'), commitment: HASH, expiry: DECIMAL, signature: z.string().regex(/^0x[0-9a-f]{130}$/) });

interface Settings {
  nodeUrl: string;
  passwordFile: string;
  folder: string;
  cap: bigint;
}

/** An entry's bytes as the pass was given them, with the author's signature, or null where there is none that fits. */
interface Given {
  entry: Entry;
  signed: { expiry: bigint; signature: Hex } | null;
}

/** One entry in a pass. */
interface Item {
  sending: Sending;
  /** Null for an entry that an earlier pass left and this one was not given. */
  given: Given | null;
  /** Whether a transaction of it is on its way or in a block, and has not failed. */
  out: boolean;
  /** Whether one of its transactions can still take a nonce of the wallet. */
  loose: boolean;
  /** What each nonce that it has used cost, in wei: the most that it can cost where no receipt says. */
  costs: Map<string, bigint>;
  /** The block that a final one must reach before the entry can be proved: null while there is nothing to prove. */
  provable: bigint | null;
  reason: string | null;
}

/** What a pass can say of itself however it ends. */
class Report {
  begun = false;
  sender: Address | null = null;
  lock: HeldLock | null = null;
  /** The files that were given, in their order: each one's name, and its item or why it has none. */
  readonly given: Array<{ name: string; item: Item | null; reason: string | null }>;
  /** The entries that earlier passes left and that were not given to this one. */
  left: Item[] = [];

  constructor(files: readonly string[]) {
    this.given = files.map((file) => ({ name: basename(file, ENTRY_FILE), item: null, reason: null }));
  }

  /** A line for each file that was given, whatever ended the pass, and for each entry that was left. */
  lines(refusal: string | null): EntryLine[] {
    const given = this.given.map(({ name, item, reason }) => (item === null ? unread(name, reason ?? refusal) : lineOf(name, item, refusal)));
    return [...given, ...this.left.map((item) => lineOf(item.sending.entry, item, refusal))];
  }
}

/** A pass at work: its settings, its node, the recorder and the games set, and its entries by their commitments. */
interface Run {
  ctx: Context;
  settings: Settings;
  node: Node;
  recorder: Address;
  games: Address;
  items: Map<string, Item>;
  /** The lowest nonce that no transaction of a block has taken, by this pass's receipts. */
  nextNonce: number;
}

/** `send-entries` with arguments that are not its own: the line that says why on stderr, and the result. */
export function refuseSendEntries(ctx: Context, line: string): number {
  ctx.stderr.write(`${line}\n`);
  ctx.stdout.write(sendEntriesLine(sendEntriesRefused('ARGUMENTS')));
  return SEND_ENTRIES_EXIT.refused;
}

/**
 * One pass: it sends the entries that it was given to the recorder, one transaction at a time, from one wallet, and
 * proves at a final block what became of each. Its words go to stderr and its result, one line, to stdout.
 */
export async function sendEntries(outer: Context, args: SendEntriesArgs): Promise<number> {
  const ctx: Context = { ...outer, stdout: outer.stderr };
  const report = new Report(args.files);
  let state: SendEntriesResult['state'] = 'done';
  let refusal: string | null = null;
  try {
    await pass(ctx, args, report);
  } catch (err) {
    const { name, line } = refusalOf(err);
    if (line !== null) say(ctx, line);
    state = report.begun ? 'stopped' : 'refused';
    refusal = name;
  }
  const entries = report.lines(refusal);
  for (const { entry, state: stands, reason } of entries) say(ctx, S.entry(entry, stands, reason === refusal ? null : reason));
  try {
    outer.stdout.write(sendEntriesLine({ state, refusal, sender: report.sender, entries }));
  } finally {
    await report.lock?.release();
  }
  return SEND_ENTRIES_EXIT[state];
}

/** An entry's line: its proved state, or where it stands and why. One that no step reached waits behind the others, or for what ended the pass. */
function lineOf(entry: string, { sending, out, reason }: Item, refusal: string | null): EntryLine {
  const { author, game, format, commitment, transactions, ending } = sending;
  const state = ending?.state ?? (out ? 'sent' : 'waiting');
  const why = ending !== null ? null : (reason ?? refusal ?? (out ? null : 'BEHIND'));
  return {
    entry,
    state,
    reason: why,
    author: author as Address,
    game,
    format,
    commitment: commitment as Hex,
    transactions: transactions.map((t) => t.hash as Hex),
    block: (ending?.block ?? null) as BlockNamed | null,
  };
}

function readSettings(ctx: Context): Settings {
  const node = readSetting(ctx.env, NODE_SETTING);
  if (!node.ok) throw new Refused('SETTINGS', node.line);
  const paths = readPaths(ctx.env, [SEND_SETTINGS.password, SEND_SETTINGS.state]);
  if (typeof paths === 'string') throw new Refused('SETTINGS', paths);
  const [passwordFile, folder] = paths as [string, string];
  const capText = ctx.env[SEND_SETTINGS.cap];
  if (capText === undefined || capText === '') throw new Refused('SETTINGS', W.A1(SEND_SETTINGS.cap));
  const cap = parsePol(capText);
  if (cap === null) throw new Refused('SETTINGS', W.PAYOUT_SCREEN.cap(SEND_SETTINGS.cap));
  return { nodeUrl: node.url, passwordFile, folder, cap };
}

async function pass(ctx: Context, args: SendEntriesArgs, report: Report): Promise<void> {
  const settings = readSettings(ctx);
  const recorder = ctx.seams?.recorder ?? RECORDER;
  if (recorder === null) throw new Refused('NO_RECORDER', S.noRecorder);
  if (!(await exists(settings.folder))) throw new Refused('STATE_FOLDER', S.folder(SEND_SETTINGS.state));
  report.lock = await takeLock(ctx, settings.folder);
  await makeSendFolders(settings.folder);

  const node = await openPolygon(ctx, settings.nodeUrl, ctx.now() + FINAL_WAIT);
  const final = await node.block('finalized');
  if ((await node.code(recorder, final.number)) === '0x') throw new Refused('NO_RECORDER_CODE', S.noCode);
  const games = getAddress(await node.view<Address>(RECORDER_ABI, recorder, 'games', [], final.number));
  const run: Run = { ctx, settings, node, recorder, games, items: new Map(), nextNonce: 0 };
  report.begun = true;
  await gather(run, args.files, report);

  const all = [...run.items.values()];
  await prove(run, all.filter(isOpen));
  const work = all.filter((item) => isOpen(item) || item.sending.transactions.length > 0);
  if (work.length > 0) {
    const key = await openSender(ctx, args, settings.passwordFile);
    report.sender = key.address;
    await sendAll(run, key, work);
    await proveSent(run, all.filter(isOpen));
  }
  for (const { sending } of all) if (sending.ending !== null) await ((await isSettled(node, sending)) ? endSending : saveSending)(settings.folder, sending);
}

/** Whether every nonce that an entry has used is taken at a final block: until then one of its transactions can still hold back the wallet's others. */
async function isSettled(node: Node, { transactions }: Sending): Promise<boolean> {
  for (const { sender, nonce } of transactions) if (BigInt(nonce) >= (await node.nonce(sender as Address, 'finalized'))) return false;
  return true;
}

const isOpen = ({ sending }: Item): boolean => sending.ending === null;

/** The lock of the wallet's folder: another pass that holds it is not waited for. */
async function takeLock(ctx: Context, folder: string): Promise<HeldLock> {
  let held: HeldLock | null;
  try {
    held = await (ctx.lock ?? flockLocker)(join(folder, SEND_LOCK), 0);
  } catch {
    throw new Refused('NO_LOCK', S.noLock);
  }
  if (held === null) throw new Refused('ANOTHER_PASS', S.busy);
  return held;
}

/** The entries that were given, and those that earlier passes left: one item for each commitment. */
async function gather(run: Run, files: readonly string[], report: Report): Promise<void> {
  const { ctx, settings, items } = run;
  const kept = await openSendings(settings.folder);
  for (const name of kept.unread) say(ctx, S.unread(name));
  for (const sending of kept.sendings) items.set(sending.commitment, itemOf(sending));
  for (const [at, file] of files.entries()) {
    const line = report.given[at] as Report['given'][number];
    const read = await readGiven(run, file);
    if (typeof read === 'string') {
      line.reason = read;
      continue;
    }
    const { entry, commitment } = read;
    line.item = items.get(commitment) ?? null;
    if (line.item === null) {
      const ended = await endedSending(settings.folder, commitment);
      line.item = itemOf(ended ?? newSending(line.name, { author: entry.author, game: entry.gameId, format: entry.name, commitment }));
      if (ended === null) items.set(commitment, line.item);
    }
    line.item.given ??= read;
  }
  const given = new Set(report.given.map(({ item }) => item));
  report.left = [...items.values()].filter((item) => !given.has(item));
}

const itemOf = (sending: Sending): Item => ({ sending, given: null, out: false, loose: false, costs: new Map(), provable: null, reason: null });

/** An entry's file and the signature beside it, or why its bytes are no entry. */
async function readGiven(run: Run, file: string): Promise<(Given & { commitment: Hex }) | string> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    return 'ENTRY_FILE';
  }
  const entry = readEntry(bytes);
  if (typeof entry === 'string') return entry;
  const commitment = openCommitment(run.recorder, run.games, entry);
  return { entry, commitment, signed: await readSigned(run, file, entry, commitment) };
}

/** The author's signature over this entry, from the file beside it: null where there is none, and for one over anything else. */
async function readSigned(run: Run, file: string, entry: Entry, commitment: Hex): Promise<Given['signed']> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(`${file.endsWith(ENTRY_FILE) ? file.slice(0, -ENTRY_FILE.length) : file}${SIGNED_FILE}`, 'utf8'));
  } catch {
    return null;
  }
  const read = SIGNED.safeParse(json);
  if (!read.success || read.data.commitment !== commitment) return null;
  const signature = read.data.signature as Hex;
  const expiry = BigInt(read.data.expiry);
  return (await isSignedByAuthor(run.recorder, entry, expiry, signature)) ? { expiry, signature } : null;
}

/**
 * Reads each entry's record at one final block, with code at the recorder's address there. Open is `recorded`.
 * Anything else, at a block whose time is the game's start or later, is `not recorded`: from there the contract takes
 * no more. This is the one place that either is written.
 */
async function prove(run: Run, items: readonly Item[]): Promise<void> {
  if (items.length === 0) return;
  const { node, recorder, games } = run;
  const { block, value } = await atFinal(node, async (at) => {
    if ((await node.code(recorder, at)) === '0x') throw new Refused('NO_RECORDER_CODE', S.noCode);
    const found: Array<{ item: Item; open: boolean; start: bigint | null }> = [];
    for (const item of items) {
      const { author, game, format, commitment } = item.sending;
      const [, state] = await node.view<readonly [bigint, number]>(RECORDER_ABI, recorder, 'getRecord', [author, BigInt(game), formatId(format), commitment], at);
      const start = await node.call<bigint>(GAMES_ABI, games, 'getGameStart', [BigInt(game)], at);
      found.push({ item, open: RECORD_STATES[state] === 'open', start: isRevert(start) ? null : start });
    }
    return found;
  });
  const proof = { number: block.number.toString(), hash: block.hash, time: block.timestamp.toString() };
  for (const { item, open, start } of value) {
    if (open) item.sending.ending = { state: 'recorded', block: proof };
    else if (start !== null && block.timestamp >= start) item.sending.ending = { state: 'not recorded', block: proof };
  }
}

/** Waits for a final block that reaches every entry that one can prove, and proves them there. */
async function proveSent(run: Run, items: readonly Item[]): Promise<void> {
  const provable = items.filter((item) => item.provable !== null);
  const reach = provable.reduce((most, { provable: at }) => (at !== null && at > most ? at : most), 0n);
  if (provable.length === 0) return;
  while ((await run.node.block('finalized')).number < reach) await pause(run.ctx, run.node.within(LOOK_EVERY));
  await prove(run, provable);
}

async function openSender(ctx: Context, args: SendEntriesArgs, passwordFile: string): Promise<Unlocked> {
  const keystore = await readKeystore(ctx, keystoresFolder(ctx, args.keystores), args.label);
  const password = await ownPassword(passwordFile);
  if (password === null) throw new Refused('PASSWORD_FILE', W.TAKE.passwordFile(SEND_SETTINGS.password));
  const opened = await openKey(keystore, password, new Protected([]));
  if (!opened.ok) throw opened.wrongPassword ? new Refused('WRONG_PASSWORD', W.TAKE.wrongPassword(SEND_SETTINGS.password, args.label)) : new Refused('KEYSTORE', W.U6(args.label));
  return opened.key;
}

/**
 * First the transactions that earlier passes left, by their nonces, since each holds back every later one; then the
 * entries that have none, the soonest game first. One that is held by the cap or by the wallet's balance ends it.
 */
async function sendAll(run: Run, key: Unlocked, work: readonly Item[]): Promise<void> {
  for (const item of work) await look(run, key, item);
  const left = work.filter((item) => item.loose).sort((a, b) => lastOf(a, key).nonce - lastOf(b, key).nonce);
  for (const item of left) if (!(await land(run, key, item))) return;

  const soonest = (a: Item, b: Item): number => Number((a.given?.signed?.expiry ?? 0n) - (b.given?.signed?.expiry ?? 0n));
  for (const item of work.filter((of) => isOpen(of) && !of.out && of.given !== null).sort(soonest)) if (!(await sendNew(run, key, item, item.given as Given))) return;
}

/** The wallet's last transaction for an entry: the one with the highest fee at its nonce. */
function lastOf({ sending }: Item, key: Unlocked): SentTransaction {
  return sending.transactions.filter((t) => t.sender === key.address).at(-1) as SentTransaction;
}

/**
 * Reads what became of an entry's transactions, and keeps it on the item. The wallet's count is read before the
 * receipts, so that a transaction whose nonce it shows as taken has its receipt by then, or is not the one that took it.
 */
async function look(run: Run, key: Unlocked, item: Item): Promise<void> {
  const { node } = run;
  const { transactions } = item.sending;
  if (transactions.length === 0) return;
  const taken = await node.nonce(key.address, 'latest');
  const landed = new Map<string, Receipt>();
  for (const t of transactions) {
    const receipt = await node.receipt(t.hash as Hex);
    if (receipt === null || receipt.transactionHash !== t.hash) continue;
    landed.set(slotOf(t), receipt);
    if (t.sender === key.address) run.nextNonce = Math.max(run.nextNonce, t.nonce + 1);
  }
  const receipts = [...landed.values()];
  const waiting = transactions.filter((t) => t.sender === key.address && BigInt(t.nonce) >= taken && !landed.has(slotOf(t)));
  item.costs = costsOf(transactions, landed);
  item.loose = waiting.length > 0;
  item.provable = receipts.length === 0 ? null : receipts.reduce((most, { blockNumber }) => (blockNumber > most ? blockNumber : most), 0n);
  item.out = item.loose || receipts.some(({ status }) => status === 1);
  if (!item.out) item.reason = receipts.length > 0 ? 'FAILED' : 'NONCE_TAKEN';
  else item.reason = waiting.some((t) => BigInt(t.nonce) > taken) ? NOT_NEXT : null;
}

/** One nonce of one wallet: of the transactions that share it, one at the most reaches a block. */
const slotOf = ({ sender, nonce }: { sender: string; nonce: number }): string => `${sender}:${nonce}`;

/** What each nonce cost by its receipt, or the most that the dearest of its transactions can cost. */
function costsOf(transactions: readonly SentTransaction[], landed: ReadonlyMap<string, Receipt>): Map<string, bigint> {
  const costs = new Map<string, bigint>();
  for (const t of transactions) {
    const [slot, most] = [slotOf(t), BigInt(t.gas) * BigInt(t.maxFeePerGas)];
    const receipt = landed.get(slot);
    const known = costs.get(slot) ?? 0n;
    costs.set(slot, receipt !== undefined ? receipt.gasUsed * receipt.effectiveGasPrice : most > known ? most : known);
  }
  return costs;
}

/**
 * Sees an entry's last transaction into a block: the same signed bytes are sent, again where they were sent before,
 * and after STUCK_AFTER the same call goes at the same nonce with a higher fee. One that is not the wallet's next
 * keeps its fee, since no fee moves it. False when the cap or the balance holds the rise: the transaction stays as it
 * is, and everything behind it waits.
 */
async function land(run: Run, key: Unlocked, item: Item): Promise<boolean> {
  const { ctx, node } = run;
  for (;;) {
    const last = lastOf(item, key);
    await sendOnce(ctx, node, { serialized: last.raw as Hex, hash: last.hash as Hex });
    for (const until = ctx.now() + STUCK_AFTER; ctx.now() < until; await pause(ctx, node.within(LOOK_EVERY))) {
      await look(run, key, item);
      if (!item.loose) return true;
    }
    if (item.reason !== NOT_NEXT && !(await raise(run, key, item, last))) return false;
  }
}

const higher = (was: string, now: bigint): bigint => {
  const risen = (BigInt(was) * RISE.times) / RISE.per + 1n;
  return risen > now ? risen : now;
};

/** Signs the call of a stuck transaction again at its nonce, with the fee now or a quarter more than it had, and saves it beside the first. */
async function raise(run: Run, key: Unlocked, item: Item, last: SentTransaction): Promise<boolean> {
  const { node, recorder } = run;
  const now = await feeNow(node);
  const { data } = parseTransaction(last.raw as Hex);
  const fixed: Fixed = {
    from: key.address,
    to: recorder,
    data: data ?? '0x',
    nonce: last.nonce,
    gas: BigInt(last.gas),
    maxFeePerGas: higher(last.maxFeePerGas, now.maxFeePerGas),
    maxPriorityFeePerGas: higher(last.maxPriorityFeePerGas, now.maxPriorityFeePerGas),
  };
  if (!affordable(run, key, item, fixed, await node.balance(key.address, 'latest'))) return false;
  await signAndSave(run, key, item, fixed, openForCall(recorder, argsOf(fixed.data)));
  return true;
}

/**
 * Whether an entry's cost, with every other nonce that it has used, stays within the cap and the wallet can pay it.
 * The line that says no names what waits behind it: each other entry, where its nonce or the wallet's balance holds
 * them back.
 */
function affordable(run: Run, key: Unlocked, item: Item, { nonce, gas, maxFeePerGas }: Fixed, balance: bigint): boolean {
  const most = gas * maxFeePerGas;
  const slot = slotOf({ sender: key.address, nonce });
  const all = [...item.costs].reduce((sum, [of, cost]) => (of === slot ? sum : sum + cost), most);
  const waits = (of: Item): boolean => of !== item && isOpen(of) && (of.loose || (!of.out && of.given !== null));
  const behind = [...run.items.values()].filter(waits).map(({ sending }) => sending.entry);
  const { cap } = run.settings;
  const { entry } = item.sending;
  if (all > cap) {
    item.reason = 'OVER_CAP';
    say(run.ctx, S.overCap(entry, pol(all), pol(cap), SEND_SETTINGS.cap, item.loose ? behind : []));
    return false;
  }
  if (!coversMost(balance, most)) {
    item.reason = 'SHORT_OF_POL';
    say(run.ctx, S.short(entry, pol(most), pol(balance), key.address, behind));
    return false;
  }
  return true;
}

type OpenFor = readonly [author: Address, gameId: bigint, format: Hex, answer: string, expiry: bigint, signature: Hex];

function argsOf(data: Hex): OpenFor {
  const call = decodeFunctionData({ abi: RECORDER_ABI, data });
  if (call.functionName !== 'openFor') throw new Refused('TRANSACTION_DIFFERS', S.differs);
  return call.args;
}

/** The one call that this command sends, and whether signed calldata is that call with these arguments. */
function openForCall(recorder: Address, args: OpenFor): Call {
  return {
    to: recorder,
    data: encodeFunctionData({ abi: RECORDER_ABI, functionName: 'openFor', args }),
    isThisCall: (data) => argsOf(data).every((value, at) => value === args[at]),
  };
}

/**
 * Signs a transaction and saves its signed bytes, flushed to the disk, before anything can send them. The bytes are
 * held to the values that they were made from first.
 */
async function signAndSave(run: Run, key: Unlocked, item: Item, fixed: Fixed, call: Call): Promise<void> {
  const { ctx, node, settings } = run;
  checkInterrupt(ctx);
  node.checkDeadline();
  const signed = await signChecked(ctx, key, fixed, call);
  if (signed === null) throw new Refused('TRANSACTION_DIFFERS', S.differs);
  item.sending.transactions.push({
    sender: key.address,
    hash: signed.hash,
    raw: signed.serialized,
    nonce: fixed.nonce,
    gas: fixed.gas.toString(),
    maxFeePerGas: fixed.maxFeePerGas.toString(),
    maxPriorityFeePerGas: fixed.maxPriorityFeePerGas.toString(),
    time: ctx.now(),
  });
  await saveSending(settings.folder, item.sending);
}

/**
 * Sends an entry that has no transaction on its way. The recorder is asked first, by a call that sends nothing: what
 * it refuses is not sent. False when nothing more can be sent in this pass.
 */
async function sendNew(run: Run, key: Unlocked, item: Item, { entry, signed }: Given): Promise<boolean> {
  const { node, recorder } = run;
  if (signed === null) {
    item.reason = 'NOT_SIGNED';
    return true;
  }
  const call = openForCall(recorder, [entry.author, entry.gameId, entry.format, entry.answer, signed.expiry, signed.signature]);
  const answer = await node.callRaw(call.to, call.data, 'latest', key.address);
  if (isRevert(answer)) {
    item.reason = refusalName(answer, RECORDER_ABI);
    if (SETTLED_BY_FINAL.includes(item.reason)) item.provable = (await node.block('latest')).number;
    return true;
  }
  const { fixed, balance } = await prepare(node, key.address, call, () => undefined);
  const next: Fixed = { ...fixed, nonce: Math.max(fixed.nonce, run.nextNonce) };
  if (!affordable(run, key, item, next, balance)) return item.reason === 'OVER_CAP';
  await signAndSave(run, key, item, next, call);
  item.reason = null;
  item.out = true;
  return land(run, key, item);
}
