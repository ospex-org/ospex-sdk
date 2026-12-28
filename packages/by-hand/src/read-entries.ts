import { readFile } from 'node:fs/promises';
import { decodeEventLog, getAddress, hexToBytes, keccak256, parseAbi, toEventSelector, zeroHash, type Address, type Hex } from 'viem';
import { z } from 'zod';
import type { Block, HistoricalLog, Node } from './chain.js';
import type { Context } from './context.js';
import { FORMATS, formatId, LOWER_CASE_ADDRESS, readEntry, textOf } from './entry.js';
import { Refused, refusalOf } from './entry-refusal.js';
import { LOG_SPAN } from './headless.js';
import { openPolygon } from './open.js';
import { scan } from './owed.js';
import type { BlockNamed } from './pick.js';
import {
  ACTIONS,
  ENTRY_FAULTS,
  READ_ENTRIES_EXIT,
  readEntriesLine,
  readEntriesRefused,
  type Action,
  type EntryFaultName,
  type ReadEntriesArgs,
  type ReadEntriesResult,
  type ReadEntry,
  type ReadEvent,
} from './read-result.js';
import { commitmentOf, RECORD_STATES, RECORDER, RECORDER_ABI, type RecordState } from './recorder.js';
import { say } from './render.js';
import { NODE_SETTING, readSetting } from './settings.js';
import { atFinal } from './transaction.js';
import * as W from './words.js';

/** The topic of the recorder's one event, by the contract's own types. */
const RECORDED_TOPIC = toEventSelector('Recorded(address,uint256,bytes32,bytes32,uint8,uint64,string,bytes32)');
/** That event with its answer as bytes, which the chain writes the same way: a text would hide the answers that are not UTF-8. */
const RECORDED = parseAbi([
  'event Recorded(address indexed author, uint256 indexed gameId, bytes32 indexed format, bytes32 commitment, uint8 action, uint64 start, bytes answer, bytes32 salt)',
]);
const RECORDED_AS_BYTES = toEventSelector(RECORDED[0]);
/** The record that an entry's events leave, by their actions in order. */
const RECORD_AFTER: Readonly<Record<string, RecordState>> = { open: 'open', seal: 'sealed', 'seal reveal': 'opened', reveal: 'opened' };
/** The answer of a seal, which has none. */
const NO_ANSWER: Hex = '0x';
const S = W.READ_ENTRIES;

const BLOCK_NUMBER = z.number().int().nonnegative().safe();
/** The list of entrants: each one's address, the first block in which it counts, and the last one, null while it is in use. */
const ENTRANTS = z.array(z.object({ entrant: z.string().min(1), address: z.string().regex(LOWER_CASE_ADDRESS), first: BLOCK_NUMBER, last: BLOCK_NUMBER.nullable() }));
type Entrants = z.infer<typeof ENTRANTS>;

interface Placed {
  log: HistoricalLog;
  block: Block;
}

/** An event that decodes, with the block that it is in. */
interface Recorded extends Placed {
  action: Action;
  author: Address;
  gameId: bigint;
  format: Hex;
  commitment: Hex;
  start: bigint;
  answer: Hex;
  salt: Hex;
}

/** The events of one entry, of which there is always one. */
type Events = [Recorded, ...Recorded[]];
/** One entry of the chain, or an event that does not decode. */
type Found = { undecoded: Placed } | { events: Events };

/** What every entry is checked with: the two contracts, the final block, the list, and whether the read reached that block. */
interface Checks {
  node: Node;
  recorder: Address;
  games: Address;
  at: { hash: Hex };
  entrants: Entrants;
  whole: boolean;
}

/** `read-entries` with arguments that are not its own: the line that says why on stderr, and the result. */
export function refuseReadEntries(ctx: Context, line: string): number {
  ctx.stderr.write(`${line}\n`);
  ctx.stdout.write(readEntriesLine(readEntriesRefused('ARGUMENTS')));
  return READ_ENTRIES_EXIT.refused;
}

/** Reads the recorder's entries from a block to the final one, and checks each. It opens no key and writes no file. */
export async function readEntries(outer: Context, args: ReadEntriesArgs): Promise<number> {
  const ctx: Context = { ...outer, stdout: outer.stderr };
  let result: ReadEntriesResult;
  try {
    result = await read(ctx, args);
    const { state, entries, through } = result;
    say(ctx, S.read(entries.length, entries.filter(({ faults }) => faults.length > 0).length));
    if (state === 'incomplete') say(ctx, S.incomplete(through?.number ?? null));
  } catch (err) {
    const { name, line } = refusalOf(err);
    if (line !== null) say(ctx, line);
    result = readEntriesRefused(name);
  }
  outer.stdout.write(readEntriesLine(result));
  return READ_ENTRIES_EXIT[result.state];
}

async function readEntrants(path: string): Promise<Entrants> {
  try {
    return ENTRANTS.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    throw new Refused('ENTRANTS', S.entrants);
  }
}

async function read(ctx: Context, { entrants: path, from }: ReadEntriesArgs): Promise<ReadEntriesResult> {
  const setting = readSetting(ctx.env, NODE_SETTING);
  if (!setting.ok) throw new Refused('SETTINGS', setting.line);
  const recorder = ctx.seams?.recorder ?? RECORDER;
  if (recorder === null) throw new Refused('NO_RECORDER', S.noRecorder);
  const entrants = await readEntrants(path);
  const node = await openPolygon(ctx, setting.url);
  const { value } = await atFinal(node, async (at, final) => {
    if (from > final.number) throw new Refused('NOT_FINAL', S.notFinal(from, final.number));
    if ((await node.code(recorder, at)) === '0x') throw new Refused('NO_RECORDER_CODE', S.noCode);
    const games = getAddress(await node.view<Address>(RECORDER_ABI, recorder, 'games', [], at));
    const scanned = await scan(node, [{ address: recorder, topics: [RECORDED_TOPIC] }], from, final.number, LOG_SPAN);
    const { placed, through } = await inBlocks(
      node,
      scanned.logs.map(({ log }) => log),
      scanned.through,
    );
    const whole = through === final.number;
    const entries: ReadEntry[] = [];
    for (const found of byEntry(placed)) entries.push(await readOne({ node, recorder, games, at, entrants, whole }, found));
    const last = through < from ? null : named(await node.block(through));
    return { state: whole ? ('whole' as const) : ('incomplete' as const), from: named(await node.block(from)), through: last, entries };
  });
  return { ...value, refusal: null, recorder };
}

const named = ({ number, hash, timestamp }: Block): BlockNamed => ({ number: number.toString(), hash, time: timestamp.toString() });

/** Each log, in the chain's order, with the block that is at its number: a log of another block than that ends the read below it. */
async function inBlocks(node: Node, logs: readonly HistoricalLog[], through: bigint): Promise<{ placed: Placed[]; through: bigint }> {
  const placed: Placed[] = [];
  for (const log of [...logs].sort((a, b) => Number(a.blockNumber - b.blockNumber || a.logIndex - b.logIndex))) {
    const before = placed.at(-1)?.block;
    const block = before?.number === log.blockNumber ? before : await node.block(log.blockNumber);
    if (block.hash !== log.blockHash) return { placed: placed.filter((of) => of.block.number < log.blockNumber), through: log.blockNumber - 1n };
    placed.push({ log, block });
  }
  return { placed, through };
}

function recordedOf(placed: Placed): Recorded | null {
  const { data, topics } = placed.log;
  try {
    const { args } = decodeEventLog({ abi: RECORDED, data, topics: [RECORDED_AS_BYTES, ...topics.slice(1)] as [Hex, ...Hex[]] });
    const action = ACTIONS[args.action];
    return action === undefined ? null : { ...placed, ...args, action };
  } catch {
    return null;
  }
}

/** The events of each entry together, in the order of their first ones. An event that does not decode stands alone. */
function byEntry(all: readonly Placed[]): Found[] {
  const found: Found[] = [];
  const entries = new Map<string, { events: Events }>();
  for (const placed of all) {
    const event = recordedOf(placed);
    if (event === null) {
      found.push({ undecoded: placed });
      continue;
    }
    const key = [event.author, event.gameId, event.format, event.commitment].join(':');
    const entry = entries.get(key);
    if (entry !== undefined) {
      entry.events.push(event);
      continue;
    }
    const made: { events: Events } = { events: [event] };
    entries.set(key, made);
    found.push(made);
  }
  return found;
}

/** The entrant whose address an author was in a block. */
function entrantOf(entrants: Entrants, author: Address, block: bigint): string | null {
  const row = entrants.find(({ address, first, last }) => getAddress(address) === author && block >= BigInt(first) && (last === null || block <= BigInt(last)));
  return row?.entrant ?? null;
}

const placeOf = ({ log, block }: Placed) => ({ block: named(block), transaction: log.transactionHash, log: log.logIndex.toString() });

function eventRead(event: Recorded): ReadEvent {
  const { action, start, answer, salt } = event;
  const text = answer === NO_ANSWER ? null : textOf(hexToBytes(answer));
  const says = { action, start: start.toString(), answer: text, bytes: text === null && answer !== NO_ANSWER ? answer : null, salt };
  return { ...placeOf(event), says, raw: null };
}

/** One entry as the chain has it, with the name of each thing that is wrong with it. None is dropped. */
async function readOne(on: Checks, found: Found): Promise<ReadEntry> {
  if ('undecoded' in found) {
    const { topics, data } = found.undecoded.log;
    const nothing = { author: null, entrant: null, game: null, format: null, formatId: null, commitment: null, record: null };
    return { ...nothing, faults: ['NOT_DECODED'], events: [{ ...placeOf(found.undecoded), says: null, raw: { topics, data } }] };
  }
  const { events } = found;
  const [{ author, gameId, format, commitment }] = events;
  const [start, number] = await on.node.view<readonly [bigint, number]>(RECORDER_ABI, on.recorder, 'getRecord', [author, gameId, format, commitment], on.at);
  const record = { start, state: RECORD_STATES[number] ?? 'absent' };
  const admitted = events.find(({ action }) => action !== 'reveal');
  const entrant = admitted === undefined ? null : entrantOf(on.entrants, author, admitted.block.number);
  return {
    author,
    entrant,
    game: gameId.toString(),
    format: FORMATS.find((name) => formatId(name) === format) ?? null,
    formatId: format,
    commitment,
    record: { state: record.state, start: start.toString() },
    faults: faultsOf(on, events, record, admitted !== undefined && entrant === null),
    events: events.map(eventRead),
  };
}

/** Whether an event has the answer and the salt that its action has, and no others. */
function hasForm({ action, answer, salt }: Recorded): boolean {
  return (answer === NO_ANSWER) === (action === 'seal') && (salt === zeroHash) === (action !== 'reveal');
}

function faultsOf({ recorder, games, whole }: Checks, events: Events, record: { state: RecordState; start: bigint }, unknownAddress: boolean): EntryFaultName[] {
  const [{ author, gameId, format, commitment }] = events;
  const actions = events.map(({ action }) => action).join(' ');
  const told = events.find(({ action }) => action !== 'seal');
  const entry = told === undefined ? null : readEntry(hexToBytes(told.answer));
  const says = entry === null || typeof entry === 'string' || entry.format !== format ? null : entry;
  const known = FORMATS.some((name) => formatId(name) === format);
  const revealedLater = !whole && actions === 'seal' && record.state === 'opened';
  const wrong: Record<Exclude<EntryFaultName, 'NOT_DECODED'>, boolean> = {
    EVENTS: actions === 'reveal' || !(actions in RECORD_AFTER),
    FORM: !events.every(hasForm),
    COMMITMENT: told !== undefined && commitment !== commitmentOf(recorder, games, told, keccak256(told.answer), told.salt),
    NO_RECORD: (record.state !== RECORD_AFTER[actions] && !revealedLater) || events.some(({ start }) => start !== record.start),
    TIME: events.some(({ action, start, block }) => (action === 'reveal') !== (block.timestamp >= start)),
    UNKNOWN_ADDRESS: unknownAddress,
    UNKNOWN_FORMAT: !known || (told !== undefined && says === null),
    NOT_ITS_AUTHOR: says !== null && says.author !== author,
    NOT_ITS_GAME: says !== null && says.gameId !== gameId,
  };
  return ENTRY_FAULTS.filter((name) => name !== 'NOT_DECODED' && wrong[name]);
}
