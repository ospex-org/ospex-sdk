import { getAddress, keccak256, stringToBytes, type Hex } from 'viem';
import { z } from 'zod';
import { MAX_ANSWER_BYTES, type OpenEntry } from './recorder.js';

/** The names of the formats that an entry can have. */
export const FORMATS = ['ospex.model-pick.v1', 'ospex.rule-pick.v1', 'ospex.person-pick.v1'] as const;
export type FormatName = (typeof FORMATS)[number];

/** The id that the recorder takes for a format: the Keccak-256 of its name. */
export const formatId = (name: FormatName): Hex => keccak256(stringToBytes(name));

/** What an entry's bytes say of the envelope that the recorder keeps them in. */
export interface Entry extends OpenEntry {
  name: FormatName;
}

/** Why bytes are not an entry that can be signed. */
export type EntryFault = 'ENTRY_SIZE' | 'ENTRY_TEXT' | 'ENTRY_FORM' | 'UNKNOWN_FORMAT';

/** An address in lower case, as an entry and the list of entrants write one. */
export const LOWER_CASE_ADDRESS = /^0x[0-9a-f]{40}$/;
const ENVELOPE = z.object({
  format: z.string(),
  game: z.object({ id: z.number().int().positive().safe() }),
  author: z.string().regex(LOWER_CASE_ADDRESS),
});

const isFormat = (name: string): name is FormatName => FORMATS.some((known) => known === name);

/** The bytes as text, when that text's UTF-8 is the same bytes: null for any other, and for bytes that start with a byte-order mark. */
export function textOf(bytes: Uint8Array): string | null {
  const text = new TextDecoder('utf-8').decode(bytes);
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
}

/** An entry's envelope, read from its bytes and from nowhere else, or why they give none. The rest of the format is not checked here. */
export function readEntry(bytes: Uint8Array): Entry | EntryFault {
  if (bytes.length === 0 || bytes.length > MAX_ANSWER_BYTES) return 'ENTRY_SIZE';
  const answer = textOf(bytes);
  if (answer === null) return 'ENTRY_TEXT';
  let json: unknown;
  try {
    json = JSON.parse(answer);
  } catch {
    return 'ENTRY_FORM';
  }
  const read = ENVELOPE.safeParse(json);
  if (!read.success) return 'ENTRY_FORM';
  const { format, game, author } = read.data;
  if (!isFormat(format)) return 'UNKNOWN_FORMAT';
  return { name: format, author: getAddress(author), gameId: BigInt(game.id), format: formatId(format), answer };
}

/** One string of a JSON text, in its quotes. */
const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

/** An entry as it stands, and each name and string in it with its escapes read, a name that is there twice included. */
export function readableTexts(answer: string): string[] {
  return [answer, ...(answer.match(JSON_STRING) ?? []).map((quoted) => String(JSON.parse(quoted)))];
}
