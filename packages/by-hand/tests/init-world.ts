import './guard.js';
import { since, touches, type Touch } from './observe.js';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Sink } from './scanner.js';
import { keysMadeBy, type MadeKey } from './signer-door.js';
import { command, world } from './world.js';

export const LABEL = 'ospex-test-agent';
const SETTING = 'OSPEX_TAKE_PASSWORD_FILE';

/** The result that a run writes to stdout. */
export interface InitLine {
  state: string;
  refusal: string | null;
  label: string | null;
  address: string | null;
}

export interface InitOptions {
  /** Called after each of the two files is made for good: `password`, then `keystore`. */
  after?: (step: string) => void;
  /** Called on every write to stdout, after it is kept. */
  onStdout?: (text: string) => void;
  /** The password file, in place of the folder's own. */
  password?: string;
}

/** One run as it ended: its code, or null where it threw, and its two streams. */
export interface InitRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** What a body did: each key it made, and, outside the folder, each place it opened, wrote to, or took a file to or from, and each program it started. */
export interface Done<T> {
  result: T;
  made: MadeKey[];
  outside: string[];
}

/** A write to a file that is already open. The watch has the opening of the file too, by its path; it has none of the process's own three streams. */
const OPENED_FILE = /^fd (?![012]$)\d+$/;

/** The paths of a touch: what it touches and, where it takes a file to a second path, that one too. */
const pathsOf = ({ target, to }: Touch): string[] => (to === undefined ? [target] : [target, to]);

/** Whether a touch is of something outside a folder: a path of its own that is, one of the process's own streams, or a program started. */
function isOutside(folder: string, touch: Touch): boolean {
  if (touch.kind === 'child') return true;
  return pathsOf(touch).some((path) => {
    if (OPENED_FILE.test(path)) return false;
    const way = relative(folder, resolve(path));
    return way === '..' || way.startsWith(`..${sep}`) || isAbsolute(way);
  });
}

/** A folder for runs of `take <label> --init` alone, which holds nothing at first. */
export class InitFolder {
  readonly keystores: string;
  readonly keystore: string;
  readonly password: string;

  constructor(readonly root: string) {
    this.keystores = join(root, 'keystores');
    this.keystore = join(this.keystores, LABEL);
    this.password = join(root, 'password-file');
  }

  /** A path's name from this folder on, with forward slashes. */
  nameOf(path: string): string {
    return relative(this.root, path).replaceAll('\\', '/');
  }

  /** Every file and folder here, by its name, with each file's bytes. */
  files(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of readdirSync(this.root, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      out[this.nameOf(path)] = entry.isFile() ? readFileSync(path, 'hex') : 'not a file';
    }
    return out;
  }

  /** The text of each file here, by its name. */
  texts(): Sink[] {
    return Object.entries(this.files()).map(([name, bytes]) => ({ name, text: Buffer.from(bytes, 'hex').toString('utf8') }));
  }

  /** One run with no terminal, its input closed and no network. */
  async init(options: InitOptions = {}): Promise<InitRun> {
    const { after, onStdout, password = this.password } = options;
    const w = world({
      env: { [SETTING]: password },
      origins: [],
      tty: false,
      seams: { afterDurable: (step) => after?.(step) },
      onStdout: (text) => onStdout?.(text),
    });
    const code = await command(w, ['take', LABEL, '--init', '--keystores', this.keystores]).catch(() => null);
    return { code, stdout: w.stdout(), stderr: w.stderr() };
  }

  /** Runs a body and keeps what it did beside its result. */
  async watch<T>(body: () => Promise<T>): Promise<Done<T>> {
    const mark = touches.length;
    const { result, made } = await keysMadeBy(body);
    const outside = since(mark).filter((t) => t.kind !== 'read' && isOutside(this.root, t));
    return { result, made, outside: outside.map((t) => [t.kind, ...pathsOf(t)].join(' ')) };
  }
}

/** The result in a run's stdout. */
export const lineOf = (run: InitRun): InitLine => JSON.parse(run.stdout) as InitLine;

/** Runs a body with a folder of its own, removed after. */
export async function withInitFolder(body: (p: InitFolder) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'by-hand-init-'));
  try {
    await body(new InitFolder(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
