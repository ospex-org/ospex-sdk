import './guard.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { getAddress, toHex, zeroHash, type Hex } from 'viem';
import { FORMATS } from '../src/entry.js';
import { ACTIONS, readEntriesRefused } from '../src/read-result.js';
import { RECORD_STATES } from '../src/recorder.js';
import * as W from '../src/words.js';
import { ENTRANT, entryFields, entryText, FITTING } from './entry-world.js';
import { PASSWORD, SET } from './example.js';
import { AUTHOR, ACTION, DEPLOYED, keyOf, OTHER_GAMES, RECORD_STATE, RECORDER } from './fake-recorder.js';
import { STRANGER } from './keys.js';
import { DIST, reachedBy, TEXTS } from './reach.js';
import { faultsIn, FINAL, FIRST, GAME, idOf, MODEL, SALT, SECOND, SPAN, START, STARTED, THIRD, withReader, type KeptLog, type Put } from './read-world.js';
import { found, shapes } from './scanner.js';

const author = AUTHOR.address.toLowerCase();
/** A row of the list of entrants, for the author unless a test names another. */
const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ entrant: ENTRANT, address: author, first: Number(FIRST), last: null, ...over });
/** The characters of `0x`, and of one word of an event's data after it. */
const HEX_PREFIX = '0x'.length;
const WORD = 64;
/** An entry of the author's that is not any other one here. */
const noted = (note: string): string => entryText({ note });

/** One check of a decoded entry: the entry that fails it, and the same one put right. */
const ENTRY_CHECKS: Array<{ name: string; fault: string; wrong: Put[]; right: Put[] }> = [
  { name: "4. a commitment that is not its answer's", fault: 'COMMITMENT', wrong: [{ says: { commitment: idOf('another') } }, { says: { answer: `${FITTING[MODEL]} ` } }], right: [{}] },
  {
    name: '5. an entry that the record does not have as its event says',
    fault: 'NO_RECORD',
    wrong: [{ state: RECORD_STATE.absent }, { state: RECORD_STATE.sealed }, { state: RECORD_STATE.opened }, { says: { start: START + 1n } }],
    right: [{}],
  },
  { name: '6. an open at the start or after it', fault: 'TIME', wrong: [{ block: STARTED }, { block: STARTED + 1n }], right: [{ block: STARTED - 1n }] },
  { name: '8. a format that is not known', fault: 'UNKNOWN_FORMAT', wrong: [{ format: idOf('ospex.model-pick.v2') }], right: [{}] },
  {
    name: '8. an answer that does not read by its format',
    fault: 'UNKNOWN_FORMAT',
    wrong: [{ text: 'no JSON' }, { text: FITTING['ospex.rule-pick.v1'] }, { text: `${FITTING[MODEL]}}` }],
    right: [{}],
  },
  { name: '9. an answer that names another author', fault: 'NOT_ITS_AUTHOR', wrong: [{ text: FITTING[MODEL].replace(author, STRANGER.address.toLowerCase()) }], right: [{}] },
  { name: '10. an answer that names another game', fault: 'NOT_ITS_GAME', wrong: [{ text: FITTING[MODEL].replace(`"id":${GAME}`, '"id":999') }], right: [{}] },
];

describe('the entries that are read', () => {
  for (const name of FORMATS) {
    it(`${name}: everything that the chain says of it, and no fault`, async () => {
      await withReader(async (w) => {
        const log = w.open({ text: FITTING[name], format: idOf(name) });
        const result = await w.whole();
        assert.deepEqual(result.from, w.named(FIRST));
        const { commitment } = result.entries[0]!;
        assert.deepEqual(result.entries, [
          {
            author: AUTHOR.address,
            entrant: ENTRANT,
            game: GAME.toString(),
            format: name,
            formatId: idOf(name),
            commitment,
            record: { state: 'open', start: START.toString() },
            faults: [],
            events: [
              {
                block: w.named(log.block),
                transaction: log.transaction,
                log: '0',
                says: { action: 'open', start: START.toString(), answer: FITTING[name], bytes: null, salt: zeroHash },
                raw: null,
              },
            ],
          },
        ]);
        assert.ok(w.recorder.records.has(keyOf({ author: AUTHOR.address, gameId: GAME, format: idOf(name), commitment: commitment as Hex })));
      });
    });
  }

  it('a sealed entry has no fault, and it and its reveal are one entry', async () => {
    await withReader(async (w) => {
      w.seal();
      const sealed = await w.whole();
      assert.deepEqual(faultsIn(sealed), [[]]);
      assert.equal(sealed.entries[0]!.record!.state, 'sealed');
      assert.deepEqual(sealed.entries[0]!.events.map(({ says }) => [says!.action, says!.answer, says!.bytes]), [['seal', null, null]]);

      w.reveal();
      const opened = await w.whole();
      assert.deepEqual(faultsIn(opened), [[]]);
      assert.equal(opened.entries[0]!.record!.state, 'opened');
      assert.deepEqual(opened.entries[0]!.events.map(({ says }) => [says!.action, says!.answer, says!.salt]), [['seal', null, zeroHash], ['reveal', FITTING[MODEL], SALT]]);
    });
  });

  it('two different entries of one author on one game are both given, and neither is marked', async () => {
    await withReader(async (w) => {
      const texts = [noted('the first'), noted('the second')];
      for (const text of texts) w.open({ text, format: idOf(String(entryFields().format)) });
      const result = await w.whole();
      assert.deepEqual(result.entries.map(({ events }) => events[0]!.says!.answer), texts);
      assert.deepEqual(faultsIn(result), [[], []]);
    });
  });

  it("entries come in the chain's order, and an event that the node gives twice is one", async () => {
    await withReader(async (w) => {
      const format = idOf(String(entryFields().format));
      const texts = ['a', 'b', 'c'].map(noted);
      for (const [i, text] of texts.entries()) w.open({ text, format, block: FIRST + BigInt(i > 0 ? 20 : 10) });
      w.reply = (all) => [...all, ...all].reverse();
      const result = await w.whole();
      assert.deepEqual(result.entries.map(({ events }) => events.map(({ says }) => says!.answer)), texts.map((text) => [text]));
    });
  });

  it('a chain with no entry is read whole', async () => {
    await withReader(async (w) => {
      assert.deepEqual((await w.whole()).entries, []);
    });
  });
});

describe('the ten checks: each one fails an entry, which is kept with its fault beside one that has none', () => {
  it("1. a log that is not the filter's own is not taken, and the read ends before its range", async () => {
    await withReader(async (w) => {
      const first = w.open();
      w.open({ text: noted('in the second range'), block: SECOND + 10n });
      const wrong: Array<[string, Partial<KeptLog>]> = [
        ['removed', { removed: true }],
        ['of another contract', { address: STRANGER.address }],
        ['another event', { topics: [idOf('Another()'), ...first.topics.slice(1)] }],
        ['of a block before the range', { block: SECOND - 1n }],
        ['of a block after the range', { block: THIRD }],
      ];
      for (const [what, over] of wrong) {
        w.reply = (all) => all.map((log) => (log.block === first.block ? log : { ...log, ...over }));
        const result = await w.incomplete(SECOND - 1n);
        assert.deepEqual([result.entries.length, faultsIn(result)[0]], [1, []], what);
      }
      w.reply = (all) => all;
      assert.equal((await w.whole()).entries.length, 2);
    });
  });

  it("2. a log of a block that is not the chain's ends the read below that block", async () => {
    await withReader(async (w) => {
      const format = idOf(String(entryFields().format));
      const [, replaced] = [10n, 20n, 30n].map((after) => w.open({ text: noted(`${after}`), format, block: FIRST + after }));
      replaced!.blockHash = idOf('a block that was replaced');
      const result = await w.incomplete(FIRST + 19n);
      assert.deepEqual(result.entries.map(({ events }) => events[0]!.says!.answer), [noted('10')]);
      replaced!.blockHash = null;
      assert.equal((await w.whole()).entries.length, 3);
    });
  });

  it('3. an event that does not decode is kept with its topics and its data, and stops nothing', async () => {
    await withReader(async (w) => {
      const [short, action, topics] = ['short', 'action', 'topics'].map((note) => w.open({ text: noted(note) })) as [KeptLog, KeptLog, KeptLog];
      w.open();
      short.data = short.data.slice(0, HEX_PREFIX + 3 * WORD) as Hex;
      const at = HEX_PREFIX + WORD;
      action.data = `${action.data.slice(0, at)}${'3'.padStart(WORD, '0')}${action.data.slice(at + WORD)}` as Hex;
      topics.topics = topics.topics.slice(0, 3);
      const result = await w.whole();
      assert.deepEqual(faultsIn(result), [['NOT_DECODED'], ['NOT_DECODED'], ['NOT_DECODED'], []]);
      for (const [i, log] of [short, action, topics].entries()) {
        assert.deepEqual(result.entries[i], {
          ...{ author: null, entrant: null, game: null, format: null, formatId: null, commitment: null, record: null, faults: ['NOT_DECODED'] },
          events: [{ block: w.named(log.block), transaction: log.transaction, log: `${log.logIndex}`, says: null, raw: { topics: log.topics, data: log.data } }],
        });
      }
    });
  });

  for (const { name, fault, wrong, right } of ENTRY_CHECKS) {
    it(name, async () => {
      for (const [puts, faults] of [[wrong, [fault]], [right, []]] as const) {
        for (const put of puts) {
          await withReader(async (w) => {
            w.open(put);
            const { entries } = await w.whole();
            assert.deepEqual(entries.map((entry) => entry.faults), [faults], JSON.stringify(put, (_, value) => (typeof value === 'bigint' ? value.toString() : value)).slice(0, 120));
          });
        }
      }
    });
  }

  it("7. an author whose address no entrant had in the entry's block", async () => {
    await withReader(async (w) => {
      const { block } = w.open();
      const at = Number(block);
      const cases: Array<[string, unknown[], string | null]> = [
        ['no row', [], null],
        ["another's address", [row({ address: STRANGER.address.toLowerCase() })], null],
        ['from the next block on', [row({ first: at + 1 })], null],
        ['up to the block before', [row({ last: at - 1 })], null],
        ['from that block on', [row({ first: at })], ENTRANT],
        ['up to that block', [row({ last: at })], ENTRANT],
        ['handed on in that block', [row({ last: at - 1 }), row({ entrant: 'the-next', first: at })], 'the-next'],
      ];
      for (const [what, entrants, entrant] of cases) {
        w.entrants = entrants;
        const { entries } = await w.whole();
        assert.deepEqual(entries.map((entry) => [entry.entrant, entry.faults, entry.author]), [[entrant, entrant === null ? ['UNKNOWN_ADDRESS'] : [], AUTHOR.address]], what);
      }
    });
  });

  it('an answer that is not UTF-8 text is kept in bytes', async () => {
    await withReader(async (w) => {
      const bytes = Uint8Array.from([0x7b, 0xff, 0x7d]);
      w.open({ text: bytes });
      w.open();
      const result = await w.whole();
      assert.deepEqual(faultsIn(result), [['UNKNOWN_FORMAT'], []]);
      assert.deepEqual([result.entries[0]!.events[0]!.says!.answer, result.entries[0]!.events[0]!.says!.bytes], [null, toHex(bytes)]);
    });
  });

  it('an answer with characters that end a line or steer a terminal is given as it is, and none of them is on a stream', async () => {
    await withReader(async (w) => {
      const text = 'a "quote", a \\, \n\r\t\0\x1b[2J\x7f\x85\x9b2J\u2028\u2029\u202e\ufeff and \u{1f3c0}';
      w.open({ text });
      const { result, stdout, stderr } = await w.read();
      assert.equal(result.entries[0]!.events[0]!.says!.answer, text);
      assert.match(stdout, /^[ -~]+\n$/);
      assert.match(stderr, /^[ -~]+\n$/);
    });
  });

  it('an entry has every fault that it has, in one order', async () => {
    await withReader(async (w) => {
      w.entrants = [];
      const text = FITTING[MODEL].replace(author, STRANGER.address.toLowerCase()).replace(`"id":${GAME}`, '"id":999');
      w.open({ text, block: STARTED, says: { salt: SALT }, state: RECORD_STATE.absent });
      assert.deepEqual(faultsIn(await w.whole()), [['FORM', 'COMMITMENT', 'NO_RECORD', 'TIME', 'UNKNOWN_ADDRESS', 'NOT_ITS_AUTHOR', 'NOT_ITS_GAME']]);
    });
  });
});

describe('each action is checked by its own rules', () => {
  it('a seal: no answer, no salt, sealed on the chain, and before the start', async () => {
    const cases: Array<[Put, string[]]> = [
      [{}, []],
      [{ block: STARTED - 1n }, []],
      [{ block: STARTED }, ['TIME']],
      [{ says: { salt: SALT } }, ['FORM']],
      [{ says: { answer: FITTING[MODEL] } }, ['FORM']],
      [{ state: RECORD_STATE.open }, ['NO_RECORD']],
      [{ state: RECORD_STATE.opened }, ['NO_RECORD']],
      [{ format: idOf('ospex.model-pick.v2') }, ['UNKNOWN_FORMAT']],
    ];
    for (const [put, faults] of cases) {
      await withReader(async (w) => {
        w.seal(put);
        assert.deepEqual(faultsIn(await w.whole()), [faults]);
      });
    }
  });

  it("a reveal: its answer and salt give the seal's commitment, at the start or after it", async () => {
    const cases: Array<[Put, string[]]> = [
      [{}, []],
      [{ block: STARTED - 1n }, ['TIME']],
      [{ says: { salt: zeroHash } }, ['FORM', 'COMMITMENT']],
      [{ says: { salt: idOf('another salt') } }, ['COMMITMENT']],
      [{ says: { answer: `${FITTING[MODEL]} ` } }, ['COMMITMENT']],
      [{ says: { start: START - 1n } }, ['NO_RECORD']],
      [{ state: RECORD_STATE.sealed }, ['NO_RECORD']],
    ];
    for (const [put, faults] of cases) {
      await withReader(async (w) => {
        w.seal();
        w.reveal(put);
        assert.deepEqual(faultsIn(await w.whole()), [faults]);
      });
    }
  });

  it("a reveal takes its entrant from the seal's block", async () => {
    await withReader(async (w) => {
      const { block } = w.seal();
      w.reveal();
      w.entrants = [row({ last: Number(block) }), row({ entrant: 'the-next', first: Number(block) + 1 })];
      const { entries } = await w.whole();
      assert.deepEqual(entries.map(({ entrant, faults }) => [entrant, faults]), [[ENTRANT, []]]);
    });
  });

  it('a reveal whose seal was not read says so, and names no entrant', async () => {
    await withReader(async (w) => {
      w.seal();
      w.reveal();
      const { entries } = await w.whole({ from: FIRST + 11n });
      assert.deepEqual(entries.map(({ entrant, faults, events }) => [entrant, faults, events.length]), [[null, ['EVENTS'], 1]]);
      assert.deepEqual(faultsIn(await w.whole()), [[]]);
    });
  });

  it('events that the recorder never gives one entry are not taken as one', async () => {
    await withReader(async (w) => {
      w.open();
      w.open();
      const result = await w.whole();
      assert.deepEqual(result.entries.map(({ faults, events }) => [faults.includes('EVENTS'), events.length]), [[true, 2]]);
    });
  });
});

describe('the range', () => {
  it('it is read in adjacent ranges, from the block that was given to the final one, with both in it', async () => {
    await withReader(async (w) => {
      w.e.chain.head(FINAL + 10n, START + 10_000n);
      const texts = ['before', 'first', 'last', 'after'].map(noted);
      const format = idOf(String(entryFields().format));
      for (const [i, block] of [FIRST - 1n, FIRST, FINAL, FINAL + 1n].entries()) w.open({ text: texts[i]!, format, block });
      const result = await w.whole();
      assert.deepEqual(result.entries.map(({ events }) => events[0]!.says!.answer), texts.slice(1, 3));
      assert.deepEqual(w.ranges, [{ from: FIRST, to: SECOND - 1n }, { from: SECOND, to: THIRD - 1n }, { from: THIRD, to: FINAL }]);
    });
  });

  it('a range that the node refuses is halved, and one block that it refuses ends the read before it', async () => {
    await withReader(async (w) => {
      const format = idOf(String(entryFields().format));
      const [before, after] = [noted('before'), noted('after')];
      w.open({ text: before, format, block: FIRST + 10n });
      w.open({ text: after, format, block: SECOND + 700n });
      w.refusesRange = (from, to) => to - from + 1n > SPAN / 7n;
      assert.equal((await w.whole()).entries.length, 2);

      const refusedBlock = SECOND + 600n;
      w.refusesRange = (from, to) => to - from + 1n > SPAN || (from <= refusedBlock && to >= refusedBlock);
      const result = await w.incomplete(SECOND - 1n);
      assert.deepEqual(result.entries.map(({ events }) => events[0]!.says!.answer), [before]);

      w.refusesRange = (from) => from === FIRST;
      assert.deepEqual((await w.incomplete(null)).entries, []);
    });
  });

  it('the next read starts at the last block of the one before: its hash shows whether that block still stands, and nothing is lost or new', async () => {
    await withReader(async (w) => {
      const format = idOf(String(entryFields().format));
      const [, at, later] = ['a', 'b', 'c'].map((note, i) => w.open({ text: noted(note), format, block: [FIRST, SECOND - 1n, SECOND][i]! }));
      w.refusesRange = (from) => from >= SECOND;
      const one = await w.incomplete(SECOND - 1n);
      w.refusesRange = () => false;
      const two = await w.whole({ from: BigInt(one.through!.number) });
      assert.deepEqual(two.from, one.through);
      assert.deepEqual(two.entries[0], one.entries[1]);
      assert.deepEqual(two.entries.map(({ events }) => events[0]!.transaction), [at!.transaction, later!.transaction]);
    });
  });

  it('a seal whose reveal is past the end of the read has no fault', async () => {
    await withReader(async (w) => {
      w.seal();
      w.reveal({ block: THIRD + 100n });
      w.refusesRange = (from) => from >= THIRD;
      const { entries } = await w.incomplete(THIRD - 1n);
      assert.deepEqual(entries.map(({ record, faults }) => [record!.state, faults]), [['opened', []]]);
    });
  });

  it('a final block that is replaced before the records are read ends the read, and one that is replaced after them is read again', async () => {
    await withReader(async (w) => {
      w.open();
      const { chain } = w.e;
      const inner = chain.intercept!;
      const replaceFinalJustBefore = (isTheOne: (method: string, params: unknown[]) => boolean): Hex => {
        const before = w.hashOf(FINAL);
        let replaced = false;
        chain.intercept = (method, params) => {
          if (!replaced && isTheOne(method, params)) {
            replaced = true;
            chain.reorg(FINAL);
          }
          return inner(method, params);
        };
        return before;
      };

      replaceFinalJustBefore((method) => method === 'eth_getLogs');
      await w.refuses('NODE_SILENT');

      w.ranges.length = 0;
      const before = replaceFinalJustBefore((method, params) => method === 'eth_getBlockByNumber' && params[0] === toHex(FIRST));
      const result = await w.whole();
      assert.notEqual(result.through!.hash, before);
      assert.equal(w.ranges.length, 6, 'the three ranges, twice');
      assert.deepEqual(faultsIn(result), [[]]);
    });
  });

  it('a first block that is not final yet is refused, and the final one is read', async () => {
    await withReader(async (w) => {
      await w.refuses('NOT_FINAL', { from: FINAL + 1n });
      assert.deepEqual((await w.whole({ from: FINAL })).from, w.named(FINAL));
    });
  });
});

describe('what stops a read', () => {
  it('a list of entrants that is not one is refused, and its path is on neither stream', async () => {
    await withReader(async (w) => {
      w.open();
      await w.refuses('ENTRANTS', { file: join(w.root, 'no-such.json') });
      const wrong: unknown[] = [
        'no JSON',
        {},
        [{}],
        ...['entrant', 'address', 'first', 'last'].map((name) => [Object.fromEntries(Object.entries(row()).filter(([key]) => key !== name))]),
        [row({ entrant: '' })],
        ...[AUTHOR.address, author.slice(HEX_PREFIX), `${author}0`, null].map((address) => [row({ address })]),
        ...[-1, 1.5, '1', null].map((first) => [row({ first })]),
        ...[-1, 1.5, '1'].map((last) => [row({ last })]),
      ];
      for (const entrants of wrong) {
        w.entrants = entrants;
        await w.refuses('ENTRANTS', {}, JSON.stringify(entrants));
      }
      w.entrants = [row()];
      await w.whole();
    });
  });

  it("the node's setting, the chain and the recorder are each needed", async () => {
    await withReader(async (w) => {
      w.open();
      const { chain } = w.e;
      await w.refuses('SETTINGS', { settings: { POLYGON_RPC_URL: undefined } });
      const before = chain.requests.length;
      await w.refuses('NO_RECORDER_CODE', { seams: {} });
      const asked = chain.requests.slice(before).flatMap(({ method, params: [at] }) => (method === 'eth_getCode' ? [getAddress(at as string)] : []));
      assert.deepEqual(asked, [DEPLOYED], 'a run with no seam asks for the recorder at its own address');
      chain.chainId = 80_002n;
      await w.refuses('WRONG_CHAIN');
      chain.chainId = 137n;
      chain.code.delete(RECORDER.toLowerCase());
      await w.refuses('NO_RECORDER_CODE');
      chain.code.set(RECORDER.toLowerCase(), '0x60');
      const inner = chain.intercept!;
      chain.intercept = (method, params) => (method === 'eth_getLogs' ? { reply: { drop: true } } : inner(method, params));
      await w.refuses('NODE_SILENT');
      chain.intercept = inner;
      await w.whole();
    });
  });

  it("a recorder that names another games set than the signpost is refused with both before an event is read, and one that names the signpost's is read", async () => {
    await withReader(async (w) => {
      w.open();
      w.recorder.games = OTHER_GAMES;
      const r = await w.read();
      const line = `The recorder names another games set: its own is ${OTHER_GAMES}, the signpost's is ${SET.games}. Report it. Nothing was read.\n`;
      assert.deepEqual([r.code, r.result, r.stderr, w.ranges], [1, readEntriesRefused('GAMES_DIFFER'), line, []]);
      w.recorder.games = SET.games;
      assert.deepEqual(faultsIn(await w.whole()), [[]]);
    });
  });

  it('a read that is stopped gives no entries', async () => {
    await withReader(async (w) => {
      w.open();
      await w.refuses('INTERRUPTED', { onStart: ({ controller }) => controller.abort() });
      await w.whole();
    });
  });

  it('the built command says in one line why it stopped, for arguments, for settings and for an error that nothing catches', () => {
    const crash = `process.on('newListener', (name) => name === 'uncaughtException' && queueMicrotask(() => { throw new Error('${PASSWORD}'); }))`;
    const right = ['read-entries', 'entrants.json', '--from', '1'];
    const cases: Array<{ argv: string[]; options: string[]; refusal: string }> = [
      { argv: right, options: [], refusal: 'SETTINGS' },
      ...[['read-entries'], right.slice(0, 2), right.slice(0, 3), ['read-entries', '--from', '1'], [...right, '--from', '2'], [...right, 'another'], [...right, '--keystores', 'folder'], ...['-1', '0x1', '1.5', 'latest', ''].map((from) => [...right.slice(0, 3), from])].map((argv) => ({
        argv,
        options: [],
        refusal: 'ARGUMENTS',
      })),
      { argv: right, options: ['--import', `data:text/javascript,${encodeURIComponent(crash)}`], refusal: 'UNEXPECTED' },
    ];
    for (const { argv, options, refusal } of cases) {
      const r = spawnSync(process.execPath, [...options, join(DIST, 'main.js'), ...argv], { env: {}, input: '', encoding: 'utf8' });
      assert.match(r.stdout, /^\{[^\n]*\}\n$/, argv.join(' '));
      const line = JSON.parse(r.stdout) as { state: string; refusal: string };
      assert.deepEqual([r.status, line.state, line.refusal, r.stderr.length > 0], [1, 'refused', refusal, true], argv.join(' '));
      if (refusal === 'ARGUMENTS') assert.equal(r.stderr, `${W.READ_ENTRIES_USAGE}\n`);
      assert.deepEqual(found(r.stdout + r.stderr, shapes(PASSWORD)), []);
    }
  });
});

describe('what it reaches', () => {
  for (const { name, read } of TEXTS) {
    it(`its own file signs nothing, sends nothing, opens no key and writes nothing, by ${name}`, async () => {
      const does = /signTypedData|signTransaction|sendOnce|sendRaw|openKey|unlock|readKeystore|writeFile|rename|unlink/;
      const text = await read('read-entries.js');
      assert.equal(does.test(text), false);
      assert.equal(does.test((await reachedBy('send-entries.js', read)).get('send-entries.js') ?? ''), true, 'the search finds them where they are');
    });
  }

  it("the actions and the states are the contract's, by its numbers", () => {
    assert.deepEqual(Object.fromEntries(ACTIONS.map((name, number) => [name, number])), ACTION);
    assert.deepEqual(Object.fromEntries(RECORD_STATES.map((name, number) => [name, number])), RECORD_STATE);
  });
});
