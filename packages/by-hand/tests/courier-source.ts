// Reads named literal values out of the courier's source as text, with the TypeScript compiler's parser. Nothing is
// imported, evaluated or run. Only literal forms are read: objects of named properties, arrays, strings, numbers,
// bigints, booleans and a minus sign, under `as`, `satisfies`, type assertions or parentheses. Anything else
// (a name, a call, a spread, a computed key, a duplicate key, a missing declaration) is unreadable, named by its path.

import ts from 'typescript';

export type Literal = string | number | bigint | boolean | Literal[] | { [key: string]: Literal };

/** A value the extraction cannot read, at this path. */
export class Unreadable extends Error {
  constructor(readonly field: string) {
    super(field);
  }
}

function unwrap(node: ts.Expression): ts.Expression {
  let n = node;
  while (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression(n) || ts.isParenthesizedExpression(n)) n = n.expression;
  return n;
}

function keyOf(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return name.text;
  return null;
}

/** The literal value of an expression, or Unreadable at `path`. */
export function literal(node: ts.Expression, path: string): Literal {
  const n = unwrap(node);
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isNumericLiteral(n)) return Number(n.text.replace(/_/g, ''));
  if (ts.isBigIntLiteral(n)) return BigInt(n.text.replace(/_/g, '').replace(/n$/, ''));
  if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken) {
    const v = literal(n.operand, path);
    if (typeof v === 'number') return -v;
    if (typeof v === 'bigint') return -v;
    throw new Unreadable(path);
  }
  if (ts.isArrayLiteralExpression(n)) {
    return n.elements.map((e, i) => {
      if (ts.isSpreadElement(e) || ts.isOmittedExpression(e)) throw new Unreadable(`${path}[${i}]`);
      return literal(e, `${path}[${i}]`);
    });
  }
  if (ts.isObjectLiteralExpression(n)) {
    const out: { [key: string]: Literal } = {};
    for (const p of n.properties) {
      if (!ts.isPropertyAssignment(p)) throw new Unreadable(path);
      const key = keyOf(p.name);
      if (key === null) throw new Unreadable(path);
      if (Object.hasOwn(out, key)) throw new Unreadable(`${path}.${key}`);
      out[key] = literal(p.initializer, `${path}.${key}`);
    }
    return out;
  }
  throw new Unreadable(path);
}

/** Parses a source text. */
export function parse(text: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** A top-level `const name = <literal>`, with its text span in the source. */
export function constant(source: ts.SourceFile, name: string): { value: Literal; start: number; end: number } {
  let found: ts.VariableDeclaration | null = null;
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name) {
        if (found !== null) throw new Unreadable(name);
        found = d;
      }
    }
  }
  if (found === null || found.initializer === undefined) throw new Unreadable(name);
  return { value: literal(found.initializer, name), start: found.initializer.getStart(source), end: found.initializer.getEnd() };
}

/**
 * A top-level function returning one object literal: a domain. Its `name` and `version` are read as literal strings;
 * its other members must be exactly `chainId` and `verifyingContract`, whose expressions are not read.
 */
export function domainWords(source: ts.SourceFile, functionName: string): { name: string; version: string } {
  const fn = source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === functionName);
  const body = fn?.body;
  if (body === undefined || body.statements.length !== 1) throw new Unreadable(functionName);
  const ret = body.statements[0];
  if (ret === undefined || !ts.isReturnStatement(ret) || ret.expression === undefined) throw new Unreadable(functionName);
  const obj = unwrap(ret.expression);
  if (!ts.isObjectLiteralExpression(obj)) throw new Unreadable(functionName);
  const members = new Map<string, ts.Expression>();
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) throw new Unreadable(functionName);
    const key = keyOf(p.name);
    if (key === null || members.has(key)) throw new Unreadable(`${functionName}.${key ?? '?'}`);
    members.set(key, p.initializer);
  }
  const keys = [...members.keys()].sort();
  const expected = ['chainId', 'name', 'verifyingContract', 'version'];
  for (const k of expected) if (!members.has(k)) throw new Unreadable(`${functionName}.${k}`);
  if (keys.length !== expected.length) throw new Unreadable(`${functionName}.${keys.find((k) => !expected.includes(k)) ?? '?'}`);
  const name = literal(members.get('name') as ts.Expression, `${functionName}.name`);
  const version = literal(members.get('version') as ts.Expression, `${functionName}.version`);
  if (typeof name !== 'string') throw new Unreadable(`${functionName}.name`);
  if (typeof version !== 'string') throw new Unreadable(`${functionName}.version`);
  return { name, version };
}

/**
 * The first path at which two values differ, or null. Object keys are compared as sets, without order; arrays in
 * order; a number is never a bigint.
 */
export function difference(ours: Literal, theirs: Literal, path: string): string | null {
  if (Array.isArray(ours) || Array.isArray(theirs)) {
    if (!Array.isArray(ours) || !Array.isArray(theirs)) return path;
    const n = Math.max(ours.length, theirs.length);
    for (let i = 0; i < n; i++) {
      if (i >= ours.length || i >= theirs.length) return `${path}[${i}]`;
      const d = difference(ours[i] as Literal, theirs[i] as Literal, `${path}[${i}]`);
      if (d !== null) return d;
    }
    return null;
  }
  if (typeof ours === 'object' || typeof theirs === 'object') {
    if (typeof ours !== 'object' || typeof theirs !== 'object') return path;
    for (const k of Object.keys(ours)) {
      if (!Object.hasOwn(theirs, k)) return `${path}.${k}`;
      const d = difference(ours[k] as Literal, theirs[k] as Literal, `${path}.${k}`);
      if (d !== null) return d;
    }
    for (const k of Object.keys(theirs)) if (!Object.hasOwn(ours, k)) return `${path}.${k}`;
    return null;
  }
  return typeof ours === typeof theirs && ours === theirs ? null : path;
}

/** A value written back as TypeScript source: for a source made from the copies when no checkout is present. */
export function render(v: Literal): string {
  if (typeof v === 'string') return `'${v}'`;
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map(render).join(', ')}]`;
  return `{ ${Object.entries(v)
    .map(([k, x]) => `${k}: ${render(x)}`)
    .join(', ')} }`;
}
