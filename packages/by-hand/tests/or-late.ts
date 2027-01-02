/** What work that did not end in time gives. */
export const LATE = Symbol('late');

/** What a case says of a command that gave LATE. */
export const NOT_ENDED = 'the command did not end';

/** What this gives, or LATE once `ms` are over. What it gives after that is dropped, and no timer is left. */
export async function orLate<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(resolve, ms, LATE);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
