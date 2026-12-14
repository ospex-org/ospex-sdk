/** A JSON object's fields by name; anything but a plain object is refused, naming what was read. */
export function fields(value: unknown, what: string): Map<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what}: not an object`);
  return new Map(Object.entries(value));
}

/** A JSON text read as an object's fields. */
export function parsed(json: string, what: string): Map<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new Error(`${what}: not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return fields(value, what);
}

export function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what}: not a list`);
  return value.map((item: unknown) => item);
}

/** A string; an empty one only where `empty` allows it. */
export function text(value: unknown, what: string, empty = false): string {
  if (typeof value !== 'string' || (!empty && value === '')) throw new Error(`${what}: not a ${empty ? '' : 'non-empty '}string`);
  return value;
}

export function texts(value: unknown, what: string): string[] {
  return list(value, what).map((item, at) => text(item, `${what} ${at + 1}`));
}

export function flag(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${what}: not true or false`);
  return value;
}
