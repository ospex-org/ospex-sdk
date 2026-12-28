import type { Address, Hex } from 'viem';
import type { FormatName } from './entry.js';
import type { BlockNamed } from './pick.js';
import type { RecordState } from './recorder.js';

/** The arguments of `read-entries`: the list of entrants, and the first block to read. */
export interface ReadEntriesArgs {
  command: 'read-entries';
  entrants: string;
  from: bigint;
}

/** How a read can end, and the exit code of each: `whole` has every event up to the final block, `incomplete` up to `through`. */
export const READ_ENTRIES_EXIT = { whole: 0, refused: 1, incomplete: 2 } as const;

/** What a call to the recorder did, by the contract's numbers. */
export const ACTIONS = ['open', 'seal', 'reveal'] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * What can be wrong with an entry, in the order that they are given: an event that does not decode; events that are no
 * open, seal, or seal and reveal, as a reveal is whose seal is before the first block read; an answer or a salt that its
 * action does not have; a commitment that is not its answer's; no such record at the final block; an open or a seal at
 * or after the start, or a reveal before it; an author that the list does not have in that block; a format that is not
 * known, or an answer that does not read by it; and an answer that names another author, or another game.
 */
export const ENTRY_FAULTS = [
  'NOT_DECODED',
  'EVENTS',
  'FORM',
  'COMMITMENT',
  'NO_RECORD',
  'TIME',
  'UNKNOWN_ADDRESS',
  'UNKNOWN_FORMAT',
  'NOT_ITS_AUTHOR',
  'NOT_ITS_GAME',
] as const;
export type EntryFaultName = (typeof ENTRY_FAULTS)[number];

/** One event of the recorder, as the chain has it. */
export interface ReadEvent {
  block: BlockNamed;
  transaction: Hex;
  /** The event's place in its block. */
  log: string;
  /** What the event says, or null when it does not decode. */
  says: {
    action: Action;
    /** The game's start that was saved with the entry, in seconds. */
    start: string;
    /** The answer as text, or null where there is none or its bytes are not UTF-8 text. */
    answer: string | null;
    /** The answer's bytes where they are not UTF-8 text. */
    bytes: Hex | null;
    salt: Hex;
  } | null;
  /** The event's own topics and data when it does not decode. */
  raw: { topics: readonly Hex[]; data: Hex } | null;
}

/** One entry: every event that was read of one author, game, format and commitment. A seal and its reveal are one. */
export interface ReadEntry {
  author: Address | null;
  /** The entrant whose address the author was in the block of the open or the seal, by the list. */
  entrant: string | null;
  game: string | null;
  /** The format's name, or null for one that this version does not know. */
  format: FormatName | null;
  formatId: Hex | null;
  commitment: Hex | null;
  /** What the recorder says of the entry at the final block. */
  record: { state: RecordState; start: string } | null;
  faults: readonly EntryFaultName[];
  events: readonly ReadEvent[];
}

/** The result of `read-entries`: one line of JSON. */
export interface ReadEntriesResult {
  state: keyof typeof READ_ENTRIES_EXIT;
  refusal: string | null;
  recorder: Address | null;
  /** The first block that was read. A read that starts at the last one's `through` shows by its hash that the block still stands. */
  from: BlockNamed | null;
  /** The last block up to which every event was read. Null when none was. */
  through: BlockNamed | null;
  entries: readonly ReadEntry[];
}

/** The result of a `read-entries` that gives no entries. */
export function readEntriesRefused(refusal: string): ReadEntriesResult {
  return { state: 'refused', refusal, recorder: null, from: null, through: null, entries: [] };
}

/** One unit of a text as JSON's own escape. */
const escaped = (unit: string): string => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`;

/** The result as one line of ASCII: a stranger's answer can hold characters that end a line or steer a terminal. */
export const readEntriesLine = (result: ReadEntriesResult): string => `${JSON.stringify(result).replace(/[^ -~]/g, escaped)}\n`;
