import { createHash, randomBytes } from 'node:crypto';
import { appendFile, mkdir, open, readFile, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getAddress } from 'viem';
import { z } from 'zod';

/** The payout command's files, each in its state folder. */
export const FILES = {
  state: 'state.json',
  checkpoint: 'checkpoint.json',
  journal: 'journal.json',
  incident: 'incident.json',
  record: 'record.log',
  lock: 'payout.lock',
  init: 'init.json',
} as const;

/** The modes of the program's own files and folders: read and written by their user only; the password file read only. */
export const PRIVATE_FILE = 0o600;
export const PRIVATE_FOLDER = 0o700;
export const READ_ONLY_FILE = 0o400;
/** The random bytes that name a file's temporary copy. */
const TEMPORARY_BYTES = 6;
const TEMPORARY_NAME = new RegExp(`\\.[0-9a-f]{${2 * TEMPORARY_BYTES}}\\.tmp$`);

export const DECIMAL = z.string().regex(/^(0|[1-9][0-9]*)$/);
export const ADDRESS = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((a) => getAddress(a) === a);
export const HASH = z.string().regex(/^0x[0-9a-f]{64}$/);
const DIGEST = z.string().regex(/^[0-9a-f]{64}$/);
const DATA = z.string().regex(/^0x([0-9a-f]{2})*$/);
const DAY = z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
const COUNT = z.number().int().nonnegative();
const RECORD_KEY = z.string().regex(/^0x[0-9a-fA-F]{40}:[AB]$/);

const IN_FLIGHT = z
  .object({
    debt: z.string().min(1),
    kind: z.enum(['settle', 'claim']),
    market: DECIMAL,
    game: DECIMAL,
    owner: ADDRESS.nullable(),
    side: z.enum(['A', 'B']).nullable(),
    hash: HASH,
    nonce: COUNT,
    to: ADDRESS,
    data: DATA,
    gas: DECIMAL,
    maxFeePerGas: DECIMAL,
    maxPriorityFeePerGas: DECIMAL,
    expected: DECIMAL,
    reserved: DECIMAL,
    day: DAY,
    time: COUNT,
    looks: COUNT,
    recordAt: COUNT,
  })
  .strict();

const BLOCK = z.object({ number: DECIMAL, hash: HASH }).strict();

const STEP_LINES = z.object({ at: COUNT, lines: z.array(z.string()) }).strict();

/** The byte that ends each line of the record. */
const NEW_LINE = 0x0a;

const CACHE = z
  .object({
    identity: z.string(),
    scanned: BLOCK.nullable(),
    finished: z.record(DECIMAL, BLOCK),
    records: z.record(DECIMAL, z.array(RECORD_KEY)),
  })
  .strict();

const STATE = z
  .object({
    version: z.literal(1),
    seq: COUNT,
    key: ADDRESS,
    nonce: COUNT,
    inFlight: IN_FLIGHT.nullable(),
    strikes: z.record(z.string(), z.object({ count: COUNT, time: COUNT, reason: z.string() }).strict()),
    held: z.record(z.string(), z.object({ time: COUNT, reason: z.string() }).strict()),
    halted: z.object({ cause: z.string(), time: COUNT }).strict().nullable(),
    fees: z.record(DAY, z.object({ spent: DECIMAL, hashes: z.array(HASH) }).strict()),
    alerts: z.record(z.string(), z.object({ id: z.string(), sentence: z.string(), told: z.boolean(), once: z.boolean() }).strict()),
    findings: z.record(z.string(), z.object({ side: z.enum(['stop', 'stranger']), text: z.string() }).strict()),
    silent: z.object({ count: COUNT, method: z.string() }).strict(),
    cache: CACHE,
    record: STEP_LINES,
  })
  .strict();

const CHECKPOINT = z.object({ seq: COUNT, digest: DIGEST }).strict();

const INCIDENT = z.object({ key: z.string(), sentence: z.string(), since: COUNT, told: z.boolean() }).strict();

/** The payout command's local safety record: what this key has sent, owes in strikes and holds, and has told. */
export type PayoutState = z.infer<typeof STATE>;
/** The one transaction in flight: its debt, its signed envelope, what it should do and what it may cost. */
export type InFlight = z.infer<typeof IN_FLIGHT>;
/** The disposable cache of the census: its identity, the last block scanned, the finished markets and the records. */
export type Cache = z.infer<typeof CACHE>;
/** The record from a place to its end, and whether its last line was cut before its new line. */
export interface RecordTail {
  text: string;
  cut: boolean;
}
/** A failure told by its own path, apart from the state: its cause, its sentence, since when, and whether it was told. */
export type Incident = z.infer<typeof INCIDENT>;

/** What reading the state found: the verified state, or why it cannot be used. */
export type StateRead = { ok: true; state: PayoutState } | { ok: false; cause: 'missing' | 'unread' | 'older' };

/** A durable step of a commit, named for a test that stops the process after it. */
export type DurableStep = 'journal' | 'checkpoint' | 'state';

/** The state could not be committed: nothing that depends on the change may follow. */
export class StateUncommitted {
  constructor(readonly step: string) {}
}

const digest = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** An empty cache, with no identity, nothing scanned and nothing known. */
export function emptyCache(): Cache {
  return { identity: '', scanned: null, finished: {}, records: {} };
}

/** A new state for a key with nothing sent: sequence 0, nonce 0, an empty cache, no record lines owed. */
export function newState(key: string): PayoutState {
  return {
    version: 1,
    seq: 0,
    key,
    nonce: 0,
    inFlight: null,
    strikes: {},
    held: {},
    halted: null,
    fees: {},
    alerts: {},
    findings: {},
    silent: { count: 0, method: '' },
    cache: emptyCache(),
    record: { at: 0, lines: [] },
  };
}

/** Flushes a folder's own names to the disk, where the system can. */
export async function syncFolder(folder: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(folder, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Writes a file that is not there yet, flushed: the open fails where the name is taken, by a link too. */
async function writeNew(path: string, text: string, mode: number): Promise<void> {
  const handle = await open(path, 'wx', mode);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The name that a new file of `writeDurable` is to have, by the one that it has until then: a stop can leave it there. Null for a name of another form. */
export const placeOf = (name: string): string | null => (TEMPORARY_NAME.test(name) ? name.replace(TEMPORARY_NAME, '') : null);

/** Writes a file whole, durably: a new file beside it, flushed, renamed over it, and its folder flushed. */
export async function writeDurable(path: string, text: string, mode = PRIVATE_FILE): Promise<void> {
  const temporary = `${path}.${randomBytes(TEMPORARY_BYTES).toString('hex')}.tmp`;
  await writeNew(temporary, text, mode);
  await rename(temporary, path);
  await syncFolder(dirname(path));
}

/**
 * Makes a file, durably, and never writes over anything: where its name is taken it fails with an error that `isTaken`
 * knows. The text goes to this one file, so a stop in the middle can leave a part of it there.
 */
export async function makeDurable(path: string, text: string, mode: number): Promise<void> {
  await writeNew(path, text, mode);
  await syncFolder(dirname(path));
}

const codeOf = (err: unknown): unknown => (typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined);

/** Whether an error says that there is no such file. */
export const isMissing = (err: unknown): boolean => codeOf(err) === 'ENOENT';

/** Whether an error says that a path goes through a file, as if it were a folder. */
export const isNoFolder = (err: unknown): boolean => codeOf(err) === 'ENOTDIR';

/** Whether an error says that a file's name was taken already. */
export const isTaken = (err: unknown): boolean => codeOf(err) === 'EEXIST';

/** A file's text, or null when there is none. */
export async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

function parsed<T>(schema: z.ZodType<T>, text: string | null): T | null {
  if (text === null) return null;
  try {
    const out = schema.safeParse(JSON.parse(text));
    return out.success ? out.data : null;
  } catch {
    return null;
  }
}

/**
 * The state, verified against its checkpoint: its digest must be the checkpoint's. A committed journal whose state
 * rename did not finish is completed here, the one recovery allowed. A state behind its checkpoint is 'older'; a
 * missing state with no committed journal is 'missing'; anything else out of shape or unverifiable is 'unread'.
 */
export async function readState(folder: string): Promise<StateRead> {
  try {
    const checkpointText = await readText(join(folder, FILES.checkpoint));
    const stateText = await readText(join(folder, FILES.state));
    if (checkpointText === null) return { ok: false, cause: stateText === null ? 'missing' : 'unread' };
    const checkpoint = parsed(CHECKPOINT, checkpointText);
    if (checkpoint === null) return { ok: false, cause: 'unread' };
    if (stateText !== null && digest(stateText) === checkpoint.digest) {
      const state = parsed(STATE, stateText);
      return state !== null && state.seq === checkpoint.seq ? { ok: true, state } : { ok: false, cause: 'unread' };
    }
    const journalText = await readText(join(folder, FILES.journal));
    if (journalText !== null && digest(journalText) === checkpoint.digest) {
      const state = parsed(STATE, journalText);
      if (state === null || state.seq !== checkpoint.seq) return { ok: false, cause: 'unread' };
      await writeDurable(join(folder, FILES.state), journalText);
      await rm(join(folder, FILES.journal), { force: true });
      return { ok: true, state };
    }
    if (stateText === null) return { ok: false, cause: 'missing' };
    const stale = parsed(STATE, stateText);
    return { ok: false, cause: stale !== null && stale.seq < checkpoint.seq ? 'older' : 'unread' };
  } catch {
    return { ok: false, cause: 'unread' };
  }
}

/**
 * One durable transition: the next state, numbered one past the current, written to the journal, then committed by
 * the checkpoint, then made the state. `after` is called after each durable step. Any failure is StateUncommitted;
 * a failure after the checkpoint leaves a journal the next read completes.
 */
export async function commitState(folder: string, current: PayoutState, next: PayoutState, after?: (step: DurableStep) => void): Promise<PayoutState> {
  const committed: PayoutState = { ...next, seq: current.seq + 1 };
  const text = JSON.stringify(committed);
  const steps: Array<[DurableStep, string, string]> = [
    ['journal', FILES.journal, text],
    ['checkpoint', FILES.checkpoint, JSON.stringify({ seq: committed.seq, digest: digest(text) })],
    ['state', FILES.state, text],
  ];
  for (const [step, name, body] of steps) {
    try {
      await writeDurable(join(folder, name), body);
    } catch {
      if (step === 'state') return committed;
      throw new StateUncommitted(step);
    }
    after?.(step);
  }
  try {
    await rm(join(folder, FILES.journal), { force: true });
  } catch {
    return committed;
  }
  return committed;
}

/** The first state and its checkpoint, for --init: refused when either file is already there. */
export async function createState(folder: string, state: PayoutState): Promise<PayoutState> {
  const text = JSON.stringify(state);
  for (const name of [FILES.checkpoint, FILES.state]) if ((await readText(join(folder, name))) !== null) throw new StateUncommitted(name);
  await writeDurable(join(folder, FILES.checkpoint), JSON.stringify({ seq: state.seq, digest: digest(text) }));
  await writeDurable(join(folder, FILES.state), text);
  return state;
}

/** Appends one line to the record, flushed: the record's file is made, mode 0600, at its first line. */
export async function appendRecord(folder: string, line: string): Promise<void> {
  await appendFile(join(folder, FILES.record), `${line}\n`, { encoding: 'utf8', mode: PRIVATE_FILE, flush: true });
}

/** Ends the record's last line, cut by a stop in mid-write, with its new line, flushed: no text is added. */
export async function endRecordLine(folder: string): Promise<void> {
  await appendFile(join(folder, FILES.record), '\n', { encoding: 'utf8', mode: PRIVATE_FILE, flush: true });
}

/** The record's length in bytes: 0 when it is not there. */
export async function recordLength(folder: string): Promise<number> {
  try {
    return (await stat(join(folder, FILES.record))).size;
  } catch (err) {
    if (isMissing(err)) return 0;
    throw err;
  }
}

/**
 * The record's tail: its text from byte `at` to its end, empty when the record holds no more than `at` bytes or is
 * not there; and whether its last line was cut before its new line.
 */
export async function recordTail(folder: string, at: number): Promise<RecordTail> {
  let handle: FileHandle;
  try {
    handle = await open(join(folder, FILES.record), 'r');
  } catch (err) {
    if (isMissing(err)) return { text: '', cut: false };
    throw err;
  }
  try {
    const { size } = await handle.stat();
    if (size === 0) return { text: '', cut: false };
    const from = Math.min(at, size - 1);
    const bytes = Buffer.alloc(size - from);
    await handle.read(bytes, 0, bytes.length, from);
    return { text: at < size ? bytes.toString('utf8') : '', cut: bytes.at(-1) !== NEW_LINE };
  } finally {
    await handle.close();
  }
}

/** The incident record: the failure awaiting its notification, none, or 'unavailable' when it cannot be read. */
export async function readIncident(folder: string): Promise<Incident | null | 'unavailable'> {
  try {
    const text = await readText(join(folder, FILES.incident));
    if (text === null) return null;
    return parsed(INCIDENT, text) ?? 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Writes the incident record durably: whether it was written. */
export async function writeIncident(folder: string, incident: Incident): Promise<boolean> {
  try {
    await writeDurable(join(folder, FILES.incident), JSON.stringify(incident));
    return true;
  } catch {
    return false;
  }
}

/** Removes the incident record, once its failure is over and told. */
export async function clearIncident(folder: string): Promise<void> {
  await rm(join(folder, FILES.incident), { force: true });
}

/** Makes the state folder, mode 0700, when it is not there. */
export async function makeFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: PRIVATE_FOLDER });
}
