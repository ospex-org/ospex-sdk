import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import type { Address, Hex } from 'viem';
import { getAddress } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import type { TypedDataArgs, TypedDataSigner } from '@ospex/rules';
import { Halt, type Context } from './context.js';
import { say, type Protected } from './render.js';
import { U5, U6 } from './words.js';

/** The default folder, `~/ospex-keystores`, under the run's home. */
export function keystoresFolder(ctx: Context, flag: string | undefined): string {
  return flag ?? join(ctx.home, 'ospex-keystores');
}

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

const HEX = /^(0x)?[0-9a-fA-F]+$/;
const MAX_FILE = 64 * 1024;

/**
 * Whether the text is a version-3 keystore of the form the unlock supports: scrypt or pbkdf2, aes-128-ctr, and every
 * field the decryption reads, of its type. An `address` field is optional; where present it must be an address.
 */
export function isSupportedKeystore(text: string): boolean {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const d = data as Record<string, unknown>;
  if (d.version !== 3) return false;
  if (d.address !== undefined && (typeof d.address !== 'string' || !/^(0x)?[0-9a-fA-F]{40}$/.test(d.address))) return false;
  const c = d.crypto;
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return false;
  const crypto = c as Record<string, unknown>;
  if (crypto.cipher !== 'aes-128-ctr') return false;
  if (typeof crypto.ciphertext !== 'string' || !HEX.test(crypto.ciphertext) || crypto.ciphertext.replace(/^0x/, '').length !== 64) return false;
  if (typeof crypto.mac !== 'string' || !/^(0x)?[0-9a-fA-F]{64}$/.test(crypto.mac)) return false;
  const cp = crypto.cipherparams;
  if (typeof cp !== 'object' || cp === null) return false;
  const iv = (cp as Record<string, unknown>).iv;
  if (typeof iv !== 'string' || !/^(0x)?[0-9a-fA-F]{32}$/.test(iv)) return false;
  const kp = crypto.kdfparams;
  if (typeof kp !== 'object' || kp === null) return false;
  const k = kp as Record<string, unknown>;
  if (typeof k.salt !== 'string' || !HEX.test(k.salt)) return false;
  if (k.dklen !== 32) return false;
  if (crypto.kdf === 'scrypt') {
    const n = k.n;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 2 || (n & (n - 1)) !== 0) return false;
    if (typeof k.r !== 'number' || !Number.isSafeInteger(k.r) || k.r < 1) return false;
    if (typeof k.p !== 'number' || !Number.isSafeInteger(k.p) || k.p < 1) return false;
    return true;
  }
  if (crypto.kdf === 'pbkdf2') {
    if (typeof k.c !== 'number' || !Number.isSafeInteger(k.c) || k.c < 1) return false;
    if (k.prf !== 'hmac-sha256' && k.prf !== 'hmac-sha512') return false;
    return true;
  }
  return false;
}

/** Reads the keystore file: U5 if there is none, U6 if it is not one this tool can open. */
export async function readKeystore(ctx: Context, folder: string, label: string): Promise<string> {
  let text: string;
  try {
    const bytes = await readFile(join(folder, label));
    if (bytes.length > MAX_FILE) {
      say(ctx, U6(label));
      throw new Halt(1);
    }
    text = bytes.toString('utf8');
  } catch (err) {
    if (err instanceof Halt) throw err;
    const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
    say(ctx, code === 'ENOENT' ? U5(label) : U6(label));
    throw new Halt(1);
  }
  if (!isSupportedKeystore(text)) {
    say(ctx, U6(label));
    throw new Halt(1);
  }
  return text;
}

type Attempt = { ok: true; signer: KeystoreSigner } | { ok: false; wrongPassword: boolean };

async function attemptUnlock(keystore: string, password: string): Promise<Attempt> {
  try {
    return { ok: true, signer: await KeystoreSigner.unlock(keystore, password) };
  } catch (err) {
    const cause = typeof err === 'object' && err !== null ? (err as { cause?: unknown }).cause : undefined;
    const argument = typeof cause === 'object' && cause !== null ? (cause as { argument?: unknown }).argument : undefined;
    return { ok: false, wrongPassword: argument === 'password' };
  }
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
