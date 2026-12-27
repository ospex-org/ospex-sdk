import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import type { Address, Hex } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import type { TypedDataSigner } from '@ospex/rules';
import type { Protected } from './render.js';
import { openSigner, typedSigner } from './unlock.js';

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

/**
 * A new key, made here and encrypted with the password into a version-3 keystore's text: the key leaves only as that text.
 * The encrypting library names its cipher object `Crypto`; it is written as `crypto`, the spelling the keystore check
 * reads, and the unlock reads either.
 */
export async function makeKeystore(password: string): Promise<string> {
  const made = JSON.parse(await KeystoreSigner.encrypt(generatePrivateKey(), password)) as Record<string, unknown>;
  const { Crypto, ...rest } = made;
  return JSON.stringify(Crypto === undefined ? made : { ...rest, crypto: Crypto });
}
