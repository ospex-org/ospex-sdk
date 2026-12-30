import { readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { keccak256, stringToBytes, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { readEntry, type Entry } from './entry.js';
import { AUTHORIZATION, authorizationOver, readSent, type Authorization, type Sent } from './open-for.js';
import { HASH, makeFolder, placeOf, readText, syncFolder, writeDurable } from './payout-state.js';

/**
 * The two folders of `send-entries`' own files: the entries that it still has work with, and the ones that are proved.
 * One whose end went out in one line so far is in both.
 */
export const SEND_FOLDERS = { open: 'open', ended: 'ended' } as const;
/** The file whose lock lets one pass at a time send from the wallet. */
export const SEND_LOCK = 'send-entries.lock';
/** The one form of an entry's name: its entrant, its game's number and its market. */
export const ENTRY_NAME = /^[a-z0-9-]{1,64}\.[1-9][0-9]{0,77}\.(?:moneyline|spread|total)$/;
const ENDING = '.json';
const VERSION = 1;

const SENDING = z
  .object({
    version: z.literal(VERSION),
    name: z.string().regex(ENTRY_NAME).nullable(),
    answer: z.string(),
    signed: AUTHORIZATION.strict().nullable(),
    transactions: z.array(z.string().regex(/^0x([0-9a-f]{2})+$/)),
  })
  .strict();

/** The one thing that says whose a file is, whatever else is in it. */
const BYTES = SENDING.pick({ answer: true }).strip();

/**
 * What `send-entries` keeps of one entry, in a file of its own that the hash of the entry's bytes names. The file holds
 * those bytes, the author's signature and each signed transaction: whatever else is known of them is read from them.
 */
export interface Sending {
  /** The name of the entry's file when it was first given, without its folder and its ending, or what stands for a name that is not shown: that is not saved. */
  name: string;
  entry: Entry;
  /** The author's signature that the entry's next transaction carries, or null where none was given. */
  signed: Authorization | null;
  /** Each transaction that was signed for it, the first one first. */
  sent: readonly Sent[];
}

/** One of these files that cannot be used. */
export interface Unread {
  /** Its name, without the ending where it has the one of these files. */
  file: string;
  /** The hashes of the entries that it holds back: the one that it is named by, and the one whose bytes can be read in it. */
  holds: readonly string[];
}

/** The hash of an entry's bytes, which names its file. */
export const entryId = ({ answer }: Pick<Entry, 'answer'>): Hex => keccak256(stringToBytes(answer));

const pathOf = (state: string, folder: keyof typeof SEND_FOLDERS, id: string): string => join(state, SEND_FOLDERS[folder], `${id}${ENDING}`);

/** Where the file on an entry that there is still work with is, from the pass's folder on. */
export const openFile = (entry: Entry): string => `${SEND_FOLDERS.open}/${entryId(entry)}${ENDING}`;

function fileText({ name, entry, signed, sent }: Sending): string {
  const held: z.infer<typeof SENDING> = {
    version: VERSION,
    name: ENTRY_NAME.test(name) ? name : null,
    answer: entry.answer,
    signed: signed === null ? null : { expiry: signed.expiry.toString(), signature: signed.signature },
    transactions: sent.map(({ serialized }) => serialized),
  };
  return JSON.stringify(held);
}

/**
 * One of the files, or null where there is none. It cannot be used unless its bytes are the entry that its name is the
 * hash of, its signature is that entry's author's, and each of its transactions is the `openFor` of that entry.
 */
async function readSending(path: string, recorder: Address): Promise<Sending | Unread | null> {
  const file = basename(path);
  const named = file.endsWith(ENDING) ? file.slice(0, -ENDING.length) : null;
  let unread: Unread = { file: named ?? file, holds: named === null ? [] : [named] };
  try {
    const text = await readText(path);
    if (text === null) return null;
    const json: unknown = JSON.parse(text);
    const entry = readEntry(Buffer.from(BYTES.parse(json).answer, 'utf8'));
    if (typeof entry === 'string') return unread;
    const id = entryId(entry);
    unread = { ...unread, holds: [...unread.holds, id] };
    const { name, signed: held, transactions } = SENDING.parse(json);
    if (id !== named) return unread;
    const signed = held === null ? null : await authorizationOver(recorder, entry, held);
    if (held !== null && signed === null) return unread;
    const sent: Sent[] = [];
    for (const raw of transactions) {
      const read = await readSent(raw as Hex, recorder, entry);
      if (read === null) return unread;
      sent.push(read);
    }
    return { name: name ?? '', entry, signed, sent };
  } catch {
    return unread;
  }
}

/** Whether a name is the one that a new file on an entry has until it is in its place. */
function isTemporary(name: string): boolean {
  const place = placeOf(name);
  return place !== null && place.endsWith(ENDING) && HASH.safeParse(place.slice(0, -ENDING.length)).success;
}

/** Whether what was read of a file is that it cannot be used. */
export const isUnread = (read: Sending | Unread): read is Unread => 'holds' in read;

/** Makes the two folders where they are not there, and flushes their names to the disk. */
export async function makeSendFolders(state: string): Promise<void> {
  for (const folder of Object.values(SEND_FOLDERS)) await makeFolder(join(state, folder));
  await syncFolder(state);
}

/**
 * The entries that there is still work with, and the files among theirs that cannot be used. A file with another ending
 * counts only where it holds an entry's bytes, and one that a stop left before it was in its place does not count.
 */
export async function openSendings(state: string, recorder: Address): Promise<{ sendings: Sending[]; unread: Unread[] }> {
  const sendings: Sending[] = [];
  const unread: Unread[] = [];
  for (const file of (await readdir(join(state, SEND_FOLDERS.open))).filter((name) => !isTemporary(name)).sort()) {
    const read = await readSending(join(state, SEND_FOLDERS.open, file), recorder);
    if (read === null) continue;
    if (!isUnread(read)) sendings.push(read);
    else if (read.holds.length > 0) unread.push(read);
  }
  return { sendings, unread };
}

/** The file on an entry that an earlier pass proved, or null where there is none. */
export function endedSending(state: string, id: Hex, recorder: Address): Promise<Sending | Unread | null> {
  return readSending(pathOf(state, 'ended', id), recorder);
}

/** Saves an entry that there is still work with, flushed to the disk. */
export async function saveSending(state: string, sending: Sending): Promise<void> {
  await writeDurable(pathOf(state, 'open', entryId(sending.entry)), fileText(sending));
}

/** Saves an entry among the proved ones, flushed to the disk. Its file among the open ones stays. */
export async function saveEnded(state: string, sending: Sending): Promise<void> {
  await writeDurable(pathOf(state, 'ended', entryId(sending.entry)), fileText(sending));
}

/** Takes an entry out of the open ones. */
export async function leaveOpen(state: string, { entry }: Sending): Promise<void> {
  await rm(pathOf(state, 'open', entryId(entry)), { force: true });
}

/** Puts an entry back among the open ones alone, flushed to the disk: it is saved there before it leaves the proved ones. */
export async function reopenSending(state: string, sending: Sending): Promise<void> {
  await saveSending(state, sending);
  await rm(pathOf(state, 'ended', entryId(sending.entry)), { force: true });
  await syncFolder(join(state, SEND_FOLDERS.ended));
}
