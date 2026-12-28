import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import type { Hex } from 'viem';

/** A transaction as the signer is asked to sign it. */
export type Transaction = Parameters<KeystoreSigner['signTransaction']>[0];

/** Typed data as the signer is asked to sign it. */
export type TypedData = Parameters<KeystoreSigner['signTypedData']>[0];

/** Called at each thing the keystore's signer is asked to sign, before it signs: typed data, or a transaction. */
export interface Watch {
  typedData?: (data: TypedData) => void;
  transaction?: (tx: Transaction) => void;
}

/** Runs a body with each call of the keystore's signer seen as it is made: the signer then signs as it would. */
export async function watchingSigner<T>(seen: Watch, body: () => Promise<T>): Promise<T> {
  const { signTypedData, signTransaction } = KeystoreSigner.prototype;
  KeystoreSigner.prototype.signTypedData = function (args) {
    seen.typedData?.(args);
    return signTypedData.call(this, args);
  };
  KeystoreSigner.prototype.signTransaction = function (tx) {
    seen.transaction?.(tx);
    return signTransaction.call(this, tx);
  };
  try {
    return await body();
  } finally {
    Object.assign(KeystoreSigner.prototype, { signTypedData, signTransaction });
  }
}

/** A key that a run made: the key, the password it was encrypted with, and the keystore's text as the encryption gave it. */
export interface MadeKey {
  key: Hex;
  password: string;
  keystore: string;
}

/** Runs a body and keeps each key it encrypts into a keystore, whether or not that keystore is ever written. */
export async function keysMadeBy<T>(body: () => Promise<T>): Promise<{ result: T; made: MadeKey[] }> {
  const { encrypt } = KeystoreSigner;
  const made: MadeKey[] = [];
  KeystoreSigner.encrypt = async (key, password) => {
    const keystore = await encrypt.call(KeystoreSigner, key, password);
    made.push({ key, password, keystore });
    return keystore;
  };
  try {
    return { result: await body(), made };
  } finally {
    KeystoreSigner.encrypt = encrypt;
  }
}
