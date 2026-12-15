import { excluded, LOADER_WATCHED, loaderArtifact, readFileFlags, readOnly, since, touches } from '../observe.js';
import type { Touch } from '../observe.js';
import assert from 'node:assert/strict';
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'by-hand-observer-')));
const requireHere = createRequire(import.meta.url);
let made = 0;

after(() => rmSync(ROOT, { recursive: true, force: true }));

function fileWith(text: string, extension: string): string {
  made += 1;
  const file = join(ROOT, `file-${made}.${extension}`);
  writeFileSync(file, text);
  return file;
}

function names(touch: Touch, file: string): boolean {
  return touch.target === file || touch.target === pathToFileURL(file).pathname;
}

function counted(mark: number, file: string): string[] {
  return since(mark)
    .filter((touch) => names(touch, file))
    .map((touch) => touch.kind);
}

function exportOf(loaded: unknown, key: string): unknown {
  return typeof loaded === 'object' && loaded !== null ? Reflect.get(loaded, key) : undefined;
}

describe('the observer: what the loader reads to load code is left out, and nothing else', () => {
  it('a module loaded for the first time leaves no counted touch, and what is left out is that file alone, read for reading alone', async () => {
    const file = fileWith('export const loaded = 1;\n', 'mjs');
    const mark = touches.length;
    const left = excluded.length;
    assert.equal(exportOf(await import(pathToFileURL(file).href), 'loaded'), 1);
    assert.deepEqual(counted(mark, file), []);
    const out = excluded.slice(left);
    assert.ok(out.every((touch) => names(touch, file) && (touch.kind === 'read' || touch.kind === 'open')), JSON.stringify(out));
    assert.equal(out.length > 0, LOADER_WATCHED, JSON.stringify(out));
  });

  it("counterexample: the program's own reads and opens of that same module file are counted", async () => {
    const file = fileWith('export const loaded = 2;\n', 'mjs');
    await import(pathToFileURL(file).href);
    const left = excluded.length;
    const calls: [string, () => unknown][] = [
      ['read', () => readFileSync(file)],
      ['read', () => readFileSync(file, 'utf8')],
      ['read', () => readFile(file)],
      ['open', () => closeSync(openSync(file, 'r'))],
      ['open', () => closeSync(openSync(pathToFileURL(file), 'r'))],
    ];
    for (const [kind, call] of calls) {
      const mark = touches.length;
      await call();
      assert.ok(counted(mark, file).includes(kind), `${kind}: ${JSON.stringify(since(mark))}`);
    }
    assert.equal(excluded.length, left);
  });

  it('counterexample: a read through a descriptor is counted, by its descriptor', () => {
    const file = fileWith('export const loaded = 8;\n', 'mjs');
    const fd = openSync(file, 'r');
    const mark = touches.length;
    try {
      readFileSync(fd);
    } finally {
      closeSync(fd);
    }
    assert.deepEqual(since(mark), [{ kind: 'read', target: `fd ${fd}` }]);
  });

  it('counterexample: an open of the module file for writing, appending, or reading and writing is counted', async () => {
    const file = fileWith('export const loaded = 3;\n', 'mjs');
    await import(pathToFileURL(file).href);
    const mark = touches.length;
    for (const flags of ['r+', 'a', constants.O_RDWR]) closeSync(openSync(file, flags));
    assert.deepEqual(counted(mark, file), ['open', 'open', 'open']);
  });

  it('counterexample: a settings file beside the module, read by the program, is counted', async () => {
    const file = fileWith('export const loaded = 4;\n', 'mjs');
    const settings = fileWith('{"password":"not a real one"}', 'json');
    const mark = touches.length;
    await import(pathToFileURL(file).href);
    readFileSync(settings, 'utf8');
    assert.deepEqual(counted(mark, settings), ['read']);
  });

  it('counterexample: a JSON file loaded as data is never left out; required, it is counted; imported, it is counted where the loader is watched', async () => {
    const required = fileWith('{"data":1}', 'json');
    const imported = fileWith('{"data":2}', 'json');
    const left = excluded.length;
    const mark = touches.length;
    assert.equal(exportOf(requireHere(required), 'data'), 1);
    assert.ok(counted(mark, required).length > 0);
    const next = touches.length;
    assert.equal(exportOf(exportOf(await import(pathToFileURL(imported).href, { with: { type: 'json' } }), 'default'), 'data'), 2);
    assert.equal(counted(next, imported).length > 0, LOADER_WATCHED);
    assert.deepEqual(excluded.slice(left), []);
  });
});

describe("the observer's test of a loader artifact", () => {
  const file = fileWith('export const loaded = 5;\n', 'mjs');

  it('acceptance: the loading file by its path or its file URL, with no flags, a read flag or a read-only number', () => {
    assert.equal(loaderArtifact(file, undefined, file), true);
    assert.equal(loaderArtifact(pathToFileURL(file), 'r', file), true);
    assert.equal(loaderArtifact(file, constants.O_RDONLY, file), true);
    assert.equal(loaderArtifact(file, readFileFlags('utf8'), file), true);
    assert.equal(loaderArtifact(file, readFileFlags({ flag: 'rs' }), file), true);
  });

  const writing: unknown[] = ['r+', 'w', 'a', 'a+', 'wx', constants.O_RDWR, constants.O_WRONLY | constants.O_CREAT, constants.O_RDONLY | constants.O_APPEND, null, {}, readFileFlags({ flag: 'a+' })];
  for (const flags of writing) {
    it(`refused: flags ${JSON.stringify(flags)}`, () => {
      assert.equal(readOnly(flags), false);
      assert.equal(loaderArtifact(file, flags, file), false);
    });
  }

  it('refused: another file, a missing file, a descriptor and a buffer', () => {
    const other = fileWith('export const loaded = 6;\n', 'mjs');
    assert.equal(loaderArtifact(other, undefined, file), false);
    assert.equal(loaderArtifact(join(ROOT, 'missing.mjs'), undefined, join(ROOT, 'missing.mjs')), false);
    assert.equal(loaderArtifact(3, undefined, file), false);
    assert.equal(loaderArtifact(Buffer.from(file), undefined, file), false);
  });

  it('refused: the loading file reached through a link, even where the link leads to it', () => {
    const real = join(ROOT, 'real');
    const link = join(ROOT, 'link');
    mkdirSync(real);
    writeFileSync(join(real, 'linked.mjs'), 'export const loaded = 7;\n');
    symlinkSync(real, link, 'junction');
    assert.equal(loaderArtifact(join(link, 'linked.mjs'), undefined, join(link, 'linked.mjs')), false);
    assert.equal(loaderArtifact(join(link, 'linked.mjs'), undefined, join(real, 'linked.mjs')), false);
    assert.equal(loaderArtifact(join(real, 'linked.mjs'), undefined, join(real, 'linked.mjs')), true);
  });
});
