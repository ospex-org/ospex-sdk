// The keystores' folder, the label and the unlock.
//
// The tool reads exactly <folder>/<label>: it never lists the folder, writes in it, or prints the folder or the
// file's path. The password comes from the hidden prompt or, for a command given --password-file, from that file.
// After the unlock only the signer is kept: the password and the file's text are dropped, and an error from the
// unlock is read for one field (whether the password was wrong) and discarded, never printed or kept.

import { Halt, type Context } from './context.js';
import { ownPassword } from './headless.js';
import { openKey } from './key.js';
import { promptHidden } from './prompt.js';
import { say, type Protected } from './render.js';
import { TAKE, U1, U2, U4, U6 } from './words.js';
import type { Unlocked } from './key.js';

export { isSupportedKeystore, keystoresFolder, readKeystore, type Unlocked } from './key.js';

export const LABEL = /^[A-Za-z0-9-]{1,64}$/;

/** The name of the flag that names a password file, on the commands that take one. */
export const PASSWORD_FLAG = 'password-file';

/**
 * U1 and the unlock, again at U2 until the password opens it or Ctrl+C. U6 if the file is one the unlock cannot open
 * for another reason (an address that is not the key's, or data it cannot decrypt). Then U4.
 */
export async function unlock(ctx: Context, label: string, keystore: string, secrets: Protected): Promise<Unlocked> {
  for (;;) {
    ctx.trace?.('prompt');
    const password = await promptHidden(ctx, U1(label));
    ctx.trace?.('unlock');
    const opened = await openKey(keystore, password, secrets);
    if (opened.ok) {
      say(ctx, U4(label, opened.key.address));
      return opened.key;
    }
    if (!opened.wrongPassword) {
      say(ctx, U6(label));
      throw new Halt(1);
    }
    say(ctx, U2(label));
  }
}

/**
 * The unlock with the password in a file, in place of the prompt: one attempt, and no prompt after it. A file that
 * fails its checks is not read. Then U4, as at the prompt.
 */
export async function unlockFromFile(ctx: Context, label: string, keystore: string, passwordFile: string, secrets: Protected): Promise<Unlocked> {
  const password = await ownPassword(passwordFile);
  if (password === null) {
    say(ctx, TAKE.passwordFile(`--${PASSWORD_FLAG}`));
    throw new Halt(1);
  }
  ctx.trace?.('unlock');
  const opened = await openKey(keystore, password, secrets);
  if (!opened.ok) {
    say(ctx, opened.wrongPassword ? TAKE.wrongPassword(`--${PASSWORD_FLAG}`, label) : U6(label));
    throw new Halt(1);
  }
  say(ctx, U4(label, opened.key.address));
  return opened.key;
}
