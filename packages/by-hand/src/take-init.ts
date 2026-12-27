import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Address } from 'viem';
import type { Context } from './context.js';
import { ownPassword, readPaths } from './headless.js';
import { newAccount } from './new-account.js';
import { isMissing, isNoFolder, isTaken, makeDurable, makeFolder, PRIVATE_FILE, READ_ONLY_FILE } from './payout-state.js';
import { initRefused, resultLine, TAKE_INIT_EXIT, UNEXPECTED, type TakeInitArgs, type TakeInitResult } from './pick.js';
import { Protected, say } from './render.js';
import { TAKE_SETTINGS } from './take.js';
import { keystoresFolder, openSigner, readKeystore } from './unlock.js';
import * as W from './words.js';

const SETTING = TAKE_SETTINGS.password;
const I = W.TAKE_INIT;

/** An ending with no key made: the refusal's name, and the line that says it. */
class Refused {
  constructor(
    readonly name: string,
    readonly line: string,
  ) {}
}

/** `take --init` with arguments that are not its own: the line that says why on stderr, and the result. */
export function refuseInit(ctx: Context, line: string): number {
  ctx.stderr.write(`${line}\n`);
  ctx.stdout.write(resultLine(initRefused('ARGUMENTS')));
  return TAKE_INIT_EXIT.refused;
}

/**
 * `take <label> --init`: one account's key and its password file, made once with nobody typing. Its words go to
 * stderr and its result, one line, to stdout. An error that has no name here is `UNEXPECTED`: its text is never printed.
 */
export async function takeInit(outer: Context, args: TakeInitArgs): Promise<number> {
  const ctx: Context = { ...outer, stdout: outer.stderr };
  let result: TakeInitResult;
  try {
    result = { state: 'made', refusal: null, label: args.label, address: await make(ctx, args) };
  } catch (err) {
    const { name, line } = err instanceof Refused ? err : new Refused(UNEXPECTED, W.E1);
    say(ctx, line);
    result = initRefused(name, args.label);
  }
  outer.stdout.write(resultLine(result));
  return TAKE_INIT_EXIT[result.state];
}

/** Makes the password file, then the keystore, each for good before the next step, and opens the key again from the two: its address. */
async function make(ctx: Context, args: TakeInitArgs): Promise<Address> {
  const { label } = args;
  const paths = readPaths(ctx.env, [SETTING]);
  if (typeof paths === 'string') throw new Refused('SETTINGS', paths);
  const [passwordFile] = paths as [string];
  const folder = keystoresFolder(ctx, args.keystores);
  const keystoreFile = join(folder, label);
  if (resolve(passwordFile) === resolve(keystoreFile)) throw new Refused('ONE_PATH', I.onePath(SETTING, label));
  await refuseWhatIsThere(keystoreFile, passwordFile, label);
  try {
    await makeFolder(folder);
  } catch {
    throw new Refused('KEYSTORES_FOLDER', I.folder);
  }

  const { password, keystore, address } = await newAccount();
  await makeFile(passwordFile, password, READ_ONLY_FILE, new Refused('PASSWORD_FILE_EXISTS', I.passwordTaken(SETTING)), new Refused('PASSWORD_FILE', I.passwordNotMade(SETTING)));
  ctx.seams?.afterDurable?.('password');
  await makeFile(keystoreFile, keystore, PRIVATE_FILE, new Refused('KEYSTORE_EXISTS', I.keystoreTaken(SETTING, label)), new Refused('KEYSTORE', I.keystoreNotMade(SETTING, label)));
  ctx.seams?.afterDurable?.('keystore');

  if (!(await opensTo(ctx, folder, label, passwordFile, address))) throw new Refused('NOT_PROVED', I.notProved(label));
  say(ctx, I.made(label, address, SETTING));
  return address;
}

/** Whether a name is taken, by a file, a folder or a link, even one that leads nowhere. An error that does not answer it is thrown. */
async function isThere(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if (isMissing(err) || isNoFolder(err)) return false;
    throw err;
  }
}

/** Refuses, before anything is written, where either file is there already, and says which. */
async function refuseWhatIsThere(keystoreFile: string, passwordFile: string, label: string): Promise<void> {
  const keystore = await isThere(keystoreFile);
  const password = await isThere(passwordFile);
  if (keystore && password) throw new Refused('BOTH_EXIST', I.both(SETTING, label));
  if (keystore) throw new Refused('KEYSTORE_EXISTS', I.keystore(label));
  if (password) throw new Refused('PASSWORD_FILE_EXISTS', I.password(SETTING, label));
}

/** Makes one of the two files: `taken` where something else took its name after the look, `failed` for any other failure. */
async function makeFile(path: string, text: string, mode: number, taken: Refused, failed: Refused): Promise<void> {
  try {
    await makeDurable(path, text, mode);
  } catch (err) {
    throw isTaken(err) ? taken : failed;
  }
}

/** Whether the keystore's file opens with the password in its own file, to this address. Anything that stops the look is a no. */
async function opensTo(ctx: Context, folder: string, label: string, passwordFile: string, address: Address): Promise<boolean> {
  try {
    const password = await ownPassword(passwordFile);
    if (password === null) return false;
    const opened = await openSigner(await readKeystore(ctx, folder, label), password, new Protected([]));
    return opened.ok && opened.address === address;
  } catch {
    return false;
  }
}
