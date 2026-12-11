import { decodeEventLog, decodeFunctionData, encodeFunctionData, getAddress, type Address } from 'viem';
import type { Log } from './chain.js';
import { MARKETS_ABI, POSITIONS_ABI, TRANSFER_ABI, type BettingSet } from './set.js';
import type { Call } from './transaction.js';

/** settleMarket(marketId) on the verified set's markets contract, and the check of a signed calldata against it. */
export function settleCall(set: Pick<BettingSet, 'markets'>, market: bigint): Call {
  return {
    to: set.markets,
    data: encodeFunctionData({ abi: MARKETS_ABI, functionName: 'settleMarket', args: [market] }),
    isThisCall: (data) => {
      const call = decodeFunctionData({ abi: MARKETS_ABI, data });
      return call.functionName === 'settleMarket' && call.args[0] === market;
    },
  };
}

/**
 * claimPosition(marketId, side) on the verified set's positions contract: the sender's own claim, paid to the sender.
 * With it, the check of a signed calldata against it.
 */
export function claimCall(set: Pick<BettingSet, 'positions'>, market: bigint, side: number): Call {
  return {
    to: set.positions,
    data: encodeFunctionData({ abi: POSITIONS_ABI, functionName: 'claimPosition', args: [market, side] }),
    isThisCall: (data) => {
      const call = decodeFunctionData({ abi: POSITIONS_ABI, data });
      return call.functionName === 'claimPosition' && call.args[0] === market && call.args[1] === side;
    },
  };
}

/**
 * claimPositionFor(marketId, owner, side) on the verified set's positions contract: the owner's claim, sent by another
 * account and paid to the owner. With it, the check of a signed calldata against it.
 */
export function claimForCall(set: Pick<BettingSet, 'positions'>, market: bigint, owner: Address, side: number): Call {
  return {
    to: set.positions,
    data: encodeFunctionData({ abi: POSITIONS_ABI, functionName: 'claimPositionFor', args: [market, owner, side] }),
    isThisCall: (data) => {
      const call = decodeFunctionData({ abi: POSITIONS_ABI, data });
      return call.functionName === 'claimPositionFor' && call.args[0] === market && getAddress(call.args[1]) === owner && call.args[2] === side;
    },
  };
}

/** One coin transfer out of the positions contract: to whom, and how much. */
export interface Transfer {
  to: Address;
  value: bigint;
}

/** Every coin transfer from the positions contract to anyone, in a receipt's events; null when they cannot be read. */
export function transfersOut(logs: readonly Log[] | null, set: Pick<BettingSet, 'coin' | 'positions'>): Transfer[] | null {
  if (logs === null) return null;
  const out: Transfer[] = [];
  for (const log of logs) {
    const [signature, ...rest] = log.topics;
    if (log.address !== set.coin || signature === undefined) continue;
    try {
      const event = decodeEventLog({ abi: TRANSFER_ABI, data: log.data, topics: [signature, ...rest] });
      if (getAddress(event.args.from) === set.positions) out.push({ to: getAddress(event.args.to), value: event.args.value });
    } catch {
      continue;
    }
  }
  return out;
}

/** The coin's transfers from the positions contract to the account, in a receipt's events; null when they cannot be read. */
export function paymentsTo(logs: readonly Log[] | null, set: Pick<BettingSet, 'coin' | 'positions'>, account: Address): bigint[] | null {
  return transfersOut(logs, set)?.filter((t) => t.to === account).map((t) => t.value) ?? null;
}
