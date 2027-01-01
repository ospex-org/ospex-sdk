import './guard.js';
import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { getEventListeners } from 'node:events';
import { before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { DeadlinePassed, isRevert, Node, NodeSilent } from '../src/chain.js';
import { Interrupted, type Context } from '../src/context.js';
import { request } from '../src/request.js';
import { padded } from './bounds.js';
import { MEMORY } from './collector.js';
import { orLate } from './or-late.js';
import { FakeServer, UNENDED_RPC, UNFINISHED, type Reply } from './server.js';
import { world, type World } from './world.js';

const METHOD = 'eth_chainId';
const CHAIN = 137n;
const ANSWER = { jsonrpc: '2.0', id: 1, result: '0x89' };
const RPC_ERROR = { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'internal' } };
const REVERTED = { jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted', data: '0x12345678' } };
/** What a request gives of the two: the transport hands on these two fields alone. */
const READ = { result: ANSWER.result, error: undefined };
const READ_ERROR = { result: undefined, error: RPC_ERROR.error };
const TO = `0x${'11'.repeat(20)}` as const;
/** The address of a node that a case's own fetch stands for. */
const NOWHERE = 'http://127.0.0.1';
const RANGE = { address: TO, topics: [], fromBlock: 1n, toBlock: 2n };

/** The time-out of a request that it ends here, and the most that a timer runs early by the other clock. */
const TIMEOUT_MS = 300;
const EARLY_MS = 5;
/** A time-out that no case here waits for. It is no other timer's length, so that a request's own timers can be told by it. */
const UNUSED_MS = 21_347;
const OWN_TIMERS: ReadonlySet<number | undefined> = new Set([TIMEOUT_MS, UNUSED_MS]);
/** The most that a case waits for what it tests. */
const MOST_WAIT_MS = 5000;
/** How long an answer is held before Ctrl+C: the memory is collected some times in it. */
const HELD_MS = 150;
/** A time-out, and headers that come so late in it that one counted from them would end after LATE_END_MS. */
const SLOW_TIMEOUT_MS = 1000;
const HEADERS_AFTER_MS = 700;
const LATE_END_MS = 1650;
/** How many requests one context makes in a row. */
const IN_A_ROW = 10_000;
/** How many requests one context makes with a pause before each, and how long one takes that waits for a timer of the runtime's own. */
const AFTER_PAUSES = 20;
const PAUSE_MS = 20;
const STALL_MS = 100;
/** The transport's own limit on an answer's bytes, and a length over it. */
const TRANSPORT_BYTES = 10_485_760;
const LONG_LENGTH = '99999999999';

interface Asked {
  node: Node;
  server: FakeServer;
  w: World;
  ctx: Context;
  /** How many answers have their headers in. */
  headers: number;
  /** The bodies of the answers, as fetch gave them, where the case keeps them. */
  bodies: Array<ReadableStream | null>;
}

interface Options {
  timeoutMs: number;
  /** What is left until the node's deadline; none when absent. */
  leftMs?: number;
  /** Whether the answers' bodies are kept: a case that collects the memory holds none of them. */
  keepsBodies?: boolean;
}

/** Runs this with a node whose every answer is `answer`'s, and closes what it opened. */
async function withNode(answer: (n: Asked) => Reply | Promise<Reply>, { timeoutMs, leftMs, keepsBodies = false }: Options, body: (n: Asked) => Promise<void>): Promise<void> {
  const server = new FakeServer(() => answer(n));
  const origin = await server.start();
  const w = world({ env: {}, origins: [origin], timeoutMs });
  const ctx: Context = {
    ...w.ctx,
    fetch: async (url, init) => {
      const response = await w.ctx.fetch(url, init);
      n.headers += 1;
      if (keepsBodies) n.bodies.push(response.body);
      return response;
    },
  };
  const node = new Node(ctx, origin, leftMs === undefined ? undefined : ctx.now() + leftMs);
  const n: Asked = { node, server, w, ctx, headers: 0, bodies: [] };
  try {
    await body(n);
  } finally {
    w.controller.abort();
    await server.stop();
  }
}

/** What a request or a read came to: its answer, the name of what the tool threw, any other error itself, or LATE. */
function endOf(work: Promise<unknown>): Promise<unknown> {
  const named = work.catch((err: unknown) => {
    if (err instanceof Interrupted) return 'Interrupted';
    if (err instanceof DeadlinePassed) return 'DeadlinePassed';
    if (err instanceof NodeSilent) return `NodeSilent ${err.method}`;
    return err;
  });
  return orLate(named, MOST_WAIT_MS);
}

/** Whether this comes true before the case's own limit. */
async function comes(isSo: () => boolean): Promise<boolean> {
  for (const until = performance.now() + MOST_WAIT_MS; performance.now() < until; await sleep(EARLY_MS)) if (isSo()) return true;
  return isSo();
}

/** What a case says whose request ended before it came to the state that the case tests. Give each `assert.ok` its words: without them Node 20 reads them out of the compiled source, which can take minutes. */
const NOT_REACHED = 'the request did not come to the state that is tested';

/** Whether a state is reached: its request at the node, its headers in, and some of its body where the body is paced. */
const reached = (n: Asked, { reply, headers }: (typeof UNFINISHED)[number]): Promise<boolean> =>
  comes(() => n.server.received.length === 1 && n.headers === headers && (!('paced' in reply) || n.server.pieces > 1));

/** How many of the requests' own timers that began while this ran are still set after it, told by their lengths. */
async function timersLeft(body: () => Promise<void>): Promise<number> {
  const set = new Set<number>();
  const hook = createHook({
    init: (id, type, _trigger, resource) => {
      if (type === 'Timeout' && OWN_TIMERS.has((resource as { _idleTimeout?: number })._idleTimeout)) set.add(id);
    },
    destroy: (id) => void set.delete(id),
  }).enable();
  try {
    await body();
    await sleep(EARLY_MS);
  } finally {
    hook.disable();
  }
  return set.size;
}

const interruptsHeard = (n: { ctx: Context }): number => getEventListeners(n.ctx.signal, 'abort').length;

/** How many immediates are set that have not run yet. Read it before anything else waits for the event loop, which runs them. */
const immediatesSet = (): number => process.getActiveResourcesInfo().filter((name) => name === 'Immediate').length;

/** Makes one request that is answered, so that no case's time-out runs out while the runtime loads what a first request needs. */
const warmUp = (): Promise<void> =>
  withNode(() => ({ status: 200, body: ANSWER }), { timeoutMs: MOST_WAIT_MS }, async (n) => assert.equal(await n.node.chainId(), CHAIN));

before(warmUp);

describe('a request to the node ends while its answer has not ended', () => {
  for (const { memory, during } of MEMORY) {
    for (const state of UNFINISHED) {
      it(`at its time-out, while ${state.name}, with ${memory}`, () =>
        during(() =>
          withNode(() => state.reply, { timeoutMs: TIMEOUT_MS }, async (n) => {
            const began = performance.now();
            const end = endOf(n.node.once(METHOD, []));
            assert.ok(await reached(n, state), NOT_REACHED);
            const answer = await end;
            const ms = performance.now() - began;
            assert.deepEqual([answer, n.server.received.length], [null, 1]);
            assert.ok(ms >= TIMEOUT_MS - EARLY_MS, `it ended after ${ms} ms`);
            assert.ok(await comes(() => n.server.cutOff === 1), 'the answer was not let go');
          }),
        ));

      it(`at Ctrl+C, while ${state.name}, with ${memory}`, () =>
        during(() =>
          withNode(() => state.reply, { timeoutMs: UNUSED_MS }, async (n) => {
            const end = endOf(n.node.once(METHOD, []));
            assert.ok(await reached(n, state), NOT_REACHED);
            await sleep(HELD_MS);
            n.w.controller.abort();
            assert.deepEqual([await end, n.server.received.length], ['Interrupted', 1]);
            assert.ok(await comes(() => n.server.cutOff === 1), 'the answer was not let go');
          }),
        ));
    }

    for (const by of ['its time-out', 'Ctrl+C'] as const) {
      it(`at ${by}, with no answer from a body that came whole but for its end, with ${memory}`, () =>
        during(() =>
          withNode(() => ({ status: 200, unended: JSON.stringify(ANSWER) }), { timeoutMs: by === 'Ctrl+C' ? UNUSED_MS : TIMEOUT_MS }, async (n) => {
            const end = endOf(n.node.once(METHOD, []));
            assert.ok(await comes(() => n.headers === 1), NOT_REACHED);
            await sleep(HELD_MS);
            if (by === 'Ctrl+C') n.w.controller.abort();
            assert.equal(await end, by === 'Ctrl+C' ? 'Interrupted' : null);
          }),
        ));
    }
  }

  it('at a Ctrl+C that comes with its headers', async () => {
    const w = world({ env: {}, origins: [], timeoutMs: UNUSED_MS });
    const ctx: Context = {
      ...w.ctx,
      fetch: async () => {
        w.controller.abort();
        return new Response(new ReadableStream());
      },
    };
    assert.equal(await endOf(new Node(ctx, NOWHERE).once(METHOD, [])), 'Interrupted');
  });

  it("its time-out counts from its start: neither headers that come late nor a body's bytes start it again", () =>
    withNode(
      async () => {
        await sleep(HEADERS_AFTER_MS);
        return { status: 200, paced: ' ' };
      },
      { timeoutMs: SLOW_TIMEOUT_MS },
      async (n) => {
        const began = performance.now();
        const answer = await endOf(n.node.once(METHOD, []));
        const ms = performance.now() - began;
        assert.deepEqual([answer, n.headers], [null, 1]);
        assert.ok(n.server.pieces > 1, `${n.server.pieces} pieces came`);
        assert.ok(ms >= SLOW_TIMEOUT_MS - EARLY_MS && ms < LATE_END_MS, `it ended after ${ms} ms`);
      },
    ));
});

describe('what a read gets from requests that ended', () => {
  it('two that stood still are a silent node, after two physical requests', () =>
    withNode(() => ({ status: 200, unended: UNENDED_RPC }), { timeoutMs: TIMEOUT_MS }, async (n) => {
      assert.deepEqual([await endOf(n.node.chainId()), n.server.received.length], [`NodeSilent ${METHOD}`, 2]);
    }));

  it('one that stood still and then an honest answer is that answer', () =>
    withNode((n) => (n.server.received.length === 1 ? { status: 200, unended: UNENDED_RPC } : { status: 200, body: ANSWER }), { timeoutMs: TIMEOUT_MS }, async (n) => {
      assert.deepEqual([await endOf(n.node.chainId()), n.server.received.length], [CHAIN, 2]);
    }));

  it('a read of logs is refused where the node refused the range once, and silent where it never answered', async () => {
    await withNode((n) => (n.server.received.length === 1 ? { status: 200, body: RPC_ERROR } : { status: 200, unended: UNENDED_RPC }), { timeoutMs: TIMEOUT_MS }, async (n) => {
      assert.deepEqual([await endOf(n.node.logs(RANGE)), n.server.received.length], ['refused', 2]);
    });
    await withNode(() => ({ status: 200, unended: UNENDED_RPC }), { timeoutMs: TIMEOUT_MS }, async (n) => {
      assert.deepEqual([await endOf(n.node.logs(RANGE)), n.server.received.length], ['NodeSilent eth_getLogs', 2]);
    });
  });
});

describe("a request at the node's deadline", () => {
  for (const leftMs of [0, -1]) {
    it(`none is made with ${leftMs} ms left`, () =>
      withNode(() => ({ status: 200, body: ANSWER }), { timeoutMs: TIMEOUT_MS, leftMs }, async (n) => {
        assert.deepEqual([await endOf(n.node.once(METHOD, [])), n.server.received.length], ['DeadlinePassed', 0]);
      }));
  }

  it('an answer that comes at it or after it is dropped, and one that comes before it is read', async () => {
    for (const [leftMs, expected] of [[1, READ], [0, 'DeadlinePassed'], [-1, 'DeadlinePassed']] as const) {
      const answer = (n: Asked): Reply => {
        n.w.clock.ms += UNUSED_MS - leftMs;
        return { status: 200, body: ANSWER };
      };
      await withNode(answer, { timeoutMs: UNUSED_MS, leftMs: UNUSED_MS }, async (n) => {
        assert.deepEqual([await endOf(n.node.once(METHOD, [])), n.server.received.length], [expected, 1]);
      });
    }
  });

  for (const { name, reply } of UNFINISHED) {
    it(`a time-out that it cut short is the deadline, with the clock not moved, while ${name}`, () =>
      withNode(() => reply, { timeoutMs: UNUSED_MS, leftMs: TIMEOUT_MS }, async (n) => {
        const before = n.ctx.now();
        assert.deepEqual([await endOf(n.node.chainId()), n.server.received.length, n.ctx.now()], ['DeadlinePassed', 1, before]);
      }));
  }

  it('a failure before a time-out that it cut short is no answer, and so is a whole time-out before it', async () => {
    for (const reply of [{ drop: true }, { status: 200, raw: 'not json' }] as const) {
      await withNode(() => reply, { timeoutMs: UNUSED_MS, leftMs: MOST_WAIT_MS }, async (n) => {
        assert.deepEqual([await endOf(n.node.once(METHOD, [])), n.server.received.length], [null, 1]);
      });
    }
    await withNode(() => ({ status: 200, unended: UNENDED_RPC }), { timeoutMs: TIMEOUT_MS, leftMs: MOST_WAIT_MS }, async (n) => {
      assert.deepEqual([await endOf(n.node.once(METHOD, [])), n.server.received.length], [null, 1]);
    });
  });

  it('Ctrl+C comes before it: with none left, and while an answer stands still past it or is lost', async () => {
    await withNode(() => ({ status: 200, body: ANSWER }), { timeoutMs: TIMEOUT_MS, leftMs: 0 }, async (n) => {
      n.w.controller.abort();
      assert.deepEqual([await endOf(n.node.once(METHOD, [])), n.server.received.length], ['Interrupted', 0]);
    });
    for (const reply of [{ status: 200, unended: UNENDED_RPC }, { drop: true }] as const) {
      const answer = (n: Asked): Reply => {
        n.w.clock.ms += UNUSED_MS;
        if ('drop' in reply) n.w.controller.abort();
        else setTimeout(() => n.w.controller.abort(), HELD_MS);
        return reply;
      };
      await withNode(answer, { timeoutMs: UNUSED_MS, leftMs: UNUSED_MS }, async (n) => {
        assert.deepEqual([await endOf(n.node.once(METHOD, [])), n.server.received.length], ['Interrupted', 1]);
      });
    }
  });
});

describe('what a request lets go of when it settles', () => {
  interface Way {
    name: string;
    reply: Reply;
    end: unknown;
    /** What ends it, where its answer does not. */
    by?: 'time-out' | 'deadline' | 'Ctrl+C';
    /** Whether its answer has an end that it did not wait for. */
    cut?: true;
  }
  const WAYS: readonly Way[] = [
    { name: 'a whole answer', reply: { status: 200, body: ANSWER }, end: READ },
    { name: 'an RPC error', reply: { status: 200, body: RPC_ERROR }, end: READ_ERROR },
    { name: 'a body that is no JSON', reply: { status: 200, raw: 'not json' }, end: null },
    { name: 'a failed status', reply: { status: 503, raw: 'busy' }, end: null },
    { name: 'a lost connection', reply: { drop: true }, end: null, cut: true },
    { name: "a length over the transport's limit, with the body not read", reply: { status: 200, unended: UNENDED_RPC, headers: { 'content-length': LONG_LENGTH } }, end: null, cut: true },
    ...UNFINISHED.flatMap(({ name, reply }): Way[] => [
      { name: `its time-out, while ${name}`, reply, end: null, by: 'time-out', cut: true },
      { name: `the deadline, while ${name}`, reply, end: 'DeadlinePassed', by: 'deadline', cut: true },
      { name: `Ctrl+C, while ${name}`, reply, end: 'Interrupted', by: 'Ctrl+C', cut: true },
    ]),
  ];
  for (const { name, reply, end, by, cut } of WAYS) {
    it(`its timer, its hold on Ctrl+C and the body, after ${name}`, () =>
      withNode(() => reply, { timeoutMs: by === 'time-out' ? TIMEOUT_MS : UNUSED_MS, keepsBodies: true, ...(by === 'deadline' ? { leftMs: TIMEOUT_MS } : {}) }, async (n) => {
        const heard = interruptsHeard(n);
        const timers = await timersLeft(async () => {
          const ended = endOf(n.node.once(METHOD, []));
          if (by === 'Ctrl+C') {
            assert.ok(await comes(() => n.server.received.length === 1), NOT_REACHED);
            await sleep(HELD_MS);
            n.w.controller.abort();
          }
          assert.deepEqual(await ended, end);
        });
        assert.deepEqual(n.bodies.filter((body) => body?.locked === true), [], "it still holds the body's reader");
        assert.ok(await comes(() => n.server.cutOff === (cut === true ? 1 : 0)), `${n.server.cutOff} answers were cut off`);
        assert.equal(interruptsHeard(n), heard, 'it still listens for Ctrl+C');
        assert.equal(timers, 0, 'its timer is still set');
      }));
  }

  const AT_ONCE: ReadonlyArray<{ name: string; ask: (w: World) => Promise<unknown>; end: unknown }> = [
    { name: 'an answer', ask: async () => READ, end: { answer: READ, timedOut: false } },
    { name: 'a failure', ask: () => Promise.reject(new Error('refused')), end: { answer: null, timedOut: false } },
    {
      name: 'Ctrl+C',
      ask: async (w) => {
        w.controller.abort();
        w.ctx.signal.throwIfAborted();
      },
      end: 'Interrupted',
    },
  ];
  for (const { name, ask, end } of AT_ONCE) {
    it(`its immediate, after ${name} in the same turn of the event loop`, async () => {
      const w = world({ env: {}, origins: [], timeoutMs: UNUSED_MS });
      const before = immediatesSet();
      let during = before;
      const ended = await endOf(
        request(w.ctx, UNUSED_MS, () => {
          during = immediatesSet();
          return ask(w);
        }),
      );
      const after = immediatesSet();
      assert.deepEqual(ended, end);
      assert.deepEqual([during - before, after - before], [1, 0], 'its immediate is still set');
    });
  }

  it(`${IN_A_ROW} requests in a row on one context pile up no timer, no immediate and no listener, and bring no warning`, async () => {
    const w = world({ env: {}, origins: [], timeoutMs: UNUSED_MS });
    const text = JSON.stringify(ANSWER);
    let asked = 0;
    const ctx: Context = {
      ...w.ctx,
      fetch: async () => {
        asked += 1;
        return new Response(text, { headers: { 'content-type': 'application/json' } });
      },
    };
    const node = new Node(ctx, NOWHERE);
    const warnings: string[] = [];
    const warned = (warning: Error): void => void warnings.push(warning.name);
    process.on('warning', warned);
    try {
      const heard = interruptsHeard({ ctx });
      let immediates = -immediatesSet();
      const timers = await timersLeft(async () => {
        for (let i = 0; i < IN_A_ROW; i++) if ((await node.chainId()) !== CHAIN) assert.fail(`request ${i} has another answer`);
        immediates += immediatesSet();
      });
      assert.equal(asked, IN_A_ROW);
      assert.equal(timers, 0, 'timers are still set');
      assert.equal(immediates, 0, 'immediates are still set');
      assert.equal(interruptsHeard({ ctx }), heard, 'listeners for Ctrl+C are still there');
      assert.deepEqual(warnings, []);
    } finally {
      process.off('warning', warned);
    }
  });
});

describe('what a request gives for each answer of a node', () => {
  const ANSWERS: ReadonlyArray<{ name: string; reply: Reply; end: unknown }> = [
    { name: 'a result', reply: { status: 200, body: ANSWER }, end: READ },
    { name: 'an RPC error', reply: { status: 200, body: RPC_ERROR }, end: READ_ERROR },
    { name: 'an RPC error with a failed status', reply: { status: 500, body: RPC_ERROR }, end: READ_ERROR },
    { name: 'an RPC error with a status over 599', reply: { status: 999, body: RPC_ERROR }, end: READ_ERROR },
    { name: 'a result named as plain text', reply: { status: 200, raw: JSON.stringify(ANSWER), headers: { 'content-type': 'text/plain' } }, end: READ },
    { name: 'a failed status with no RPC error', reply: { status: 503, raw: 'busy' }, end: null },
    { name: 'a body that is no JSON', reply: { status: 200, raw: 'not json' }, end: null },
    { name: 'a body cut short', reply: { status: 200, raw: UNENDED_RPC }, end: null },
    { name: 'a list, which has neither field', reply: { status: 200, body: [ANSWER] }, end: { result: undefined, error: undefined } },
    { name: 'no body at all', reply: { status: 204, raw: '' }, end: null },
    { name: "as many bytes as the transport's limit", reply: { status: 200, raw: padded(ANSWER, TRANSPORT_BYTES) }, end: READ },
    { name: 'one byte more', reply: { status: 200, raw: padded(ANSWER, TRANSPORT_BYTES + 1) }, end: null },
    { name: 'a redirect', reply: { redirect: 'https://node.invalid/' }, end: null },
  ];
  for (const { name, reply, end } of ANSWERS) {
    it(`${name}: ${end === null ? 'no answer' : 'read whole'}, after one physical request`, () =>
      withNode(() => reply, { timeoutMs: MOST_WAIT_MS }, async (n) => {
        assert.deepEqual([await endOf(n.node.once(METHOD, [])), n.server.received.length], [end, 1]);
      }));
  }

  it(`${AFTER_PAUSES} requests, each after a pause, do not wait for anything else to wake the runtime`, () =>
    withNode(() => ({ status: 200, body: ANSWER }), { timeoutMs: MOST_WAIT_MS }, async (n) => {
      const took: number[] = [];
      for (let i = 0; i < AFTER_PAUSES; i++) {
        await sleep(PAUSE_MS);
        const began = performance.now();
        assert.deepEqual(await endOf(n.node.once(METHOD, [])), READ);
        took.push(performance.now() - began);
      }
      const slow = took.filter((ms) => ms > STALL_MS);
      assert.ok(slow.length < AFTER_PAUSES / 4, `${slow.length} of them took over ${STALL_MS} ms`);
    }));

  it('a call that the contract refuses is its refusal, and a read with an RPC error is a silent node after two requests', async () => {
    await withNode(() => ({ status: 200, body: REVERTED }), { timeoutMs: MOST_WAIT_MS }, async (n) => {
      const refusal = await n.node.callRaw(TO, '0x', 'latest');
      assert.ok(isRevert(refusal) && refusal.data === REVERTED.error.data, 'it is not the refusal');
      assert.equal(n.server.received.length, 1);
    });
    await withNode(() => ({ status: 200, body: RPC_ERROR }), { timeoutMs: MOST_WAIT_MS }, async (n) => {
      assert.deepEqual([await endOf(n.node.chainId()), n.server.received.length], [`NodeSilent ${METHOD}`, 2]);
    });
  });
});
