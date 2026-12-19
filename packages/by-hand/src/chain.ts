// The node: one transport, reads anchored to a named block, the one send, and errors that name only a method.
//
// The transport has a timeout, no retries of its own, no batching, and refuses redirects. A read is tried at most
// twice; the second failure is NodeSilent, which the command prints as X3 naming the JSON-RPC method and nothing
// else. The node's address is never printed: an error from the transport is caught here and dropped.

import {
  createPublicClient,
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  toHex,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { checkInterrupt, Interrupted, type Context } from './context.js';

/** The node gave no usable answer to `method` after two requests. */
export class NodeSilent {
  constructor(readonly method: string) {}
}

/** The node's deadline came before its answer. It says nothing of the node or of the chain. */
export class DeadlinePassed {}

/** The deadline of a node that has none, as a time on the context's clock. */
const NO_DEADLINE = Infinity;

/** `ms`, or what is left until `until` when that is less; DeadlinePassed when nothing is left. */
function within(ctx: Context, ms: number, until: number): number {
  const left = until - ctx.now();
  if (left <= 0) throw new DeadlinePassed();
  return Math.min(ms, left);
}

/** Something the tool does not expect: printed as E1, never with its details. */
export class Unexpected {
  constructor(readonly what: string) {}
}

/** A call the contract refused, with its revert data. */
export interface Revert {
  readonly reverted: true;
  readonly data: Hex;
}

export interface Block {
  number: bigint;
  hash: Hex;
  timestamp: bigint;
  baseFeePerGas: bigint | null;
}

/** Where a read is made: a block number, a tag, or a block named by its hash. */
export type At = bigint | 'latest' | 'finalized' | 'pending' | { hash: Hex };

/** One event a transaction emitted: the contract that emitted it, its topics and its data. */
export interface Log {
  address: Address;
  topics: readonly Hex[];
  data: Hex;
}

export interface Receipt {
  transactionHash: Hex;
  blockHash: Hex;
  blockNumber: bigint;
  status: 0 | 1;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  /** The events, in order; null when the answer holds none this tool can read. */
  logs: readonly Log[] | null;
}

/** A log from the chain's history, with where it was emitted: its block, its transaction and its index in the block. */
export interface HistoricalLog extends Log {
  blockNumber: bigint;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: bigint;
  removed: boolean;
}

/** The logs eth_getLogs is asked for: one emitter, topics by position (null for any), and an inclusive block range. */
export interface LogFilter {
  address: Address;
  topics: readonly (Hex | null)[];
  fromBlock: bigint;
  toBlock: bigint;
}

export interface ChainTransaction {
  hash: Hex;
  from: Address;
  to: Address | null;
  nonce: bigint;
  chainId: bigint | null;
  value: bigint;
  input: Hex;
}

const QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const DATA = /^0x([0-9a-fA-F]{2})*$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const quantity = (v: unknown): bigint | undefined => (typeof v === 'string' && QUANTITY.test(v) ? BigInt(v) : undefined);
const hash = (v: unknown): Hex | undefined => (typeof v === 'string' && HASH.test(v) ? (v.toLowerCase() as Hex) : undefined);
const data = (v: unknown): Hex | undefined => (typeof v === 'string' && DATA.test(v) ? (v.toLowerCase() as Hex) : undefined);
const address = (v: unknown): Address | undefined => (typeof v === 'string' && ADDRESS.test(v) ? getAddress(v) : undefined);

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export function parseBlock(v: unknown): Block | undefined {
  const b = asRecord(v);
  if (b === undefined) return undefined;
  const number = quantity(b.number);
  const h = hash(b.hash);
  const timestamp = quantity(b.timestamp);
  if (number === undefined || h === undefined || timestamp === undefined) return undefined;
  const fee = b.baseFeePerGas === undefined || b.baseFeePerGas === null ? null : quantity(b.baseFeePerGas);
  if (fee === undefined) return undefined;
  return { number, hash: h, timestamp, baseFeePerGas: fee };
}

export function parseReceipt(v: unknown): Receipt | null | undefined {
  if (v === null) return null;
  const r = asRecord(v);
  if (r === undefined) return undefined;
  const transactionHash = hash(r.transactionHash);
  const blockHash = hash(r.blockHash);
  const blockNumber = quantity(r.blockNumber);
  const status = quantity(r.status);
  const gasUsed = quantity(r.gasUsed);
  const effectiveGasPrice = quantity(r.effectiveGasPrice);
  if (transactionHash === undefined || blockHash === undefined || blockNumber === undefined || gasUsed === undefined || effectiveGasPrice === undefined) return undefined;
  if (status !== 0n && status !== 1n) return undefined;
  return { transactionHash, blockHash, blockNumber, status: status === 1n ? 1 : 0, gasUsed, effectiveGasPrice, logs: parseLogs(r.logs) };
}

/** A receipt's events, or null when any of them is not one this tool can read. */
export function parseLogs(v: unknown): readonly Log[] | null {
  if (!Array.isArray(v)) return null;
  const logs: Log[] = [];
  for (const item of v) {
    const l = asRecord(item);
    if (l === undefined || !Array.isArray(l.topics)) return null;
    const at = address(l.address);
    const body = data(l.data);
    if (at === undefined || body === undefined) return null;
    const topics: Hex[] = [];
    for (const t of l.topics) {
      const h = hash(t);
      if (h === undefined) return null;
      topics.push(h);
    }
    logs.push({ address: at, topics, data: body });
  }
  return logs;
}

/** eth_getLogs's answer with each log's metadata, or undefined when any log in it is not one this tool can read. */
export function parseHistoricalLogs(v: unknown): readonly HistoricalLog[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const logs: HistoricalLog[] = [];
  for (const item of v) {
    const l = asRecord(item);
    const [plain] = parseLogs([item]) ?? [];
    if (l === undefined || plain === undefined) return undefined;
    const blockNumber = quantity(l.blockNumber);
    const blockHash = hash(l.blockHash);
    const transactionHash = hash(l.transactionHash);
    const logIndex = quantity(l.logIndex);
    if (blockNumber === undefined || blockHash === undefined || transactionHash === undefined || logIndex === undefined) return undefined;
    if (l.removed !== undefined && typeof l.removed !== 'boolean') return undefined;
    logs.push({ ...plain, blockNumber, blockHash, transactionHash, logIndex, removed: l.removed === true });
  }
  return logs;
}

export function parseTransactionRecord(v: unknown): ChainTransaction | null | undefined {
  if (v === null) return null;
  const t = asRecord(v);
  if (t === undefined) return undefined;
  const h = hash(t.hash);
  const from = address(t.from);
  const to = t.to === null ? null : address(t.to);
  const nonce = quantity(t.nonce);
  const chainId = t.chainId === undefined || t.chainId === null ? null : quantity(t.chainId);
  const value = quantity(t.value);
  const input = data(t.input);
  if (h === undefined || from === undefined || to === undefined || nonce === undefined || chainId === undefined || value === undefined || input === undefined) return undefined;
  return { hash: h, from, to, nonce, chainId, value, input };
}

function blockParam(at: At): unknown {
  if (typeof at === 'bigint') return toHex(at);
  if (typeof at === 'string') return at;
  return { blockHash: at.hash, requireCanonical: true };
}

type RawAnswer = { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } };

export class Node {
  private readonly client: PublicClient;

  /** With `until`, a time on the context's clock, every read ends by it or throws DeadlinePassed. */
  constructor(
    private readonly ctx: Context,
    private readonly url: string,
    private readonly until = NO_DEADLINE,
  ) {
    this.client = createPublicClient({
      transport: http(url, {
        timeout: ctx.timeoutMs,
        retryCount: 0,
        batch: false,
        raw: true,
        fetchFn: ctx.fetch,
        fetchOptions: { redirect: 'error' },
      }),
    }) as PublicClient;
  }

  /** This node with a deadline: every read of the one returned ends by `until`. */
  endingAt(until: number): Node {
    return new Node(this.ctx, this.url, until);
  }

  /** `ms`, or what is left until the node's deadline when that is less; DeadlinePassed when nothing is left. */
  within(ms: number): number {
    return within(this.ctx, ms, this.until);
  }

  /** Throws DeadlinePassed at the node's deadline and after it. */
  checkDeadline(): void {
    this.within(0);
  }

  /**
   * One physical request: its raw answer, or null when none came. None is made at `until` or after it, one under way
   * is aborted there, and an answer that comes then is dropped: each is DeadlinePassed.
   */
  private async once(method: string, params: unknown[], until = this.until): Promise<RawAnswer | null> {
    checkInterrupt(this.ctx);
    const limit = within(this.ctx, this.ctx.timeoutMs, until);
    const timeout = AbortSignal.timeout(limit);
    const signal = AbortSignal.any([this.ctx.signal, timeout]);
    let answer: unknown;
    try {
      answer = await this.client.request({ method, params } as never, { retryCount: 0, signal });
    } catch {
      // The transport's error names the node's address: dropped here, whole.
      checkInterrupt(this.ctx);
    }
    if (this.ctx.now() >= until || (timeout.aborted && limit < this.ctx.timeoutMs)) throw new DeadlinePassed();
    return asRecord(answer) ?? null;
  }

  /**
   * A read, at most two physical requests. `parse` returns undefined for an answer the tool cannot use. With
   * `reverts`, a contract's refusal is an answer, returned as a Revert.
   */
  async read<T>(method: string, params: unknown[], parse: (result: unknown) => T | undefined, reverts = false): Promise<T | Revert> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const answer = await this.once(method, params);
      if (answer === null) continue;
      if (answer.error !== undefined && answer.error !== null) {
        if (reverts) {
          const revert = asRevert(answer.error);
          if (revert !== null) return revert;
        }
        continue;
      }
      if (!('result' in answer)) continue;
      const value = parse(answer.result);
      if (value !== undefined) return value;
    }
    throw new NodeSilent(method);
  }

  async chainId(): Promise<bigint> {
    return (await this.read('eth_chainId', [], quantity)) as bigint;
  }

  async block(at: bigint | 'latest' | 'finalized'): Promise<Block> {
    return (await this.read('eth_getBlockByNumber', [blockParam(at), false], parseBlock)) as Block;
  }

  async code(account: Address, at: At): Promise<Hex> {
    return (await this.read('eth_getCode', [account, blockParam(at)], data)) as Hex;
  }

  async balance(account: Address, at: At): Promise<bigint> {
    return (await this.read('eth_getBalance', [account, blockParam(at)], quantity)) as bigint;
  }

  /** eth_call: the returned data, or the contract's refusal. With `from`, the call is made as that account. */
  async callRaw(to: Address, input: Hex, at: At, from?: Address): Promise<Hex | Revert> {
    const call = from === undefined ? { to, data: input } : { from, to, data: input };
    return this.read('eth_call', [call, blockParam(at)], data, true);
  }

  /** A view function, decoded. A refusal is Unexpected unless the caller asked for it with `call`. */
  async view<T>(abi: Abi, to: Address, functionName: string, args: readonly unknown[], at: At): Promise<T> {
    const result = await this.call<T>(abi, to, functionName, args, at);
    if (isRevert(result)) throw new Unexpected(functionName);
    return result;
  }

  /** A function called without a transaction: its decoded result, or the contract's refusal. With `from`, as that account. */
  async call<T>(abi: Abi, to: Address, functionName: string, args: readonly unknown[], at: At, from?: Address): Promise<T | Revert> {
    const input = encodeFunctionData({ abi, functionName, args } as never);
    const out = await this.callRaw(to, input, at, from);
    if (isRevert(out)) return out;
    try {
      return decodeFunctionResult({ abi, functionName, data: out } as never) as T;
    } catch {
      throw new Unexpected(functionName);
    }
  }

  async estimateGas(from: Address, to: Address, input: Hex): Promise<bigint> {
    return (await this.read('eth_estimateGas', [{ from, to, data: input, value: '0x0' }], quantity)) as bigint;
  }

  async maxPriorityFee(): Promise<bigint> {
    return (await this.read('eth_maxPriorityFeePerGas', [], quantity)) as bigint;
  }

  async pendingNonce(account: Address): Promise<bigint> {
    return (await this.read('eth_getTransactionCount', [account, 'pending'], quantity)) as bigint;
  }

  /** The account's transaction count at a block: the nonce its next transaction takes. */
  async nonce(account: Address, at: At): Promise<bigint> {
    return (await this.read('eth_getTransactionCount', [account, blockParam(at)], quantity)) as bigint;
  }

  /**
   * eth_getLogs over one inclusive range, at most two physical requests: the logs with their metadata, or 'refused'
   * when the node answered with an error or with a log this tool cannot read. No answer to either request is
   * NodeSilent. A refused range is never an empty one.
   */
  async logs(filter: LogFilter): Promise<readonly HistoricalLog[] | 'refused'> {
    const params = [{ address: filter.address, topics: [...filter.topics], fromBlock: toHex(filter.fromBlock), toBlock: toHex(filter.toBlock) }];
    let refused = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const answer = await this.once('eth_getLogs', params);
      if (answer === null) continue;
      const logs = answer.error === undefined || answer.error === null ? parseHistoricalLogs(answer.result) : undefined;
      if (logs !== undefined) return logs;
      refused = true;
    }
    if (refused) return 'refused';
    throw new NodeSilent('eth_getLogs');
  }

  async receipt(h: Hex): Promise<Receipt | null> {
    return (await this.read('eth_getTransactionReceipt', [h], parseReceipt)) as Receipt | null;
  }

  async transaction(h: Hex): Promise<ChainTransaction | null> {
    return (await this.read('eth_getTransactionByHash', [h], parseTransactionRecord)) as ChainTransaction | null;
  }

  /**
   * The one send: exactly one physical eth_sendRawTransaction, never repeated. Its answer is the returned hash, or
   * null for an error, a lost answer or a malformed one. The node's deadline does not reach it: a transaction signed
   * before the deadline is sent.
   */
  async sendRaw(serialized: Hex): Promise<Hex | null> {
    const answer = await this.once('eth_sendRawTransaction', [serialized], NO_DEADLINE);
    if (answer === null || (answer.error !== undefined && answer.error !== null)) return null;
    return hash(answer.result) ?? null;
  }
}

export function isRevert(v: unknown): v is Revert {
  return typeof v === 'object' && v !== null && (v as { reverted?: unknown }).reverted === true;
}

function asRevert(error: { code?: unknown; message?: unknown; data?: unknown }): Revert | null {
  const code = error.code;
  const message = typeof error.message === 'string' ? error.message : '';
  if (code !== 3 && !message.startsWith('execution reverted')) return null;
  const d = typeof error.data === 'string' ? data(error.data) : undefined;
  return { reverted: true, data: d ?? '0x' };
}

/** Whether a revert is the named custom error of the ABI, with these arguments. */
export function revertIs(revert: Revert, abi: Abi, errorName: string, args: readonly unknown[]): boolean {
  try {
    const decoded = decodeErrorResult({ abi, data: revert.data });
    if (decoded.errorName !== errorName) return false;
    const got = (decoded.args ?? []) as readonly unknown[];
    return got.length === args.length && got.every((v, i) => v === args[i]);
  } catch {
    return false;
  }
}

/** Waits `ms`, or throws Interrupted at Ctrl+C. */
export async function pause(ctx: Context, ms: number): Promise<void> {
  await ctx.sleep(ms);
  if (ctx.signal.aborted) throw new Interrupted();
}
