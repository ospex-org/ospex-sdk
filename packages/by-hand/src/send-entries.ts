import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { getAddress, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { isRevert, pause, type Block, type Node, type Receipt } from './chain.js';
import { checkInterrupt, type Context, type HeldLock, type Output } from './context.js';
import { readableTexts, readEntry, type Entry } from './entry.js';
import { Refused, refusalOf } from './entry-refusal.js';
import { exists, FINAL_WAIT, flockLocker, MINUTE_MS, ownPassword, readPaths } from './headless.js';
import { openKey, type Unlocked } from './key.js';
import { refusalName } from './market.js';
import { openPolygon } from './open.js';
import { AUTHORIZATION, authorizationOver, openForCall, type Authorization, type Sent } from './open-for.js';
import { parsePol } from './payout.js';
import { HASH } from './payout-state.js';
import type { BlockNamed } from './pick.js';
import { openCommitment, RECORD_STATES, RECORDER, RECORDER_ABI } from './recorder.js';
import { checkText, pol, Protected, say, writeOut } from './render.js';
import { SEND_ENTRIES_EXIT, sendEntriesLine, sendEntriesRefused, sendEntriesUnnamed, unread, type EntryLine, type SendEntriesArgs, type SendEntriesResult } from './send-result.js';
import { endedSending, ENTRY_NAME, entryId, isUnread, leaveOpen, makeSendFolders, openFile, openSendings, reopenSending, saveEnded, saveSending, SEND_LOCK, type Sending, type Unread } from './send-state.js';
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
/** Why a transaction waits when the wallet's count is past its nonce, and no final block shows yet by what. */
const NONCE_NOT_FINAL = 'NONCE_NOT_FINAL';
/** Why nothing is known of an entry, and nothing is signed for it: the pass's own file on it cannot be read. */
const KEPT_FILE = 'KEPT_FILE';
/** Why an entry is not further when every signature that it was sent with has expired at a final block without a record. */
const ATTEMPT_OVER = 'ATTEMPT_OVER';
/** Why an entry whose end an earlier pass wrote out has none in this one: the final block that the node gives does not show it. */
const END_NOT_SHOWN = 'END_NOT_SHOWN';
/** Why an entry has nothing to send: no signature of its author's was given for it. */
const NOT_SIGNED = 'NOT_SIGNED';
/** Why an entry is not kept, and nothing of it is signed or sent: its text holds a protected value. */
const ENTRY_HOLDS_SECRET = 'ENTRY_HOLDS_SECRET';
/** Why a result has no name and no value in it: the whole one would hold a protected value. */
const RESULT_HOLDS_SECRET = 'RESULT_HOLDS_SECRET';
const S = W.SEND_ENTRIES;

const SIGNED = AUTHORIZATION.extend({ state: z.literal('signed') });

interface Settings {
  nodeUrl: string;
  passwordFile: string;
  folder: string;
  cap: bigint;
}

/** One entry in a pass. */
interface Item {
  sending: Sending;
  /** Whether the pass's own file on it cannot be read: it is left as it is, and nothing is signed for the entry. */
  unread: boolean;
  /** Whether its text, which the chain shows to everyone, holds a protected value: it is looked at once the wallet is open. */
  holdsSecret: boolean;
  /** Whether an earlier pass proved it and wrote its end out: the pass has a file on it among the proved ones. */
  ended: boolean;
  /** Whether it is here only for its end to be said again: that went out in one line so far, and this pass was not given the entry. Nothing is signed or sent for it. */
  isSaid: boolean;
  /** What this pass was given of it that no file of its own has yet: the entry, or a signature that is good for longer. */
  unsaved: 'entry' | 'signature' | null;
  /** What this pass proved of it at a final block. */
  ending: { state: 'recorded' | 'not recorded'; block: BlockNamed } | null;
  /** The final block by whose time every signature that it was sent with, or was given since, had expired, where the entry was not recorded there. */
  over: BlockNamed | null;
  /** Whether a transaction of it is on its way or in a block, and has not failed. */
  out: boolean;
  /** Its transactions whose nonces may still be the wallet's to use: no receipt and no final block shows them as taken. */
  loose: readonly Sent[];
  /** What each nonce that it has used cost, in wei: until a final block shows what took it, the most that it can cost. */
  costs: ReadonlyMap<number, bigint>;
  /** The block that a final one must reach before the entry can be proved: null while there is nothing to prove. */
  provable: bigint | null;
  reason: string | null;
}

/** What a pass can say of itself however it ends. */
class Report {
  begun = false;
  complete = false;
  sender: Address | null = null;
  lock: HeldLock | null = null;
  /** The pass's own folder, from when the lock in it is held. */
  folder = '';
  /** What nothing that is written out, signed or sent may hold: the node's address, the wallet's password and its key, each from when it is known. */
  readonly secrets: Protected;
  /** The files that were given, in their order: each one's name, and its item or why it has none. */
  readonly given: Array<{ name: string; item: Item | null; reason: string | null }>;
  /** The entries that were given and those that earlier passes left, by the hashes of their bytes. */
  readonly items = new Map<string, Item>();
  /** The files of open entries that cannot be used. */
  unread: readonly Unread[] = [];
  /** The entries whose end is proved and that hold no nonce any more: each one's file moves on once its end is written out. */
  readonly done: Item[] = [];
  /** The recorder and its games set, once the chain has named them: an entry's commitment is made with both. */
  set: { recorder: Address; games: Address } | null = null;

  constructor(
    private readonly ctx: Context,
    files: readonly string[],
  ) {
    const node = readSetting(ctx.env, NODE_SETTING);
    this.secrets = new Protected([ctx.env[NODE_SETTING] ?? '', node.ok ? node.url : ''].filter((url) => url !== ''));
    this.given = files.map((file) => ({ name: basename(file, ENTRY_FILE), item: null, reason: null }));
  }

  /** A line as it may be written out: the other one in its place where it holds a protected value, as those stand now. */
  writable(line: string, instead: string): string {
    return this.secrets.heldIn(line) ? instead : line;
  }

  /** Refuses each file that was given whose name is not an entry's, or holds a protected value: its place stands for its name. */
  refuseNames(): void {
    for (const [at, line] of this.given.entries()) {
      if (ENTRY_NAME.test(line.name) && checkText(this.ctx, line.name, this.secrets)) continue;
      line.name = S.place(at + 1);
      line.reason = 'ENTRY_NAME';
    }
  }

  /** Puts its place for each name that may not be printed. It is called again when more is known of what none may hold. */
  hideNames(): void {
    const shown = (name: string, place: number): string => (checkText(this.ctx, name, this.secrets) ? name : S.place(place));
    for (const [at, line] of this.given.entries()) line.name = shown(line.name, at + 1);
    let place = this.given.length;
    for (const { sending } of this.items.values()) sending.name = shown(sending.name, ++place);
  }

  /** Whether one of those files holds back the entry with this hash. */
  isHeld(id: string): boolean {
    return this.unread.some(({ holds }) => holds.includes(id));
  }

  /** Leaves out an entry that was given: each of its files has a line that says why. */
  refuse(item: Item, reason: string): void {
    this.items.delete(entryId(item.sending.entry));
    for (const line of this.given) {
      if (line.item !== item) continue;
      line.item = null;
      line.reason = reason;
    }
  }

  /** The names of the entries that wait behind this one, where its nonce or the wallet's balance holds them back. */
  behind(item: Item): string[] {
    const waits = (of: Item): boolean => of !== item && (of.loose.length > 0 || canGo(of));
    return [...this.items.values()].filter(waits).map(({ sending }) => sending.name);
  }

  /** The name of a file that cannot be used: the hash that it is named by, or its place where its name is not one. */
  unreadNames(): string[] {
    return this.unread.map(({ file }, at) => (HASH.safeParse(file).success ? file : S.filePlace(at + 1)));
  }

  /** A line for each file that was given, whatever ended the pass, for each entry that was left, and for each file that cannot be used and holds back none of them. */
  lines(refusal: string | null): EntryLine[] {
    const given = this.given.map(({ name, item, reason }) =>
      item === null ? unread(name, reason ?? refusal, this.complete || reason !== null ? 'waiting' : 'not known') : this.lineOf(name, item, refusal),
    );
    const known = new Set(this.given.map(({ item }) => item));
    const left = [...this.items.values()].filter((item) => !known.has(item)).map((item) => this.lineOf(item.sending.name, item, refusal));
    const hasLine = (at: number): boolean => this.unread[at]?.holds.some((id) => this.items.has(id)) === true;
    const lost = this.unreadNames().flatMap((name, at) => (hasLine(at) ? [] : [unread(name, KEPT_FILE, 'not known')]));
    return [...given, ...left, ...lost];
  }

  /** An entry's line: its proved state, or where it stands and why. One that no step reached waits behind the others, or for what ended the pass. */
  private lineOf(entry: string, item: Item, refusal: string | null): EntryLine {
    const { author, gameId, name: format } = item.sending.entry;
    const { state, reason } = this.standing(item, refusal);
    return {
      entry,
      state,
      reason,
      author,
      game: gameId.toString(),
      format,
      commitment: this.set === null ? null : openCommitment(this.set.recorder, this.set.games, item.sending.entry),
      transactions: item.sending.sent.map(({ hash }) => hash),
      block: item.ending?.block ?? (reason === ATTEMPT_OVER ? item.over : null),
    };
  }

  private standing(item: Item, refusal: string | null): Pick<EntryLine, 'state' | 'reason'> {
    if (item.ending !== null) return { state: item.ending.state, reason: null };
    if (item.unread) return { state: 'not known', reason: KEPT_FILE };
    if (item.holdsSecret) return { state: item.out ? 'sent' : 'waiting', reason: ENTRY_HOLDS_SECRET };
    if (item.over !== null) return { state: 'waiting', reason: ATTEMPT_OVER };
    if (item.out) return { state: 'sent', reason: item.reason ?? refusal };
    return { state: 'waiting', reason: item.reason ?? refusal ?? 'BEHIND' };
  }
}

/** A pass at work: its settings, its node, the recorder and the games set, and what it reports. */
interface Run {
  ctx: Context;
  settings: Settings;
  node: Node;
  recorder: Address;
  games: Address;
  report: Report;
  /** The lowest nonce that no transaction of this wallet's entries has. */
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
 * proves at a final block what became of each. Its words go to stderr and its result, one line, to stdout. Each line of
 * both is held to the protected values as they stand when it is written, and a fixed one goes in place of one that
 * holds any.
 */
export async function sendEntries(outer: Context, args: SendEntriesArgs): Promise<number> {
  const report = new Report(outer, args.files);
  const words: Output = { write: (line) => outer.stderr.write(report.writable(line, `${S.withheld}\n`)) };
  const ctx: Context = { ...outer, stdout: words, stderr: words };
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
  const whole = sendEntriesLine({ state, refusal, sender: report.sender, complete: report.complete, entries });
  const line = report.writable(whole, sendEntriesLine(sendEntriesUnnamed(RESULT_HOLDS_SECRET, args.files.length)));
  try {
    const isOut = await writeOut(outer.stdout, line);
    if (!isOut) say(ctx, S.notOut);
    else if (line === whole) await moveOn(ctx, report);
    else say(ctx, S.unsaid);
    return SEND_ENTRIES_EXIT[isOut && line === whole ? state : 'stopped'];
  } finally {
    await report.lock?.release();
  }
}

/**
 * Moves the file of each entry whose end was just written out. After the first such line it is among the proved ones
 * too, and after the second it leaves the open ones: a stop of this command, or of the one that reads its line, leaves
 * a pass that says the end again. So does a disk that refuses the move.
 */
async function moveOn(ctx: Context, { folder, done }: Report): Promise<void> {
  for (const { sending, ended } of done) {
    try {
      await (ended ? leaveOpen(folder, sending) : saveEnded(folder, sending));
    } catch {
      say(ctx, S.notMoved(sending.name, SEND_SETTINGS.state));
    }
  }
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
  const password = await ownPassword(ctx.env[SEND_SETTINGS.password] ?? '');
  if (password !== null) report.secrets.password(password);
  report.refuseNames();
  const settings = readSettings(ctx);
  const recorder = ctx.seams?.recorder ?? RECORDER;
  if (recorder === null) throw new Refused('NO_RECORDER', S.noRecorder);
  if (!(await exists(settings.folder))) throw new Refused('STATE_FOLDER', S.folder(SEND_SETTINGS.state));
  report.lock = await takeLock(ctx, settings.folder);
  report.folder = settings.folder;
  await makeSendFolders(settings.folder);
  await gather(ctx, settings.folder, recorder, args.files, report);
  const opened = await keepNew(ctx, args, settings, report);

  const node = await openPolygon(ctx, settings.nodeUrl, ctx.now() + FINAL_WAIT);
  const final = await node.block('finalized');
  if ((await node.code(recorder, final.number)) === '0x') throw new Refused('NO_RECORDER_CODE', S.noCode);
  const games = getAddress(await node.view<Address>(RECORDER_ABI, recorder, 'games', [], final.number));
  report.set = { recorder, games };
  report.begun = true;
  const run: Run = { ctx, settings, node, recorder, games, report, nextNonce: 0 };

  const all = [...report.items.values()];
  await prove(run, all);
  const work: Item[] = [];
  for (const item of all.filter((of) => !of.unread)) {
    if (await isDone(node, item)) report.done.push(item);
    else if (item.isSaid) item.reason = END_NOT_SHOWN;
    else {
      if (item.ended) await reopenSending(settings.folder, item.sending);
      item.ended = false;
      work.push(item);
    }
  }
  if (work.some(({ sending: { signed, sent } }) => signed !== null || sent.length > 0)) {
    await sendAll(run, opened ?? (await openSender(ctx, args, settings.passwordFile, report)), work);
    await proveSent(run, all.filter(isOpen));
  } else for (const item of work) item.reason = NOT_SIGNED;
  for (const item of work) if (await isDone(node, item)) report.done.push(item);
}

/** Whether an entry's end is proved and every nonce that it has used is taken at a final block: until then one of its transactions can still hold back the wallet's others. */
async function isDone(node: Node, item: Item): Promise<boolean> {
  if (isOpen(item)) return false;
  for (const { fixed } of item.sending.sent) if (BigInt(fixed.nonce) >= (await node.nonce(fixed.from, 'finalized'))) return false;
  return true;
}

const isOpen = ({ ending }: Item): boolean => ending === null;

/** Whether an entry can have a new transaction. */
const canGo = (item: Item): boolean => isOpen(item) && !item.unread && !item.isSaid && !item.holdsSecret && !item.out;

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

/** Reads the entries that earlier passes left, and then the ones that were given. */
async function gather(ctx: Context, folder: string, recorder: Address, files: readonly string[], report: Report): Promise<void> {
  const kept = await openSendings(folder, recorder);
  report.unread = kept.unread;
  for (const sending of kept.sendings) {
    const id = entryId(sending.entry);
    const ended = await endedSending(folder, id, recorder);
    const isSaid = ended !== null && !isUnread(ended);
    report.items.set(id, { ...itemOf(sending), unread: report.isHeld(id), ended: isSaid, isSaid });
  }
  report.complete = true;
  report.hideNames();
  for (const name of report.unreadNames()) say(ctx, S.unread(name));
  for (const [at, file] of files.entries()) {
    const line = report.given[at] as Report['given'][number];
    if (line.reason !== null) continue;
    const read = await readGiven(recorder, file);
    if (typeof read === 'string') line.reason = read;
    else line.item = await givenItem(folder, recorder, line.name, read, report);
  }
}

/**
 * Keeps what is new of the entries that were given, before anything is asked of the node. The wallet is opened first,
 * so that its key is known: an entry whose text holds that or another protected value is not kept. The open wallet, or
 * null where there is nothing to keep.
 */
async function keepNew(ctx: Context, args: SendEntriesArgs, { folder, passwordFile }: Settings, report: Report): Promise<Unlocked | null> {
  const fresh = [...report.items.values()].filter(({ unsaved }) => unsaved !== null);
  if (fresh.length === 0) return null;
  const key = await openSender(ctx, args, passwordFile, report);
  for (const item of fresh) {
    if (!item.holdsSecret) await saveSending(folder, item.sending);
    else if (item.unsaved === 'entry') report.refuse(item, ENTRY_HOLDS_SECRET);
  }
  return key;
}

const itemOf = (sending: Sending): Item => ({
  sending,
  unread: false,
  holdsSecret: false,
  ended: false,
  isSaid: false,
  unsaved: null,
  ending: null,
  over: null,
  out: sending.sent.length > 0,
  loose: [],
  costs: new Map(),
  provable: null,
  reason: null,
});

/** The item of an entry that was given. It is new where the pass has no file on it yet, and so is its author's signature where it is good for longer than the saved one. */
async function givenItem(folder: string, recorder: Address, name: string, { entry, signed }: Given, report: Report): Promise<Item> {
  const { items } = report;
  const id = entryId(entry);
  let item = items.get(id);
  if (item === undefined) {
    const ended = await endedSending(folder, id, recorder);
    const unread = report.isHeld(id) || (ended !== null && isUnread(ended));
    item = { ...itemOf(ended === null || isUnread(ended) ? { name, entry, signed: null, sent: [] } : ended), unread, ended: ended !== null };
    if (ended === null && !unread) item.unsaved = 'entry';
  }
  item.isSaid = false;
  if (signed !== null && signed.expiry > (item.sending.signed?.expiry ?? 0n)) {
    item.sending = { ...item.sending, signed };
    if (!item.unread && !item.ended) item.unsaved ??= 'signature';
  }
  items.set(id, item);
  return item;
}

/** An entry as its files give it, with the author's signature, or null where there is none that fits. */
interface Given {
  entry: Entry;
  signed: Authorization | null;
}

/** An entry's file and the signature beside it, or why the pass does not take the file. */
async function readGiven(recorder: Address, file: string): Promise<Given | string> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    return 'ENTRY_FILE';
  }
  const entry = readEntry(bytes);
  return typeof entry === 'string' ? entry : { entry, signed: await readSigned(recorder, file, entry) };
}

/** The author's signature over this entry, from the file beside it: null where there is none, and for one over anything else. */
async function readSigned(recorder: Address, file: string, entry: Entry): Promise<Authorization | null> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(`${file.endsWith(ENTRY_FILE) ? file.slice(0, -ENTRY_FILE.length) : file}${SIGNED_FILE}`, 'utf8'));
  } catch {
    return null;
  }
  const read = SIGNED.safeParse(json);
  return read.success ? authorizationOver(recorder, entry, read.data) : null;
}

/**
 * Reads each entry's record at one final block, with code at the recorder's address there. Open is `recorded`.
 * Anything else, at a block whose time is the game's start or later, is `not recorded`: from there the contract takes
 * no more. This is the one place that either is written. Where it is neither, and the block's time is at or past the
 * expiry of every signature that the entry was sent with or was given since, the attempt is over: none of them can
 * record it any more.
 */
async function prove(run: Run, items: readonly Item[]): Promise<void> {
  if (items.length === 0) return;
  const { node, recorder, games } = run;
  const { block, value } = await atFinal(node, async (at) => {
    if ((await node.code(recorder, at)) === '0x') throw new Refused('NO_RECORDER_CODE', S.noCode);
    const found: Array<{ item: Item; open: boolean; start: bigint | null }> = [];
    for (const item of items) {
      const { entry } = item.sending;
      const [, state] = await node.view<readonly [bigint, number]>(RECORDER_ABI, recorder, 'getRecord', [entry.author, entry.gameId, entry.format, openCommitment(recorder, games, entry)], at);
      const start = await node.call<bigint>(GAMES_ABI, games, 'getGameStart', [entry.gameId], at);
      found.push({ item, open: RECORD_STATES[state] === 'open', start: isRevert(start) ? null : start });
    }
    return found;
  });
  const proof: BlockNamed = { number: block.number.toString(), hash: block.hash, time: block.timestamp.toString() };
  for (const { item, open, start } of value) {
    const { sent, signed: last } = item.sending;
    if (open) item.ending = { state: 'recorded', block: proof };
    else if (start !== null && block.timestamp >= start) item.ending = { state: 'not recorded', block: proof };
    item.over = sent.length > 0 && [last, ...sent.map(({ signed }) => signed)].every((signed) => signed === null || block.timestamp >= signed.expiry) ? proof : null;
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

/** Opens the wallet, and holds the pass's names and each entry's text to its key: no name and no text can be held to that before. */
async function openSender(ctx: Context, args: SendEntriesArgs, passwordFile: string, report: Report): Promise<Unlocked> {
  const keystore = await readKeystore(ctx, keystoresFolder(ctx, args.keystores), args.label);
  const password = await ownPassword(passwordFile);
  if (password === null) throw new Refused('PASSWORD_FILE', W.TAKE.passwordFile(SEND_SETTINGS.password));
  const opened = await openKey(keystore, password, report.secrets);
  report.hideNames();
  if (!opened.ok) throw opened.wrongPassword ? new Refused('WRONG_PASSWORD', W.TAKE.wrongPassword(SEND_SETTINGS.password, args.label)) : new Refused('KEYSTORE', W.U6(args.label));
  report.sender = opened.key.address;
  for (const item of report.items.values()) item.holdsSecret = readableTexts(item.sending.entry.answer).some((text) => report.secrets.heldIn(text));
  return opened.key;
}

/**
 * First the transactions that earlier passes left, by their nonces, since each holds back every later one; then the
 * entries that have none, the soonest game first. One that is held by the cap or by the wallet's balance ends it. An
 * entry with a transaction of another wallet is left out: this one can neither send it again nor say what it cost. Nor
 * is anything signed or sent for an entry whose text holds a protected value: where one of its transactions still
 * holds a nonce, everything behind it waits for a later pass.
 */
async function sendAll(run: Run, key: Unlocked, items: readonly Item[]): Promise<void> {
  const work: Item[] = [];
  for (const item of items) {
    if (item.sending.sent.every(({ fixed }) => fixed.from === key.address)) work.push(item);
    else {
      item.reason = 'OTHER_WALLET';
      say(run.ctx, S.otherWallet(item.sending.name, key.address, SEND_SETTINGS.state));
    }
  }
  run.nextNonce = work.flatMap((item) => item.sending.sent).reduce((next, { fixed }) => Math.max(next, fixed.nonce + 1), 0);
  for (const item of work) await look(run, item);
  for (let next = firstLoose(work); next !== null; next = firstLoose(work)) {
    const { item, last } = next;
    if (item.holdsSecret) say(run.ctx, S.holdsPlace(item.sending.name, openFile(item.sending.entry), run.report.behind(item)));
    if (item.holdsSecret || !(await land(run, key, item, last))) return;
  }

  const soonest = (a: Item, b: Item): number => Number((a.sending.signed?.expiry ?? 0n) - (b.sending.signed?.expiry ?? 0n));
  for (const item of work.filter(canGo).sort(soonest)) if (!(await sendNew(run, key, item))) return;
}

/** The transaction that the wallet's others wait for: of the ones at its lowest nonce that is not taken, the last one signed. */
function firstLoose(items: readonly Item[]): { item: Item; last: Sent } | null {
  let first: { item: Item; last: Sent } | null = null;
  for (const item of items) for (const last of item.loose) if (first === null || last.fixed.nonce <= first.last.fixed.nonce) first = { item, last };
  return first;
}

/**
 * Reads what became of an entry's transactions, and keeps it on the item. The wallet's count and then the receipts
 * are read at one final block. A nonce that the block counts as taken, with no receipt for any of its transactions,
 * was taken by another one and cost the entry nothing. A receipt that differs from the chain says neither, so its
 * nonce is still held. A nonce costs what its receipt says once that receipt is in a final block, and until then the
 * most that its dearest transaction can cost.
 */
async function look({ node }: Run, item: Item): Promise<void> {
  const { sent } = item.sending;
  const [first] = sent;
  if (first === undefined) return;
  const { from } = first.fixed;
  const taken = await node.nonce(from, 'latest');
  const { block: final, value } = await atFinal(node, async (at, block) => {
    const past = await node.nonce(from, at);
    const receipts = new Map<number, Receipt>();
    const unclear = new Set<number>();
    for (const { hash, fixed } of sent) {
      const receipt = await receiptOf(node, hash, block);
      if (receipt === 'differs') unclear.add(fixed.nonce);
      else if (receipt !== null) receipts.set(fixed.nonce, receipt);
    }
    return { past, receipts, unclear };
  });
  const { past, receipts, unclear } = value;
  const isAnothers = (nonce: number): boolean => BigInt(nonce) < past && !receipts.has(nonce) && !unclear.has(nonce);
  const costs = new Map<number, bigint>();
  for (const { fixed } of sent) {
    const most = isAnothers(fixed.nonce) ? 0n : fixed.gas * fixed.maxFeePerGas;
    if (most >= (costs.get(fixed.nonce) ?? 0n)) costs.set(fixed.nonce, most);
  }
  for (const [nonce, { blockNumber, gasUsed, effectiveGasPrice }] of receipts) if (blockNumber <= final.number) costs.set(nonce, gasUsed * effectiveGasPrice);

  const landed = [...receipts.values()];
  item.costs = costs;
  item.loose = sent.filter(({ fixed }) => !receipts.has(fixed.nonce) && !isAnothers(fixed.nonce));
  item.provable = item.loose.length > 0 ? null : landed.reduce((most, { blockNumber }) => (blockNumber > most ? blockNumber : most), final.number);
  item.out = item.loose.length > 0 || landed.some(({ status }) => status === 1);
  item.reason = item.out ? whyLoose(item, taken) : landed.length > 0 ? 'FAILED' : 'NONCE_TAKEN';
}

/** A transaction's receipt, or null where there is none. It `differs` where it is another transaction's, or where its block is at or below the final one and not the chain's. */
async function receiptOf(node: Node, hash: Hex, final: Block): Promise<Receipt | 'differs' | null> {
  const receipt = await node.receipt(hash);
  if (receipt === null) return null;
  if (receipt.transactionHash !== hash) return 'differs';
  return receipt.blockNumber > final.number || (await node.block(receipt.blockNumber)).hash === receipt.blockHash ? receipt : 'differs';
}

/** Why a higher fee would not move an entry's first transaction that is not in a block, by the wallet's count, or null where it can. */
function whyLoose(item: Item, taken: bigint): string | null {
  const first = firstLoose([item]);
  if (first === null || BigInt(first.last.fixed.nonce) === taken) return null;
  return BigInt(first.last.fixed.nonce) > taken ? NOT_NEXT : NONCE_NOT_FINAL;
}

/**
 * Sees an entry's transaction into a block: the same signed bytes are sent, again where they were sent before, and
 * after STUCK_AFTER the same call goes at the same nonce with a higher fee. One that is not the wallet's next keeps
 * its fee, since no fee moves it, and so does one whose nonce the network counts as taken. False when the cap or the
 * balance holds the rise: the transaction stays as it is, and everything behind it waits.
 */
async function land(run: Run, key: Unlocked, item: Item, last: Sent): Promise<boolean> {
  const { ctx, node } = run;
  for (let sent: Sent | null = last; sent !== null; ) {
    await sendOnce(ctx, node, sent);
    for (const until = ctx.now() + STUCK_AFTER; ctx.now() < until; await pause(ctx, node.within(LOOK_EVERY))) {
      await look(run, item);
      if (!item.loose.some(({ fixed }) => fixed.nonce === last.fixed.nonce)) return true;
    }
    if (item.reason === null) sent = await raise(run, key, item, sent);
  }
  return false;
}

const higher = (was: bigint, now: bigint): bigint => {
  const risen = (was * RISE.times) / RISE.per + 1n;
  return risen > now ? risen : now;
};

/** Signs the call of a stuck transaction again at its nonce, with the fee now or a quarter more than it had, and saves it beside the first: null where it may not. */
async function raise(run: Run, key: Unlocked, item: Item, last: Sent): Promise<Sent | null> {
  const { node, recorder } = run;
  const now = await feeNow(node);
  const fixed: Fixed = {
    ...last.fixed,
    maxFeePerGas: higher(last.fixed.maxFeePerGas, now.maxFeePerGas),
    maxPriorityFeePerGas: higher(last.fixed.maxPriorityFeePerGas, now.maxPriorityFeePerGas),
  };
  if (!affordable(run, item, fixed, await node.balance(key.address, 'latest'))) return null;
  return signAndSave(run, key, item, fixed, openForCall(recorder, item.sending.entry, last.signed), last.signed);
}

/**
 * Whether an entry's cost, with every other nonce that it has used, stays within the cap and the wallet can pay it.
 * The line that says no names what waits behind it.
 */
function affordable({ ctx, settings: { cap }, report }: Run, item: Item, { from, nonce, gas, maxFeePerGas }: Fixed, balance: bigint): boolean {
  const most = gas * maxFeePerGas;
  const all = [...item.costs].reduce((sum, [of, cost]) => (of === nonce ? sum : sum + cost), most);
  const behind = report.behind(item);
  const { name } = item.sending;
  if (all > cap) {
    item.reason = 'OVER_CAP';
    say(ctx, S.overCap(name, pol(all), pol(cap), SEND_SETTINGS.cap, item.loose.length > 0 ? behind : []));
    return false;
  }
  if (!coversMost(balance, most)) {
    item.reason = 'SHORT_OF_POL';
    say(ctx, S.short(name, pol(most), pol(balance), from, behind));
    return false;
  }
  return true;
}

/**
 * Signs a transaction and saves its signed bytes, flushed to the disk, before anything can send them. The bytes are
 * held to the values that they were made from first.
 */
async function signAndSave(run: Run, key: Unlocked, item: Item, fixed: Fixed, call: Call, signed: Authorization): Promise<Sent> {
  const { ctx, node, settings } = run;
  checkInterrupt(ctx);
  node.checkDeadline();
  const made = await signChecked(ctx, key, fixed, call);
  if (made === null) throw new Refused('TRANSACTION_DIFFERS', S.differs);
  const sent: Sent = { ...made, fixed, signed };
  const next: Sending = { ...item.sending, sent: [...item.sending.sent, sent] };
  await saveSending(settings.folder, next);
  item.sending = next;
  item.out = true;
  run.nextNonce = Math.max(run.nextNonce, fixed.nonce + 1);
  return sent;
}

/**
 * Sends an entry that has no transaction on its way. The recorder is asked first, by a call that sends nothing: what
 * it refuses is not sent. False when nothing more can be sent in this pass.
 */
async function sendNew(run: Run, key: Unlocked, item: Item): Promise<boolean> {
  const { node, recorder } = run;
  const { entry, signed } = item.sending;
  if (signed === null) {
    item.reason = NOT_SIGNED;
    return true;
  }
  const call = openForCall(recorder, entry, signed);
  const answer = await node.callRaw(call.to, call.data, 'latest', key.address);
  if (isRevert(answer)) {
    item.reason = refusalName(answer, RECORDER_ABI);
    if (SETTLED_BY_FINAL.includes(item.reason)) item.provable = (await node.block('latest')).number;
    return true;
  }
  const { fixed, balance } = await prepare(node, key.address, call, () => undefined);
  const next: Fixed = { ...fixed, nonce: Math.max(fixed.nonce, run.nextNonce) };
  if (!affordable(run, item, next, balance)) return item.reason === 'OVER_CAP';
  const sent = await signAndSave(run, key, item, next, call, signed);
  item.reason = null;
  return land(run, key, item, sent);
}
