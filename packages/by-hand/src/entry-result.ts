import type { Address, Hex } from 'viem';
import type { FormatName } from './entry.js';
import type { BlockNamed } from './pick.js';

/** The arguments of `sign-entry`: the entry's file is the one place that its format, its game and its author come from. */
export interface SignEntryArgs {
  command: 'sign-entry';
  label: string;
  file: string;
  keystores: string | undefined;
}

/** How `sign-entry` can end, and the exit code of each. */
export const SIGN_ENTRY_EXIT = { signed: 0, refused: 1 } as const;

/** The result of `sign-entry`: what was signed, or a refusal's name with everything else null. */
export interface SignEntryResult {
  state: keyof typeof SIGN_ENTRY_EXIT;
  refusal: string | null;
  author: Address | null;
  game: string | null;
  format: FormatName | null;
  commitment: Hex | null;
  /** The game's start, in seconds: the signature is good before it. It is no part of the entry. */
  expiry: string | null;
  signature: Hex | null;
  /** The block that the start was read at. */
  block: BlockNamed | null;
}

/** The result of a `sign-entry` that signed nothing. */
export function signEntryRefused(refusal: string): SignEntryResult {
  return { state: 'refused', refusal, author: null, game: null, format: null, commitment: null, expiry: null, signature: null, block: null };
}

export const signEntryLine = (result: SignEntryResult): string => `${JSON.stringify(result)}\n`;
