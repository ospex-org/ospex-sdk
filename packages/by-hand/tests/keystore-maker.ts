// Writes a version-3 keystore for a test key, as `cast wallet new` writes one: scrypt and aes-128-ctr, and no
// `address` field unless asked for. Low-cost scrypt (N = 1024): for tests only.

import { createCipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hexToBytes, keccak256, type Hex } from 'viem';

export interface KeystoreOptions {
  /** An `address` field to write, without 0x: the right one, or a mismatching one. Absent by default. */
  address?: string;
}

/** The keystore's JSON object. */
export function makeKeystore(key: Hex, password: string, options: KeystoreOptions = {}): Record<string, unknown> {
  const salt = randomBytes(32);
  const iv = randomBytes(16);
  const n = 1024;
  const r = 8;
  const p = 1;
  const derived = scryptSync(Buffer.from(password.normalize('NFKC'), 'utf8'), salt, 32, { N: n, r, p });
  const cipher = createCipheriv('aes-128-ctr', derived.subarray(0, 16), iv);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(hexToBytes(key))), cipher.final()]);
  const mac = keccak256(Buffer.concat([derived.subarray(16, 32), ciphertext]));
  return {
    ...(options.address === undefined ? {} : { address: options.address }),
    crypto: {
      cipher: 'aes-128-ctr',
      cipherparams: { iv: iv.toString('hex') },
      ciphertext: ciphertext.toString('hex'),
      kdf: 'scrypt',
      kdfparams: { dklen: 32, n, p, r, salt: salt.toString('hex') },
      mac: mac.slice(2),
    },
    id: randomUUID(),
    version: 3,
  };
}

/** A temporary keystores folder, removed by `remove`. */
export interface Folder {
  path: string;
  /** Writes `<folder>/<label>`, with no extension. */
  write(label: string, contents: string): Promise<void>;
  remove(): Promise<void>;
}

export async function keystoresFolder(): Promise<Folder> {
  const path = await mkdtemp(join(tmpdir(), 'by-hand-keystores-'));
  return {
    path,
    write: (label, contents) => writeFile(join(path, label), contents, 'utf8'),
    remove: () => rm(path, { recursive: true, force: true }),
  };
}

/** The keystore as text. */
export const keystoreText = (key: Hex, password: string, options: KeystoreOptions = {}): string => JSON.stringify(makeKeystore(key, password, options));

