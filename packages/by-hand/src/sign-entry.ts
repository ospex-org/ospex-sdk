import { readFile } from 'node:fs/promises';
import type { TypedDataSigner } from '@ospex/rules';
import { getAddress, type Address } from 'viem';
import { isRevert, NodeSilent, type Block, type Node } from './chain.js';
import { checkInterrupt, Halt, Interrupted, type Context } from './context.js';
import { readableTexts, readEntry, type Entry, type EntryFault } from './entry.js';
import { SIGN_ENTRY_EXIT, signEntryLine, signEntryRefused, type SignEntryArgs, type SignEntryResult } from './entry-result.js';
import { ownPassword, readPaths } from './headless.js';
import { openPolygon } from './open.js';
import { UNEXPECTED } from './pick.js';
import { isSignedByAuthor, MAX_ANSWER_BYTES, openCommitment, RECORDER, RECORDER_ABI, signOpen } from './recorder.js';
import { Protected, say } from './render.js';
import { GAMES_ABI } from './set.js';
import { NODE_SETTING, readSetting } from './settings.js';
import { keystoresFolder, openSigner, readKeystore, typedSigner } from './unlock.js';
import * as W from './words.js';

/** The setting that names the password file of the keystore that an entry is signed with. */
export const ENTRY_PASSWORD_SETTING = 'OSPEX_ENTRY_PASSWORD_FILE';
const S = W.SIGN_ENTRY;

/** An ending with nothing signed: the refusal's name, and the line that says it, or null where that is already said. */
class Refused {
  constructor(
    readonly name: string,
    readonly line: string | null,
  ) {}
}

const FAULT_LINES: Record<EntryFault, string> = { ENTRY_SIZE: S.size(MAX_ANSWER_BYTES), ENTRY_TEXT: S.text, ENTRY_FORM: S.form, UNKNOWN_FORMAT: S.format };

/** `sign-entry` with arguments that are not its own: the line that says why on stderr, and the result. */
export function refuseSignEntry(ctx: Context, line: string): number {
  ctx.stderr.write(`${line}\n`);
  ctx.stdout.write(signEntryLine(signEntryRefused('ARGUMENTS')));
  return SIGN_ENTRY_EXIT.refused;
}

/** Signs one entry's bytes for the recorder. Its words go to stderr and its result, one line, to stdout. It sends nothing and writes no file. */
export async function signEntry(outer: Context, args: SignEntryArgs): Promise<number> {
  const ctx: Context = { ...outer, stdout: outer.stderr };
  let result: SignEntryResult;
  try {
    result = await sign(ctx, args);
  } catch (err) {
    const { name, line } = refusalOf(err);
    if (line !== null) say(ctx, line);
    result = signEntryRefused(name);
  }
  outer.stdout.write(signEntryLine(result));
  return SIGN_ENTRY_EXIT[result.state];
}

/** An error's name and its line: no error's own text is ever printed. */
function refusalOf(err: unknown): Refused {
  if (err instanceof Refused) return err;
  if (err instanceof Halt) return new Refused(err.refusal ?? UNEXPECTED, null);
  if (err instanceof Interrupted) return new Refused('INTERRUPTED', W.TAKE.interrupted);
  if (err instanceof NodeSilent) return new Refused('NODE_SILENT', W.X3(err.method));
  return new Refused(UNEXPECTED, W.E1);
}

async function sign(ctx: Context, args: SignEntryArgs): Promise<SignEntryResult> {
  const { nodeUrl, passwordFile } = readSettings(ctx);
  const recorder = ctx.seams?.recorder ?? RECORDER;
  if (recorder === null) throw new Refused('NO_RECORDER', S.noRecorder);
  const entry = await entryIn(args.file);

  const node = await openPolygon(ctx, nodeUrl);
  const { games, start, block } = await readGame(node, recorder, entry.gameId);

  const key = await openAuthor(ctx, args, passwordFile, entry);
  checkInterrupt(ctx);
  ctx.trace?.('sign');
  let signature = await signOpen(key, recorder, entry, start);
  if (ctx.seams?.afterEntrySignature !== undefined) signature = ctx.seams.afterEntrySignature(signature);
  if (!(await isSignedByAuthor(recorder, entry, start, signature))) throw new Refused('SIGNATURE_DIFFERS', S.differs);

  const game = entry.gameId.toString();
  say(ctx, S.signed(args.label, entry.name, game));
  return {
    state: 'signed',
    refusal: null,
    author: entry.author,
    game,
    format: entry.name,
    commitment: openCommitment(recorder, games, entry),
    expiry: start.toString(),
    signature,
    block: { number: block.number.toString(), hash: block.hash, time: block.timestamp.toString() },
  };
}

function readSettings(ctx: Context): { nodeUrl: string; passwordFile: string } {
  const node = readSetting(ctx.env, NODE_SETTING);
  if (!node.ok) throw new Refused('SETTINGS', node.line);
  const paths = readPaths(ctx.env, [ENTRY_PASSWORD_SETTING]);
  if (typeof paths === 'string') throw new Refused('SETTINGS', paths);
  const [passwordFile] = paths as [string];
  return { nodeUrl: node.url, passwordFile };
}

async function entryIn(file: string): Promise<Entry> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    throw new Refused('ENTRY_FILE', S.file);
  }
  const entry = readEntry(bytes);
  if (typeof entry === 'string') throw new Refused(entry, FAULT_LINES[entry]);
  return entry;
}

/** The games set that the recorder names, and the game's start there: both at one block, the latest. */
async function readGame(node: Node, recorder: Address, gameId: bigint): Promise<{ games: Address; start: bigint; block: Block }> {
  const block = await node.block('latest');
  const games = getAddress(await node.view<Address>(RECORDER_ABI, recorder, 'games', [], block.number));
  const start = await node.call<bigint>(GAMES_ABI, games, 'getGameStart', [gameId], block.number);
  if (isRevert(start)) throw new Refused('NO_WRITTEN_START', S.noStart(gameId.toString()));
  return { games, start, block };
}

/** The key, narrowed to typed data, once the entry holds neither it nor its password, and names its address as the author. */
async function openAuthor(ctx: Context, args: SignEntryArgs, passwordFile: string, entry: Entry): Promise<TypedDataSigner> {
  const { label } = args;
  const keystore = await readKeystore(ctx, keystoresFolder(ctx, args.keystores), label);
  const password = await ownPassword(passwordFile);
  if (password === null) throw new Refused('PASSWORD_FILE', W.TAKE.passwordFile(ENTRY_PASSWORD_SETTING));
  const secrets = new Protected([]);
  const opened = await openSigner(keystore, password, secrets);
  if (!opened.ok) throw opened.wrongPassword ? new Refused('WRONG_PASSWORD', W.TAKE.wrongPassword(ENTRY_PASSWORD_SETTING, label)) : new Refused('KEYSTORE', W.U6(label));
  if (readableTexts(entry.answer).some((text) => secrets.heldIn(text))) throw new Refused('ENTRY_HOLDS_SECRET', S.secret(label));
  if (opened.address !== entry.author) throw new Refused('NOT_ITS_AUTHOR', S.author(label, opened.address));
  return typedSigner(opened.address, opened.signer);
}
