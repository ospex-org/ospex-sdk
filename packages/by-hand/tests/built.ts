import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { DIST } from './reach.js';

/** What a run exits with where it asked for another origin than its test allows. */
export const ASKED_ELSEWHERE = 99;

/** Ends a program at its first request to another origin than this one, before the request is made. */
const askOnly = (origin: string): string =>
  `const { fetch } = globalThis; globalThis.fetch = (url, init) => (new URL(url).origin === ${JSON.stringify(origin)} ? fetch(url, init) : process.exit(${ASKED_ELSEWHERE}));`;

/** What one run of the built command put out. */
export interface BuiltRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** One run of the built command with its input closed, this environment and no other, and one origin that it may ask. This process goes on meanwhile, so its fakes can answer. */
export function runBuilt(argv: readonly string[], env: Record<string, string>, origin: string): Promise<BuiltRun> {
  return new Promise((resolve, reject) => {
    const preload = `data:text/javascript,${encodeURIComponent(askOnly(origin))}`;
    const child = spawn(process.execPath, ['--import', preload, join(DIST, 'main.js'), ...argv], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const [stdout, stderr]: [Buffer[], Buffer[]] = [[], []];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') }));
  });
}
