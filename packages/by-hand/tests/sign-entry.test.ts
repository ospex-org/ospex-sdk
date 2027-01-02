import './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import { concat, hashTypedData, keccak256, pad, recoverTypedDataAddress, toBytes, toHex, type Address, type Hex } from 'viem';
import { formatId, FORMATS, readEntry } from '../src/entry.js';
import { signEntryLine, signEntryRefused } from '../src/entry-result.js';
import { ENTRY_PASSWORD_SETTING } from '../src/sign-entry.js';
import { GAMES_ENTRY, openCommitment, openTypedData, RECORDER as PACKAGE_RECORDER, signOpen } from '../src/recorder.js';
import { Protected } from '../src/render.js';
import { openSigner, typedSigner } from '../src/unlock.js';
import * as W from '../src/words.js';
import { ASKED_ELSEWHERE, runBuilt } from './built.js';
import { ENTRANT, entryFields, entryText, FITTING, GAME, PASSWORD, withEntry, type EntryWorld, type PutOut, type SignOptions } from './entry-world.js';
import { BETTOR_LABEL, SET, START } from './example.js';
import { AUTHOR, AUTHOR_KEY, DEPLOYED, OTHER_GAMES, README_EXAMPLE, RECORDER, RECORDER_FORMATS, type RecorderFormat } from './fake-recorder.js';
import { STRANGER, STRANGER_KEY } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import { DIST, reachedBy, TEXTS } from './reach.js';
import { found, leaks, shapes } from './scanner.js';
import type { World } from './world.js';

/** The recorder's typed data for an open entry, this test's own copy of its README's. */
const TYPED = {
  domain: { name: 'OspexRecorder', version: '1', chainId: 137, verifyingContract: RECORDER },
  types: {
    Open: [
      { name: 'author', type: 'address' },
      { name: 'gameId', type: 'uint256' },
      { name: 'format', type: 'bytes32' },
      { name: 'answer', type: 'string' },
      { name: 'expiry', type: 'uint256' },
    ],
  },
  primaryType: 'Open',
} as const;

/** The ids of the three formats, each the Keccak-256 of its name. */
const idOf = (name: string): Hex => keccak256(toBytes(name));

/** A commitment by the README's nine words, laid one after the other by hand from the entry's bytes. */
function commitmentByHand(bytes: Uint8Array, format: string, games: Address): Hex {
  const word = (value: Hex): Hex => pad(value, { size: 32 });
  return keccak256(concat([idOf('OspexRecorder.answer.v1'), word(toHex(137n)), word(RECORDER), word(games), word(AUTHOR.address), word(toHex(GAME)), idOf(format), keccak256(bytes), word('0x00')]));
}

/** A signature with its last byte, 27 or 28, turned to the other: still in the chain's form, and another key's. */
const turned = (signature: Hex): Hex => `${signature.slice(0, -2)}${signature.endsWith('1b') ? '1c' : '1b'}` as Hex;

const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf];
const POSIX = process.platform !== 'win32';
/** The most bytes that a password file has. */
const PASSWORD_BYTES = 1_024;
/** The formats that the commands are held to: the recorder's own, by name and id. */
const NAMED = Object.entries(RECORDER_FORMATS) as Array<[RecorderFormat, Hex]>;
const utf8 = (text: string): Buffer => Buffer.from(text, 'utf8');

/** A right entry of exactly this many bytes. */
function entryOfLength(length: number, filler = 'x'): string {
  const room = length - utf8(entryText({ note: '' })).length;
  const note = filler.repeat(Math.floor(room / utf8(filler).length));
  return entryText({ note: note + 'x'.repeat(room - utf8(note).length) });
}

describe("the recorder's worked example", () => {
  const { recorder, games, author, gameId, format, answer, expiry } = README_EXAMPLE;
  const entry = { author, gameId, format, answer };

  it('its digest, its commitment and its signature are the ones that its README and its tests hold', async () => {
    assert.equal(utf8(answer).length, README_EXAMPLE.answerBytes);
    assert.equal(hashTypedData(openTypedData(recorder, entry, expiry)), README_EXAMPLE.digest);
    assert.equal(openCommitment(recorder, games, entry), README_EXAMPLE.commitment);

    const opened = await openSigner(keystoreText(AUTHOR_KEY, PASSWORD), PASSWORD, new Protected([]));
    assert.ok(opened.ok && opened.address === author);
    assert.equal(await signOpen(typedSigner(opened.address, opened.signer), recorder, entry, expiry), README_EXAMPLE.signature);
  });
});

describe("the recorder's address", () => {
  it('is the one that it was deployed at, and is in the source once', async () => {
    assert.equal(PACKAGE_RECORDER, DEPLOYED);
    const source = join(DIST, '..', 'src');
    const held: Array<[string, number]> = [];
    for (const file of await readdir(source)) {
      const count = (await readFile(join(source, file), 'utf8')).toLowerCase().split(DEPLOYED.toLowerCase()).length - 1;
      if (count > 0) held.push([file, count]);
    }
    assert.deepEqual(held, [['recorder.ts', 1]]);
  });

  it("its games set is held to the signpost's entry 1", () => assert.equal(GAMES_ENTRY, 1n));
});

describe('an entry that is signed', () => {
  for (const [name, id] of NAMED) {
    it(`${name}: one Open, for the recorder on chain 137, with the file's own bytes, by its author, until the game's start`, async () => {
      await withEntry(async (w) => {
        const text = FITTING[name];
        await w.write(text);
        const { result, stderr } = await w.signsOnce();

        const message = { author: AUTHOR.address, gameId: GAME, format: id, answer: text, expiry: START };
        assert.deepEqual(w.signings, [{ ...TYPED, message }]);
        const latest = w.e.chain.blocks.get(w.e.chain.latest)!;
        assert.deepEqual(result, {
          state: 'signed',
          refusal: null,
          author: AUTHOR.address,
          game: GAME.toString(),
          format: name,
          commitment: commitmentByHand(utf8(text), name, SET.games),
          expiry: START.toString(),
          signature: result.signature,
          block: { number: latest.number.toString(), hash: latest.hash, time: latest.timestamp.toString() },
        });
        assert.equal(await recoverTypedDataAddress({ ...TYPED, message, signature: result.signature as Hex }), AUTHOR.address);
        assert.deepEqual(w.recorder.reads, [{ of: 'recorder', at: toHex(latest.number) }, { of: 'start', at: toHex(latest.number) }]);
        assert.match(stderr, new RegExp(`^${ENTRANT} signed a ${name} entry on game ${GAME}\\.`));
      });
    });
  }

  it('another start gives another expiry and another signature, and the same commitment', async () => {
    await withEntry(async (w) => {
      const { result: first } = await w.signsOnce();
      w.e.chain.games.get(GAME)!.start = START + 3_600n;
      const { result: second } = await w.signsOnce();
      assert.deepEqual([first.expiry, second.expiry], [START.toString(), (START + 3_600n).toString()]);
      assert.equal(second.commitment, first.commitment);
      assert.notEqual(second.signature, first.signature);
    });
  });

  it('a start that has passed is signed for all the same: the recorder is what refuses it', async () => {
    await withEntry(async (w) => {
      const passed = w.e.chain.blocks.get(w.e.chain.latest)!.timestamp - 1n;
      w.e.chain.games.get(GAME)!.start = passed;
      assert.equal((await w.signsOnce()).result.expiry, passed.toString());
    });
  });

  it('it writes no file', async () => {
    await withEntry(async (w) => {
      const files = async (): Promise<string[]> => (await Promise.all([w.root, w.e.keystores.path].map((folder) => readdir(folder)))).flat();
      const before = await files();
      await w.signsOnce();
      assert.deepEqual(await files(), before);
    });
  });
});

describe('nothing but an Open for the recorder, on chain 137, by its own author', () => {
  it('a node on another chain is refused, and the right one signs', async () => {
    await withEntry(async (w) => {
      await w.signsOnce();
      w.e.chain.chainId = 80_002n;
      await w.refuses('WRONG_CHAIN');
      w.e.chain.chainId = 137n;
      await w.signsOnce();
    });
  });

  it("another author's entry is refused, and so is this one under another's key", async () => {
    await withEntry(async (w) => {
      await w.signsOnce();
      await w.refuses('NOT_ITS_AUTHOR', { label: BETTOR_LABEL });
      await w.write(entryText({ author: STRANGER.address.toLowerCase() }));
      const { stderr } = await w.refuses('NOT_ITS_AUTHOR');
      assert.ok(stderr.includes(AUTHOR.address), stderr);
    });
  });

  it('a format that is not one of the three names is refused, and each of the three signs', async () => {
    await withEntry(async (w) => {
      for (const [format] of NAMED) {
        await w.write(entryText({ format }));
        await w.signsOnce();
      }
      for (const format of ['', 'ospex.rule-pick.v2', 'ospex.rule-pick', 'OSPEX.RULE-PICK.V1', ' ospex.rule-pick.v1', 'ospex.rule-pick.v1\n', 'toString', idOf('ospex.rule-pick.v1')]) {
        await w.write(entryText({ format }));
        await w.refuses('UNKNOWN_FORMAT', {}, JSON.stringify(format));
      }
    });
  });

  it("a signature that is not the author's is dropped", async () => {
    await withEntry(async (w) => {
      const { result } = await w.signsOnce();
      for (const broken of [turned, (signature: Hex) => signature.slice(0, -2) as Hex, (): Hex => README_EXAMPLE.signature]) {
        const r = await w.sign({ seams: { afterEntrySignature: broken } });
        assert.deepEqual([r.code, r.result.refusal, r.result.signature], [1, 'SIGNATURE_DIFFERS', null], r.stderr);
      }
      assert.equal((await w.signsOnce({ seams: { afterEntrySignature: (signature) => signature } })).result.signature, result.signature);
    });
  });

  it("a recorder that names another games set than the signpost is refused with both, and one that names the signpost's signs", async () => {
    await withEntry(async (w) => {
      await w.signsOnce();
      w.recorder.games = OTHER_GAMES;
      const r = await w.sign();
      const line = `The recorder names another games set: its own is ${OTHER_GAMES}, the signpost's is ${SET.games}. Report it. Nothing was signed.\n`;
      assert.deepEqual([r.code, r.result, r.stderr, w.signings.length], [1, signEntryRefused('GAMES_DIFFER'), line, 1]);
      w.recorder.games = SET.games;
      await w.signsOnce();
    });
  });

  it('an entry is signed whatever becomes of the betting set: one that is retired, and one whose contracts are gone', async () => {
    await withEntry(async (w) => {
      const { chain } = w.e;
      chain.entry.status = 2;
      await w.signsOnce();
      for (const contract of chain.entry.contracts) chain.code.delete(contract.toLowerCase());
      await w.signsOnce();
    });
  });

  it("the built command asks the recorder at its own address and no node but its setting's, and signs nothing where that names another games set", async () => {
    await withEntry(async (w) => {
      w.recorder.address = DEPLOYED;
      w.recorder.games = OTHER_GAMES;
      const node = w.e.chain.server.origin;
      const argv = ['sign-entry', ENTRANT, w.file, '--keystores', w.e.keystores.path];
      const env = { POLYGON_RPC_URL: node, [ENTRY_PASSWORD_SETTING]: w.passwordFile };
      const r = await runBuilt(argv, env, node);
      assert.deepEqual([r.status, r.stdout, w.recorder.reads.map(({ of }) => of)], [1, signEntryLine(signEntryRefused('GAMES_DIFFER')), ['recorder']], r.stderr);
      assert.equal((await runBuilt(argv, env, 'https://node.invalid')).status, ASKED_ELSEWHERE, 'a run that asks another origin is ended');
      w.recorder.address = RECORDER;
      w.recorder.games = SET.games;
      await w.signsOnce();
    });
  });
});

describe("the entry's bytes", () => {
  it('1 to 4,096 bytes, counted as bytes and not as letters', async () => {
    await withEntry(async (w) => {
      for (const filler of ['x', 'é', '−']) {
        const most = entryOfLength(4_096, filler);
        assert.equal(utf8(most).length, 4_096);
        await w.write(most);
        assert.equal((await w.signsOnce()).result.commitment, commitmentByHand(utf8(most), 'ospex.rule-pick.v1', SET.games));
        await w.write(entryOfLength(4_097, filler));
        await w.refuses('ENTRY_SIZE', {}, `4,097 bytes of ${filler}`);
      }
      await w.write('');
      await w.refuses('ENTRY_SIZE');
    });
  });

  it('bytes that do not come back the same from text are refused, and the text that they nearly are signs', async () => {
    await withEntry(async (w) => {
      const right = utf8(entryText());
      const inNote = (bytes: number[]): Buffer => {
        const [before, after] = entryText({ note: '|' }).split('|') as [string, string];
        return Buffer.concat([utf8(before), Buffer.from(bytes), utf8(after)]);
      };
      const cases: Array<[string, Uint8Array]> = [
        ['a byte-order mark', Buffer.concat([Buffer.from(BYTE_ORDER_MARK), right])],
        ['a byte that starts nothing', inNote([0xff])],
        ['a letter in another encoding', inNote([0xe9])],
        ['a letter cut short', inNote([0xe2, 0x88])],
        ['a letter spelled too long', inNote([0xc0, 0xaf])],
        ['half of a pair', inNote([0xed, 0xa0, 0x80])],
        ['UTF-16', Buffer.from(entryText(), 'utf16le')],
      ];
      for (const [what, bytes] of cases) {
        await w.write(bytes);
        await w.refuses('ENTRY_TEXT', {}, what);
      }
      for (const bytes of [right, inNote([0xe2, 0x88, 0x92]), inNote([0xef, 0xbf, 0xbd]), inNote(BYTE_ORDER_MARK)]) {
        await w.write(bytes);
        assert.equal((await w.signsOnce()).result.commitment, commitmentByHand(bytes, 'ospex.rule-pick.v1', SET.games));
      }
    });
  });

  it('bytes that do not give a format, a game and an author are refused', async () => {
    await withEntry(async (w) => {
      const without = (name: string): string => JSON.stringify(Object.fromEntries(Object.entries(entryFields()).filter(([key]) => key !== name)));
      const game = (id: unknown): string => entryText({ game: { id } });
      const author = AUTHOR.address.toLowerCase();
      const cases = [
        'Portland −7.5',
        '[]',
        'null',
        `${entryText()}}`,
        ...['format', 'game', 'author'].map(without),
        ...[undefined, null, '431', 0, -1, 431.5, 2 ** 53, [431]].map(game),
        entryText({ game: Number(GAME) }),
        entryText({ format: ['ospex.rule-pick.v1'] }),
        ...[AUTHOR.address, author.toUpperCase(), author.slice(2), author.slice(0, -1), `${author}0`, ` ${author}`, ENTRANT, null].map((other) => entryText({ author: other })),
      ];
      for (const text of cases) {
        await w.write(text);
        await w.refuses('ENTRY_FORM', {}, text);
      }
      assert.equal(readEntry(utf8(game(2 ** 53))), 'ENTRY_FORM');
      const largest = readEntry(utf8(game(Number.MAX_SAFE_INTEGER)));
      assert.ok(typeof largest !== 'string' && largest.gameId === 9_007_199_254_740_991n);
      await w.write(entryText());
      await w.signsOnce();
    });
  });

  it("a file that is not there is refused, and its path is on neither stream", async () => {
    await withEntry(async (w) => {
      await w.refuses('ENTRY_FILE', { file: join(w.root, 'no-such.entry') });
      await w.refuses('ENTRY_FILE', { file: w.root });
      await w.signsOnce();
    });
  });
});

describe('an entry that holds a secret', () => {
  /** A password whose text JSON writes another way. */
  const QUOTED = 'a "made-up" password\\for tests';

  it('the password, in any letters and in any field, is refused, and the same words without it sign', async () => {
    await withEntry(async (w) => {
      const texts = [entryText({ note: `The word is ${PASSWORD}.` }), entryText({ note: PASSWORD.toUpperCase() }), entryText({ [PASSWORD]: 1 }), entryText({ note: PASSWORD }).replace('made', '\\u006dade')];
      for (const text of texts) {
        await w.write(text);
        await w.refuses('ENTRY_HOLDS_SECRET', {}, text);
      }
      await w.write(entryText({ note: `The word is ${PASSWORD.slice(1)}.` }));
      await w.signsOnce();
    });
  });

  it('a password that JSON writes another way is refused too', async () => {
    await withEntry(async (w) => {
      await w.e.keystores.write(ENTRANT, keystoreText(AUTHOR_KEY, QUOTED));
      await writeFile(w.passwordFile, QUOTED);
      const text = entryText({ note: QUOTED });
      assert.equal(text.includes(QUOTED), false);
      await w.write(text);
      await w.refuses('ENTRY_HOLDS_SECRET');
      const twice = (first: string): string => entryText().replace('{', `{"note":${JSON.stringify(first)},`);
      await w.write(twice(QUOTED));
      await w.refuses('ENTRY_HOLDS_SECRET', {}, 'a field that is there twice, the secret in the first');
      await w.write(twice('no secret'));
      await w.signsOnce();
    });
  });

  it('the key is refused, with 0x and without, in either case and inside a longer run; another 64 digits sign', async () => {
    await withEntry(async (w) => {
      const digits = AUTHOR_KEY.slice(2);
      for (const note of [AUTHOR_KEY, digits, digits.toUpperCase(), `ab${digits}cd`]) {
        await w.write(entryText({ note }));
        await w.refuses('ENTRY_HOLDS_SECRET', {}, note);
      }
      await w.write(entryText({ note: keccak256(toBytes('the hash of a made-up record')) }));
      await w.signsOnce();
    });
  });
});

describe('what a run puts out', () => {
  const REFUSED = 'RESULT_HOLDS_SECRET';
  /** The one line of a result that is held back, its fields in order. */
  const HELD_BACK = `{"state":"refused","refusal":"${REFUSED}","author":null,"game":null,"format":null,"commitment":null,"expiry":null,"signature":null,"block":null}\n`;
  /** A part of an address that is long enough to be a credential, made up. */
  const NODE_PART = 'made-up-node-part';
  const DIGITS = AUTHOR_KEY.slice(2);

  /** The whole line of the signed entry in the world's file, made here field by field and with the author's own signature. */
  async function wholeLine(w: EntryWorld): Promise<string> {
    const { number, hash, timestamp } = w.e.chain.blocks.get(w.e.chain.latest)!;
    const [format, id] = NAMED[1]!;
    const text = entryText();
    const signature = await AUTHOR.signTypedData({ ...TYPED, message: { author: AUTHOR.address, gameId: GAME, format: id, answer: text, expiry: START } });
    const commitment = commitmentByHand(utf8(text), format, SET.games);
    return `{"state":"signed","refusal":null,"author":"${AUTHOR.address}","game":"${GAME}","format":"${format}","commitment":"${commitment}","expiry":"${START}","signature":"${signature}","block":{"number":"${number}","hash":"${hash}","time":"${timestamp}"}}\n`;
  }

  /** One run that makes one signature, whatever it then puts out. */
  async function signing(w: EntryWorld, options: SignOptions = {}): Promise<PutOut> {
    const before = w.signings.length;
    const r = await w.putOut(options);
    assert.equal(w.signings.length - before, 1, 'one signature is made');
    return r;
  }

  /** Where a run put out any of these values, each one clipped. */
  const leftIn = ({ stdout, stderr }: PutOut, values: readonly string[]): string[] => leaks([{ name: 'stdout', text: stdout }, { name: 'stderr', text: stderr }], values);

  const nodeWith = (w: EntryWorld, part: string): SignOptions => ({ settings: { POLYGON_RPC_URL: `${w.e.env.POLYGON_RPC_URL}/${part}` } });

  /** A value that no line may hold, how a run comes to know it, and the same run with another one. */
  interface Held {
    name: string;
    value: string;
    set: (w: EntryWorld, value: string) => Promise<SignOptions>;
    other: string;
  }

  const inResult: Held[] = [
    { name: 'the password', value: START.toString(), set: (w, value) => w.setPassword(value).then(() => ({})), other: (START + 1n).toString() },
    { name: "a part of the node's address", value: START.toString(), set: async (w, value) => nodeWith(w, `?made-up=${value}`), other: (START + 1n).toString() },
    {
      name: 'the key',
      value: AUTHOR_KEY,
      set: async (w, value) => {
        w.e.chain.blocks.get(w.e.chain.latest)!.hash = value as Hex;
        return {};
      },
      other: idOf('the hash of a made-up block'),
    },
  ];
  for (const { name, value, set, other } of inResult) {
    it(`a result that would hold ${name} is held back whole and ends refused, and with another value the same result goes out byte for byte`, async () => {
      await withEntry(async (w) => {
        const held = await signing(w, await set(w, value));
        assert.deepEqual([held.code, held.stdout === HELD_BACK], [1, true], 'the one line is that of a result held back');
        assert.deepEqual([leftIn(held, shapes(value)), /nothing was signed/i.test(held.stderr)], [[], false], 'the value is nowhere, and a signature that was made is not denied');

        const { code, stdout } = await signing(w, await set(w, other));
        assert.deepEqual([code, stdout], [0, await wholeLine(w)]);
      });
    });
  }

  const inWords: Held[] = [
    { name: 'the password', value: `a-${PASSWORD}`, set: (w, value) => w.setPassword(PASSWORD, value).then(() => ({ label: value })), other: 'a-label' },
    { name: 'the key', value: DIGITS, set: (w, value) => w.setPassword(PASSWORD, value).then(() => ({ label: value })), other: 'a-label' },
    { name: "a part of the node's address", value: NODE_PART, set: (w, value) => w.setPassword(PASSWORD, value).then(() => ({ ...nodeWith(w, NODE_PART), label: value })), other: 'a-label' },
  ];
  for (const { name, value, set, other } of inWords) {
    it(`words that would hold ${name} are left out, with the same result beside them, and with another label they go out`, async () => {
      await withEntry(async (w) => {
        const held = await signing(w, await set(w, value));
        assert.deepEqual([held.code, held.stdout], [0, await wholeLine(w)]);
        assert.deepEqual(leftIn(held, [PASSWORD, ...shapes(value)]), []);
        assert.match(held.stderr, /^[^\n]+\n$/, 'one line says that a line is left out');

        const { stdout, stderr } = await signing(w, await set(w, other));
        assert.deepEqual([stdout, stderr], [await wholeLine(w), `${W.SIGN_ENTRY.signed(other, NAMED[1]![0], GAME.toString())}\n`]);
      });
    });
  }

  const refusals: Array<{ name: string; keystore: string | null; refusal: string; line: (label: string) => string }> = [
    { name: 'names no keystore', keystore: null, refusal: 'KEYSTORE', line: W.U5 },
    { name: 'names a file that is no keystore', keystore: '{}', refusal: 'KEYSTORE', line: W.U6 },
    { name: 'names a keystore of another password', keystore: keystoreText(AUTHOR_KEY, 'another-made-up-password'), refusal: 'WRONG_PASSWORD', line: (label) => W.TAKE.wrongPassword(ENTRY_PASSWORD_SETTING, label) },
    { name: "names another author's keystore", keystore: keystoreText(STRANGER_KEY, PASSWORD), refusal: 'NOT_ITS_AUTHOR', line: (label) => W.SIGN_ENTRY.author(label, STRANGER.address) },
  ];
  for (const { name, keystore, refusal, line } of refusals) {
    it(`a refusal keeps its name and leaves out the words with the label where the label holds the password and ${name}`, async () => {
      await withEntry(async (w) => {
        for (const label of [PASSWORD, `my-${PASSWORD}-1`, 'a-label']) {
          if (keystore !== null) await w.e.keystores.write(label, keystore);
          const r = await w.putOut({ label });
          assert.deepEqual([r.code, r.stdout, w.signings.length], [1, signEntryLine(signEntryRefused(refusal)), 0]);
          assert.equal(r.stderr === `${line(label)}\n`, label === 'a-label', `${refusal}: its words go out with a label that holds nothing, and with no other`);
          assert.deepEqual(leftIn(r, shapes(PASSWORD)), []);
        }
      });
    });
  }

  it('where no line may go out in place of one that is held back, that stream stays empty', async () => {
    await withEntry(async (w) => {
      await w.setPassword('"refusal":');
      const result = await signing(w);
      assert.deepEqual([result.code, result.stdout], [1, '']);

      const text = entryText({ game: { id: Number(GAME) }, note: 'no-space' });
      assert.equal(text.includes(' '), false);
      await w.write(text);
      await w.setPassword(' ');
      const words = await signing(w);
      assert.deepEqual([words.code, (JSON.parse(words.stdout) as { state: string }).state, words.stderr], [0, 'signed', '']);
    });
  });

  it("an entry that holds a part of the node's address is signed as before: what may go out is no limit on what is signed", async () => {
    await withEntry(async (w) => {
      await w.write(entryText({ note: NODE_PART }));
      const { code, stdout } = await signing(w, nodeWith(w, NODE_PART));
      assert.deepEqual([code, (JSON.parse(stdout) as { state: string }).state], [0, 'signed']);
    });
  });
});

describe('what stops a run', () => {
  it('a game with no start on the chain is refused by its number, and with a start it signs', async () => {
    await withEntry(async (w) => {
      const game = w.e.chain.games.get(GAME)!;
      game.start = 0n;
      assert.ok((await w.refuses('NO_WRITTEN_START')).stderr.includes(GAME.toString()));
      game.start = START;
      await w.signsOnce();
      await w.write(entryText({ game: { id: 9_999 } }));
      await w.refuses('NO_WRITTEN_START');
    });
  });

  it('a setting that is missing or malformed is refused by its name', async () => {
    await withEntry(async (w) => {
      const cases: Array<[string, string | undefined]> = [
        ['POLYGON_RPC_URL', undefined],
        ['POLYGON_RPC_URL', 'http://node.invalid'],
        [ENTRY_PASSWORD_SETTING, undefined],
        [ENTRY_PASSWORD_SETTING, 'password-file'],
      ];
      for (const [name, value] of cases) {
        const { stderr } = await w.refuses('SETTINGS', { settings: { [name]: value } }, `${name} ${value}`);
        assert.ok(stderr.startsWith(name), stderr);
      }
      await w.signsOnce();
    });
  });

  it('a password file that cannot be used, a wrong password and a keystore that cannot be opened are each refused', async () => {
    await withEntry(async (w) => {
      await w.refuses('KEYSTORE', { label: 'no-such-keystore' });
      const folder = join(w.root, 'a-folder');
      await mkdir(folder);
      await w.refuses('PASSWORD_FILE', { settings: { [ENTRY_PASSWORD_SETTING]: folder } });
      await w.refuses('PASSWORD_FILE', { settings: { [ENTRY_PASSWORD_SETTING]: join(w.root, 'no-such-file') } });
      if (process.platform !== 'win32') {
        await chmod(w.passwordFile, 0o640);
        await w.refuses('PASSWORD_FILE');
        await chmod(w.passwordFile, 0o600);
      }
      await writeFile(w.passwordFile, 'another-made-up-password');
      await w.refuses('WRONG_PASSWORD');
      await writeFile(w.passwordFile, PASSWORD);
      await w.signsOnce();
    });
  });

  it('a password file that its group can read is refused and nothing is signed, and one that its owner alone can read signs', { skip: !POSIX }, async () => {
    await withEntry(async (w) => {
      await chmod(w.passwordFile, 0o640);
      const { code, stdout, stderr } = await w.putOut();
      assert.deepEqual([code, w.signings.length, stderr, stdout], [1, 0, `${W.TAKE.passwordFile(ENTRY_PASSWORD_SETTING)}\n`, signEntryLine(signEntryRefused('PASSWORD_FILE'))]);
      await chmod(w.passwordFile, 0o600);
      await w.signsOnce();
    });
  });

  it('a password file of one byte over 1 KiB is refused and nothing is signed, and one of 1 KiB signs', async () => {
    await withEntry(async (w) => {
      await w.setPassword('x'.repeat(PASSWORD_BYTES + 1));
      const { stderr } = await w.refuses('PASSWORD_FILE');
      assert.equal(stderr, `${W.TAKE.passwordFile(ENTRY_PASSWORD_SETTING)}\n`);
      await w.setPassword('x'.repeat(PASSWORD_BYTES));
      await w.signsOnce();
    });
  });

  it('a node that does not answer, or that has no recorder, is refused', async () => {
    await withEntry(async (w) => {
      const inner = w.e.chain.intercept!;
      w.e.chain.intercept = () => ({ reply: { drop: true } });
      await w.refuses('NODE_SILENT');
      w.e.chain.intercept = (method, params) => (method === 'eth_call' ? { result: '0x' } : inner(method, params));
      await w.refuses('UNEXPECTED');
      w.e.chain.intercept = inner;
      await w.signsOnce();
    });
  });

  it('a run that is stopped while its key opens signs nothing', async () => {
    await withEntry(async (w) => {
      const { unlock } = KeystoreSigner;
      const onStart = ({ controller }: World): void => {
        KeystoreSigner.unlock = (...given) => {
          controller.abort();
          return unlock.apply(KeystoreSigner, given);
        };
      };
      try {
        await w.refuses('INTERRUPTED', { onStart });
      } finally {
        KeystoreSigner.unlock = unlock;
      }
      await w.signsOnce();
    });
  });

  it('the built command says in one line why it stopped, for arguments, for settings and for an error that nothing catches', async () => {
    const crash = `process.on('newListener', (name) => name === 'uncaughtException' && queueMicrotask(() => { throw new Error('${PASSWORD}'); }))`;
    const cases: Array<{ argv: string[]; options: string[]; refusal: string }> = [
      { argv: ['sign-entry', 'nobody', 'pick.entry'], options: [], refusal: 'SETTINGS' },
      ...[['sign-entry'], ['sign-entry', 'nobody'], ['sign-entry', '../nobody', 'pick.entry'], ['sign-entry', 'nobody', 'pick.entry', 'another.entry'], ['sign-entry', 'nobody', 'pick.entry', '--game', '431'], ['sign-entry', 'nobody', 'pick.entry', '--keystores']].map((argv) => ({
        argv,
        options: [],
        refusal: 'ARGUMENTS',
      })),
      { argv: ['sign-entry', 'nobody', 'pick.entry'], options: ['--import', `data:text/javascript,${encodeURIComponent(crash)}`], refusal: 'UNEXPECTED' },
    ];
    for (const { argv, options, refusal } of cases) {
      const r = spawnSync(process.execPath, [...options, join(DIST, 'main.js'), ...argv], { env: {}, input: '', encoding: 'utf8' });
      assert.match(r.stdout, /^\{[^\n]*\}\n$/, argv.join(' '));
      const line = JSON.parse(r.stdout) as { state: string; refusal: string };
      assert.deepEqual([r.status, line.state, line.refusal, r.stderr.length > 0], [1, 'refused', refusal, true], argv.join(' '));
      assert.deepEqual(found(r.stdout + r.stderr, shapes(PASSWORD)), []);
    }
  });
});

describe('what it reaches', () => {
  for (const { name, read } of TEXTS) {
    it(`no code of this package that signs or sends a transaction, or that asks a person for anything, by ${name}`, async () => {
      const sends = /eth_sendRawTransaction|sendRaw|signTransaction|serializeTransaction/;
      const asks = /(?:ctx|process)\.stdin|setRawMode|readline/;
      const reached = await reachedBy('sign-entry.js', read);
      for (const needed of ['recorder.js', 'entry.js', 'unlock.js']) assert.ok(reached.has(needed), needed);
      for (const [file, text] of reached) assert.deepEqual([sends.test(text), asks.test(text)], [false, false], file);
      const other = await reachedBy('setup.js', read);
      assert.deepEqual([sends.test(other.get('transaction.js') ?? ''), asks.test(other.get('prompt.js') ?? '')], [true, true], 'the search finds both where they are');
    });
  }

  it("the formats that it takes are the recorder's own list, each by its name and its id, and no other", () => {
    assert.deepEqual(FORMATS.map((name) => [name, formatId(name)]), NAMED);
  });

  it("a format's id is the Keccak-256 of its name", () => {
    assert.deepEqual(FORMATS.map(formatId), FORMATS.map(idOf));
  });
});
