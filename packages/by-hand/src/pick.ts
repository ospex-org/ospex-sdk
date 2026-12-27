import type { Hex } from 'viem';
import type { Short } from './context.js';
import { MAX_LINE_TICKS, MONEYLINE_LINE } from './set.js';

/** The three markets, and the two sides of each: side A of the contract first, then side B. */
export const MARKET_SIDES = {
  moneyline: ['home', 'away'],
  spread: ['home', 'away'],
  total: ['over', 'under'],
} as const;

export type MarketName = keyof typeof MARKET_SIDES;
export type SideName = (typeof MARKET_SIDES)[MarketName][number];

/** What `take` is asked to bet on: the account is the keystore's. */
export interface Pick {
  game: bigint;
  market: MarketName;
  side: SideName;
  lineTicks: number;
  stake: bigint;
}

/** The arguments of `take`. */
export interface TakeArgs extends Pick {
  command: 'take';
  label: string;
  decision: string;
  keystores: string | undefined;
}

/** The arguments of `take --init`: whose key and password file to make. */
export interface TakeInitArgs {
  command: 'take --init';
  label: string;
  keystores: string | undefined;
}

/** A decision's name: it names a file, so only these characters. */
export const DECISION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const LINE = /^-?[0-9]{1,7}$/;

export const isMarket = (text: string | undefined): text is MarketName => text !== undefined && Object.hasOwn(MARKET_SIDES, text);

/** The side as typed, when it is one of the market's two. */
export function sideOf(market: MarketName, text: string | undefined): SideName | null {
  return MARKET_SIDES[market].find((side) => side === text) ?? null;
}

/** The contract's number for a side: 0 for home and over, 1 for away and under. */
export function positionOf(market: MarketName, side: SideName): 0 | 1 {
  return side === MARKET_SIDES[market][0] ? 0 : 1;
}

/**
 * The line in tenths as typed: the home team's handicap for a spread, the total for a total, which is never below
 * zero. A moneyline has none, so it takes none. Null for anything the market does not take.
 */
export function lineOf(market: MarketName, text: string | undefined): number | null {
  if (market === 'moneyline') return text === undefined ? MONEYLINE_LINE : null;
  if (text === undefined || !LINE.test(text)) return null;
  const line = Number.parseInt(text, 10);
  if (Math.abs(line) > MAX_LINE_TICKS || (market === 'total' && line < 0)) return null;
  return line === 0 ? 0 : line;
}

/** How a run can end, and the exit code of each. */
export const TAKE_EXIT = { filled: 0, refused: 1, 'not filled': 1, 'no quote': 1, started: 1, 'not known': 2 } as const;
export type TakeState = keyof typeof TAKE_EXIT;

/** A block as the result and the record name it. */
export interface BlockNamed {
  number: string;
  hash: string;
  time: string;
}

/** One Cross that filled the order: its transaction, its block, what it put at risk and what that wins. */
export interface CrossNamed {
  transaction: string;
  block: BlockNamed;
  filled: string;
  wins: string;
}

/** The result: every amount in units of 0.000001 USDC, every block time in seconds, every step's time in UTC, and `odds` the decimal odds of all that filled, rounded down. */
export interface TakeResult {
  state: TakeState;
  refusal: string | null;
  short: readonly Short[];
  decision: string | null;
  account: string | null;
  game: string | null;
  market: MarketName | null;
  side: SideName | null;
  lineTicks: number | null;
  stake: string | null;
  order: { hash: Hex; oddsTick: number; minFill: string; expiry: string; block: BlockNamed } | null;
  quote: { hash: string; oddsTick: number; payable: string; block: BlockNamed } | null;
  filled: string | null;
  wins: string | null;
  odds: string | null;
  crosses: readonly CrossNamed[];
  final: BlockNamed | null;
  start: string | null;
  times: Readonly<Record<string, string>>;
}

/** A result that names nothing but how the run ended. */
export function bareResult(state: TakeState, refusal: string | null): TakeResult {
  return {
    state,
    refusal,
    short: [],
    decision: null,
    account: null,
    game: null,
    market: null,
    side: null,
    lineTicks: null,
    stake: null,
    order: null,
    quote: null,
    filled: null,
    wins: null,
    odds: null,
    crosses: [],
    final: null,
    start: null,
    times: {},
  };
}

/** How `take --init` can end, and the exit code of each. */
export const TAKE_INIT_EXIT = { made: 0, refused: 1 } as const;

/** The result of `take --init`: `refusal` is a name, and `address` is null unless the key was made and opened again. */
export interface TakeInitResult {
  state: keyof typeof TAKE_INIT_EXIT;
  refusal: string | null;
  label: string | null;
  address: string | null;
}

/** The result of a `take --init` that refused, with its label where the arguments gave a good one. */
export const initRefused = (refusal: string, label: string | null = null): TakeInitResult => ({ state: 'refused', refusal, label, address: null });

export const resultLine = (result: TakeResult | TakeInitResult): string => `${JSON.stringify(result)}\n`;

/** The refusal's name for an error `take` has no other name for. */
export const UNEXPECTED = 'UNEXPECTED';
