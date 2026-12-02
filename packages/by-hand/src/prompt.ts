// The hidden password prompt and the yes prompt.
//
// readLine is copied from packages/cli/src/lib/prompt.ts, with three changes: it takes its streams as parameters, so
// tests pass a fake terminal; Ctrl+C rejects with Interrupted instead of exiting the process, so the caller restores
// the terminal and exits 130; and it removes every listener it added and restores the earlier raw mode on success,
// rejection, end of input and Ctrl+C alike.

import { Interrupted, type Context, type Input, type Output } from './context.js';

const CTRL_C = String.fromCharCode(3);
const CTRL_D = String.fromCharCode(4);
const BACKSPACE = String.fromCharCode(127);

/** Whether this run can hide typing: a terminal on stdin and on stderr. A terminal is a capability, not a person. */
export function canHideTyping(ctx: Context): boolean {
  return ctx.stdin.isTTY === true && ctx.stderr.isTTY === true && typeof ctx.stdin.setRawMode === 'function';
}

/** The password: the prompt on stderr, nothing echoed, then a line break on stderr. */
export async function promptHidden(ctx: Context, prompt: string): Promise<string> {
  ctx.stderr.write(prompt);
  const value = await readLine(ctx.stdin, ctx.signal, true);
  ctx.stderr.write('\n');
  return value;
}

/** The yes: one visible line. Only exactly `yes`, once surrounding whitespace is trimmed, is a yes. */
export async function promptYes(ctx: Context, output: Output, line: string): Promise<boolean> {
  output.write(`${line}\n`);
  const answer = await readLine(ctx.stdin, ctx.signal, false);
  return answer.trim() === 'yes';
}

const ended = new WeakSet<object>();

function readLine(stdin: Input, signal: AbortSignal, hidden: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted || ended.has(stdin) || stdin.readableEnded === true) {
      reject(new Interrupted());
      return;
    }
    let buf = '';
    const previouslyRaw = stdin.isRaw === true;
    let done = false;

    const cleanup = (): void => {
      done = true;
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      signal.removeEventListener('abort', onAbort);
      if (hidden) {
        try {
          stdin.setRawMode?.(previouslyRaw);
        } catch {
          /* ignore */
        }
      }
      stdin.pause();
    };

    const onAbort = (): void => {
      if (done) return;
      cleanup();
      reject(new Interrupted());
    };

    const onEnd = (): void => {
      if (done) return;
      ended.add(stdin);
      cleanup();
      resolve(buf);
    };

    const onData = (chunk: Buffer | string): void => {
      if (done) return;
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const ch of text) {
        if (ch === '\n' || ch === '\r') {
          cleanup();
          resolve(buf);
          return;
        }
        if (ch === CTRL_C) {
          cleanup();
          reject(new Interrupted());
          return;
        }
        if (ch === CTRL_D) {
          cleanup();
          resolve(buf);
          return;
        }
        if (ch === BACKSPACE || ch === '\b') {
          if (buf.length > 0) buf = buf.slice(0, -1);
          continue;
        }
        buf += ch;
        // No echo: in hidden mode raw mode is on and nothing may show; in visible mode the terminal echoes.
      }
    };

    if (hidden) {
      try {
        stdin.setRawMode?.(true);
      } catch {
        reject(new Interrupted());
        return;
      }
    }
    signal.addEventListener('abort', onAbort);
    stdin.on('end', onEnd);
    stdin.on('data', onData);
    stdin.resume();
  });
}
