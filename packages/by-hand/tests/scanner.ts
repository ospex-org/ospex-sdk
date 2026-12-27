// The secret scanner the suites share: which markers a text holds, case ignored; and, for a run's sinks, each marker
// found where it is not allowed. A sink is allowed a marker only by name, in the list the test gives.

/** Which of the markers a text holds. */
export const found = (text: string, markers: readonly string[]): string[] => markers.filter((m) => m.length > 0 && text.toLowerCase().includes(m.toLowerCase()));

/** How much of a secret's start, and of its end, is a secret by itself. */
const PART = 16;

/** What gives a secret away: the whole of it, its first characters and its last. */
export const shapes = (secret: string): string[] => [secret, secret.slice(0, PART), secret.slice(-PART)];

/** What gives a keystore away: its ciphertext, and the salt, the iv and the mac beside it. */
export function keystoreMarks(text: string): string[] {
  const keystore = JSON.parse(text) as { crypto: KeystoreCrypto } | { Crypto: KeystoreCrypto };
  const { ciphertext, mac, cipherparams, kdfparams } = 'crypto' in keystore ? keystore.crypto : keystore.Crypto;
  return [ciphertext, kdfparams.salt, cipherparams.iv, mac].map((mark) => mark.replace(/^0x/, ''));
}

/** The part of a version-3 keystore that holds the encrypted key. */
interface KeystoreCrypto {
  ciphertext: string;
  mac: string;
  cipherparams: { iv: string };
  kdfparams: { salt: string };
}

/** One place text went: a file, a child's input or environment, a stream, a request body. */
export interface Sink {
  name: string;
  text: string;
}

/** Each sink's markers that it is not allowed, as `<sink>: <marker>`: a sink named in `allowed` may hold the markers beside it. */
export function leaks(sinks: readonly Sink[], markers: readonly string[], allowed: Readonly<Record<string, readonly string[]>> = {}): string[] {
  const out: string[] = [];
  for (const sink of sinks) {
    const permitted = allowed[sink.name] ?? [];
    for (const m of found(sink.text, markers)) if (!permitted.includes(m)) out.push(`${sink.name}: ${m.slice(0, 12)}`);
  }
  return out;
}
