import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The files last built. */
export const DIST = join(PACKAGE, 'dist');

/** Where a module's text comes from: the files last built, or the source as it stands now, its types left out. */
export const TEXTS: ReadonlyArray<{ name: string; read: (file: string) => Promise<string> }> = [
  { name: 'the built files', read: (file) => readFile(join(DIST, file), 'utf8') },
  {
    name: 'the import statements of the source',
    read: async (file) => {
      const source = await readFile(join(PACKAGE, 'src', file.replace(/\.js$/, '.ts')), 'utf8');
      return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    },
  },
];

/** Every file of the package that a module reaches, by import, by export from and by import(), with its text. */
export async function reachedBy(entry: string, read: (file: string) => Promise<string>): Promise<Map<string, string>> {
  const seen = new Map<string, string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    const text = await read(file);
    seen.set(file, text);
    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) if (fileName.startsWith('./')) queue.push(fileName.slice(2));
  }
  return seen;
}
