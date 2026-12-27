import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OspexOrder } from '@ospex/rules';
import { getAddress } from 'viem';
import { z } from 'zod';
import { Unexpected } from './chain.js';
import { guardLine } from './headless.js';
import { hashOf, orderDomain, readOrderShape } from './order.js';
import { ADDRESS, DECIMAL, HASH, readText, writeDurable } from './payout-state.js';
import type { Protected } from './render.js';
import { DECISION, MARKET_SIDES, positionOf, type MarketName, type SideName } from './pick.js';

const FORMAT = 1;
const RECORD_PREFIX = 'decision-';
const RECORD_SUFFIX = '.json';

const CONTRACT = ADDRESS.transform((text) => getAddress(text));
const NAMED_BLOCK = z.object({ number: DECIMAL, hash: HASH, time: DECIMAL }).strict();
const OUTCOME = z.discriminatedUnion('state', [
  z.object({ state: z.literal('filled'), filled: DECIMAL, wins: DECIMAL, crosses: z.array(z.object({ transaction: HASH, block: NAMED_BLOCK, filled: DECIMAL, wins: DECIMAL }).strict()).min(1), final: NAMED_BLOCK }).strict(),
  z.object({ state: z.literal('unfilled'), final: NAMED_BLOCK }).strict(),
]);
const ENTRY = z
  .object({
    order: z.record(z.unknown()).refine((order) => readOrderShape(order) !== null),
    domain: z.object({ name: z.string(), version: z.string(), chainId: z.number().int(), verifyingContract: CONTRACT }).strict(),
    markets: CONTRACT,
    hash: HASH,
    quote: z.object({ hash: HASH, oddsTick: z.number().int(), payable: DECIMAL, block: NAMED_BLOCK }).strict(),
    block: NAMED_BLOCK,
    start: DECIMAL,
    times: z.record(z.string()),
    refusal: z.string().nullable(),
    seen: z.object({ filled: DECIMAL, final: NAMED_BLOCK }).strict().nullable(),
    outcome: OUTCOME.nullable(),
    told: z.boolean(),
  })
  .strict();
const RECORD = z
  .object({
    format: z.literal(FORMAT),
    decision: z.string().regex(DECISION),
    account: ADDRESS,
    game: DECIMAL,
    market: z.enum(Object.keys(MARKET_SIDES) as [MarketName, ...MarketName[]]),
    side: z.enum([...new Set(Object.values(MARKET_SIDES).flat())] as [SideName, ...SideName[]]),
    lineTicks: z.number().int(),
    stake: DECIMAL,
    orders: z.array(ENTRY),
  })
  .strict();

export type TakeOutcome = z.infer<typeof OUTCOME>;
/**
 * One order of a decision: its ten fields, the domain it is signed under and the markets contract that numbers its
 * market, then what is known of it. `seen` is the first fill a final block showed, `outcome` its proved ending, and
 * `told` whether the line that says that ending was written.
 */
export type TakeEntry = z.infer<typeof ENTRY>;
export type TakeRecord = z.infer<typeof RECORD>;

/** The record of a decision with no order yet. */
export function newRecord(pick: Omit<TakeRecord, 'format' | 'orders'>): TakeRecord {
  return { format: FORMAT, ...pick, orders: [] };
}

/** A record with an order's entry replaced, or added when the record does not hold that order. */
export function withEntry(record: TakeRecord, entry: TakeEntry): TakeRecord {
  const held = record.orders.some((e) => e.hash === entry.hash);
  return { ...record, orders: held ? record.orders.map((e) => (e.hash === entry.hash ? entry : e)) : [...record.orders, entry] };
}

/** Whether a record is of this account and this pick. */
export function samePick(a: TakeRecord, b: TakeRecord): boolean {
  return a.decision === b.decision && a.account === b.account && a.game === b.game && a.market === b.market && a.side === b.side && a.lineTicks === b.lineTicks && a.stake === b.stake;
}

/** Whether an order's fields are the pick its record names. */
function isPick(order: OspexOrder, record: TakeRecord): boolean {
  return order.account === record.account && order.gameId.toString() === record.game && order.positionType === positionOf(record.market, record.side) && order.lineTicks === record.lineTicks && order.riskAmount.toString() === record.stake;
}

/** The ten fields of a recorded order; null when they are not its record's pick, or do not give its hash under its domain. */
export function recordedOrder(record: TakeRecord, entry: TakeEntry): OspexOrder | null {
  try {
    const order = readOrderShape(entry.order);
    const { name, version, chainId, verifyingContract } = entry.domain;
    const ours = orderDomain(verifyingContract);
    if (order === null || !isPick(order, record) || name !== ours.name || version !== ours.version || chainId !== ours.chainId) return null;
    return hashOf(order, verifyingContract).toLowerCase() === entry.hash ? order : null;
  } catch {
    return null;
  }
}

const nameOf = (decision: string): string => `${RECORD_PREFIX}${decision}${RECORD_SUFFIX}`;
const pathOf = (folder: string, decision: string): string => join(folder, nameOf(decision));

/** A decision's record; null when it has none, and 'unread' when its file is not one this tool can read. */
export async function readRecordOf(folder: string, decision: string): Promise<TakeRecord | null | 'unread'> {
  try {
    const text = await readText(pathOf(folder, decision));
    if (text === null) return null;
    const read = RECORD.safeParse(JSON.parse(text));
    return read.success ? read.data : 'unread';
  } catch {
    return 'unread';
  }
}

/** Saves a record for good: on the disk, under its name, before this returns. One that readRecordOf would not read back is never written. */
export async function saveRecord(folder: string, record: TakeRecord, secrets: Protected): Promise<void> {
  const text = `${JSON.stringify(record)}\n`;
  if (!RECORD.safeParse(JSON.parse(text)).success) throw new Unexpected('decision record');
  guardLine(secrets, text);
  await writeDurable(pathOf(folder, record.decision), text);
}

/** Whether another decision's record already names this order: two decisions never share one bet. */
export async function namedElsewhere(folder: string, decision: string, hash: string): Promise<boolean> {
  for (const name of await readdir(folder)) {
    if (!name.startsWith(RECORD_PREFIX) || !name.endsWith(RECORD_SUFFIX) || name === nameOf(decision)) continue;
    if ((await readFile(join(folder, name), 'utf8')).includes(hash)) return true;
  }
  return false;
}
