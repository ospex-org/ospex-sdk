import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { decodeFunctionResult, getAddress, type Address, type Hex } from 'viem';
import { DeadlinePassed, isRevert, NodeSilent, Unexpected, type At, type Block, type Node } from './chain.js';
import { transfersOut } from './calls.js';
import { Halt, type Context, type Exec, type HeldLock, type Locker } from './context.js';
import { readIdentity } from './game.js';
import { keystoresFolder, openKey, readKeystore, type Unlocked } from './key.js';
import { CLOSED, MARKET_STATUS, named, OUTCOME, refusalName } from './market.js';
import { openChain } from './open.js';
import { listOwed, NOT_OWED, readKey, SIDE_NAMES, type Debt, type KeyLog, type KeyReads, type Owed } from './owed.js';
import {
  appendRecord,
  clearIncident,
  commitState,
  endRecordLine,
  FILES,
  readIncident,
  readState,
  recordLength,
  recordTail,
  StateUncommitted,
  writeIncident,
  type InFlight,
  type PayoutState,
} from './payout-state.js';
import { pol, Protected, say, usdc } from './render.js';
import { MARKETS_ABI, POSITIONS_ABI, SetRefused, type BettingSet } from './set.js';
import { NODE_SETTING, readSetting } from './settings.js';
import { atFinal, coversMost, prepare, sendOnce, signChecked, waitForFinal, type ChainIdShown, type Final, type Fixed } from './transaction.js';
import * as W from './words.js';

/** One second, one minute and one day, in milliseconds. */
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long a pass has for all that it reads and waits for, from its first final header on. The next pass has its own. */
export const FINAL_WAIT = 10 * MINUTE_MS;
/**
 * How a transaction of this command, read back by its hash, must show its chain: 137 or no chain id. Every hash it
 * waits for is signChecked's, of bytes checked as chain 137 when they were signed, and saved before the one send.
 */
const READ_BACK_CHAIN: ChainIdShown = 'orAbsent';
/** The most blocks one eth_getLogs request covers. */
export const LOG_SPAN = 2000n;
/** How long the tell program has to carry one sentence. */
export const TELL_LIMIT = 45 * SECOND_MS;
/** The strikes after which a debt is held until it is cleared by hand. */
export const STRIKES_TO_HOLD = 2;
/** How long a pass started by hand, --show, --clear and --init wait for the lock. */
export const LOCK_WAIT = 15 * MINUTE_MS;
/** The payout command's settings, by name. */
export const PAYOUT_SETTINGS = {
  password: 'OSPEX_PAYOUT_PASSWORD_FILE',
  state: 'OSPEX_PAYOUT_STATE',
  tell: 'OSPEX_PAYOUT_TELL',
  cap: 'OSPEX_PAYOUT_DAY_CAP',
  origin: 'OSPEX_PAYOUT_ORIGIN',
} as const;
/** The environment the tell program is given: these names only, where they are set. */
export const TELL_ENVIRONMENT = ['HOME', 'PATH', 'LANG', 'LC_ALL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;
/** The largest password file read: 1 KiB. */
export const PASSWORD_LIMIT = 1024;
/** The time zone P5 gives the cap's next 00:00 UTC in. */
export const LOCAL_TIME_ZONE = 'America/Chicago';
/** The UTC days of fees kept in the state, for receipts that arrive late. */
export const DAYS_KEPT = 8;

/** POL's decimals, and one POL in wei. */
const POL_DECIMALS = 18;
const POL_UNIT = 10n ** BigInt(POL_DECIMALS);
/** The widths of an ISO time's parts: the date, the one separator, and the time to the second. */
const DATE_WIDTH = 10;
const SEPARATOR_WIDTH = 1;
const TIME_WIDTH = 8;
/** The cap's notification for one UTC day is keyed by this prefix and the day. */
const CAP_ALERT = 'P5:';
/** The refusal of a settle whose market is already closed. */
const ALREADY_SETTLED = 'OspexMarkets__AlreadySettled';
const P = W.PAYOUT_TELL;
const R = W.PAYOUT_RECORD;
const PART = W.PAYOUT_PARTS;

/** What `payout` is asked to do: one pass, --show, --init, or --clear of one id or of the word halted. */
export type PayoutForm = { kind: 'pass' } | { kind: 'show' } | { kind: 'init' } | { kind: 'clear'; id: string };

/** The payout command's arguments. */
export interface PayoutArgs {
  command: 'payout';
  label: string;
  keystores: string | undefined;
  form: PayoutForm;
}

/** The payout command's settings, read and checked. */
export interface PayoutSettings {
  nodeUrl: string;
  password: string;
  folder: string;
  tell: string;
  cap: bigint;
  origin: 'timer' | 'failure' | 'manual';
}

/** Refuses a record line that holds a protected value, before the line reaches any file. */
export function guardLine(secrets: Protected, line: string): void {
  if (secrets.heldIn(line)) throw new Unexpected('record');
}

/** A time to the second, in UTC, as the record and the sentences write it: 2026-12-10 03:05:00. */
export function stamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, DATE_WIDTH + SEPARATOR_WIDTH + TIME_WIDTH);
}

/** A block time's UTC date: the day its fees are counted in. */
export function utcDay(seconds: bigint): string {
  return new Date(Number(seconds) * SECOND_MS).toISOString().slice(0, DATE_WIDTH);
}

/** POL as a decimal, in wei; null when it is not one. */
export function parsePol(text: string): bigint | null {
  if (!new RegExp(`^[0-9]+(\\.[0-9]{1,${POL_DECIMALS}})?$`).test(text)) return null;
  const [whole, part = ''] = text.split('.') as [string, string?];
  return BigInt(whole) * POL_UNIT + BigInt(part.padEnd(POL_DECIMALS, '0'));
}

/** The settings, in order, each by name: the first missing or malformed one's line, or all of them. */
export function readPayoutSettings(ctx: Context): PayoutSettings | string {
  const node = readSetting(ctx.env, NODE_SETTING);
  if (!node.ok) return node.line;
  const paths: string[] = [];
  for (const name of [PAYOUT_SETTINGS.password, PAYOUT_SETTINGS.state, PAYOUT_SETTINGS.tell]) {
    const value = ctx.env[name];
    if (value === undefined || value === '') return W.A1(name);
    if (!isAbsolute(value)) return W.PAYOUT_SCREEN.path(name);
    paths.push(value);
  }
  const capText = ctx.env[PAYOUT_SETTINGS.cap];
  if (capText === undefined || capText === '') return W.A1(PAYOUT_SETTINGS.cap);
  const cap = parsePol(capText);
  if (cap === null) return W.PAYOUT_SCREEN.cap(PAYOUT_SETTINGS.cap);
  const originText = ctx.env[PAYOUT_SETTINGS.origin];
  if (originText !== undefined && originText !== 'timer' && originText !== 'failure') return W.PAYOUT_SCREEN.origin(PAYOUT_SETTINGS.origin);
  const [password, folder, tell] = paths as [string, string, string];
  return { nodeUrl: node.url, password, folder, tell, cap, origin: originText ?? 'manual' };
}

/** Runs a program with no arguments and the input on its stdin, for at most `timeoutMs`: its exit code, or null for none. */
export const spawnExec: Exec = (file, input, env, timeoutMs) =>
  new Promise((resolve) => {
    let done = false;
    const end = (code: number | null): void => {
      if (done) return;
      done = true;
      resolve(code);
    };
    try {
      const child = spawn(file, [], { stdio: ['pipe', 'ignore', 'ignore'], env, timeout: timeoutMs, shell: false });
      child.on('error', () => end(null));
      child.on('close', (code, signal) => end(signal === null ? code : null));
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    } catch {
      end(null);
    }
  });

/**
 * The exclusive lock on a file through the system's flock: a helper process takes it and holds it until its input
 * closes, which it does when this process releases it or ends. Null when it was still taken after `waitMs`.
 */
export const flockLocker: Locker = (path, waitMs) =>
  new Promise((resolve, reject) => {
    const wait = waitMs > 0 ? ['--wait', String(Math.ceil(waitMs / SECOND_MS))] : ['--nonblock'];
    const child = spawn('flock', ['--exclusive', ...wait, path, '-c', 'echo held; exec cat > /dev/null'], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } });
    let held = false;
    child.on('error', () => reject(new Unexpected('flock')));
    child.stdout.on('data', (chunk: Buffer) => {
      if (held || !chunk.toString('utf8').includes('held')) return;
      held = true;
      const lock: HeldLock = {
        release: () =>
          new Promise((done) => {
            child.on('close', () => done());
            child.stdin.end();
          }),
      };
      resolve(lock);
    });
    child.on('close', (code) => {
      if (held) return;
      if (code === 1) resolve(null);
      else reject(new Unexpected('flock'));
    });
  });

/** The tell program's environment: the allowed names that are set, and no other. */
function tellEnvironment(ctx: Context): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of TELL_ENVIRONMENT) {
    const value = ctx.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** One run of the tell program with a sentence: its exit code, 0 only when it reports the sentence posted. */
async function tell(ctx: Context, settings: PayoutSettings, sentence: string): Promise<number | null> {
  return (ctx.exec ?? spawnExec)(settings.tell, sentence, tellEnvironment(ctx), TELL_LIMIT);
}

/** A state with one notification queued under `key`, unless one is already there. */
function queue(state: PayoutState, key: string, id: string, sentence: string, once = false): PayoutState {
  if (state.alerts[key] !== undefined) return state;
  return { ...state, alerts: { ...state.alerts, [key]: { id, sentence, told: false, once } } };
}

/** A state without the notification under `key`. */
function drop(state: PayoutState, key: string): PayoutState {
  const alerts = { ...state.alerts };
  delete alerts[key];
  return { ...state, alerts };
}

interface Opened {
  node: Node;
  set: BettingSet;
}

/** One run of the payout command against its state folder: the state, the record and the protected values. */
class Run {
  lines: string[] = [];
  /** The hash of the transaction in flight that this pass has begun to read for. */
  looked: string | null = null;

  constructor(
    readonly ctx: Context,
    readonly settings: PayoutSettings,
    public state: PayoutState,
    readonly secrets: Protected,
  ) {}

  time(): string {
    return stamp(this.ctx.now());
  }

  /** A record line and the screen's copy of it, refused when it holds a protected value. */
  async record(line: string): Promise<void> {
    guardLine(this.secrets, line);
    await appendRecord(this.settings.folder, line);
    say(this.ctx, line);
  }

  /**
   * One durable transition carrying its record lines and the record's length before them, then those lines: a start
   * after a stop between the two appends the lines the record does not hold.
   */
  async commit(next: PayoutState, lines: readonly string[] = []): Promise<void> {
    for (const line of lines) guardLine(this.secrets, line);
    const record = { at: await recordLength(this.settings.folder), lines: [...lines] };
    this.state = await commitState(this.settings.folder, this.state, { ...next, record }, this.ctx.seams?.afterDurable);
    for (const line of lines) await this.record(line);
  }

  /**
   * The last committed step's lines that the record does not hold at their place, each appended once with its
   * step's time. The record's last line, cut in mid-write, is ended first, whether or not a line is owed; it counts
   * as held only when it is whole. The lines still owed are committed again at the record's end before they are
   * appended, so a stop among them leaves the next start a place to read from.
   */
  async replay(): Promise<void> {
    const { at, lines } = this.state.record;
    const read = await recordTail(this.settings.folder, at);
    if (read.cut) await endRecordLine(this.settings.folder);
    const tail = read.cut && read.text !== '' ? `${read.text}\n` : read.text;
    let place = 0;
    let held = 0;
    for (const line of lines) {
      const whole = `${line}\n`;
      if (!tail.startsWith(whole, place)) break;
      place += whole.length;
      held += 1;
    }
    if (held < lines.length) await this.commit(this.state, lines.slice(held));
  }

  /** Each notification not yet told, once: R14 and marked told on the tell's success, R15 otherwise. */
  async deliver(): Promise<void> {
    for (const [key, alert] of Object.entries(this.state.alerts)) {
      if (alert.told) continue;
      if (this.secrets.heldIn(alert.sentence)) throw new Unexpected('tell');
      const code = await tell(this.ctx, this.settings, alert.sentence);
      if (code !== 0) {
        await this.record(R.R15(this.time(), code === null ? PART.noExit : String(code)));
        continue;
      }
      const told = alert.once ? drop(this.state, key) : { ...this.state, alerts: { ...this.state.alerts, [key]: { ...alert, told: true } } };
      await this.commit(told, [R.R14(this.time(), alert.id)]);
    }
  }
}

/** What fills a sentence's waiting place: the complete census, or that it could not finish. */
function waiting(owed: Owed | null): string {
  if (owed === null) return PART.incomplete;
  const finished = owed.scanned && owed.incomplete.length === 0;
  if (!finished && owed.debts.length === 0) return PART.incomplete;
  const claims = owed.debts.filter((d): d is Extract<Debt, { kind: 'claim' }> => d.kind === 'claim');
  const total = claims.reduce((s, d) => s + d.payout, 0n);
  const accounts = new Set(claims.map((d) => d.owner)).size;
  const settles = owed.debts.length - claims.length;
  return (finished ? PART.complete : PART.partial)(String(claims.length), usdc(total), String(accounts), String(settles));
}

/** The halt: the cause and time in the state, P7 queued, and R12. */
function halt(run: Run, state: PayoutState, what: string, owed: Owed | null): { state: PayoutState; lines: string[] } {
  const time = run.time();
  const halted = { ...state, halted: { cause: what, time: run.ctx.now() } };
  return { state: queue(halted, `P7:${time}`, 'P7', P.P7(what, waiting(owed), time)), lines: [R.R12(time, what)] };
}

/**
 * A read's answer, or `silent` when the node gave none (NodeSilent); any other failure is thrown. Only for a read
 * whose answer decides nothing: a name for a record line or a sentence.
 */
async function unlessSilent<T, F>(read: Promise<T>, silent: F): Promise<T | F> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof NodeSilent) return silent;
    throw err;
  }
}

/** The game's number and its two teams, away at home, as the games set names them. */
async function gameName(run: Run, node: Node, set: BettingSet, game: bigint, at: At): Promise<string> {
  const { home, away } = await readIdentity(run.ctx, node, set, game, at, run.secrets);
  return PART.game(game.toString(), away, home);
}

/** The first field the set read at the final block differs in from the set opened, or null. */
function setDiffers(pinned: BettingSet, opened: BettingSet): string | null {
  const fields = ['core', 'markets', 'positions', 'matching', 'moneyline', 'spread', 'total', 'relay', 'coin', 'games', 'timelock'] as const;
  for (const f of fields) if (pinned[f] !== opened[f]) return f;
  if (pinned.deployBlock !== opened.deployBlock) return 'deployBlock';
  if (pinned.codeHashes.join() !== opened.codeHashes.join()) return 'codeHashes';
  return null;
}

/** A finding about the key: its identity, its words, and whether a log shows it, so the state keeps it. */
interface Finding {
  key: string;
  text: string;
  log: boolean;
}

/** The key's findings at F, split by one rule: what the key did or governance gave it stops; a stranger's push is told. */
function findingsOf(reads: KeyReads, keyLogs: readonly KeyLog[], state: PayoutState): { stops: Finding[]; strangers: Finding[] } {
  const stops: Finding[] = [];
  if (reads.permits > 0n) stops.push({ key: 'permit', text: PART.permit, log: false });
  if (reads.code) stops.push({ key: 'code', text: PART.code, log: false });
  if (reads.sender) stops.push({ key: 'sender', text: PART.sender, log: false });
  for (const role of reads.roles) stops.push({ key: `role:${role}`, text: PART.role(role), log: false });
  if (reads.credit > 0n) stops.push({ key: 'credit', text: PART.credit(usdc(reads.credit)), log: false });
  const strangers: Finding[] = [];
  if (reads.usdc > 0n) strangers.push({ key: 'usdc', text: PART.usdc(usdc(reads.usdc)), log: false });
  for (const log of keyLogs) {
    if (log.kind === 'reporter') stops.push({ key: log.key, text: PART.reporter, log: true });
    else if (log.kind === 'approval') strangers.push({ key: log.key, text: PART.approval(log.account), log: true });
    else if (log.kind === 'courier') strangers.push({ key: log.key, text: PART.courier(log.account), log: true });
    else strangers.push({ key: log.key, text: PART.agent(log.account), log: true });
  }
  for (const [key, f] of Object.entries(state.findings)) if (f.side === 'stop' && !stops.some((s) => s.key === key)) stops.push({ key, text: f.text, log: true });
  return { stops, strangers };
}

/** The state without fee days older than DAYS_KEPT and without the told cap notifications of earlier days. */
function prune(state: PayoutState, today: string): PayoutState {
  const oldest = new Date(new Date(`${today}T00:00:00Z`).getTime() - DAYS_KEPT * DAY_MS).toISOString().slice(0, DATE_WIDTH);
  const fees = Object.fromEntries(Object.entries(state.fees).filter(([day]) => day >= oldest || day === state.inFlight?.day));
  let next: PayoutState = { ...state, fees };
  for (const [key, alert] of Object.entries(state.alerts)) if (key.startsWith(CAP_ALERT) && alert.told && key.slice(CAP_ALERT.length) < today) next = drop(next, key);
  return next;
}

/** The anchor's reads: the key's and the census. */
interface Snapshot {
  block: Block;
  reads: KeyReads;
  owed: Owed;
}

async function anchor(run: Run, node: Node, set: BettingSet): Promise<Snapshot> {
  const key = getAddress(run.state.key);
  const { block, value } = await atFinal(node, async (_at, f) => ({ reads: await readKey(node, set, f, key), owed: await listOwed(node, set, f, run.state.cache, key, LOG_SPAN) }));
  return { block, ...value };
}

/** The debts in the order they are sent: settles by market, then claims by market, owner and side. */
function inOrder(debts: readonly Debt[]): Debt[] {
  const rank = (d: Debt) => (d.kind === 'settle' ? { first: 0, market: d.market, owner: '', side: 0 } : { first: 1, market: d.market, owner: d.owner.toLowerCase(), side: d.side });
  return [...debts].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    if (x.first !== y.first) return x.first - y.first;
    if (x.market !== y.market) return x.market < y.market ? -1 : 1;
    if (x.owner !== y.owner) return x.owner < y.owner ? -1 : 1;
    return x.side - y.side;
  });
}

/** The prepared envelope a state's transaction in flight holds. */
function fixedOf(f: InFlight, key: Address): Fixed {
  return { from: key, to: getAddress(f.to), data: f.data as Hex, nonce: f.nonce, gas: BigInt(f.gas), maxFeePerGas: BigInt(f.maxFeePerGas), maxPriorityFeePerGas: BigInt(f.maxPriorityFeePerGas) };
}

/** What a debt's transaction should have done, read at the final block: the market's status and outcome, or whether the record reads claimed. */
interface Effect {
  status: number;
  outcome: number;
  claimed: boolean;
}

function effectAt(node: Node, set: BettingSet, f: InFlight): (at: { hash: Hex }) => Promise<Effect> {
  return async (at) => {
    if (f.kind === 'settle') {
      const m = await node.view<{ status: number; outcome: number }>(MARKETS_ABI, set.markets, 'getMarket', [BigInt(f.market)], at);
      return { status: m.status, outcome: m.outcome, claimed: false };
    }
    const p = await node.view<{ claimed: boolean }>(POSITIONS_ABI, set.positions, 'getPosition', [BigInt(f.market), getAddress(f.owner ?? ''), SIDE_NAMES.indexOf(f.side ?? 'A')], at);
    return { status: CLOSED, outcome: 0, claimed: p.claimed };
  };
}

/** The P3 sentence's description of what a transaction in flight is. */
function whatOf(f: InFlight): string {
  return f.kind === 'settle' ? PART.settleWhat(f.market) : PART.claimWhat(f.market, f.owner ?? '', f.side ?? '');
}

/**
 * R1 or R3 for the transaction in flight: sent, with its nonce and its most cost. Its time is the in-flight's, the
 * time the transaction was prepared, seconds before its send, so the line is the same whether it is written after
 * the send or at its final outcome.
 */
function sentLine(f: InFlight): string {
  const time = stamp(f.time);
  const most = pol(BigInt(f.reserved));
  return f.kind === 'settle' ? R.R1(time, f.market, f.game, f.hash, String(f.nonce), most) : R.R3(time, f.market, f.owner ?? '', f.side ?? '', f.hash, String(f.nonce), most);
}

/** A strike on a debt: R5 or R6, and at the second the hold, R7 and P1 or P2. */
async function strike(
  run: Run,
  node: Node,
  set: BettingSet,
  base: PayoutState,
  f: { id: string; kind: Debt['kind']; market: bigint; game: bigint; owner: Address | null; payout: bigint },
  reason: string,
  line: (k: string) => string,
  at: At,
): Promise<{ state: PayoutState; lines: string[] }> {
  const count = (base.strikes[f.id]?.count ?? 0) + 1;
  const now = run.ctx.now();
  let next: PayoutState = { ...base, strikes: { ...base.strikes, [f.id]: { count, time: now, reason } } };
  const lines = [line(String(count))];
  if (count >= STRIKES_TO_HOLD) {
    next = { ...next, held: { ...next.held, [f.id]: { time: now, reason } } };
    lines.push(R.R7(run.time(), f.id));
    const game = await unlessSilent(gameName(run, node, set, f.game, at), f.game.toString());
    const sentence = f.kind === 'settle' ? P.P1(f.market.toString(), game, reason) : P.P2(usdc(f.payout), f.owner ?? '', f.market.toString(), game, reason, f.id);
    next = queue(next, `hold:${f.id}`, f.kind === 'settle' ? 'P1' : 'P2', sentence);
  }
  return { state: next, lines };
}

type Step = 'next' | 'stop';

/**
 * A final outcome of the transaction in flight, one durable transition: the fee by its inclusion block's
 * UTC date, once by hash; the next nonce; the transaction cleared; the strike, R11 or the read-back's R2 or R4; or a
 * halt when the read-back is not as expected.
 */
async function settleFinal(run: Run, node: Node, set: BettingSet, f: InFlight, final: Final<Effect>, owed: Owed | null): Promise<Step> {
  const key = getAddress(run.state.key);
  const b = final.block.number.toString();
  const inclusion = await node.block(final.receipt.blockNumber);
  const day = utcDay(inclusion.timestamp);
  const dayFees = run.state.fees[day] ?? { spent: '0', hashes: [] };
  const counted = dayFees.hashes.includes(f.hash) ? dayFees : { spent: (BigInt(dayFees.spent) + final.fee).toString(), hashes: [...dayFees.hashes, f.hash] };
  let next: PayoutState = { ...run.state, inFlight: null, nonce: f.nonce + 1, fees: { ...run.state.fees, [day]: counted } };
  const lines: string[] = [];
  const sent = sentLine(f);
  if (!(await recordTail(run.settings.folder, f.recordAt)).text.startsWith(`${sent}\n`)) lines.push(sent);
  const p3 = next.alerts[`P3:${f.hash}`];
  if (p3 !== undefined) {
    next = drop(next, `P3:${f.hash}`);
    if (p3.told) {
      const condition = PART.final(f.hash, b);
      next = queue(next, `P9:${f.hash}`, 'P9', P.P9(condition), true);
      lines.push(R.R13(run.time(), condition));
    }
  }
  const time = run.time();
  const fee = pol(final.fee);
  const market = BigInt(f.market);
  const owner = f.owner === null ? null : getAddress(f.owner);
  const at = { hash: final.block.hash };
  if (final.receipt.status === 0) {
    const done = f.kind === 'settle' ? final.effect.status === CLOSED : final.effect.claimed;
    if (done) {
      lines.push(R.R11(time, f.debt, b));
      await run.commit(next, lines);
      return 'next';
    }
    const out = await unlessSilent(node.callRaw(getAddress(f.to), f.data as Hex, at, key), null);
    const refusal = out !== null && isRevert(out) ? refusalName(out, f.kind === 'settle' ? MARKETS_ABI : POSITIONS_ABI) : W.UNREAD_REFUSAL;
    const reason = PART.refusedFinal(b, refusal);
    const struck = await strike(run, node, set, next, { id: f.debt, kind: f.kind, market, game: BigInt(f.game), owner, payout: BigInt(f.expected) }, reason, (k) => R.R5(time, f.debt, b, refusal, fee, k), at);
    await run.commit(struck.state, [...lines, ...struck.lines]);
    return 'next';
  }
  const strikes = { ...next.strikes };
  delete strikes[f.debt];
  next = { ...next, strikes };
  if (f.kind === 'settle') {
    const outcome = named(OUTCOME, final.effect.outcome);
    if (final.effect.status !== CLOSED || outcome === null || final.effect.outcome === 0) {
      const h = halt(run, next, PART.settleReadBack(f.hash, f.market), owed);
      await run.commit(h.state, [...lines, ...h.lines]);
      return 'stop';
    }
    lines.push(R.R2(time, f.market, f.game, b, named(MARKET_STATUS, CLOSED) ?? '', outcome, fee));
    await run.commit(next, lines);
    return 'next';
  }
  const paid = transfersOut(final.receipt.logs, set);
  const expected = BigInt(f.expected);
  const one = paid !== null && paid.length === 1 && paid[0]?.to === owner && paid[0]?.value === expected;
  if (!one || !final.effect.claimed) {
    const h = halt(run, next, PART.claimReadBack(f.hash, usdc(expected), owner ?? ''), owed);
    await run.commit(h.state, [...lines, ...h.lines]);
    return 'stop';
  }
  lines.push(R.R4(time, f.market, owner ?? '', f.side ?? '', b, usdc(expected), fee));
  await run.commit(next, lines);
  return 'next';
}

/**
 * The transaction in flight, read first. A nonce at F past it with no receipt is a foreign transaction: the
 * halt. Otherwise the wait for it in a final block, and its final outcome.
 */
async function resolveInFlight(run: Run, node: Node, set: BettingSet, snap: Snapshot): Promise<Step> {
  const f = run.state.inFlight as InFlight;
  const key = getAddress(run.state.key);
  beginLook(run, node, f);
  const receipt = await node.receipt(f.hash as Hex);
  if ((receipt === null || receipt.blockNumber > snap.block.number) && snap.reads.nonce > BigInt(f.nonce)) {
    const h = halt(run, run.state, PART.foreign(String(f.nonce)), snap.owed);
    await run.commit(h.state, h.lines);
    return 'stop';
  }
  const final = await waitForFinal(run.ctx, node, f.hash as Hex, fixedOf(f, key), effectAt(node, set, f), READ_BACK_CHAIN);
  return settleFinal(run, node, set, f, final, snap.owed);
}

/** The pass begins to read for the transaction in flight, unless its deadline has come. */
function beginLook(run: Run, node: Node, f: InFlight): void {
  node.checkDeadline();
  run.looked = f.hash;
}

/**
 * The end of a pass at its deadline, with no read: R21 when no transaction is in flight. Otherwise R9, the transaction
 * kept as it is, with one more unresolved look when the pass had begun to read for it, and P3 at the second.
 */
async function expired(run: Run): Promise<void> {
  const f = run.state.inFlight;
  if (f === null) {
    await run.commit(run.state, [R.R21(run.time())]);
    return;
  }
  const looks = run.looked === f.hash ? f.looks + 1 : f.looks;
  let next: PayoutState = { ...run.state, inFlight: { ...f, looks } };
  if (looks >= 2) next = queue(next, `P3:${f.hash}`, 'P3', P.P3(f.hash, whatOf(f), stamp(f.time), String(f.nonce)));
  await run.commit(next, [R.R9(run.time(), f.hash)]);
}

/** A stop that holds while its condition does: its notification queued once and R12 when it begins. */
async function stopOnce(run: Run, key: string, id: string, sentence: string, cause: string): Promise<void> {
  if (run.state.alerts[key] !== undefined) return;
  await run.commit(queue(run.state, key, id, sentence), [R.R12(run.time(), cause)]);
}

/** A stop's condition is over: its notification dropped, and P9 and R13 when it was told. */
function ended(run: Run, state: PayoutState, key: string, condition: string, lines: string[]): PayoutState {
  const alert = state.alerts[key];
  if (alert === undefined) return state;
  let next = drop(state, key);
  if (alert.told) {
    next = queue(next, `P9:${key}:${run.ctx.now()}`, 'P9', P.P9(condition), true);
    lines.push(R.R13(run.time(), condition));
  }
  return next;
}

/** What a claim's call pays, from its answer's bytes; Unexpected when they are not a payout. */
function paidBy(data: Hex): bigint {
  try {
    return decodeFunctionResult({ abi: POSITIONS_ABI, functionName: 'claimPositionFor', data });
  } catch {
    throw new Unexpected('claimPositionFor');
  }
}

/**
 * Whether a fresh final block still shows the debt owed: its call made again as the key at a final block named by its
 * hash. A settle refused as already settled, and a claim refused as not owed or paying 0, are no debt; every other
 * answer is owed. A final block behind the census's is Unexpected, and a read that fails throws as any read does.
 */
async function owedAtFinal(node: Node, debt: Debt, census: Block, from: Address): Promise<boolean> {
  const { value } = await atFinal(node, async (at, f) => {
    if (f.number < census.number) throw new Unexpected('final block before the census');
    return node.callRaw(debt.call.to, debt.call.data, at, from);
  });
  if (isRevert(value)) {
    const refusal = refusalName(value, debt.kind === 'settle' ? MARKETS_ABI : POSITIONS_ABI);
    return debt.kind === 'settle' ? refusal !== ALREADY_SETTLED : !NOT_OWED.includes(refusal);
  }
  return debt.kind === 'settle' || paidBy(value) !== 0n;
}

/**
 * "One send" for one debt: its call again at the latest block, the prepared envelope and its nonce, the cap, the POL,
 * the checked signature, the transaction in flight made durable, the one send, and the wait for its final outcome.
 */
async function sendDebt(run: Run, node: Node, set: BettingSet, key: Unlocked, debt: Debt, snap: Snapshot): Promise<Step | 'skip'> {
  const latest = await node.block('latest');
  if (latest.timestamp < snap.block.timestamp) throw new Unexpected('latest block before the final block');
  const at = latest.number;
  const b = latest.number.toString();
  const owner = debt.kind === 'claim' ? debt.owner : null;
  const payout = debt.kind === 'claim' ? debt.payout : 0n;
  const struck = async (refusal: string): Promise<'skip'> => {
    const s = await strike(run, node, set, run.state, { id: debt.id, kind: debt.kind, market: debt.market, game: debt.game, owner, payout }, PART.refusedBefore(refusal), (k) => R.R6(run.time(), debt.id, b, refusal, k), at);
    await run.commit(s.state, s.lines);
    return 'skip';
  };
  const simulated = await node.callRaw(debt.call.to, debt.call.data, at, key.address);
  if (isRevert(simulated)) {
    const refusal = refusalName(simulated, debt.kind === 'settle' ? MARKETS_ABI : POSITIONS_ABI);
    if ((refusal === ALREADY_SETTLED || NOT_OWED.includes(refusal)) && !(await owedAtFinal(node, debt, snap.block, key.address))) return 'skip';
    return struck(refusal);
  }
  if (debt.kind === 'claim') {
    const answer = paidBy(simulated);
    if (answer !== debt.payout) return struck(PART.otherPayout(usdc(answer), usdc(debt.payout)));
  }

  const { fixed, most, balance } = await prepare(node, key.address, debt.call, () => undefined);
  if (fixed.nonce !== run.state.nonce || snap.reads.nonce !== BigInt(run.state.nonce)) {
    const h = halt(run, run.state, PART.foreign(String(fixed.nonce)), snap.owed);
    await run.commit(h.state, h.lines);
    return 'stop';
  }
  const day = utcDay(latest.timestamp);
  const spent = BigInt(run.state.fees[day]?.spent ?? '0');
  if (spent + most > run.settings.cap) {
    const local = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: LOCAL_TIME_ZONE }).format(new Date(`${day}T00:00:00Z`).getTime() + DAY_MS);
    const sentence = P.P5(day, pol(spent), pol(0n), pol(run.settings.cap), waiting(snap.owed), local, pol(run.settings.cap + POL_UNIT));
    await stopOnce(run, `${CAP_ALERT}${day}`, 'P5', sentence, PART.capCause(day));
    return 'stop';
  }
  if (!coversMost(balance, most)) {
    const sentence = P.P4(pol(balance), pol(most), waiting(snap.owed), key.address);
    await stopOnce(run, 'P4', 'P4', sentence, PART.polCause(pol(balance), pol(most)));
    return 'stop';
  }
  const lines: string[] = [];
  const funded = ended(run, run.state, 'P4', PART.holdsPol(pol(balance)), lines);
  if (funded !== run.state) await run.commit(funded, lines);

  node.checkDeadline();
  const signed = await signChecked(run.ctx, key, fixed, debt.call);
  if (signed === null) {
    const h = halt(run, run.state, PART.signed, snap.owed);
    await run.commit(h.state, h.lines);
    return 'stop';
  }
  const f: InFlight = {
    debt: debt.id,
    kind: debt.kind,
    market: debt.market.toString(),
    game: debt.game.toString(),
    owner,
    side: debt.kind === 'claim' ? (SIDE_NAMES[debt.side] ?? null) : null,
    hash: signed.hash,
    nonce: fixed.nonce,
    to: fixed.to,
    data: fixed.data.toLowerCase(),
    gas: fixed.gas.toString(),
    maxFeePerGas: fixed.maxFeePerGas.toString(),
    maxPriorityFeePerGas: fixed.maxPriorityFeePerGas.toString(),
    expected: payout.toString(),
    reserved: most.toString(),
    day,
    time: run.ctx.now(),
    looks: 0,
    recordAt: await recordLength(run.settings.folder),
  };
  await run.commit({ ...run.state, inFlight: f });

  if ((await sendOnce(run.ctx, node, signed)) !== 'sent') {
    node.checkDeadline();
    await run.commit({ ...run.state, inFlight: { ...f, looks: 1 } }, [R.R10(run.time(), f.hash, String(f.nonce))]);
    return 'stop';
  }
  await run.record(sentLine(f));
  beginLook(run, node, f);
  const final = await waitForFinal(run.ctx, node, signed.hash, fixed, effectAt(node, set, f), READ_BACK_CHAIN);
  return settleFinal(run, node, set, f, final, snap.owed);
}

/**
 * One step at a time, each at a new final block: the reads, the findings, the transaction in flight, the stops,
 * the census's notifications, and the next debt, until none is left or a stop ends the pass. Its reads share one
 * deadline, FINAL_WAIT after the pass asks for its first final header.
 */
async function sendAll(run: Run, opened: Opened, key: Unlocked): Promise<void> {
  const { set } = opened;
  const tried = new Set<string>();
  const node = opened.node.endingAt(run.ctx.now() + FINAL_WAIT);
  for (;;) {
    const snap = await anchor(run, node, set);
    const lines: string[] = [];
    let next: PayoutState = { ...run.state, cache: snap.owed.cache };
    if (next.silent.count > 0) {
      next = { ...next, silent: { count: 0, method: '' } };
      next = ended(run, next, 'P8', PART.answers, lines);
    }
    const differs = setDiffers(snap.reads.set, set);
    if (differs !== null) {
      const h = halt(run, next, PART.set(differs), snap.owed);
      await run.commit(h.state, [...lines, ...h.lines]);
      return;
    }
    const b = snap.block.number.toString();
    const { stops, strangers } = findingsOf(snap.reads, snap.owed.keyLogs, next);
    const findings = { ...next.findings };
    for (const s of strangers) {
      if (findings[s.key] !== undefined) continue;
      findings[s.key] = { side: 'stranger', text: s.text };
      next = queue(next, `FYI:${s.key}`, 'FYI', P.FYI(key.address, s.text, b));
      lines.push(R.R20(run.time(), key.address, s.text, b));
    }
    if (snap.reads.usdc === 0n && findings.usdc !== undefined) {
      delete findings.usdc;
      next = next.alerts['FYI:usdc']?.told === true ? drop(next, 'FYI:usdc') : next;
    }
    for (const s of stops) if (s.log) findings[s.key] = { side: 'stop', text: s.text };
    next = prune({ ...next, findings }, utcDay(snap.block.timestamp));
    for (const [alertKey] of Object.entries(next.alerts)) {
      if (alertKey.startsWith('P6:') && !stops.some((s) => `P6:${s.key}` === alertKey)) next = ended(run, next, alertKey, PART.findingGone, lines);
    }
    for (const inc of snap.owed.incomplete) {
      const alertKey = `P11:${inc.market}`;
      if (next.alerts[alertKey] !== undefined) continue;
      const records = inc.records.length === 0 ? PART.noneFound : inc.records.join(', ');
      const game = await gameName(run, node, set, inc.game, { hash: snap.block.hash });
      next = queue(next, alertKey, 'P11', P.P11(inc.market.toString(), game, usdc(inc.total), b, records));
      lines.push(R.R17(run.time(), inc.market.toString(), usdc(inc.total), b, records));
    }
    for (const alertKey of Object.keys(next.alerts)) {
      if (alertKey.startsWith('P11:') && !snap.owed.incomplete.some((i) => `P11:${i.market}` === alertKey)) next = drop(next, alertKey);
    }
    await run.commit(next, lines);

    if (run.state.inFlight !== null) {
      if ((await resolveInFlight(run, node, set, snap)) === 'stop') return;
      continue;
    }
    if (stops.length > 0) {
      for (const s of stops) await stopOnce(run, `P6:${s.key}`, 'P6', P.P6(key.address, s.text, b, waiting(snap.owed)), PART.findingCause(key.address, s.text));
      return;
    }
    if (snap.reads.nonce !== BigInt(run.state.nonce)) {
      const h = halt(run, run.state, PART.foreign(String(run.state.nonce)), snap.owed);
      await run.commit(h.state, h.lines);
      return;
    }
    const debt = inOrder(snap.owed.debts).find((d) => run.state.held[d.id] === undefined && !tried.has(d.id));
    if (debt === undefined) return;
    tried.add(debt.id);
    const step = await sendDebt(run, node, set, key, debt, snap);
    if (step === 'stop' || run.state.halted !== null) return;
  }
}

/** --show: the reads at one final block, printed; nothing is sent and nothing is changed but notifications told. */
async function show(run: Run, opened: Opened): Promise<void> {
  const { node, set } = opened;
  const snap = await anchor(run, node, set);
  const r = snap.reads;
  const I = W.PAYOUT_INIT;
  const N = W.PAYOUT_INIT_PARTS;
  const S = W.PAYOUT_SCREEN;
  const logs = [...Object.keys(run.state.findings), ...snap.owed.keyLogs.map((l) => l.key)];
  const count = (prefixes: readonly string[]): string => {
    const n = new Set(logs.filter((k) => prefixes.some((p) => k.startsWith(p)))).size;
    return n === 0 ? N.none : String(n);
  };
  say(run.ctx, I.I2(snap.block.number.toString(), pol(r.pol), usdc(r.usdc), usdc(r.credit), r.permits.toString(), r.code ? N.present : N.none, r.nonce.toString()));
  say(run.ctx, I.I3(r.sender ? N.this : N.notThis, r.roles.length === 0 ? N.none : r.roles.join(', '), count(['approval:']), count(['courier:', 'agent:', 'reporter:'])));
  const owed = inOrder(snap.owed.debts).map((d) => (d.kind === 'settle' ? d.id : `${d.id}: ${usdc(d.payout)} USDC`));
  say(run.ctx, S.owed(owed.length === 0 ? S.none : owed.join('; ')));
  const open = [...snap.owed.unresolved.map((u) => `${u.id}: ${u.refusal}`), ...snap.owed.incomplete.map((i) => `market ${i.market}: ${usdc(i.total)} USDC`)];
  if (!snap.owed.scanned) open.push(PART.incomplete);
  say(run.ctx, S.unresolved(open.length === 0 ? S.none : open.join('; ')));
  const held = Object.keys(run.state.held);
  say(run.ctx, S.held(held.length === 0 ? S.none : held.join('; ')));
  const f = run.state.inFlight;
  say(run.ctx, S.inFlight(f === null ? S.none : `${f.hash}, nonce ${f.nonce}, the ${whatOf(f)}`));
  const day = utcDay((await node.block('latest')).timestamp);
  say(run.ctx, S.fees(day, pol(BigInt(run.state.fees[day]?.spent ?? '0')), pol(BigInt(f?.reserved ?? '0')), pol(run.settings.cap)));
  say(run.ctx, S.halted(run.state.halted === null ? S.none : run.state.halted.cause));
}

/** --clear: lifts one hold, or the halt. The halt's clear keeps a transaction in flight as it stands. */
async function clear(run: Run, id: string): Promise<number> {
  if (id === 'halted') {
    if (run.state.halted === null) {
      say(run.ctx, W.PAYOUT_SCREEN.notHalted);
      return 1;
    }
    let next: PayoutState = { ...run.state, halted: null };
    for (const key of Object.keys(next.alerts)) if (key.startsWith('P7:') && next.alerts[key]?.told === true) next = drop(next, key);
    await run.commit(next, [R.R19(run.time())]);
    return 0;
  }
  if (run.state.held[id] === undefined) {
    say(run.ctx, W.PAYOUT_SCREEN.notHeld(id));
    return 1;
  }
  const held = { ...run.state.held };
  const strikes = { ...run.state.strikes };
  delete held[id];
  delete strikes[id];
  await run.commit(drop({ ...run.state, held, strikes }, `hold:${id}`), [R.R8(run.time(), id)]);
  return 0;
}

/** The password file: at most 1 KiB, with one trailing newline dropped. */
export async function readPassword(path: string): Promise<string> {
  const info = await stat(path);
  if (info.size > PASSWORD_LIMIT) throw new Unexpected('password file');
  const text = await readFile(path, 'utf8');
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

/**
 * The failure path, apart from the state: the incident for a cause is written to its own file, told once with
 * verified delivery, and told again at each run until it is. A state folder that cannot hold the record still gets
 * the attempt, with nothing marked.
 */
export async function failure(ctx: Context, settings: PayoutSettings, key: string, sentence: string, line: string | null): Promise<void> {
  let incident = await readIncident(settings.folder);
  let durable = true;
  if (incident === 'unavailable' || incident === null || incident.key !== key) {
    incident = { key, sentence, since: ctx.now(), told: false };
    durable = await writeIncident(settings.folder, incident);
    if (line !== null) await appendRecord(settings.folder, line).catch(() => undefined);
  }
  if (line !== null) say(ctx, line);
  if (incident.told) return;
  const code = await tell(ctx, settings, incident.sentence);
  const time = stamp(ctx.now());
  if (code === 0) {
    if (durable) await writeIncident(settings.folder, { ...incident, told: true });
    await appendRecord(settings.folder, R.R14(time, 'P7')).catch(() => undefined);
    return;
  }
  await appendRecord(settings.folder, R.R15(time, code === null ? PART.noExit : String(code))).catch(() => undefined);
}

/** The state's failure: P7 with its cause by the failure path, and exit 2. */
async function stateFailed(ctx: Context, settings: PayoutSettings, cause: 'missing' | 'unread' | 'older' | 'uncommitted'): Promise<number> {
  const what = { missing: PART.stateMissing, unread: PART.stateUnread, older: PART.stateOlder, uncommitted: PART.stateUncommitted }[cause];
  const time = stamp(ctx.now());
  await failure(ctx, settings, `state:${cause}`, P.P7(what, PART.incomplete, time), R.R12(time, what));
  return 2;
}

/** OnFailure's run: the incident not yet told, or P10 when no failure was identified. */
async function onFailure(ctx: Context, settings: PayoutSettings): Promise<number> {
  const incident = await readIncident(settings.folder);
  if (incident !== null && incident !== 'unavailable') {
    await failure(ctx, settings, incident.key, incident.sentence, null);
    return 0;
  }
  await failure(ctx, settings, 'error', P.P10, null);
  return 0;
}

/** The lock for this run: the timer's and OnFailure's do not wait; a run by hand waits up to LOCK_WAIT. */
async function takeLock(ctx: Context, settings: PayoutSettings): Promise<HeldLock | null> {
  const wait = settings.origin === 'manual' ? LOCK_WAIT : 0;
  return (ctx.lock ?? flockLocker)(join(settings.folder, FILES.lock), wait);
}

/** Whether a folder is there. */
async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * `payout <label> [--keystores <folder>] [--show | --clear <id> | --init]`: one pass of what the chain shows is owed,
 * sent one transaction at a time from the settlement wallet, with nobody there. Exit 0 for a pass that ended, sent or
 * not; 1 for a setting or an argument; 2 for an error that OnFailure must hear.
 */
export async function payout(ctx: Context, args: PayoutArgs): Promise<number> {
  const settings = readPayoutSettings(ctx);
  if (typeof settings === 'string') {
    say(ctx, settings);
    return 1;
  }
  if (args.form.kind === 'init') {
    const { init } = await import('./payout-init.js');
    return init(ctx, args, settings);
  }
  if (!(await exists(settings.folder))) {
    if (settings.origin === 'failure') return onFailure(ctx, settings);
    return stateFailed(ctx, settings, 'missing');
  }
  const lock = await takeLock(ctx, settings);
  if (lock === null) {
    if (settings.origin !== 'manual') return 0;
    say(ctx, W.PAYOUT_SCREEN.busy);
    return 1;
  }
  try {
    if (settings.origin === 'failure') return await onFailure(ctx, settings);
    return await locked(ctx, settings, args);
  } finally {
    await lock.release();
  }
}

async function locked(ctx: Context, settings: PayoutSettings, args: PayoutArgs): Promise<number> {
  const read = await readState(settings.folder);
  if (!read.ok) return stateFailed(ctx, settings, read.cause);
  const secrets = new Protected([settings.nodeUrl]);
  const run = new Run(ctx, settings, read.state, secrets);
  const incident = await readIncident(settings.folder);
  try {
    await run.replay();
    if (incident !== null && incident !== 'unavailable') {
      if (!incident.told) await failure(ctx, settings, incident.key, incident.sentence, null);
      const after = await readIncident(settings.folder);
      if (after !== null && after !== 'unavailable' && after.told && after.key.startsWith('state:')) await clearIncident(settings.folder);
    }
    await run.deliver();
    if (args.form.kind === 'clear') return await clear(run, args.form.id);
    if (run.state.halted !== null && args.form.kind === 'pass') return 0;
    const code = await chainPart(run, args);
    await run.deliver();
    if (code === 0) {
      const last = await readIncident(settings.folder);
      if (last !== null && last !== 'unavailable' && last.told) await clearIncident(settings.folder);
    }
    return code;
  } catch (err) {
    if (err instanceof Halt) return err.code;
    if (err instanceof StateUncommitted) return stateFailed(ctx, settings, 'uncommitted');
    await failure(ctx, settings, 'error', P.P10, null);
    say(ctx, W.E1);
    return 2;
  }
}

/**
 * The chain's part of a run: the set, the key, and the pass or --show; a silent node is R16, and P8 at its second pass;
 * a pass at its deadline ends with R9 or R21.
 */
async function chainPart(run: Run, args: PayoutArgs): Promise<number> {
  try {
    let opened: Opened;
    try {
      opened = await openChain(run.ctx, run.settings.nodeUrl);
    } catch (err) {
      if (!(err instanceof SetRefused)) throw err;
      const h = halt(run, run.state, PART.set(err.check), null);
      await run.commit(h.state, h.lines);
      return 0;
    }
    if (args.form.kind === 'show') {
      await show(run, opened);
      return 0;
    }
    const keystore = await readKeystore(run.ctx, keystoresFolder(run.ctx, args.keystores), args.label);
    const password = await readPassword(run.settings.password);
    const unlocked = await openKey(keystore, password, run.secrets);
    if (!unlocked.ok) throw new Unexpected('password');
    if (unlocked.key.address !== getAddress(run.state.key)) {
      const h = halt(run, run.state, PART.wrongKey(args.label), null);
      await run.commit(h.state, h.lines);
      return 0;
    }
    await sendAll(run, opened, unlocked.key);
    return 0;
  } catch (err) {
    if (err instanceof DeadlinePassed) {
      await expired(run);
      return 0;
    }
    if (!(err instanceof NodeSilent)) throw err;
    const count = run.state.silent.count + 1;
    let next: PayoutState = { ...run.state, silent: { count, method: err.method } };
    if (count >= 2) next = queue(next, 'P8', 'P8', P.P8(err.method));
    await run.commit(next, [R.R16(run.time(), err.method)]);
    return 0;
  }
}
