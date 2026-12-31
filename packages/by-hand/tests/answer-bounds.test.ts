import './guard.js';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import type { Hex } from 'viem';
import { z } from 'zod';
import { Courier } from '../src/courier.js';
import { run } from '../src/main.js';
import * as W from '../src/words.js';
import { BOOK, MOST_BYTES, ORDERS, OVER_BYTES, padded, refusedLine, tooLong } from './bounds.js';
import { keystoresFlag, MAKER, MAKER_LABEL, PASSWORD, type Example } from './example.js';
import { record, wireQuote } from './fake-courier.js';
import { betArgs, bookQuote, exampleQuoteHash, exampleQuoteOrder, lastPostedHash, quoteArgs, runWith, scriptBets, signatures, withExample } from './runs.js';
import type { Reply } from './server.js';
import { world } from './world.js';

const MOST_QUOTES = 50;

const STATUS = 'GET /v1/status';
const RECORD = 'GET /v1/orders/{hash}';
const STOPS = 'POST /v1/stops';

const QUOTES = 'more than 50 quotes on one side';
const RESULTS = 'more results than the 1 order asked about';
const quoteMay = (hash: Hex): string => `The quote may be on record. Do not sign another quote. Read its record: ospex-by-hand record ${hash}`;
const betMay = (hash: Hex): string => `The bet may be on record. Do not sign another bet. Read its record: ospex-by-hand record ${hash}`;
const stopMay = (hash: Hex): string =>
  `The stop may have happened. Read the quote's record first: ospex-by-hand record ${hash}. Repeating this stop does not undo a fill already handed to the chain.`;

const HASH = exampleQuoteHash();
const RESTING = record(HASH, 'rest', { ...exampleQuoteOrder() }, 'resting');
const READ_WELL = `${W.R1(HASH, 'quote', '431', 'resting')}\n`;
const TX = `0x${'77'.repeat(32)}`;
const CONFIRMED = { state: 'confirmed', cross: { state: 'confirmed', handOffs: 1, txHash: TX } };

const PIECE = 65_536;
/** How long a case leaves the courier up after a command, to see that nothing more reaches it. */
const AFTER_MS = 500;
/** The time-outs of a request in the cases of a body that stands still, and the most that such a case waits for its command. */
const READ_TIMEOUT_MS = 200;
const POST_TIMEOUT_MS = 1000;
const LONG_TIMEOUT_MS = 20_000;
const MOST_WAIT_MS = 10_000;
/** How often the memory is collected in the cases that collect it. */
const COLLECT_EVERY_MS = 20;
/** The start of a body whose end never comes. */
const UNENDED = '{"orderHash":';
/** Lengths that an answer names and does not have. */
const SHORT_LENGTH = '5';
const LONG_LENGTH = '99999999999';

/** A text cut into pieces of this many bytes. */
function* cut(text: string, size: number): Generator<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  for (let at = 0; at < bytes.byteLength; at += size) yield bytes.slice(at, at + size);
}

interface Streamed {
  response: Response;
  /** The bytes asked of the body so far. */
  taken(): number;
  cancelled(): boolean;
}

/** An answer whose body is handed out one piece at a time, as it is asked for. */
function streamed(pieces: Iterator<Uint8Array>, options: { status?: number; headers?: Record<string, string> } = {}): Streamed {
  let taken = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        const next = pieces.next();
        if (next.done === true) return controller.close();
        taken += next.value.byteLength;
        controller.enqueue(next.value);
      },
      cancel: () => {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(body, { status: options.status ?? 200, headers: options.headers ?? {} }), taken: () => taken, cancelled: () => cancelled };
}

/** What this gives, or a failed case once MOST_WAIT_MS are over. */
function inTime<T>(work: Promise<T>): Promise<T> {
  const over = new AbortController();
  const late = sleep(MOST_WAIT_MS, undefined, { signal: over.signal }).then(() => assert.fail('the command did not end'));
  return Promise.race([work, late]).finally(() => {
    late.catch(() => undefined);
    over.abort();
  });
}

/** Runs this while the memory is collected again and again, so that whatever is held only weakly is gone. */
async function whileCollecting(body: () => Promise<void>): Promise<void> {
  setFlagsFromString('--expose-gc');
  const every = setInterval(runInNewContext('gc') as () => void, COLLECT_EVERY_MS);
  try {
    await body();
  } finally {
    clearInterval(every);
  }
}

/** Runs `record` on the example's quote with a stand-in for the courier; `asked` is how many requests it made. */
async function readFrom(answer: () => Response): Promise<{ code: number; out: string; asked: number }> {
  let result = { code: -1, out: '', asked: 0 };
  await withExample(async (e) => {
    const w = e.world([]);
    let asked = 0;
    const fetch = async (): Promise<Response> => {
      asked += 1;
      return answer();
    };
    const code = await run(['record', HASH], { ...w.ctx, fetch });
    result = { code, out: w.screen(), asked };
    assert.ok(!result.out.includes(e.courier.server.origin), result.out);
  });
  return result;
}

const READ = { code: 0, out: READ_WELL, asked: 1 };
const REFUSED = { code: 2, out: `${refusedLine(RECORD, OVER_BYTES)}\n${W.X6Read(HASH)}\n`, asked: 1 };

/** How many lists the validation package walked while this ran. */
async function listsWalked(body: () => Promise<void>): Promise<number> {
  const walk = mock.method(z.ZodArray.prototype, '_parse');
  try {
    await body();
    return walk.mock.callCount();
  } finally {
    walk.mock.restore();
  }
}

/** How many texts as long as an answer over the bound were parsed while this ran. */
async function longTextsParsed(body: () => Promise<void>): Promise<number> {
  const parse = mock.method(JSON, 'parse');
  try {
    await body();
    return parse.mock.calls.filter((c) => String(c.arguments[0]).length >= PIECE).length;
  } finally {
    parse.mock.restore();
  }
}

describe('the bytes of an answer', () => {
  for (const size of [1, 7, PIECE]) {
    it(`an answer that comes in pieces of ${size} bytes, with no length named, reads as it does whole`, async () => {
      assert.deepEqual(await readFrom(() => streamed(cut(JSON.stringify(RESTING), size)).response), READ);
    });
  }

  it('an answer with a byte-order mark in front reads as it does without one', async () => {
    assert.deepEqual(await readFrom(() => streamed(cut(`\uFEFF${JSON.stringify(RESTING)}`, PIECE)).response), READ);
  });

  it('an answer of exactly the bound is read, and one byte more is refused and never cut short', async () => {
    assert.deepEqual(await readFrom(() => streamed(cut(padded(RESTING, MOST_BYTES), PIECE)).response), READ);
    assert.deepEqual(await readFrom(() => streamed(cut(padded(RESTING, MOST_BYTES + 1), PIECE)).response), REFUSED);
  });

  it('the length an answer names decides nothing: a small one does not pass a long answer, and a large one does not refuse a short one', async () => {
    assert.deepEqual(await readFrom(() => streamed(cut(padded(RESTING, MOST_BYTES + 1), PIECE), { headers: { 'content-length': SHORT_LENGTH } }).response), REFUSED);
    for (const named of [SHORT_LENGTH, LONG_LENGTH]) {
      assert.deepEqual(await readFrom(() => streamed(cut(JSON.stringify(RESTING), PIECE), { headers: { 'content-length': named } }).response), READ);
    }
  });

  it('the bytes are counted unpacked: a small packed answer that unpacks over the bound is refused, and one at the bound is read', async () => {
    for (const [size, expected] of [[MOST_BYTES, READ], [MOST_BYTES + 1, REFUSED]] as const) {
      await withExample(async (e) => {
        const packed = gzipSync(padded(RESTING, size));
        assert.ok(packed.byteLength < PIECE);
        e.courier.serveRecords(HASH, [{ status: 200, raw: packed, headers: { 'content-encoding': 'gzip' } }]);
        const { code, out } = await runWith(e, [], ['record', HASH]);
        assert.deepEqual({ code, out, asked: e.courier.received.length }, expected);
      });
    }
  });

  it('over the bound the read ends there: the rest is not taken, the body is let go, and nothing of it is parsed', async () => {
    const long = streamed(cut(padded(RESTING, 4 * MOST_BYTES), PIECE));
    const parsed = await longTextsParsed(async () => assert.deepEqual(await readFrom(() => long.response), REFUSED));
    assert.ok(long.taken() <= MOST_BYTES + PIECE, `${long.taken()} bytes were taken`);
    assert.equal(long.cancelled(), true);
    assert.equal(parsed, 0);
    assert.equal(await longTextsParsed(async () => assert.deepEqual(await readFrom(() => streamed(cut(padded(RESTING, MOST_BYTES), PIECE)).response), READ)), 1);
  });

  it('an answer with no body is one the tool cannot read, as before', async () => {
    assert.deepEqual(await readFrom(() => new Response(null, { status: 200 })), { code: 2, out: `${W.X6(RECORD)}\n${W.X6Read(HASH)}\n`, asked: 1 });
  });

  it('a 5xx over the bound is refused at once, and one under it is asked for again, as before', async () => {
    assert.deepEqual(await readFrom(() => streamed(cut(padded({ error: 'busy' }, MOST_BYTES + 1), PIECE), { status: 503 }).response), REFUSED);
    assert.deepEqual(await readFrom(() => streamed(cut(padded({ error: 'busy' }, MOST_BYTES), PIECE), { status: 503 }).response), {
      code: 2,
      out: `${W.X3b(RECORD)}\n${W.X3bRead(HASH)}\n`,
      asked: 2,
    });
  });
});

describe('what the bound leaves as it was', () => {
  it('a body that stands still past the time-out is no answer, on a read and after a post', async () => {
    await withExample(async (e) => {
      e.courier.serveRecords(HASH, [{ status: 200, unended: UNENDED }]);
      const { code, out } = await inTime(runWith(e, [], ['record', HASH], {}, { timeoutMs: READ_TIMEOUT_MS }));
      assert.deepEqual({ code, out, asked: e.courier.received.length }, { code: 2, out: `${W.X3b(RECORD)}\n${W.X3bRead(HASH)}\n`, asked: 2 });
    });
    await withExample(async (e) => {
      e.courier.postOrder = () => ({ status: 201, unended: UNENDED });
      const { w, code, out } = await inTime(runWith(e, [PASSWORD, 'yes'], quoteArgs(e), {}, { timeoutMs: POST_TIMEOUT_MS }));
      assert.equal(code, 2, out);
      assert.ok(out.endsWith(`${W.Q20(HASH)}\n`), out);
      assert.deepEqual([e.courier.orderPosts.length, signatures(w)], [1, 1]);
    });
  });

  it('Ctrl+C while a body stands still ends the command, exit 130', async () => {
    await withExample(async (e) => {
      const w = e.world([], { timeoutMs: LONG_TIMEOUT_MS });
      e.courier.serveRecords(HASH, [{ status: 200, unended: UNENDED }]);
      setTimeout(() => w.controller.abort(), READ_TIMEOUT_MS);
      assert.equal(await inTime(run(['record', HASH], w.ctx)), 130, w.screen());
      assert.equal(e.courier.received.length, 1);
    });
  });

  const STILL: Array<{ name: string; reply: Reply }> = [
    { name: 'no headers come', reply: { silent: true } },
    { name: 'a body stands still', reply: { status: 200, unended: UNENDED } },
  ];
  for (const { name, reply } of STILL) {
    it(`the time-out and Ctrl+C end a request also when the memory is collected while ${name}`, async () => {
      await whileCollecting(async () => {
        await withExample(async (e) => {
          e.courier.serveRecords(HASH, [reply]);
          const { code, out } = await inTime(runWith(e, [], ['record', HASH], {}, { timeoutMs: READ_TIMEOUT_MS }));
          assert.deepEqual({ code, out }, { code: 2, out: `${W.X3b(RECORD)}\n${W.X3bRead(HASH)}\n` });
        });
        await withExample(async (e) => {
          const w = e.world([], { timeoutMs: LONG_TIMEOUT_MS });
          e.courier.serveRecords(HASH, [reply]);
          setTimeout(() => w.controller.abort(), READ_TIMEOUT_MS);
          assert.equal(await inTime(run(['record', HASH], w.ctx)), 130, w.screen());
        });
      });
    });
  }
});

/** This many quotes that a home bet meets, each with its own hash. */
const quotes = (count: number): Array<ReturnType<typeof wireQuote>> =>
  Array.from({ length: count }, (_, i) =>
    wireQuote({ orderHash: `0x${(i + 1).toString(16).padStart(64, '0')}`, account: MAKER.address, positionType: 1, oddsTick: 167, remaining: 30_000n, payable: 30_000n, recordNumber: i + 1 }),
  );

/** Runs the example's bet against the honest page with these sides laid over it. */
async function betOn(e: Example, sides: Record<string, unknown>) {
  bookQuote(e);
  scriptBets(e, () => [CONFIRMED]);
  const honest = e.courier.book;
  e.courier.book = (q) => {
    const reply = honest(q) as { status: number; body: { sides: Record<string, unknown> } };
    return { status: reply.status, body: { ...reply.body, sides: { ...reply.body.sides, ...sides } } };
  };
  return runWith(e, [PASSWORD, 'yes'], betArgs(e));
}

describe('the quotes on a side of a book', () => {
  const page = (count: number): Record<string, unknown> => ({ quotes: quotes(count), next: null });
  const CASES = [
    { name: 'the side asked for', sides: (count: number) => ({ B: page(count) }) },
    { name: 'the side not asked for', sides: (count: number) => ({ A: page(count) }) },
    { name: 'a side of a name the tool does not know', sides: (count: number) => ({ C: page(count) }) },
  ];
  for (const { name, sides } of CASES) {
    it(`${name}: fifty are read, and fifty-one are refused with no list walked and nothing signed`, async () => {
      await withExample(async (e) => {
        const walked = await listsWalked(async () => {
          const { code, out } = await betOn(e, sides(MOST_QUOTES));
          assert.equal(code, 0, out);
        });
        assert.ok(walked > 0, 'the watch sees the lists of a book that is read');
      });
      await withExample(async (e) => {
        const walked = await listsWalked(async () => {
          const { w, code, out } = await betOn(e, sides(MOST_QUOTES + 1));
          assert.equal(code, 2, out);
          assert.ok(out.endsWith(`${refusedLine(BOOK, QUOTES)}\n`), out);
          assert.deepEqual([signatures(w), e.courier.orderPosts.length], [0, 0]);
        });
        assert.equal(walked, 0);
      });
    });
  }
});

/** Runs the example's stop of one quote. */
async function stopWith(e: Example, answer: (honest: Reply) => Reply) {
  e.courier.serveRecords(HASH, [{ status: 200, body: RESTING }]);
  const honest = e.courier.postStop;
  e.courier.postStop = (body) => answer(honest(body));
  return runWith(e, [PASSWORD, 'yes'], ['stop', MAKER_LABEL, HASH, ...keystoresFlag(e)]);
}

describe('the results of a stop', () => {
  const CASES = [
    { count: 0, code: 2, end: W.X4(HASH) },
    { count: 1, code: 0, end: W.T5Posted('stopped') },
    { count: 2, code: 2, end: `${refusedLine(STOPS, RESULTS)}\n${stopMay(HASH)}` },
    { count: 100, code: 2, end: `${refusedLine(STOPS, RESULTS)}\n${stopMay(HASH)}` },
  ];
  for (const { count, code, end } of CASES) {
    it(`${count} for the one hash asked: exit ${code}, with ${count > 1 ? 'no list walked' : 'the list read'}`, async () => {
      await withExample(async (e) => {
        const walked = await listsWalked(async () => {
          const r = await stopWith(e, (honest) => {
            const { status, body } = honest as { status: number; body: Record<string, unknown> };
            return { status, body: { ...body, results: Array.from({ length: count }, () => ({ orderHash: HASH, status: 'stopped' })) } };
          });
          assert.equal(r.code, code, r.out);
          assert.ok(r.out.endsWith(`${end}\n`), r.out);
        });
        assert.equal(walked, count > 1 ? 0 : 1);
        assert.equal(e.courier.stopPosts.length, 1);
      });
    });
  }
});

describe('the results of a stop of two orders', () => {
  for (const { count, kind } of [{ count: 2, kind: 'answer' }, { count: 3, kind: 'over' }]) {
    it(`${count} results: ${kind === 'over' ? 'refused, by the count of the orders asked about' : 'read'}`, async () => {
      const results = Array.from({ length: count }, () => ({ orderHash: HASH, status: 'stopped' }));
      const answer = streamed(cut(JSON.stringify({ account: MAKER.address, results }), PIECE)).response;
      const courier = new Courier({ ...world({ env: {}, origins: [] }).ctx, fetch: () => Promise.resolve(answer) }, 'http://127.0.0.1');
      const read = await courier.postStop('{}', 2);
      assert.equal(read.kind, kind);
      if (read.kind === 'over') assert.equal(read.over, 'more results than the 2 orders asked about');
    });
  }
});

/** Holds a run to exit 2 with these last lines, and to a screen that names no address and no password. */
function ends(e: Example, r: { code: number; out: string }, lines: string[]): void {
  assert.equal(r.code, 2, r.out);
  assert.ok(r.out.endsWith(`${lines.join('\n')}\n`), r.out);
  for (const secret of [e.courier.server.origin, e.chain.server.origin, PASSWORD]) assert.ok(!r.out.includes(secret));
}

describe('an answer over the bound, command by command', () => {
  it('the status, before a password is asked for: nothing is signed', async () => {
    await withExample(async (e) => {
      const honest = e.courier.status;
      e.courier.status = () => tooLong(honest());
      const r = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      ends(e, r, [refusedLine(STATUS, OVER_BYTES)]);
      assert.deepEqual([r.w.trace.includes('unlock'), signatures(r.w), e.courier.orderPosts.length], [false, 0, 0]);
    });
  });

  it('the book, before a bet is built: nothing is signed', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      const honest = e.courier.book;
      e.courier.book = (q) => tooLong(honest(q));
      const r = await runWith(e, [PASSWORD, 'yes'], betArgs(e));
      ends(e, r, [refusedLine(BOOK, OVER_BYTES)]);
      assert.deepEqual([signatures(r.w), e.courier.orderPosts.length], [0, 0]);
    });
  });

  it('a quote the courier took: it may be on record, and there is one post and one signature', async () => {
    await withExample(async (e) => {
      const honest = e.courier.postOrder;
      e.courier.postOrder = (body, hash) => tooLong(honest(body, hash));
      const r = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      ends(e, r, [refusedLine(ORDERS, OVER_BYTES), quoteMay(HASH)]);
      assert.deepEqual([e.courier.orderPosts.length, signatures(r.w)], [1, 1]);
    });
  });

  it("the book's answer after a quote is posted: the quote's record is named", async () => {
    await withExample(async (e) => {
      const honest = e.courier.book;
      e.courier.book = (q) => tooLong(honest(q));
      const r = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      ends(e, r, [refusedLine(BOOK, OVER_BYTES), quoteMay(HASH)]);
      assert.ok(r.out.includes(`${W.Q14}\n`), r.out);
      assert.deepEqual([e.courier.orderPosts.length, signatures(r.w)], [1, 1]);
    });
  });

  const BET_ANSWERS: Array<{ name: string; answer: (honest: Reply) => Reply }> = [
    { name: 'a 202 with its record', answer: (honest) => honest },
    { name: 'a passing refusal, which under the bound is posted once more', answer: () => ({ status: 503, body: { code: 'NODE_UNUSABLE', error: 'prose' } }) },
    { name: "a refusal of the bet's clock, which under the bound can lead to a new bet", answer: () => ({ status: 422, body: { code: 'EXPIRED', error: 'prose' } }) },
  ];
  for (const { name, answer } of BET_ANSWERS) {
    it(`a bet's post, ${name}: it may be on record, and there is one post and one signature`, async () => {
      await withExample(async (e) => {
        bookQuote(e);
        scriptBets(e, () => [CONFIRMED]);
        const honest = e.courier.postOrder;
        e.courier.postOrder = (body, hash) => tooLong(answer(honest(body, hash)));
        const r = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e));
        assert.deepEqual([e.courier.orderPosts.length, signatures(r.w)], [1, 1]);
        ends(e, r, [refusedLine(ORDERS, OVER_BYTES), betMay(lastPostedHash(e)!)]);
      });
    });
  }

  it("a later read of a bet's record: the bet may be on record, and nothing more is signed", async () => {
    await withExample(async (e) => {
      bookQuote(e);
      scriptBets(e, () => [{ status: 200, raw: padded({}, MOST_BYTES + 1) }]);
      const r = await runWith(e, [PASSWORD, 'yes', 'yes'], betArgs(e));
      ends(e, r, [refusedLine(RECORD, OVER_BYTES), betMay(lastPostedHash(e)!)]);
      assert.deepEqual([e.courier.orderPosts.length, signatures(r.w)], [1, 1]);
    });
  });

  it('a stop the courier took: it may have happened, and it is posted once', async () => {
    await withExample(async (e) => {
      const r = await stopWith(e, tooLong);
      ends(e, r, [refusedLine(STOPS, OVER_BYTES), stopMay(HASH)]);
      assert.deepEqual([e.courier.stopPosts.length, signatures(r.w)], [1, 1]);
    });
  });

  it('a post whose answer is let go reaches the courier once: none follows it while the courier stays up', async () => {
    await withExample(async (e) => {
      const honest = e.courier.postOrder;
      e.courier.postOrder = (body, hash) => tooLong(honest(body, hash));
      await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      await sleep(AFTER_MS);
      assert.equal(e.courier.orderPosts.length, 1);
    });
  });

  it('a bettor whose bet was answered over the bound reads its record by the hash that was named', async () => {
    await withExample(async (e) => {
      bookQuote(e);
      const hashes = scriptBets(e, () => [CONFIRMED]);
      const honest = e.courier.postOrder;
      e.courier.postOrder = (body, hash) => tooLong(honest(body, hash));
      await runWith(e, [PASSWORD, 'yes'], betArgs(e));
      const read = await runWith(e, [], ['record', hashes[0]!]);
      assert.deepEqual([read.code, read.out], [0, `${W.R1(hashes[0]!, 'bet', '431', 'confirmed')}\n`]);
    });
  });
});
