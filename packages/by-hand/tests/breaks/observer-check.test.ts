import { excluded, LOADER_WATCHED, loaderArtifact, readFileFlags, readOnly, resolvedThroughNoLink, since, touches } from '../observe.js';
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

function filesIn(name: string, files: Record<string, string>, links: Record<string, string> = {}): string {
  const folder = join(ROOT, name);
  mkdirSync(folder);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
  for (const [link, target] of Object.entries(links)) symlinkSync(target, join(folder, link), 'file');
  return folder;
}

function linkedFolders(name: string, files: Record<string, string>): { real: string; link: string } {
  const real = filesIn(`${name}-real`, files);
  const link = join(ROOT, `${name}-link`);
  symlinkSync(real, link, 'junction');
  return { real, link };
}

function fileLinksRefused(): boolean {
  const probe = join(ROOT, 'file-link-probe');
  try {
    symlinkSync('file-link-target', probe, 'file');
  } catch (error) {
    if (Reflect.get(Object(error), 'code') === 'EPERM') return true;
    throw error;
  }
  rmSync(probe);
  return false;
}

/** Why a case that needs a file link does not run here, or false where the system lets the test make one. */
const FILE_LINK_SKIP: string | false = fileLinksRefused() ? 'this system does not let the test make a file link' : false;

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

  it('acceptance: two modules in a canonical folder, one importing the other by a relative name, leave no counted touch; both are left out where the loader is watched', async () => {
    const { real } = linkedFolders('pair', { 'first.mjs': "export { loaded } from './second.mjs';\n", 'second.mjs': 'export const loaded = 11;\n' });
    const mark = touches.length;
    const left = excluded.length;
    assert.equal(exportOf(await import(pathToFileURL(join(real, 'first.mjs')).href), 'loaded'), 11);
    assert.deepEqual([...counted(mark, join(real, 'first.mjs')), ...counted(mark, join(real, 'second.mjs'))], []);
    const out = excluded.slice(left);
    assert.deepEqual([out.some((touch) => names(touch, join(real, 'first.mjs'))), out.some((touch) => names(touch, join(real, 'second.mjs')))], [LOADER_WATCHED, LOADER_WATCHED]);
  });

  it('acceptance: a TypeScript module importing a .js name that the loader maps to the .ts file beside it leaves no counted touch; both are left out where the loader is watched', async () => {
    const folder = filesIn('mapped', { 'package.json': '{"type":"module"}\n', 'first.ts': "export { loaded } from './second.js';\n", 'second.ts': 'export const loaded: number = 13;\n' });
    const first = join(folder, 'first.ts');
    const second = join(folder, 'second.ts');
    const mark = touches.length;
    const left = excluded.length;
    assert.equal(exportOf(await import(pathToFileURL(first).href), 'loaded'), 13);
    assert.deepEqual([...counted(mark, first), ...counted(mark, second)], []);
    const out = excluded.slice(left);
    assert.deepEqual([out.some((touch) => names(touch, first)), out.some((touch) => names(touch, second))], [LOADER_WATCHED, LOADER_WATCHED]);
  });

  it('counterexample: a module imported by a name that is a file link to a sibling of the same stem is counted where the loader is watched, and nothing of it is left out', { skip: FILE_LINK_SKIP }, async () => {
    const folder = filesIn('leaf', { 'entry.mjs': 'export const loaded = 12;\n' }, { 'entry.js': 'entry.mjs' });
    const mark = touches.length;
    const left = excluded.length;
    assert.equal(exportOf(await import(pathToFileURL(join(folder, 'entry.js')).href), 'loaded'), 12);
    assert.equal(counted(mark, join(folder, 'entry.mjs')).length > 0, LOADER_WATCHED);
    assert.deepEqual(excluded.slice(left), []);
  });

  it('counterexample: a module imported through a link to its folder is counted where the loader is watched, and nothing of it is left out', async () => {
    const { real, link } = linkedFolders('through', { 'through.mjs': 'export const loaded = 9;\n' });
    const mark = touches.length;
    const left = excluded.length;
    assert.equal(exportOf(await import(pathToFileURL(join(link, 'through.mjs')).href), 'loaded'), 9);
    assert.equal(counted(mark, join(real, 'through.mjs')).length > 0, LOADER_WATCHED);
    assert.deepEqual(excluded.slice(left), []);
  });

  it('counterexample: a sibling that a module reached through a link imports by a relative name is counted where the loader is watched, as that module is', async () => {
    const { real, link } = linkedFolders('sibling', { 'parent.mjs': "export { loaded } from './child.mjs';\n", 'child.mjs': 'export const loaded = 10;\n' });
    const mark = touches.length;
    const left = excluded.length;
    assert.equal(exportOf(await import(pathToFileURL(join(link, 'parent.mjs')).href), 'loaded'), 10);
    assert.deepEqual([counted(mark, join(real, 'parent.mjs')).length > 0, counted(mark, join(real, 'child.mjs')).length > 0], [LOADER_WATCHED, LOADER_WATCHED]);
    assert.deepEqual(excluded.slice(left), []);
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

  const unknownNumbers = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0.5, 2 ** 30, Number.MAX_SAFE_INTEGER];
  for (const flags of unknownNumbers) {
    it(`refused: an unknown number as flags, ${String(flags)}`, () => {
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

describe('whether a resolution came through no link', () => {
  const { real, link } = linkedFolders('resolve', { 'a.mjs': '', 'b.ts': '' });
  const parent = pathToFileURL(join(real, 'a.mjs')).href;
  const resolved = pathToFileURL(join(real, 'b.ts')).href;
  const elsewhere = fileWith('', 'mjs');

  it('acceptance: a relative name, a file URL or an absolute path to a canonical folder, with the stem the loader resolved', () => {
    assert.deepEqual([resolvedThroughNoLink('./b.js', parent, resolved), resolvedThroughNoLink(resolved, undefined, resolved), resolvedThroughNoLink(join(real, 'b.ts'), undefined, resolved)], [true, true, true]);
  });

  it('refused: a name through a link, a bare name, another stem, another folder, a relative name with no parent, and a URL that is not a file', () => {
    assert.deepEqual(
      [
        resolvedThroughNoLink(pathToFileURL(join(link, 'b.ts')).href, undefined, resolved),
        resolvedThroughNoLink('./b.js', pathToFileURL(join(link, 'a.mjs')).href, resolved),
        resolvedThroughNoLink('some-package', parent, resolved),
        resolvedThroughNoLink('./c.js', parent, resolved),
        resolvedThroughNoLink('./b.js', pathToFileURL(elsewhere).href, resolved),
        resolvedThroughNoLink('./b.js', undefined, resolved),
        resolvedThroughNoLink('node:fs', parent, 'node:fs'),
      ],
      [false, false, false, false, false, false, false],
    );
  });

  it('refused: a name that is there but is not the file the loader resolved, a name with no extension, and names the loader does not map to that file', () => {
    const folder = filesIn('names', { 'c.js': '', 'c.ts': '', 'd.ts': '' });
    const parentHere = pathToFileURL(join(folder, 'c.js')).href;
    const d = pathToFileURL(join(folder, 'd.ts')).href;
    assert.deepEqual(
      [resolvedThroughNoLink('./c.js', parentHere, pathToFileURL(join(folder, 'c.ts')).href), resolvedThroughNoLink('./d', parentHere, d), resolvedThroughNoLink('./d.mjs', parentHere, d), resolvedThroughNoLink('./d.json', parentHere, d)],
      [false, false, false, false],
    );
  });

  it('refused: a name that is a file link to a sibling of the same stem, and a missing name whose first candidate is such a link', { skip: FILE_LINK_SKIP }, () => {
    const folder = filesIn('leaf-names', { 'e.mjs': '', 'f.tsx': '' }, { 'e.js': 'e.mjs', 'f.ts': 'f.tsx' });
    const parentHere = pathToFileURL(join(folder, 'e.mjs')).href;
    assert.deepEqual([resolvedThroughNoLink('./e.js', parentHere, parentHere), resolvedThroughNoLink('./f.js', parentHere, pathToFileURL(join(folder, 'f.tsx')).href)], [false, false]);
  });
});
