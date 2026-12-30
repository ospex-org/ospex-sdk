import { decodeFunctionData, encodeFunctionData, getAddress, keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { DECIMAL } from './payout-state.js';
import { isSignedByAuthor, RECORDER_ABI, type OpenEntry } from './recorder.js';
import { signedMatches, type Call, type Fixed, type Signed } from './transaction.js';

/** An author's signature over an entry for the recorder, and the time in seconds that it is good until. */
export interface Authorization {
  expiry: bigint;
  signature: Hex;
}

/** An author's signature and its expiry as a file holds them. */
export const AUTHORIZATION = z.object({ expiry: DECIMAL, signature: z.string().regex(/^0x[0-9a-f]{130}$/) });

/** A signed transaction with the values that its own bytes hold, and the author's signature in its call. */
export interface Sent extends Signed {
  fixed: Fixed;
  signed: Authorization;
}

type OpenFor = readonly [author: Address, gameId: bigint, format: Hex, answer: string, expiry: bigint, signature: Hex];

/** What a file holds as an author's signature, or null when it is not that entry's author's over that entry. */
export async function authorizationOver(recorder: Address, entry: OpenEntry, held: z.infer<typeof AUTHORIZATION>): Promise<Authorization | null> {
  const signed: Authorization = { expiry: BigInt(held.expiry), signature: held.signature as Hex };
  return (await isSignedByAuthor(recorder, entry, signed.expiry, signed.signature)) ? signed : null;
}

function openForIn(data: Hex): OpenFor | null {
  const call = decodeFunctionData({ abi: RECORDER_ABI, data });
  return call.functionName === 'openFor' ? call.args : null;
}

/** The recorder's `openFor` of one entry with its author's signature: the one call that `send-entries` sends. */
export function openForCall(recorder: Address, { author, gameId, format, answer }: OpenEntry, { expiry, signature }: Authorization): Call {
  const args: OpenFor = [author, gameId, format, answer, expiry, signature];
  return {
    to: recorder,
    data: encodeFunctionData({ abi: RECORDER_ABI, functionName: 'openFor', args }),
    isThisCall: (data) => openForIn(data)?.every((value, at) => value === args[at]) === true,
  };
}

/** A signed transaction read from its bytes, or null when they are not the recorder's `openFor` of this entry with its author's own signature. */
export async function readSent(serialized: Hex, recorder: Address, entry: OpenEntry): Promise<Sent | null> {
  try {
    const { data, nonce, gas, maxFeePerGas, maxPriorityFeePerGas } = parseTransaction(serialized);
    if (data === undefined || nonce === undefined || gas === undefined || maxFeePerGas === undefined || maxPriorityFeePerGas === undefined) return null;
    const args = openForIn(data);
    if (args === null) return null;
    const [, , , , expiry, signature] = args;
    const signed: Authorization = { expiry, signature };
    const call = openForCall(recorder, entry, signed);
    const from = getAddress(await recoverTransactionAddress({ serializedTransaction: serialized as Parameters<typeof recoverTransactionAddress>[0]['serializedTransaction'] }));
    const fixed: Fixed = { from, to: call.to, data: call.data, nonce, gas, maxFeePerGas, maxPriorityFeePerGas };
    const whole = (await signedMatches(serialized, fixed, (of) => call.isThisCall(of))) && (await isSignedByAuthor(recorder, entry, signed.expiry, signed.signature));
    return whole ? { serialized, hash: keccak256(serialized), fixed, signed } : null;
  } catch {
    return null;
  }
}
