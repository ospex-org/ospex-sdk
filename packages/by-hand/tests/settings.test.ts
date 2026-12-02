// The two settings: https, or http to this machine. Each refusal names only the setting, never its value.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readSetting } from '../src/settings.js';
import * as W from '../src/words.js';

describe('settings', () => {
  it('a missing or empty setting is A1, and a set one passes', () => {
    assert.deepEqual(readSetting({}, 'POLYGON_RPC_URL'), { ok: false, line: W.A1('POLYGON_RPC_URL') });
    assert.deepEqual(readSetting({ POLYGON_RPC_URL: '' }, 'POLYGON_RPC_URL'), { ok: false, line: W.A1('POLYGON_RPC_URL') });
    assert.deepEqual(readSetting({ POLYGON_RPC_URL: 'https://node.invalid' }, 'POLYGON_RPC_URL'), { ok: true, url: 'https://node.invalid' });
  });

  it('plain http elsewhere is A2, and plain http to this machine passes', () => {
    for (const bad of ['http://node.invalid', 'http://courier.invalid:8080', 'ftp://node.invalid', 'node.invalid', 'https://', 'not a url', 'http://127.0.0.2']) {
      const r = readSetting({ OSPEX_COURIER_URL: bad }, 'OSPEX_COURIER_URL');
      assert.deepEqual(r, { ok: false, line: W.A2('OSPEX_COURIER_URL') }, bad);
      assert.equal(JSON.stringify(r).includes(bad), false);
    }
    for (const good of ['http://127.0.0.1:8545', 'http://localhost:3000', 'http://[::1]:9000', 'https://courier.invalid/']) {
      const r = readSetting({ OSPEX_COURIER_URL: good }, 'OSPEX_COURIER_URL');
      assert.ok(r.ok, good);
      if (r.ok) assert.equal(r.url, good.replace(/\/+$/, ''));
    }
  });
});
