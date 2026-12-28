import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { keccak256, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { FORMATS, type FormatName } from './entry.js';
import { ADDRESS, DECIMAL, HASH, makeFolder, readText, writeDurable } from './payout-state.js';

/** The two folders of `send-entries`' own files: the entries that it still has work with, and the ones that are proved. */
export const SEND_FOLDERS = { open: 'open', ended: 'ended' } as const;
/** The file whose lock lets one pass at a time send from the wallet. */
export const SEND_LOCK = 'send-entries.lock';
const ENDING = '.json';

const COUNT = z.number().int().nonnegative();
const RAW = z.string().regex(/^0x([0-9a-f]{2})+$/);
const TRANSACTION = z
  .object({
    sender: ADDRESS,
    hash: HASH,
    raw: RAW,
    nonce: COUNT,
    gas: DECIMAL,
    maxFeePerGas: DECIMAL,
    maxPriorityFeePerGas: DECIMAL,
    /** When it was signed, on this machine's clock, in milliseconds. */
    time: COUNT,
  })
  .strict()
  .refine((t) => keccak256(t.raw as Hex) === t.hash);
const BLOCK = z.object({ number: DECIMAL, hash: HASH, time: DECIMAL }).strict();
const SENDING = z
  .object({
    version: z.literal(1),
    entry: z.string(),
    author: ADDRESS,
    game: DECIMAL,
    format: z.enum(FORMATS),
    commitment: HASH,
    transactions: z.array(TRANSACTION),
    ending: z.object({ state: z.enum(['recorded', 'not recorded']), block: BLOCK }).strict().nullable(),
  })
  .strict();

/** One transaction that was signed for an entry: its signed bytes, so that the same ones can be sent again, and its fee. */
export type SentTransaction = z.infer<typeof TRANSACTION>;

/** What `send-entries` keeps of one entry, in a file of its own that its commitment names. */
export type Sending = z.infer<typeof SENDING>;

/** An entry with nothing signed for it yet. */
export function newSending(entry: string, of: { author: Address; game: bigint; format: FormatName; commitment: Hex }): Sending {
  return { version: 1, entry, author: of.author, game: of.game.toString(), format: of.format, commitment: of.commitment, transactions: [], ending: null };
}

const pathOf = (state: string, folder: keyof typeof SEND_FOLDERS, commitment: string): string => join(state, SEND_FOLDERS[folder], `${commitment}${ENDING}`);

async function readSending(path: string): Promise<Sending | 'unread' | null> {
  const text = await readText(path);
  if (text === null) return null;
  try {
    const read = SENDING.safeParse(JSON.parse(text));
    return read.success ? read.data : 'unread';
  } catch {
    return 'unread';
  }
}

/** Makes the two folders where they are not there. */
export async function makeSendFolders(state: string): Promise<void> {
  for (const folder of Object.values(SEND_FOLDERS)) await makeFolder(join(state, folder));
}

/** The entries that there is still work with, and the names of the files that cannot be read. */
export async function openSendings(state: string): Promise<{ sendings: Sending[]; unread: string[] }> {
  const sendings: Sending[] = [];
  const unread: string[] = [];
  for (const name of (await readdir(join(state, SEND_FOLDERS.open))).filter((file) => file.endsWith(ENDING)).sort()) {
    const read = await readSending(join(state, SEND_FOLDERS.open, name));
    if (read === null) continue;
    if (read === 'unread' || `${read.commitment}${ENDING}` !== name) unread.push(name);
    else sendings.push(read);
  }
  return { sendings, unread };
}

/** An entry whose state is proved and whose transactions are out of the way, or null. */
export async function endedSending(state: string, commitment: Hex): Promise<Sending | null> {
  const read = await readSending(pathOf(state, 'ended', commitment));
  return read === 'unread' || read?.commitment !== commitment || read.ending === null ? null : read;
}

/** Saves an entry that there is still work with, flushed to the disk. */
export async function saveSending(state: string, sending: Sending): Promise<void> {
  await writeDurable(pathOf(state, 'open', sending.commitment), JSON.stringify(sending));
}

/** Moves an entry that there is no more work with: it is saved as ended before it leaves the open ones. */
export async function endSending(state: string, sending: Sending): Promise<void> {
  await writeDurable(pathOf(state, 'ended', sending.commitment), JSON.stringify(sending));
  await rm(pathOf(state, 'open', sending.commitment), { force: true });
}
