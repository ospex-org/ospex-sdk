// The keystores: the version-3 format cast writes (no address field) opens to the key's address; a wrong password is
// told apart from a file the unlock cannot open; nothing names the folder or prints the file. Only the made-up test
// keys and password are used.

import './guard.js';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { KeystoreSigner } from '@ospex/sdk/signers/keystore';
import { Halt, Interrupted } from '../src/context.js';
import { keystoresFolder, readKeystore, unlock } from '../src/keystore.js';
import { Protected } from '../src/render.js';
import * as W from '../src/words.js';
import { BETTOR, MAKER, MAKER_KEY, PASSWORD } from './keys.js';
import { keystoresFolder as tempFolder, keystoreText, makeKeystore, type Folder } from './keystore-maker.js';
import { tempHome, world } from './world.js';

/** Nothing protected beyond what the unlock adds: these tests read no text from outside. */
const none = (): Protected => new Protected([]);

const reversed = (o: unknown): unknown => {
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return o;
  return Object.fromEntries(Object.entries(o as Record<string, unknown>).reverse().map(([k, v]) => [k, reversed(v)]));
};

describe('keystore', () => {
  let folder: Folder;
  before(async () => {
    folder = await tempFolder();
  });
  after(async () => {
    await folder.remove();
  });

  it('a version-3 keystore with no address field opens to the key address', async () => {
    const text = keystoreText(MAKER_KEY, PASSWORD);
    assert.equal('address' in (JSON.parse(text) as object), false);
    const ks = await KeystoreSigner.unlock(text, PASSWORD);
    assert.equal(await ks.getAddress(), MAKER.address);
  });

  it('opens with its properties in reverse order, to the same address', async () => {
    const text = JSON.stringify(reversed(makeKeystore(MAKER_KEY, PASSWORD)));
    const ks = await KeystoreSigner.unlock(text, PASSWORD);
    assert.equal(await ks.getAddress(), MAKER.address);
  });

  it('asks again at a wrong password, then opens at the right one', async () => {
    await folder.write('maker', keystoreText(MAKER_KEY, PASSWORD));
    const w = world({ env: {}, origins: [], typed: ['not-the-password', PASSWORD] });
    const text = await readKeystore(w.ctx, folder.path, 'maker');
    const key = await unlock(w.ctx, 'maker', text, none());
    assert.equal(key.address, MAKER.address);
    assert.equal(w.stdout(), `${W.U2('maker')}\n${W.U4('maker', MAKER.address)}\n`);
    assert.equal(w.stderr(), `${W.U1('maker')}\n${W.U1('maker')}\n`);
    assert.equal(w.screen().includes(PASSWORD), false);
    assert.equal(w.screen().includes('not-the-password'), false);
    assert.deepEqual(w.trace, ['prompt', 'unlock', 'prompt', 'unlock']);
  });

  it('a supplied address that is the key address opens; one that is not is U6, not a wrong password', async () => {
    await folder.write('right', keystoreText(MAKER_KEY, PASSWORD, { address: MAKER.address.slice(2).toLowerCase() }));
    await folder.write('wrong', keystoreText(MAKER_KEY, PASSWORD, { address: BETTOR.address.slice(2).toLowerCase() }));
    const ok = world({ env: {}, origins: [], typed: [PASSWORD] });
    assert.equal((await unlock(ok.ctx, 'right', await readKeystore(ok.ctx, folder.path, 'right'), none())).address, MAKER.address);
    const bad = world({ env: {}, origins: [], typed: [PASSWORD, PASSWORD] });
    await assert.rejects(unlock(bad.ctx, 'wrong', await readKeystore(bad.ctx, folder.path, 'wrong'), none()), (e) => e instanceof Halt && e.code === 1);
    assert.equal(bad.stdout(), `${W.U6('wrong')}\n`);
    assert.equal(bad.terminal.hiddenReads, 1);
  });

  const broken: Array<[string, (k: Record<string, unknown>) => unknown]> = [
    ['not JSON', () => '{"version":3,'],
    ['version 2', (k) => ({ ...k, version: 2 })],
    ['an unsupported cipher', (k) => ({ ...k, crypto: { ...(k.crypto as object), cipher: 'aes-128-cbc' } })],
    ['an unsupported key derivation', (k) => ({ ...k, crypto: { ...(k.crypto as object), kdf: 'argon2' } })],
    ['a renamed ciphertext field', (k) => {
      const { ciphertext, ...rest } = k.crypto as Record<string, unknown>;
      return { ...k, crypto: { ...rest, cipherText: ciphertext } };
    }],
    ['a renamed salt field', (k) => {
      const c = k.crypto as Record<string, unknown>;
      const { salt, ...params } = c.kdfparams as Record<string, unknown>;
      return { ...k, crypto: { ...c, kdfparams: { ...params, salts: salt } } };
    }],
    ['a scrypt n that is not a power of two', (k) => {
      const c = k.crypto as Record<string, unknown>;
      return { ...k, crypto: { ...c, kdfparams: { ...(c.kdfparams as object), n: 1000 } } };
    }],
  ];
  for (const [name, change] of broken) {
    it(`${name} is U6, with nothing of the file printed; the unchanged file opens`, async () => {
      const good = makeKeystore(MAKER_KEY, PASSWORD);
      const bad = change(good);
      await folder.write('broken', typeof bad === 'string' ? bad : JSON.stringify(bad));
      const w = world({ env: {}, origins: [], typed: [PASSWORD, PASSWORD] });
      const result = (async () => unlock(w.ctx, 'broken', await readKeystore(w.ctx, folder.path, 'broken'), none()))();
      await assert.rejects(result, (e) => e instanceof Halt && e.code === 1);
      assert.equal(w.stdout(), `${W.U6('broken')}\n`);
      assert.equal(w.screen().includes(folder.path), false);
      await folder.write('fine', JSON.stringify(good));
      const ok = world({ env: {}, origins: [], typed: [PASSWORD] });
      assert.equal((await unlock(ok.ctx, 'fine', await readKeystore(ok.ctx, folder.path, 'fine'), none())).address, MAKER.address);
    });
  }

  it('a mac that does not match reads as a wrong password, as the format makes it: asked again until Ctrl+C', async () => {
    const k = makeKeystore(MAKER_KEY, PASSWORD);
    await folder.write('tampered', JSON.stringify({ ...k, crypto: { ...(k.crypto as object), mac: 'ab'.repeat(32) } }));
    const w = world({ env: {}, origins: [], typed: [PASSWORD, { ctrlC: true }] });
    await assert.rejects((async () => unlock(w.ctx, 'tampered', await readKeystore(w.ctx, folder.path, 'tampered'), none()))(), (e) => e instanceof Interrupted);
    assert.equal(w.stdout(), `${W.U2('tampered')}
`);
  });

  it('a missing file is U5, naming only the label', async () => {
    const w = world({ env: {}, origins: [] });
    await assert.rejects(readKeystore(w.ctx, folder.path, 'nobody'), (e) => e instanceof Halt && e.code === 1);
    assert.equal(w.screen(), `${W.U5('nobody')}\n`);
  });

  it('a file over 64 KiB is U6', async () => {
    await folder.write('large', ' '.repeat(70 * 1024));
    const w = world({ env: {}, origins: [] });
    await assert.rejects(readKeystore(w.ctx, folder.path, 'large'), (e) => e instanceof Halt);
    assert.equal(w.screen(), `${W.U6('large')}\n`);
  });

  it('the default folder is ospex-keystores in the home folder, read as <folder>/<label>', async () => {
    const home = await tempHome();
    try {
      await mkdir(join(home.path, 'ospex-keystores'));
      await writeFile(join(home.path, 'ospex-keystores', 'maker'), keystoreText(MAKER_KEY, PASSWORD));
      const w = world({ env: {}, origins: [], typed: [PASSWORD], home: home.path });
      const folderPath = keystoresFolder(w.ctx, undefined);
      assert.equal(folderPath, join(home.path, 'ospex-keystores'));
      assert.equal((await unlock(w.ctx, 'maker', await readKeystore(w.ctx, folderPath, 'maker'), none())).address, MAKER.address);
      assert.equal(keystoresFolder(w.ctx, 'elsewhere'), 'elsewhere');
    } finally {
      await home.remove();
    }
  });
});
