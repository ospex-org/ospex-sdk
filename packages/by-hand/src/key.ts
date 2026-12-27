import type { Address, Hex } from 'viem';
import type { TypedDataSigner } from '@ospex/rules';
import type { Protected } from './render.js';
import { openSigner, typedSigner } from './unlock.js';

export { makeKeystore } from './new-account.js';
export { isSupportedKeystore, keystoresFolder, readKeystore } from './unlock.js';

/** An unlocked key: what signs orders, stops and set-up transactions. */
export interface Unlocked {
  readonly address: Address;
  /** The signer the rules package takes. */
  readonly typed: TypedDataSigner;
  signTransaction(tx: {
    chainId: number;
    to: Hex;
    data: Hex;
    value: bigint;
    gas: bigint;
    nonce: number;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  }): Promise<Hex>;
}

/** One attempt at a keystore with a password: the unlocked key, or whether the password was the wrong one. */
export type Opened = { ok: true; key: Unlocked } | { ok: false; wrongPassword: boolean };

/** One unlock by openSigner, with the transaction signature a command that sends one needs. */
export async function openKey(keystore: string, password: string, secrets: Protected): Promise<Opened> {
  const opened = await openSigner(keystore, password, secrets);
  if (!opened.ok) return opened;
  const { address, signer } = opened;
  return { ok: true, key: { address, typed: typedSigner(address, signer), signTransaction: (tx) => signer.signTransaction({ ...tx, type: 'eip1559' }) } };
}
