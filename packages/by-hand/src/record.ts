// `record <hash>`: read-only. It reads the courier's record of one order and prints its checked fields. It never
// signs, and it never gives permission to replace a bet: that is only ever proved inside the bet's own run.

import type { Hex } from 'viem';
import { betEnd, changeKey, changeLine } from './bet.js';
import { pause, Unexpected } from './chain.js';
import type { Context, RunState } from './context.js';
import type { OrderRecord } from './courier.js';
import type { Args } from './main.js';
import { openCourier } from './main.js';
import type { OspexOrder } from '@ospex/rules';
import { readOrderShape, sameOrder } from './order.js';
import { noteProse, say } from './render.js';
import * as W from './words.js';

type RecordArgs = Extract<Args, { command: 'record' }>;

/**
 * The record must name the hash asked for and hold an order this tool can read; on a later read, the same role and
 * the same ten fields as the first.
 */
function checked(ctx: Context, record: OrderRecord, hash: Hex, first?: { role: string; order: OspexOrder }): OspexOrder | null {
  if (record.orderHash !== hash.toLowerCase()) {
    say(ctx, W.X4(hash));
    return null;
  }
  const order = readOrderShape(record.order);
  if (order === null) {
    say(ctx, W.X6('GET /v1/orders/{hash}'));
    say(ctx, W.X6Read(hash));
    return null;
  }
  if (first !== undefined && (record.role !== first.role || !sameOrder(order, first.order))) {
    say(ctx, W.X4(hash));
    return null;
  }
  return order;
}

export async function record(ctx: Context, run: RunState, args: RecordArgs): Promise<number> {
  const courier = openCourier(ctx);
  run.knownHash = args.hash;
  const first = await courier.record(args.hash);
  if (first === null) {
    say(ctx, W.R3(args.hash));
    return 1;
  }
  const order = checked(ctx, first, args.hash);
  if (order === null) return 2;
  say(ctx, W.R1(args.hash, first.role === 'take' ? 'bet' : 'quote', order.gameId.toString(), first.state));
  if (first.prose) noteProse(ctx, run);
  if (!args.follow) return 0;

  run.following = true;
  let last = changeKey(first);
  let current = first;
  for (;;) {
    if (current.role === 'rest' && current.ended !== null) {
      say(ctx, W.R2(current.state));
      return 0;
    }
    if (current.role === 'take') {
      const end = betEnd(current.state);
      if (end === 'unknown') {
        say(ctx, W.B19(args.hash));
        return 2;
      }
      if (end !== null) {
        say(ctx, W.R2(current.state));
        return end === 'confirmed' ? 0 : 1;
      }
    }
    await pause(ctx, 2000);
    const next = await courier.record(args.hash);
    if (next === null) throw new Unexpected('the record is gone');
    if (checked(ctx, next, args.hash, { role: first.role, order }) === null) return 2;
    if (next.prose) noteProse(ctx, run);
    const key = changeKey(next);
    if (key !== last) {
      say(ctx, changeLine(ctx, next));
      last = key;
    }
    current = next;
  }
}
