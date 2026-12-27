import './guard.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Unexpected } from '../src/chain.js';
import { Interrupted } from '../src/context.js';
import { Courier } from '../src/courier.js';
import type { TakeResult } from '../src/pick.js';
import { Protected } from '../src/render.js';
import { readRecordOf, saveRecord } from '../src/take-record.js';
import { STRANGER_LABEL } from './example.js';
import { record } from './fake-courier.js';
import { BETTOR_KEY, STRANGER } from './keys.js';
import { keystoreText } from './keystore-maker.js';
import type { FakeLog } from './payout-chain.js';
import { assertNothingSigned, BETTOR, crossedData, DECISION, GAME, onePosted, PASSWORD, SET, withTake, type Asked, type TakeOptions, type TakeWorld } from './take-world.js';

/** A decision's record, as a path. */
const recordPath = (t: TakeWorld): string => join(t.state, `decision-${DECISION}.json`);
/** A result with the times of its steps left out. */
const untimed = ({ times: _times, ...rest }: TakeResult): Omit<TakeResult, 'times'> => rest;

describe('the record first', () => {
  it('the order is on the disk, whole, before its signature begins', async () => {
    await withTake(async (t) => {
      let atSigning: string | null = null;
      const r = await t.take({}, {
        onTrace: (event) => {
          if (event === 'sign' && existsSync(recordPath(t))) atSigning = readFileSync(recordPath(t), 'utf8');
        },
      });
      assert.notEqual(atSigning, null, 'the record is on the disk when the signature begins');
      const held = JSON.parse(String(atSigning)) as { orders: Array<{ order: unknown; hash: string; outcome: unknown }> };
      assert.deepEqual([held.orders.length, held.orders[0]?.hash, held.orders[0]?.outcome], [1, r.result.order?.hash, null]);
      assert.deepEqual(held.orders[0]?.order, onePosted(t));
    });
  });

  const UNSAVED: Array<{ name: string; breaks: (t: TakeWorld) => void }> = [
    { name: 'its folder gone', breaks: (t) => rmSync(t.state, { recursive: true }) },
    { name: 'a folder in its place', breaks: (t) => void mkdirSync(recordPath(t)) },
  ];
  for (const unsaved of UNSAVED) {
    it(`a record that cannot be saved, ${unsaved.name}, ends the run with nothing signed`, async () => {
      await withTake(async (t) => {
        const r = await t.take({}, { onTrace: (event) => { if (event === 'build') unsaved.breaks(t); } });
        assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.order], [1, 'refused', 'RECORD_NOT_SAVED', null], r.stderr);
        assert.equal(t.signings.length + t.posted.length, 0);
      });
    });
  }

  it('a record that is not one this tool wrote is not known, and nothing is signed', async () => {
    for (const text of ['', '{', '{}', '{"format":1}', '{"format":0,"orders":[]}', '{"format":2,"orders":[]}']) {
      await withTake(async (t) => {
        await writeFile(recordPath(t), text);
        const r = await t.take();
        assert.deepEqual([r.code, r.result.state, r.result.refusal], [2, 'not known', 'RECORD_UNREADABLE']);
        assert.equal(t.signings.length, 0);
      });
    }
  });

  it('a recorded order that is not its pick, or not its hash under its own domain, is not known, and nothing is signed', async () => {
    await withTake(async (t) => {
      await t.take({}, { seams: { afterDurable: () => { throw new Interrupted(); } } });
      const held = await t.record();
      const entry = held.orders[0]!;
      const CHANGES: Array<[string, object]> = [
        ['stake', { order: { ...entry.order, riskAmount: '9999' } }],
        ['side', { order: { ...entry.order, positionType: 1 } }],
        ['nonce', { order: { ...entry.order, nonce: '1' } }],
        ['chain', { domain: { ...entry.domain, chainId: 1 } }],
        ['version', { domain: { ...entry.domain, version: '2' } }],
        ['contract', { domain: { ...entry.domain, verifyingContract: SET.games } }],
      ];
      for (const [field, change] of CHANGES) {
        await writeFile(recordPath(t), JSON.stringify({ ...held, orders: [{ ...entry, ...change }] }));
        const r = await t.take();
        assert.deepEqual([r.result.state, r.result.refusal, t.signings.length], ['not known', 'RECORD_UNREADABLE', 0], field);
      }
    });
  });

  it('a book whose block hash is in capitals leaves a record that the next run reads', async () => {
    await withTake(async (t) => {
      t.e.courier.bookBlock = { ...t.e.courier.bookBlock, hash: `0x${'CD'.repeat(32)}` };
      await t.take({}, { onTrace: (event) => { if (event === 'post') throw new Interrupted(); } });
      const held = await t.record();
      const r = await t.take();
      assert.deepEqual([held.orders.length, r.result.state, r.result.refusal, t.signings.length], [1, 'filled', null, 2], r.stderr);
    });
  });

  it('a run whose record could not be read back signs nothing, and one whose record can is a bet', async () => {
    const { bookPage } = Courier.prototype;
    for (const [change, readable] of [[{ hash: `0x${'CD'.repeat(32)}` }, false], [{ time: '-1' }, false], [{ number: '01' }, false], [{}, true]] as const) {
      Courier.prototype.bookPage = async function (...asked) {
        const page = await bookPage.apply(this, asked);
        return { ...page, readAt: { ...page.readAt, ...change } };
      };
      try {
        await withTake(async (t) => {
          const r = await t.take();
          if (readable) assert.deepEqual([r.result.state, t.signings.length], ['filled', 1], r.stderr);
          else await assertNothingSigned(t, r, 'refused', 'RECORD_NOT_SAVED');
        });
      } finally {
        Courier.prototype.bookPage = bookPage;
      }
    }
  });

  it('a record that could not be read back is not written, and the one before it stands', async () => {
    await withTake(async (t) => {
      await t.take();
      const held = await t.record();
      const entry = held.orders[0]!;
      const { block } = entry.quote;
      const UNREADABLE = [
        { quote: { ...entry.quote, block: { ...block, hash: `0x${'CD'.repeat(32)}` } } },
        { quote: { ...entry.quote, block: { ...block, time: '-1' } } },
        { start: '01' },
        { hash: entry.hash.slice(2) },
      ];
      for (const change of UNREADABLE) {
        await assert.rejects(saveRecord(t.state, { ...held, orders: [{ ...entry, ...change }] }, new Protected([])), Unexpected);
        assert.deepEqual(await readRecordOf(t.state, DECISION), held);
      }
      const later = { ...held, orders: [{ ...entry, start: '1' }] };
      await saveRecord(t.state, later, new Protected([]));
      assert.deepEqual(await readRecordOf(t.state, DECISION), later);
    });
  });
});

/** Where a run is stopped, and how: each leaves an order on the record whose fate the run did not learn. */
const STOPS: Array<{ name: string; signed: number; reaches: boolean; options: (t: TakeWorld) => TakeOptions }> = [
  { name: 'after the save, before the signature', signed: 0, reaches: false, options: () => ({ seams: { afterDurable: () => { throw new Interrupted(); } } }) },
  { name: 'after the signature, before the post', signed: 1, reaches: false, options: () => ({ onTrace: (event) => { if (event === 'post') throw new Interrupted(); } }) },
  {
    name: 'after the post, before any answer',
    signed: 1,
    reaches: true,
    options: (t) => {
      const inner = t.e.courier.postOrder;
      t.e.courier.postOrder = (body, hash) => {
        inner(body, hash);
        t.active!.controller.abort();
        return { drop: true };
      };
      return {};
    },
  },
  { name: 'while the bet is followed', signed: 1, reaches: true, options: () => ({ onSleep: () => { throw new Interrupted(); } }) },
];

describe('never twice', () => {
  for (const stop of STOPS) {
    for (const crosses of stop.reaches ? [true, false] : [false]) {
      it(`stopped ${stop.name}, the bet ${crosses ? 'filled' : 'unfilled'}: the next run settles it first`, async () => {
        await withTake(async (t) => {
          t.crosses = crosses;
          t.finalizes = false;
          const post = t.e.courier.postOrder;
          const first = await t.take({}, stop.options(t));
          assert.deepEqual([first.code, first.result.state, first.result.refusal], [2, 'not known', 'INTERRUPTED'], first.stderr);
          assert.equal(t.signings.length, stop.signed);
          const hash = first.result.order!.hash;
          const expiry = BigInt(first.result.order!.expiry);
          t.e.courier.postOrder = post;

          const held = await t.take();
          assert.deepEqual([held.code, held.result.state, held.result.refusal, held.result.order?.hash], [2, 'not known', 'DEADLINE', hash]);
          assert.equal(t.signings.length, stop.signed, 'nothing is signed while the earlier order is not proved');

          t.finalizes = true;
          t.crosses = true;
          const next = await t.take();
          assert.equal(next.result.state, 'filled', next.stderr);
          if (crosses) {
            assert.deepEqual([next.result.order?.hash, next.result.filled, next.result.wins], [hash, '9919', '10900']);
            assert.equal(t.signings.length, stop.signed);
          } else {
            assert.notEqual(next.result.order?.hash, hash);
            assert.equal(t.signings.length, stop.signed + 1);
            assert.ok(t.signings.at(-1)! >= expiry, 'the second signature is after the final block that proves the first unfilled');
          }

          const signed = t.signings.length;
          const again = await t.take();
          assert.deepEqual([again.result.state, again.result.order?.hash, t.signings.length], ['filled', next.result.order?.hash, signed]);
        });
      });
    }
  }

  it('a run that fills nothing signs once, and the next run signs exactly one more', async () => {
    await withTake(async (t) => {
      t.crosses = false;
      assert.equal((await t.take()).result.state, 'not filled');
      assert.equal(t.signings.length, 1);
      assert.equal((await t.take()).result.state, 'not filled');
      assert.equal(t.signings.length, 2);
      t.crosses = true;
      assert.equal((await t.take()).result.state, 'filled');
      assert.equal((await t.take()).result.state, 'filled');
      assert.equal(t.signings.length, 3);
      assert.deepEqual((await t.record()).orders.map((o) => o.outcome?.state), ['unfilled', 'unfilled', 'filled']);
    });
  });

  for (const crosses of [true, false]) {
    it(`stopped once its ending is saved and before its line is written, the bet ${crosses ? 'filled' : 'unfilled'}: the next run tells that ending and signs nothing`, async () => {
      await withTake(async (t) => {
        t.crosses = crosses;
        let kept = '';
        const first = await t.take({}, { onStdout: () => void (kept = readFileSync(recordPath(t), 'utf8')) });
        assert.equal(first.result.state, crosses ? 'filled' : 'not filled');
        await writeFile(recordPath(t), kept);
        t.crosses = true;
        const again = await t.take();
        assert.deepEqual([untimed(again.result), t.signings.length], [untimed(first.result), 1]);
        assert.deepEqual([(await t.take()).result.state, t.signings.length], ['filled', crosses ? 1 : 2]);
      });
    });
  }

  it('an ending that cannot be saved is not told as known, and the next run reads it from the chain', async () => {
    await withTake(async (t) => {
      const away = `${t.state}-away`;
      const r = await t.take({}, { onTrace: (event) => { if (event === 'post') renameSync(t.state, away); } });
      assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.filled], [2, 'not known', 'RECORD_NOT_SAVED', null], r.stderr);
      renameSync(away, t.state);
      assert.deepEqual([(await t.take()).result.state, t.signings.length], ['filled', 1]);
    });
  });

  it('a fill that a final block showed is held for good: a later zero ends nothing, and signs nothing', async () => {
    await withTake(async (t) => {
      t.offer(SET.moneyline, 0, 'B', [{ oddsTick: 6_000 }]);
      let looks = 0;
      const r = await t.take({}, {
        onSleep: () => {
          looks += 1;
          if (looks === 2) t.e.chain.changeFrom(t.e.chain.latest, (state) => state.filledRisk.clear());
        },
      });
      assert.deepEqual([r.result.state, r.result.refusal, r.result.filled], ['not known', 'DEADLINE', null], r.stderr);
      assert.equal((await t.record()).orders[0]?.seen?.filled, '5900');
      assert.deepEqual([(await t.take()).result.state, t.signings.length], ['not known', 1]);
    });
  });

  it('an earlier bet is settled before anything else is asked: its game started, its account empty, the courier gone', async () => {
    await withTake(async (t) => {
      await t.take({}, { onSleep: () => { throw new Interrupted(); } });
      t.e.chain.games.get(GAME)!.start = t.now;
      Object.assign(t.e.chain.accounts.get(BETTOR.address.toLowerCase())!, { coin: 0n, allowance: 0n, registered: false });
      t.e.courier.status = () => ({ drop: true });
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.filled, t.signings.length], [0, 'filled', '9919', 1], r.stderr);
    });
  });

  it('a bet already filled is answered from its record, with the node and the courier gone', async () => {
    await withTake(async (t) => {
      const first = await t.take();
      const asked = t.e.chain.server.received.length;
      const again = await t.take();
      assert.equal(t.e.chain.server.received.length, asked);
      const { times: _first, ...said } = first.result;
      const { times: _again, ...repeated } = again.result;
      assert.deepEqual(repeated, said);
      assert.equal(t.signings.length, 1);
    });
  });
});

describe('a name is one pick', () => {
  const OTHERS: Array<{ name: string; asked: Asked }> = [
    { name: 'side', asked: { side: 'away' } },
    { name: 'stake', asked: { stake: '0.009' } },
    { name: 'market and line', asked: { market: 'spread', side: 'home', line: -35 } },
    { name: 'game', asked: { game: '432' } },
    { name: 'account', asked: { label: STRANGER_LABEL } },
  ];
  for (const crosses of [true, false]) {
    it(`a known name with another ${OTHERS.map((o) => o.name).join(', ')} is refused, its bet ${crosses ? 'filled' : 'unfilled'}`, async () => {
      await withTake(async (t) => {
        t.crosses = crosses;
        await t.take();
        const before = await t.record();
        for (const other of OTHERS) {
          const r = await t.take(other.asked);
          assert.deepEqual([r.code, r.result.state, r.result.refusal], [1, 'refused', 'ANOTHER_PICK'], other.name);
          if (other.name === 'account') assert.equal(r.result.account, STRANGER.address);
        }
        assert.equal(t.signings.length, 1);
        assert.deepEqual(await t.record(), before);
      });
    });
  }

  it("another keystore of the same account is the same account: its bet is answered, and no second one is signed", async () => {
    await withTake(async (t) => {
      const first = await t.take();
      await t.e.keystores.write('an-alias', keystoreText(BETTOR_KEY, PASSWORD));
      const again = await t.take({ label: 'an-alias' });
      assert.deepEqual([again.result.state, again.result.order?.hash, t.signings.length], ['filled', first.result.order?.hash, 1]);
    });
  });

  it('the same pick under another name is another bet', async () => {
    await withTake(async (t) => {
      await t.take();
      t.advance();
      assert.equal((await t.take({ decision: 'second' })).result.state, 'filled');
      assert.equal(t.signings.length, 2);
    });
  });

  it('two names that would sign one same order: the second signs nothing', async () => {
    await withTake(async (t) => {
      await t.take({}, { seams: { afterDurable: () => { throw new Interrupted(); } } });
      const r = await t.take({ decision: 'second' });
      assert.deepEqual([r.result.state, r.result.refusal, r.result.order, t.signings.length], ['refused', 'SAME_ORDER', null, 0]);
    });
  });
});

describe('one run at a time', () => {
  it('a run holds its two locks while it signs, and gives them back at its end', async () => {
    await withTake(async (t) => {
      let held: string[] = [];
      await t.take({}, { onTrace: (event) => { if (event === 'sign') held = [...t.locks]; } });
      assert.deepEqual(held, [join(t.state, `account-${BETTOR.address}.lock`), join(t.state, `decision-${DECISION}.lock`)]);
      assert.equal(t.locks.size, 0);
    });
  });

  for (const name of [`account-${BETTOR.address}`, `decision-${DECISION}`]) {
    it(`a run that finds ${name.split('-')[0]}'s lock taken signs nothing and is not known`, async () => {
      await withTake(async (t) => {
        t.locks.add(join(t.state, `${name}.lock`));
        const r = await t.take();
        assert.equal(r.code, 2);
        await assertNothingSigned(t, r, 'not known', 'ANOTHER_RUN');
        assert.equal(t.locks.size, 1, 'the other run keeps its lock, and this one holds none');
      });
    });
  }

  it('a system that gives no lock: said, and nothing is signed', async () => {
    await withTake(async (t) => {
      const r = await t.take({}, { lock: async () => { throw new Unexpected('flock'); } });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /gave no lock/);
      await assertNothingSigned(t, r, 'refused', 'NO_LOCK');
    });
  });

  it('one deadline covers a run, its wait for the locks with it', async () => {
    await withTake(async (t) => {
      t.finalizes = false;
      const waits: number[] = [];
      const lock = async (_path: string, waitMs: number) => {
        if (waits.push(waitMs) === 1) t.active!.clock.ms += 14 * 60_000;
        return { release: async () => undefined };
      };
      const r = await t.take({}, { lock });
      assert.deepEqual([r.result.state, r.result.refusal, waits], ['not known', 'DEADLINE', [900_000, 60_000]], r.stderr);
      assert.equal(Date.parse(r.result.times.ended!) - Date.parse(r.result.times.asked!), 900_000);
    });
  });

  it('a state folder that is not there is not known: this tool never makes it', async () => {
    await withTake(async (t) => {
      await rm(t.state, { recursive: true });
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.refusal, existsSync(t.state)], [2, 'not known', 'STATE_FOLDER', false]);
    });
  });
});

describe("filled is the chain's word", () => {
  it('a courier that says confirmed, and a final block that shows nothing: not filled', async () => {
    await withTake(async (t) => {
      t.crosses = false;
      t.e.courier.postOrder = (body, hash) => {
        const confirmed = record(hash, 'take', body.order, 'confirmed', { cross: { state: 'confirmed', handOffs: 1, txHash: `0x${'aa'.repeat(32)}`, betFilled: '9919' } });
        t.e.courier.serveRecords(hash, [{ status: 200, body: confirmed }]);
        return { status: 200, body: confirmed };
      };
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.filled, r.result.crosses], [1, 'not filled', '0', []]);
    });
  });

  it("a courier that never answers, and a final block that shows the fill: filled, at the chain's amounts", async () => {
    await withTake(async (t) => {
      t.e.courier.postOrder = (body, hash) => {
        t.tryCross(hash, body.order);
        return { drop: true };
      };
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.filled, r.result.wins, r.result.refusal], [0, 'filled', '9919', '10900', null], r.stderr);
      assert.equal(r.result.crosses.length, 1);
    });
  });

  it('a fill that is not yet in a final block is not known, and the next run reads it', async () => {
    await withTake(async (t) => {
      t.finalizes = false;
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.refusal, r.result.filled], [2, 'not known', 'DEADLINE', null]);
      t.finalizes = true;
      assert.equal((await t.take()).result.state, 'filled');
      assert.equal(t.signings.length, 1);
    });
  });

  it('nothing filled one second before the expiry proves nothing, and at the expiry it is proved', async () => {
    await withTake(async (t) => {
      t.crosses = false;
      t.finalizes = false;
      const expiry = t.now + 30n;
      let looks = 0;
      const r = await t.take({}, {
        onSleep: () => {
          looks += 1;
          if (looks === 1) t.e.chain.final(t.e.chain.latest - 1n, expiry - 1n);
          if (looks === 4) t.e.chain.final(t.e.chain.latest - 1n, expiry);
        },
      });
      assert.deepEqual([r.result.state, r.result.final?.time, looks], ['not filled', expiry.toString(), 4], r.stderr);
    });
  });

  it('two Crosses of one order are one bet: both are named, and their sum is the result', async () => {
    await withTake(async (t) => {
      t.offer(SET.moneyline, 0, 'B', [{ oddsTick: 6_000 }]);
      let looks = 0;
      const r = await t.take({}, {
        onSleep: () => {
          looks += 1;
          if (looks === 1) t.cross(t.lastHash, { taker: 4_100n, maker: 4_100n });
        },
      });
      assert.deepEqual([r.result.state, r.result.filled, r.result.wins, r.result.crosses.length], ['filled', '10000', '4200', 2], r.stderr);
      assert.deepEqual([r.result.odds, r.result.crosses.map((c) => [c.filled, c.wins])], ['1.42', [['5900', '100'], ['4100', '4100']]]);
      assert.notEqual(r.result.crosses[0]?.transaction, r.result.crosses[1]?.transaction);
      assert.equal(t.signings.length, 1);
    });
  });

  it('a first Cross that leaves a lot or more is not the result until the expiry is final', async () => {
    await withTake(async (t) => {
      t.offer(SET.moneyline, 0, 'B', [{ oddsTick: 6_000 }]);
      const r = await t.take();
      assert.deepEqual([r.result.state, r.result.filled, r.result.wins], ['filled', '5900', '100']);
      assert.ok(BigInt(r.result.final!.time) >= BigInt(r.result.order!.expiry));
    });
  });

  const other = `0x${'00'.repeat(12)}${STRANGER.address.slice(2).toLowerCase()}` as const;
  const amounts = { taker: 9_919n, maker: 10_900n };
  const EVIDENCE: Array<{ name: string; breaks: (log: FakeLog, receipts: Map<string, Record<string, unknown>>) => void }> = [
    { name: 'is of another order', breaks: (log) => void (log.topics[2] = other) },
    { name: 'is of another account', breaks: (log) => void (log.topics[3] = other) },
    { name: 'is of another market', breaks: (log) => void (log.data = crossedData(99n, amounts)) },
    { name: 'adds up to less', breaks: (log) => void (log.data = crossedData(1n, { ...amounts, taker: 9_819n })) },
    { name: 'was removed', breaks: (log) => void (log.removed = true) },
    { name: 'has no receipt', breaks: (log, receipts) => void receipts.delete(log.transactionHash) },
    { name: 'is in a transaction that failed', breaks: (log, receipts) => void (receipts.get(log.transactionHash)!.status = '0x0') },
    { name: 'has a receipt from another block', breaks: (log, receipts) => void (receipts.get(log.transactionHash)!.blockHash = `0x${'77'.repeat(32)}`) },
    { name: 'is not in its receipt', breaks: (log, receipts) => void (receipts.get(log.transactionHash)!.logs = []) },
  ];
  for (const evidence of EVIDENCE) {
    it(`a fill whose Cross ${evidence.name} is not known, and never nothing`, async () => {
      await withTake(async (t) => {
        const cross = t.cross.bind(t);
        t.cross = (hash, filled) => {
          cross(hash, filled);
          evidence.breaks(t.fake.logs[0]!, t.e.chain.receipts);
        };
        const inner = t.e.chain.intercept!;
        t.e.chain.intercept = (method, params) => {
          if (method !== 'eth_getLogs') return inner(method, params);
          const filter = params[0] as { topics: unknown[] };
          return inner(method, [{ ...filter, topics: filter.topics.slice(0, 1) }]);
        };
        const r = await t.take();
        assert.deepEqual([r.code, r.result.state, r.result.filled], [2, 'not known', null], r.stderr);
        assert.equal((await t.record()).orders[0]?.seen?.filled, '9919');
      });
    });
  }

  it('a final block whose hash changes between its two reads is read again', async () => {
    await withTake(async (t) => {
      const inner = t.e.chain.intercept!;
      let changed = 0;
      t.e.chain.intercept = (method, params) => {
        if (method === 'eth_getBlockByNumber' && t.posted.length > 0 && String(params[0]).startsWith('0x') && changed < 2) {
          changed += 1;
          t.e.chain.reorg(BigInt(String(params[0])));
        }
        return inner(method, params);
      };
      const r = await t.take();
      assert.deepEqual([r.result.state, r.result.filled, changed], ['filled', '9919', 2], r.stderr);
    });
  });

  it('a final block that changes once its Crosses are read gives no result, and the next one that stands does', async () => {
    await withTake(async (t) => {
      const { chain } = t.e;
      const inner = chain.intercept!;
      let phase: 'the evidence' | 'the last read' | 'changed' = 'the evidence';
      let changed: { at: bigint; final: bigint; hash: string } | null = null;
      chain.intercept = (method, params) => {
        if (method === 'eth_getTransactionReceipt' && phase === 'the evidence') phase = 'the last read';
        else if (method === 'eth_getBlockByNumber' && phase === 'the last read') {
          const at = BigInt(String(params[0]));
          changed = { at, final: chain.finalized, hash: chain.blocks.get(at)!.hash };
          phase = 'changed';
          chain.reorg(at);
        }
        return inner(method, params);
      };
      const saved: unknown[] = [];
      const r = await t.take({}, {
        onSleep: () => {
          if (phase === 'changed') saved.push((JSON.parse(readFileSync(recordPath(t), 'utf8')) as { orders: Array<{ outcome: unknown }> }).orders[0]?.outcome);
        },
      });
      const { at, final, hash } = changed ?? assert.fail('the final block is read again after the Crosses');
      assert.equal(at, final);
      assert.deepEqual(saved, [null], 'the look whose final block changed ends nothing');
      assert.deepEqual([r.result.state, r.result.filled], ['filled', '9919'], r.stderr);
      assert.notEqual(r.result.final?.hash, hash);
    });
  });

  it("a total with no Cross that adds up to it is not known: the bet's prize is never guessed", async () => {
    await withTake(async (t) => {
      const drop = t.cross.bind(t);
      t.cross = (hash, amounts) => {
        drop(hash, amounts);
        t.fake.logs.length = 0;
      };
      const r = await t.take();
      assert.deepEqual([r.code, r.result.state, r.result.filled], [2, 'not known', null]);
    });
  });

  it("a bet that filled nothing carries the courier's name for it, or the contract's", async () => {
    const reverted = (reason: string): Record<string, unknown> => ({ cross: { state: 'reverted', handOffs: 1, reason } });
    const REASONS: Array<{ state: string; says: Record<string, unknown>; name: string | null }> = [
      { state: 'lapsed', says: { verdict: { code: 'BET_LAPSED' }, cross: null }, name: 'BET_LAPSED' },
      { state: 'reverted', says: reverted('TakerPullRefused'), name: 'TakerPullRefused' },
      { state: 'reverted', says: reverted('two words'), name: null },
      { state: 'sent', says: { cross: { state: 'sent', handOffs: 1 } }, name: null },
    ];
    for (const reason of REASONS) {
      await withTake(async (t) => {
        t.crosses = false;
        t.e.courier.postOrder = (body, hash) => {
          t.e.courier.serveRecords(hash, [{ status: 200, body: record(hash, 'take', body.order, reason.state, reason.says) }]);
          return { status: 202, body: record(hash, 'take', body.order, 'queued', { turn: 'waiting' }) };
        };
        const r = await t.take();
        assert.deepEqual([r.result.state, r.result.refusal], ['not filled', reason.name]);
      });
    }
  });

  it("a post the courier refuses ends with the courier's own code, after the chain's proof", async () => {
    for (const code of ['EXPIRED', 'ACCOUNT_NOT_LISTED']) {
      await withTake(async (t) => {
        t.e.courier.postOrder = () => ({ status: 403, body: { error: 'Refused.', code } });
        const r = await t.take();
        assert.deepEqual([r.code, r.result.state, r.result.refusal, t.signings.length, t.posted.length], [1, 'not filled', code, 1, 1], r.stderr);
        assert.ok(BigInt(r.result.final!.time) >= BigInt(r.result.order!.expiry));
      });
    }
  });
});
