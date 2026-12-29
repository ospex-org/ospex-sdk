import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { keccak256, stringToBytes, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { readEntry, type Entry } from './entry.js';
import { AUTHORIZATION, authorizationOver, readSent, type Authorization, type Sent } from './open-for.js';
import { makeFolder, readText, syncFolder, writeDurable } from './payout-state.js';

/** The two folders of `send-entries`' own files: the entries that it still has work with, and the ones that are proved. */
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

/** The hash of an entry's bytes, which names its file. */
export const entryId = ({ answer }: Pick<Entry, 'answer'>): Hex => keccak256(stringToBytes(answer));

const pathOf = (state: string, folder: keyof typeof SEND_FOLDERS, id: string): string => join(state, SEND_FOLDERS[folder], `${id}${ENDING}`);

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
 * One of the files, or null where there is none. It is `unread` unless its bytes are the entry that its name is the
 * hash of, its signature is that entry's author's, and each of its transactions is the `openFor` of that entry.
 */
async function readSending(path: string, id: string, recorder: Address): Promise<Sending | 'unread' | null> {
  try {
    const text = await readText(path);
    if (text === null) return null;
    const { name, answer, signed: held, transactions } = SENDING.parse(JSON.parse(text));
    const entry = readEntry(Buffer.from(answer, 'utf8'));
    if (typeof entry === 'string' || entryId(entry) !== id) return 'unread';
    const signed = held === null ? null : await authorizationOver(recorder, entry, held);
    if (held !== null && signed === null) return 'unread';
    const sent: Sent[] = [];
    for (const raw of transactions) {
      const read = await readSent(raw as Hex, recorder, entry);
      if (read === null) return 'unread';
      sent.push(read);
    }
    return { name: name ?? '', entry, signed, sent };
  } catch {
    return 'unread';
  }
}

/** Makes the two folders where they are not there, and flushes their names to the disk. */
export async function makeSendFolders(state: string): Promise<void> {
  for (const folder of Object.values(SEND_FOLDERS)) await makeFolder(join(state, folder));
  await syncFolder(state);
}

/** The entries that there is still work with, and the names, without their ending, of the files that cannot be read. */
export async function openSendings(state: string, recorder: Address): Promise<{ sendings: Sending[]; unread: string[] }> {
  const sendings: Sending[] = [];
  const unread: string[] = [];
  for (const file of (await readdir(join(state, SEND_FOLDERS.open))).filter((name) => name.endsWith(ENDING)).sort()) {
    const id = file.slice(0, -ENDING.length);
    const read = await readSending(join(state, SEND_FOLDERS.open, file), id, recorder);
    if (read === 'unread') unread.push(id);
    else if (read !== null) sendings.push(read);
  }
  return { sendings, unread };
}

/** The file on an entry that an earlier pass proved, or null where there is none. */
export function endedSending(state: string, id: Hex, recorder: Address): Promise<Sending | 'unread' | null> {
  return readSending(pathOf(state, 'ended', id), id, recorder);
}

/** Saves an entry that there is still work with, flushed to the disk. */
export async function saveSending(state: string, sending: Sending): Promise<void> {
  await writeDurable(pathOf(state, 'open', entryId(sending.entry)), fileText(sending));
}

/** Moves an entry that there is no more work with: it is saved as ended before it leaves the open ones. */
export async function endSending(state: string, sending: Sending): Promise<void> {
  const id = entryId(sending.entry);
  await writeDurable(pathOf(state, 'ended', id), fileText(sending));
  await rm(pathOf(state, 'open', id), { force: true });
}
