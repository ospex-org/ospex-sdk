import type { TestEvent } from 'node:test/reporters';

/** The deepest cause of an error the report keeps. */
const CAUSE_DEPTH = 3;

/** The field of the report's last line, which is written only when the run's stream of events has ended. */
export const REPORT_END_KEY = 'ended';
const REPORT_END = { [REPORT_END_KEY]: true };

/** An error as the report keeps it: its name, message and stack, the test runner's failure type, and its cause. */
export interface ErrorJson {
  name: string;
  message: string;
  stack: string;
  failureType: string;
  cause: ErrorJson | null;
}

/**
 * One line of the report: a case or a suite that passed or failed, by its file and its names from the file's top
 * down. A failure the runner reports outside every case, such as a hook of the whole file, has no path.
 */
export interface EventJson {
  passed: boolean;
  path: string[] | null;
  file: string;
  suite: boolean;
  skip: boolean;
  todo: boolean;
  expectFailure: boolean;
  error: ErrorJson | null;
}

function fieldOf(value: object, key: string): unknown {
  return Object.entries(value).find(([name]) => name === key)?.[1];
}

function textOf(value: object, key: string): string {
  const field = fieldOf(value, key);
  return typeof field === 'string' ? field : '';
}

function marked(value: object, key: string): boolean {
  const field = fieldOf(value, key);
  return field !== undefined && field !== false;
}

function errorOf(value: unknown, depth: number): ErrorJson {
  if (typeof value !== 'object' || value === null) return { name: '', message: String(value), stack: '', failureType: '', cause: null };
  const cause = 'cause' in value && value.cause !== undefined && depth < CAUSE_DEPTH ? errorOf(value.cause, depth + 1) : null;
  const message = value instanceof Error ? value.message : textOf(value, 'message');
  const stack = value instanceof Error ? (value.stack ?? '') : textOf(value, 'stack');
  return { name: value instanceof Error ? value.name : textOf(value, 'name'), message, stack, failureType: textOf(value, 'failureType'), cause };
}

/**
 * The battery's reporter for the Node test runner: it writes each case and suite as it ends, one JSON line each, with
 * nothing read into it, and an end line once the events have ended, so a cut-off report shows. A run gives it a file
 * of its own with --test-reporter-destination.
 */
export default async function* breaksReporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string, void> {
  const started = new Map<string, string[]>();
  for await (const event of source) {
    if (event.type === 'test:start') {
      const file = event.data.file ?? '';
      started.set(file, [...(started.get(file) ?? []).slice(0, event.data.nesting), event.data.name]);
      continue;
    }
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const data = event.data;
    const file = data.file ?? '';
    const names = started.get(file) ?? [];
    const line: EventJson = {
      passed: event.type === 'test:pass',
      path: names[data.nesting] === data.name ? names.slice(0, data.nesting + 1) : null,
      file,
      suite: data.details.type === 'suite',
      skip: marked(data, 'skip'),
      todo: marked(data, 'todo'),
      expectFailure: marked(data, 'expectFailure'),
      error: event.type === 'test:fail' ? errorOf(event.data.details.error, 0) : null,
    };
    yield `${JSON.stringify(line)}\n`;
  }
  yield `${JSON.stringify(REPORT_END)}\n`;
}
