import type { Address, Hex } from 'viem';
import type { FormatName } from './entry.js';
import type { BlockNamed } from './pick.js';
import { SEND_ENTRIES } from './words.js';

/** The arguments of `send-entries`: the sender's label, and each entry's file with its signature beside it. */
export interface SendEntriesArgs {
  command: 'send-entries';
  label: string;
  files: readonly string[];
  keystores: string | undefined;
}

/** How a pass of `send-entries` can end, and the exit code of each: `done` came to its end, whatever became of each entry. */
export const SEND_ENTRIES_EXIT = { done: 0, refused: 1, stopped: 2 } as const;

/**
 * Where an entry stands. The first two are proved at a final block. The next pass goes on with `sent` and `waiting`.
 * `not known` is an entry that this pass could not look up: its own file on it cannot be read, or its folder was not.
 */
export type EntryState = 'recorded' | 'not recorded' | 'sent' | 'waiting' | 'not known';

/** One entry's line in the result. */
export interface EntryLine {
  /** The name of the entry's file, without its folder and its ending, or its place where that name is not shown. */
  entry: string;
  state: EntryState;
  /** Why an entry is not further, by name; null for one whose state is proved, and for one that only waits for a final block. */
  reason: string | null;
  author: Address | null;
  game: string | null;
  format: FormatName | null;
  commitment: Hex | null;
  /** The hashes of the transactions that were signed for it, the first one first. */
  transactions: readonly Hex[];
  /** The final block that proves the state, or that shows that the attempt to record the entry is over. */
  block: BlockNamed | null;
}

/** The result of `send-entries`: one line of JSON, with a line in it for every entry that it was given or that earlier passes left. */
export interface SendEntriesResult {
  state: keyof typeof SEND_ENTRIES_EXIT;
  refusal: string | null;
  sender: Address | null;
  /** Whether the pass read its own folder, so that `entries` has a line for everything that earlier passes left there. */
  complete: boolean;
  entries: readonly EntryLine[];
}

/** An entry of which nothing is known but its name. */
export function unread(entry: string, reason: string | null, state: EntryState = 'waiting'): EntryLine {
  return { entry, state, reason, author: null, game: null, format: null, commitment: null, transactions: [], block: null };
}

/** The result of a `send-entries` that can name nothing: each file that it was given has a line, by its place. */
export function sendEntriesUnnamed(refusal: string, files: number): SendEntriesResult {
  const entries = Array.from({ length: files }, (_, at) => unread(SEND_ENTRIES.place(at + 1), refusal, 'not known'));
  return { state: 'stopped', refusal, sender: null, complete: false, entries };
}

/** The result of a `send-entries` that ended before it read its own folder, with nothing sent for the entries of its arguments. */
export function sendEntriesRefused(refusal: string, entries: readonly EntryLine[] = []): SendEntriesResult {
  return { state: 'refused', refusal, sender: null, complete: false, entries };
}

export const sendEntriesLine = (result: SendEntriesResult): string => `${JSON.stringify(result)}\n`;
