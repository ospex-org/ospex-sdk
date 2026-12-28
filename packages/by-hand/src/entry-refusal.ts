import { DeadlinePassed, NodeSilent } from './chain.js';
import { Halt, Interrupted } from './context.js';
import { UNEXPECTED } from './pick.js';
import * as W from './words.js';

/** What ends a command on the recorder early: its name, and the line that says it, or null where that is already said. */
export class Refused {
  constructor(
    readonly name: string,
    readonly line: string | null,
  ) {}
}

/** An error's name and its line: no error's own text is ever printed. */
export function refusalOf(err: unknown): Refused {
  if (err instanceof Refused) return err;
  if (err instanceof Halt) return new Refused(err.refusal ?? UNEXPECTED, null);
  if (err instanceof Interrupted) return new Refused('INTERRUPTED', W.TAKE.interrupted);
  if (err instanceof DeadlinePassed) return new Refused('DEADLINE', W.SEND_ENTRIES.deadline);
  if (err instanceof NodeSilent) return new Refused('NODE_SILENT', W.X3(err.method));
  return new Refused(UNEXPECTED, W.E1);
}
