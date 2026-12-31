// `stop <label> <hash>`: takes one of the account's own quotes off this courier's book. It does not cancel the quote
// on the chain. The stop is signed under the courier's own domain, recovered with this tool's own copy of its type,
// and the answer must name the account and exactly the one hash asked for.

import { signStop, type OspexOrder } from '@ospex/rules';
import { getAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { Halt, type Context, type RunState } from './context.js';
import { CourierUnreadable, ROUTES } from './courier.js';
import { readIdentity } from './game.js';
import type { Args } from './main.js';
import { openSigning } from './main.js';
import { hashOf, isChainSignature, readOrderShape } from './order.js';
import { bettorPrice } from './price.js';
import { promptYes } from './prompt.js';
import { dayTime, noteProse, say, usdc } from './render.js';
import { CHAIN_ID } from './set.js';
import * as W from './words.js';

type StopArgs = Extract<Args, { command: 'stop' }>;

/** The stop's type, this tool's own copy of the courier's STOP_TYPES. */
export const STOP_TYPES = {
  OspexStop: [
    { name: 'account', type: 'address' },
    { name: 'orderHashes', type: 'bytes32[]' },
  ],
} as const;

export function stopDomain(relay: Address) {
  return { name: 'Ospex Courier', version: '1', chainId: CHAIN_ID, verifyingContract: getAddress(relay) } as const;
}

/** The POST body of a stop: exactly the account, the order hashes in order, and the signature. */
export function stopBody(account: Address, orderHashes: readonly Hex[], signature: Hex): string {
  return JSON.stringify({ account, orderHashes, signature });
}

/** The signer of a stop, or null where none recovers in the chain's form. */
export async function stopSigner(account: Address, orderHashes: readonly Hex[], signature: Hex, relay: Address): Promise<Address | null> {
  if (!isChainSignature(signature)) return null;
  try {
    return getAddress(
      await recoverTypedDataAddress({ domain: stopDomain(relay), types: STOP_TYPES, primaryType: 'OspexStop', message: { account, orderHashes }, signature }),
    );
  } catch {
    return null;
  }
}

/** The latest end a date can show: JavaScript's last date, in seconds. */
const LAST_SHOWN_TIME = 8_640_000_000_000n;

/** The ten fields' hash under the matching contract, or null for fields the rules package refuses. */
function rehash(order: OspexOrder, matching: Address): Hex | null {
  try {
    return hashOf(order, matching);
  } catch {
    return null;
  }
}

export async function stop(ctx: Context, run: RunState, args: StopArgs): Promise<number> {
  const { node, courier, set, key, secrets } = await openSigning(ctx, args.label, args.keystores);
  const hash = args.hash;

  const record = await courier.record(hash);
  if (record === null) {
    say(ctx, W.R3(hash));
    return 1;
  }
  if (record.orderHash !== hash) {
    say(ctx, W.X4(hash));
    return 2;
  }
  run.knownHash = hash;
  const order = readOrderShape(record.order);
  if (record.role !== 'rest' || order === null || getAddress(order.account) !== key.address) {
    say(ctx, W.T6(args.label));
    return 1;
  }
  // Before anything is shown: fields the rules package refuses, or an end no date can show, are not read.
  const recomputed = rehash(order, set.matching);
  if (recomputed === null || order.expiry > LAST_SHOWN_TIME) throw new CourierUnreadable(ROUTES.record);
  // The fields shown must be the fields of the hash the stop names.
  if (recomputed.toLowerCase() !== hash.toLowerCase()) {
    say(ctx, W.X4(hash));
    return 2;
  }
  // This tool's quotes are moneyline quotes at a line of 0, and T2 shows only those.
  if (getAddress(order.scorer) !== set.moneyline || order.lineTicks !== 0) {
    say(ctx, W.T8);
    return 1;
  }
  if (record.prose) noteProse(ctx, run);

  // The quote holds one side; the bet it offers is the other team's.
  const names = await readIdentity(ctx, node, set, order.gameId, 'latest', secrets);
  const offered = order.positionType === 0 ? names.away : names.home;
  say(ctx, '');
  say(ctx, W.T1);
  say(ctx, W.T2(hash, offered, bettorPrice(order.oddsTick, args.odds), usdc(order.riskAmount), dayTime(ctx, order.expiry)));
  say(ctx, W.T3);
  if (!(await promptYes(ctx, ctx.stdout, W.T4))) {
    say(ctx, W.Q11);
    throw new Halt(1);
  }

  ctx.trace?.('sign');
  const orderHashes = [hash] as const;
  const signature = await signStop(key.address, orderHashes, CHAIN_ID, set.relay, key.typed);
  if ((await stopSigner(key.address, orderHashes, signature, set.relay)) !== key.address) {
    say(ctx, W.X7);
    throw new Halt(1);
  }

  ctx.trace?.('post');
  const answer = await courier.postStop(stopBody(key.address, orderHashes, signature), orderHashes.length);
  switch (answer.kind) {
    case 'none':
      say(ctx, W.T7(hash));
      return 2;
    case 'over':
      say(ctx, W.X11(ROUTES.stop, answer.over));
      say(ctx, W.T9(hash));
      return 2;
    case 'unreadable':
    case 'unknown code':
      say(ctx, W.X6('POST /v1/stops'));
      say(ctx, W.X6Read(hash));
      return 2;
    case 'refusal':
      say(ctx, W.T5Refused(answer.code));
      if (answer.prose) noteProse(ctx, run);
      return 1;
    case 'answer':
      break;
  }
  const only = answer.results[0];
  if (answer.account !== key.address || answer.results.length !== 1 || only === undefined || only.orderHash !== hash) {
    say(ctx, W.X4(hash));
    return 2;
  }
  if (only.prose) noteProse(ctx, run);
  if (only.status === 'stopped' || only.status === 'already stopped') {
    say(ctx, W.T5Posted(only.status));
    if (only.handOff) say(ctx, W.T5HandOff);
    return 0;
  }
  if (only.status === 'refused' && only.code !== undefined && W.KNOWN_CODES.has(only.code)) {
    say(ctx, W.T5Refused(only.code));
    return 1;
  }
  say(ctx, W.X6('POST /v1/stops'));
  say(ctx, W.X6Read(hash));
  return 2;
}
