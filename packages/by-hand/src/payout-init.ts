import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { getAddress, type Address } from 'viem';
import type { Context } from './context.js';
import { keystoresFolder, makeKeystore, openKey, readKeystore } from './key.js';
import { openChain } from './open.js';
import { listOwed, readKey } from './owed.js';
import { appendRecord, createState, emptyCache, FILES, makeFolder, newState, PRIVATE_FILE, PRIVATE_FOLDER, READ_ONLY_FILE, recordLength, writeDurable } from './payout-state.js';
import { flockLocker, guardLine, LOCK_WAIT, LOG_SPAN, readPassword, stamp, type PayoutArgs, type PayoutSettings } from './payout.js';
import { pol, Protected, say, usdc } from './render.js';
import { SetRefused } from './set.js';
import { atFinal } from './transaction.js';
import * as W from './words.js';

const I = W.PAYOUT_INIT;
const N = W.PAYOUT_INIT_PARTS;

/** The random bytes of a new password, written as lowercase hexadecimal text. */
export const PASSWORD_BYTES = 32;

/** Whether a file is there. */
async function there(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The address an incomplete initialization's marker names, or null when there is no marker. */
async function staged(folder: string): Promise<Address | null> {
  try {
    const marker = JSON.parse(await readFile(join(folder, FILES.init), 'utf8')) as { address?: unknown };
    return typeof marker.address === 'string' ? getAddress(marker.address) : getAddress('0x0000000000000000000000000000000000000000');
  } catch (err) {
    if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT') return null;
    return getAddress('0x0000000000000000000000000000000000000000');
  }
}

/**
 * `payout <label> --init`: the key and the state, once. It refuses, writing nothing, when a state, a keystore or a
 * password file is already there (I5), and names an earlier attempt's staged files (I6). A new password of 32 random
 * bytes as lowercase hexadecimal encrypts the new key; a marker naming the address is written first, then the
 * password file and the keystore, each flushed. The keystore is opened again from its file with the password from
 * its file, and the key's reads are made at one final block. Only when every read is clean is the state committed
 * and the marker removed (I1 to I4, R18); otherwise I1 to I3 and I6, exit 2.
 */
export async function init(ctx: Context, args: PayoutArgs, settings: PayoutSettings): Promise<number> {
  await makeFolder(settings.folder);
  const lock = await (ctx.lock ?? flockLocker)(join(settings.folder, FILES.lock), LOCK_WAIT);
  if (lock === null) {
    say(ctx, W.PAYOUT_SCREEN.busy);
    return 1;
  }
  try {
    return await initLocked(ctx, args, settings);
  } catch (err) {
    if (!(err instanceof SetRefused)) throw err;
    say(ctx, W.X1(err.check));
    return 1;
  } finally {
    await lock.release();
  }
}

async function initLocked(ctx: Context, args: PayoutArgs, settings: PayoutSettings): Promise<number> {
  const folder = settings.folder;
  const keystores = keystoresFolder(ctx, args.keystores);
  const keystorePath = join(keystores, args.label);
  const earlier = await staged(folder);
  if (earlier !== null) {
    say(ctx, I.I6(earlier));
    return 2;
  }
  const existing: string[] = [];
  if ((await there(join(folder, FILES.state))) || (await there(join(folder, FILES.checkpoint)))) existing.push(N.state);
  if (await there(keystorePath)) existing.push(N.keystore);
  if (await there(settings.password)) existing.push(N.password);
  if (existing.length > 0) {
    say(ctx, I.I5(existing.join(', ')));
    return 1;
  }

  const secrets = new Protected([settings.nodeUrl]);
  const { node, set } = await openChain(ctx, settings.nodeUrl);
  const password = randomBytes(PASSWORD_BYTES).toString('hex');
  secrets.password(password);
  const keystore = await makeKeystore(password);
  const address = getAddress(`0x${(JSON.parse(keystore) as { address: string }).address.replace(/^0x/, '')}`);
  await writeDurable(join(folder, FILES.init), JSON.stringify({ address }));
  ctx.seams?.afterDurable?.('marker');
  await writeDurable(settings.password, password, READ_ONLY_FILE);
  ctx.seams?.afterDurable?.('password');
  await mkdir(keystores, { recursive: true, mode: PRIVATE_FOLDER });
  await writeDurable(keystorePath, keystore, PRIVATE_FILE);
  ctx.seams?.afterDurable?.('keystore');

  const opened = await openKey(await readKeystore(ctx, keystores, args.label), await readPassword(settings.password), secrets);
  if (!opened.ok || opened.key.address !== address) {
    say(ctx, I.I6(address));
    return 2;
  }
  const { block, value } = await atFinal(node, async (_at, f) => ({ reads: await readKey(node, set, f, address), owed: await listOwed(node, set, f, emptyCache(), address, LOG_SPAN) }));
  const r = value.reads;
  const logs = value.owed.keyLogs;
  const approvals = logs.filter((l) => l.kind === 'approval').length;
  const grants = logs.length - approvals;
  const b = block.number.toString();
  say(ctx, I.I1(address));
  say(ctx, I.I2(b, pol(r.pol), usdc(r.usdc), usdc(r.credit), r.permits.toString(), r.code ? N.present : N.none, r.nonce.toString()));
  say(ctx, I.I3(r.sender ? N.this : N.notThis, r.roles.length === 0 ? N.none : r.roles.join(', '), approvals === 0 ? N.none : String(approvals), grants === 0 ? N.none : String(grants)));
  const clean = value.owed.scanned && r.usdc === 0n && r.credit === 0n && r.permits === 0n && !r.code && r.nonce === 0n && !r.sender && r.roles.length === 0 && logs.length === 0;
  ctx.seams?.afterDurable?.('reads');
  if (!clean) {
    say(ctx, I.I6(address));
    return 2;
  }
  const made = W.PAYOUT_RECORD.R18(stamp(ctx.now()), address, b);
  guardLine(secrets, made);
  await createState(folder, { ...newState(address), cache: value.owed.cache, record: { at: await recordLength(folder), lines: [made] } });
  await rm(join(folder, FILES.init), { force: true });
  await appendRecord(folder, made);
  say(ctx, I.I4(address));
  return 0;
}
