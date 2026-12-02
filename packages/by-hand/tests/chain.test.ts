// The node and the courier as a network: each request goes only to its configured origin, a redirect is refused and
// never followed, a failed read is at most two physical requests, and nothing is batched.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as W from '../src/words.js';
import { PASSWORD } from './example.js';
import { refused } from './guard.js';
import { quoteArgs, runWith, withExample } from './runs.js';

describe('the network', () => {
  it('a node that answers with a redirect is X3: the redirect is never followed or attempted', async () => {
    await withExample(async (e) => {
      const before = refused.length;
      e.chain.intercept = (method) => (method === 'eth_chainId' ? { reply: { redirect: 'https://node.invalid/' } } : undefined);
      const { code, out } = await runWith(e, [], quoteArgs(e));
      assert.equal(code, 1);
      assert.equal(out, `${W.X3('eth_chainId')}\n`);
      assert.equal(e.chain.requests.length, 2);
      assert.deepEqual(refused.slice(before), []);
    });
  });

  it('a courier that answers with a redirect is X3b: never followed or attempted', async () => {
    await withExample(async (e) => {
      const before = refused.length;
      e.courier.status = () => ({ redirect: 'https://courier.invalid/v1/status' });
      const { code, out } = await runWith(e, [], quoteArgs(e));
      assert.equal(code, 2);
      assert.ok(out.endsWith(`${W.X3b('GET /v1/status')}\n`), out);
      assert.equal(e.courier.received.length, 2);
      assert.deepEqual(refused.slice(before), []);
    });
  });

  it('an error answer or an answer it cannot use, twice, is X3; once, then a good answer, goes on', async () => {
    for (const bad of [{ error: { code: -32000, message: 'internal' } }, { result: 'not a quantity' }, { reply: { status: 200, raw: 'not json' } }]) {
      await withExample(async (e) => {
        e.chain.intercept = (method) => (method === 'eth_chainId' ? bad : undefined);
        const { code, out } = await runWith(e, [], quoteArgs(e));
        assert.equal(code, 1);
        assert.equal(out, `${W.X3('eth_chainId')}\n`);
        assert.equal(e.chain.requests.filter((r) => r.method === 'eth_chainId').length, 2);
      });
      await withExample(async (e) => {
        let first = true;
        e.chain.intercept = (method) => {
          if (method !== 'eth_chainId' || !first) return undefined;
          first = false;
          return bad;
        };
        const { code, out } = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
        assert.equal(code, 0, out);
      });
    }
  });

  it('sends one JSON-RPC request per HTTP request, never a batch, and reaches only the two configured origins', async () => {
    await withExample(async (e) => {
      const before = refused.length;
      const { code } = await runWith(e, [PASSWORD, 'yes'], quoteArgs(e));
      assert.equal(code, 0);
      for (const r of e.chain.server.received) {
        const body = JSON.parse(r.body) as unknown;
        assert.equal(Array.isArray(body), false);
        assert.equal(r.method, 'POST');
      }
      assert.deepEqual(refused.slice(before), []);
    });
  });
});
