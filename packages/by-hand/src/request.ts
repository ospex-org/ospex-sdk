import { checkInterrupt, type Context } from './context.js';

/** What a request came to: its answer, or null when none came, and whether its time-out had run out. */
export interface Settled<T> {
  answer: T | null;
  timedOut: boolean;
}

/** A body whose reads fail once `ends` is aborted, also one under way. The body given is let go then, at its last byte, and when its reader cancels. */
function endingBody(body: ReadableStream<Uint8Array>, ends: AbortSignal): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const letGo = (): void => {
    ends.removeEventListener('abort', letGo);
    reader.cancel().catch(() => undefined);
    reader.releaseLock();
  };
  ends.addEventListener('abort', letGo, { once: true });
  if (ends.aborted) letGo();
  return new ReadableStream<Uint8Array>(
    {
      pull: async (out) => {
        const { done, value } = await reader.read();
        ends.throwIfAborted();
        if (!done) return out.enqueue(value);
        letGo();
        out.close();
      },
      cancel: letGo,
    },
    { highWaterMark: 0 },
  );
}

/** This fetch, with each answer's `body` ended by its request's signal, which the runtime's own holds only weakly. Read the answer through `body` alone. Nothing else of it changes. */
export function endingFetch(door: typeof fetch): typeof fetch {
  return async (url, init) => {
    const answer = await door(url, init);
    const ends = init?.signal;
    if (answer.body !== null && ends) Object.defineProperty(answer, 'body', { value: endingBody(answer.body, ends) });
    return answer;
  };
}

/**
 * Keeps the event loop from sleeping until a request begun in this turn is sent. Node 26.7.0 sends it over a connection
 * used before from an immediate that does not hold the loop, so that it waits for something else to wake it; 20.20.2 and
 * 26.15.1 do not. Clear what it gives once the request settles. It can go when no Node that runs this package has that
 * flaw.
 */
const stayAwake = (): NodeJS.Immediate => setImmediate(() => undefined);

/**
 * Makes one request with `ask`, whose signal aborts `ms` from now and at Ctrl+C. A failure is no answer, and its error is
 * dropped whole: it can name the address. Throws Interrupted at Ctrl+C. Once it settles it holds no timer, no immediate,
 * no listener and no body.
 */
export async function request<T>(ctx: Context, ms: number, ask: (ends: AbortSignal) => Promise<T>): Promise<Settled<T>> {
  checkInterrupt(ctx);
  const ends = new AbortController();
  const end = (): void => ends.abort();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    end();
  }, ms);
  ctx.signal.addEventListener('abort', end, { once: true });
  const awake = stayAwake();
  try {
    const answer = await ask(ends.signal);
    return { answer, timedOut };
  } catch {
    end();
    checkInterrupt(ctx);
    return { answer: null, timedOut };
  } finally {
    clearImmediate(awake);
    clearTimeout(timer);
    ctx.signal.removeEventListener('abort', end);
  }
}
