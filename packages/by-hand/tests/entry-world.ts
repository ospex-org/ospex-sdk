import { refused } from './guard.js';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Seams } from '../src/context.js';
import { signEntryRefused, type SignEntryResult } from '../src/entry-result.js';
import { run } from '../src/main.js';
import { example, GAME, PASSWORD, type Example } from './example.js';
import { AUTHOR, AUTHOR_KEY, FakeRecorder, RECORDER, type RecorderFormat } from './fake-recorder.js';
import { keystoreText } from './keystore-maker.js';
import { leaks } from './scanner.js';
import { watchingSigner, type TypedData } from './signer-door.js';
import { world, type World } from './world.js';

export const ENTRANT = 'ospex-test-entrant';

/** An entry's fields, each one made up: a rule's pick on the example's game, with a sign and letters outside ASCII. */
export function entryFields(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    author: AUTHOR.address.toLowerCase(),
    format: 'ospex.rule-pick.v1',
    game: { away: 'Minnesota Timberwolves', home: 'Portland Trail Blazers', id: Number(GAME), league: 'nba' },
    market: 'spread',
    note: 'Portland −7.5 – “déjà vu”',
    rule: 'a-made-up-rule',
    side: 'home',
    ...over,
  };
}

export const entryText = (over: Record<string, unknown> = {}): string => JSON.stringify(entryFields(over));

const [AUTHOR_TEXT, GAME_TEXT, NUMBER_TEXT] = [
  `"author":"${AUTHOR.address.toLowerCase()}"`,
  `"game":{"away":"Minnesota Timberwolves","home":"Portland Trail Blazers","id":${GAME},"league":"nba"},"line":{"away":4,"home":-4},"market":"spread"`,
  '"price":{"away":-110,"home":-110},"read":{"block":99822831,"taken":1798439740,"time":1798439779}',
];

/** An entry for each format that fits it whole: the format's own good example, on the example's game. */
export const FITTING: Readonly<Record<RecorderFormat, string>> = {
  'ospex.model-pick.v1': `{"asked":{"prompt":"${'0123456789abcdef'.repeat(4)}","record":"${'fedcba9876543210'.repeat(4)}"},${AUTHOR_TEXT},"beatsClose":0.58,"closeLine":3.5,"consensus":2,"driver":"news","expects":"The home guard is listed as doubtful, and if he is ruled out the number falls from 4 to 3.5.","format":"ospex.model-pick.v1",${GAME_TEXT},"news":4,"players":[{"name":"Made-up Guard","note":"Doubtful with an ankle, and the offence runs through him.","plays":false,"team":"home"}],${NUMBER_TEXT},"reasons":"The number has not moved since the last report made him doubtful. If he plays, it stays where it is and little is lost.","side":"away","softness":2,"trend":1,"units":1,"valuation":2,"wins":0.53,"wouldPass":false}`,
  'ospex.rule-pick.v1': `{${AUTHOR_TEXT},"format":"ospex.rule-pick.v1",${GAME_TEXT},${NUMBER_TEXT},"rule":"baseline-underdog","rules":"baseline-rules-v1","side":"away","units":1}`,
  'ospex.person-pick.v1': `{${AUTHOR_TEXT},"format":"ospex.person-pick.v1",${GAME_TEXT},${NUMBER_TEXT},"side":"away","units":5,"words":"Both teams played last night, and the away team is deeper."}`,
};

export interface SignOptions {
  seams?: Seams;
  settings?: Record<string, string | undefined>;
  label?: string;
  /** The entry's path, in place of the world's own file. */
  file?: string;
  /** Called with the run's own world before the run starts. */
  onStart?: (w: World) => void;
}

/** What one run put out, as it stands. */
export interface PutOut {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SignRun {
  code: number;
  result: SignEntryResult;
  stderr: string;
}

/** The example with the made-up entrant's keystore, its password file and its entry's file, and the recorder on the chain. */
export class EntryWorld {
  /** Every typed data that the signer was asked for, across the runs. */
  readonly signings: TypedData[] = [];
  readonly recorder: FakeRecorder;

  constructor(
    readonly e: Example,
    readonly root: string,
  ) {
    this.recorder = new FakeRecorder(e.chain);
  }

  get passwordFile(): string {
    return join(this.root, 'password-file');
  }
  get file(): string {
    return join(this.root, 'pick.entry');
  }

  /** Writes the entry's file: these bytes, or this text's UTF-8. */
  write(entry: Uint8Array | string): Promise<void> {
    return writeFile(this.file, entry);
  }

  /** Gives the entrant's key this password, in a keystore under this label and in the password file. */
  async setPassword(password: string, label = ENTRANT): Promise<void> {
    await this.e.keystores.write(label, keystoreText(AUTHOR_KEY, password));
    await writeFile(this.passwordFile, password);
  }

  /** One run with no terminal and its input closed, and what it puts out. */
  async putOut(options: SignOptions = {}): Promise<PutOut> {
    const { seams, settings, label = ENTRANT, file = this.file, onStart } = options;
    const w: World = world({
      env: { POLYGON_RPC_URL: this.e.env.POLYGON_RPC_URL, OSPEX_ENTRY_PASSWORD_FILE: this.passwordFile, ...settings },
      origins: this.e.origins,
      tty: false,
      seams: { recorder: RECORDER, ...seams },
    });
    onStart?.(w);
    const watch = { typedData: (data: TypedData) => void this.signings.push(data), transaction: () => assert.fail('no transaction is signed') };
    const code = await watchingSigner(watch, () => run(['sign-entry', label, file, '--keystores', this.e.keystores.path], w.ctx));
    return { code, stdout: w.stdout(), stderr: w.stderr() };
  }

  /** The same, held to one line of JSON on stdout, and none of the world's secrets or paths on either stream. */
  async sign(options: SignOptions = {}): Promise<SignRun> {
    const { code, stdout, stderr } = await this.putOut(options);
    assert.match(stdout, /^\{[^\n]*\}\n$/, 'stdout is one line of JSON');
    const result = JSON.parse(stdout) as SignEntryResult;
    assert.deepEqual(Object.keys(result), Object.keys(signEntryRefused('')));
    const hidden = [PASSWORD, AUTHOR_KEY.slice(2), this.root, this.e.keystores.path, ...this.e.origins.map((origin) => new URL(origin).host)];
    assert.deepEqual(leaks([{ name: 'stdout', text: stdout }, { name: 'stderr', text: stderr }], hidden.flatMap((text) => [text, JSON.stringify(text).slice(1, -1)])), []);
    return { code, result, stderr };
  }

  /** Holds the next run to one signature, of the entry in the file. */
  async signsOnce(options: SignOptions = {}): Promise<SignRun> {
    const before = this.signings.length;
    const r = await this.sign(options);
    assert.deepEqual([r.code, r.result.state, r.result.refusal, this.signings.length - before], [0, 'signed', null, 1], r.stderr);
    return r;
  }

  /** Holds the next run to a refusal by this name, with one line that says it, every other field null and the signer asked for nothing. */
  async refuses(name: string, options: SignOptions = {}, what = name): Promise<SignRun> {
    const before = this.signings.length;
    const r = await this.sign(options);
    assert.deepEqual([r.code, r.result, this.signings.length - before], [1, signEntryRefused(name), 0], `${what}: ${r.stderr}`);
    assert.match(r.stderr, /^[^\n]+\n$/, what);
    return r;
  }
}

/** Runs a test body in a fresh world whose file holds a right entry. */
export async function withEntry(body: (w: EntryWorld) => Promise<void>): Promise<void> {
  const e = await example();
  const root = await mkdtemp(join(tmpdir(), 'by-hand-entry-'));
  const w = new EntryWorld(e, root);
  await e.keystores.write(ENTRANT, keystoreText(AUTHOR_KEY, PASSWORD));
  await writeFile(w.passwordFile, `${PASSWORD}\n`, { encoding: 'utf8', mode: 0o600 });
  await w.write(entryText());
  try {
    await body(w);
    assert.deepEqual(refused, [], 'no request leaves the fakes');
    assert.equal(e.chain.requests.some((r) => r.method === 'eth_sendRawTransaction'), false, 'nothing is sent');
  } finally {
    await e.stop();
    await rm(root, { recursive: true, force: true });
  }
}

export { GAME, PASSWORD };
