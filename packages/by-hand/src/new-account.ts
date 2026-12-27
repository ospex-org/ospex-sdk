import { randomBytes } from 'node:crypto';
import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import { getAddress, type Address } from 'viem';
import { generatePrivateKey } from 'viem/accounts';

/** The random bytes of a new password, written as lowercase hexadecimal text. */
export const PASSWORD_BYTES = 32;

/** An account made with nobody typing: its password, its keystore's text, which that password opens, and its address. */
export interface NewAccount {
  password: string;
  keystore: string;
  address: Address;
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

/** A new random password and a new key encrypted with it, in memory alone: nothing is written here. */
export async function newAccount(): Promise<NewAccount> {
  const password = randomBytes(PASSWORD_BYTES).toString('hex');
  const keystore = await makeKeystore(password);
  const address = getAddress(`0x${(JSON.parse(keystore) as { address: string }).address.replace(/^0x/, '')}`);
  return { password, keystore, address };
}
