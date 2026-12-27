import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import type { Address, Hex } from 'viem';
import { getAddress } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import type { TypedDataArgs, TypedDataSigner } from '@ospex/rules';
import type { Protected } from './render.js';
import { attemptUnlock } from './unlock.js';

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

/**
 * One unlock, with no prompt: the password and then the unlocked account are made protected values, and only the
 * signer is kept. The keystore's text and the password are not kept. A failed unlock's error, which the SDK wraps as
 * its cause, is read for one field, whether the decryption refused the password, and dropped.
 */
export async function openKey(keystore: string, password: string, secrets: Protected): Promise<Opened> {
  secrets.password(password);
  const attempt = await attemptUnlock(keystore, password);
  if (!attempt.ok) return attempt;
  const ks = attempt.signer;
  const address = getAddress(await ks.getAddress());
  secrets.key(address);
  return {
    ok: true,
    key: {
      address,
      typed: { address, signTypedData: (args: TypedDataArgs) => ks.signTypedData(args as Parameters<KeystoreSigner['signTypedData']>[0]) },
      signTransaction: (tx) => ks.signTransaction({ ...tx, type: 'eip1559' }),
    },
  };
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
