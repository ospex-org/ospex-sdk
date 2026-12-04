import { ROOT_AUTHORITY, type Delegation, type SmartAccountsEnvironment } from '@metamask/smart-accounts-kit';
import { decodeFunctionData, erc20Abi, getAddress, isAddress, isAddressEqual, type Address, type Hex } from 'viem';
import {
  CLOCK_SKEW_SECONDS,
  buildApproveDelegation,
  buildBetDelegation,
  buildGrantDelegation,
  buildTopUpDelegation,
} from './delegation.js';
import { POLYGON_CHAIN_ID, POSITION_MODULE } from './protocol.js';
import type { RuleKind, SignedRule } from './rules.js';
import { recoverDelegationSigner } from './verifyDelegation.js';

export class RuleRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleRefused';
  }
}

export interface VerifiedRule {
  kind: RuleKind;
  owner: Address;
  /** The smart account (the delegator). */
  account: Address;
  /** The signed delegation, as it will be redeemed. */
  delegation: Delegation;
  notBefore: number;
  notAfter: number;
  /** Top-up rules only: the allowance the rule sets, in USDC base units. */
  amountUnits?: bigint;
}

export interface VerifyRuleContext {
  kind: RuleKind;
  /** The worker's address: the only delegate this check accepts. */
  worker: Address;
  environment: SmartAccountsEnvironment;
  nowSeconds: number;
  /** The counterfactual smart-account address an owner gets (Hybrid, salt 0x). */
  accountFor(owner: Address): Promise<Address>;
  /** The allowance cap, in USDC base units. A top-up rule above it is refused. */
  capUnits: bigint;
}

function onlyCaveat(delegation: Delegation, enforcer: Hex | undefined, name: string) {
  const matches = delegation.caveats.filter((c) => enforcer !== undefined && isAddressEqual(c.enforcer, enforcer));
  if (matches.length !== 1) throw new RuleRefused(`expected exactly one ${name} caveat, found ${matches.length}`);
  return matches[0] as (typeof matches)[number];
}

function readWindow(delegation: Delegation, environment: SmartAccountsEnvironment) {
  const { terms } = onlyCaveat(delegation, environment.caveatEnforcers.TimestampEnforcer, 'timestamp');
  // TimestampEnforcer terms: (uint128 after, uint128 before), packed.
  if (terms.length !== 2 + 64) throw new RuleRefused('timestamp caveat terms are not 32 bytes');
  const after = BigInt(`0x${terms.slice(2, 34)}`);
  const before = BigInt(`0x${terms.slice(34)}`);
  if (after > BigInt(Number.MAX_SAFE_INTEGER) || before > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RuleRefused('timestamp caveat is out of range');
  }
  return { notBefore: Number(after), notAfter: Number(before) };
}

function readTopUpAmount(delegation: Delegation, environment: SmartAccountsEnvironment): bigint {
  const { terms } = onlyCaveat(delegation, environment.caveatEnforcers.ExactCalldataEnforcer, 'exact-calldata');
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: erc20Abi, data: terms });
  } catch {
    throw new RuleRefused('the top-up rule does not pin an ERC-20 call');
  }
  if (decoded.functionName !== 'approve') throw new RuleRefused(`the top-up rule pins ${decoded.functionName}, not approve`);
  const [spender, amount] = decoded.args;
  if (!isAddressEqual(spender, POSITION_MODULE)) {
    throw new RuleRefused(`the top-up rule approves ${spender}, not PositionModule`);
  }
  return amount;
}

const sameCaveats = (a: Delegation['caveats'], b: Delegation['caveats']) =>
  a.length === b.length &&
  a.every(
    (c, i) =>
      isAddressEqual(c.enforcer, b[i]!.enforcer) &&
      c.terms.toLowerCase() === b[i]!.terms.toLowerCase() &&
      c.args.toLowerCase() === b[i]!.args.toLowerCase(),
  );

/**
 * Decides whether `ctx.worker` may redeem a rule, before anything is sent:
 * format ospex-rule/1, right kind and chain, delegated to that worker, from the
 * account the owner derives, signed by that owner, inside its window,
 * and with caveats identical to what this package's builder makes for the same
 * parameters. The last check is what stops a rule that grants more than the
 * builder would (another target, a larger top-up, a missing expiry) even when
 * the owner signed it.
 */
export async function verifyRule(rule: SignedRule, ctx: VerifyRuleContext): Promise<VerifiedRule> {
  const { environment } = ctx;
  if (rule.format !== 'ospex-rule/1') throw new RuleRefused('the rule is not in the ospex-rule/1 format');
  if (ctx.kind !== 'top-up' && ctx.kind !== 'bet') {
    throw new RuleRefused(`verifyRule checks top-up and bet rules, not a ${shown(ctx.kind)} rule; verifySetupRule checks approve and grant rules`);
  }
  if (rule.kind !== ctx.kind) throw new RuleRefused(`the rule is a ${rule.kind} rule, expected a ${ctx.kind} rule`);
  if (rule.chainId !== POLYGON_CHAIN_ID) throw new RuleRefused(`the rule is for chain ${rule.chainId}, not ${POLYGON_CHAIN_ID}`);

  const d = rule.delegation;
  if (!isAddressEqual(d.delegate, ctx.worker)) {
    throw new RuleRefused(`the rule delegates to ${d.delegate}, expected the worker ${ctx.worker}`);
  }
  if (d.authority.toLowerCase() !== ROOT_AUTHORITY.toLowerCase()) throw new RuleRefused('the rule is not a root delegation');

  const account = await ctx.accountFor(rule.owner);
  if (!isAddressEqual(d.delegator, account)) {
    throw new RuleRefused(`the rule's account ${d.delegator} is not the account ${account} that owner ${rule.owner} derives`);
  }

  let recovered: Address;
  try {
    recovered = await recoverDelegationSigner({
      delegation: d,
      signature: d.signature,
      chainId: POLYGON_CHAIN_ID,
      delegationManager: environment.DelegationManager,
    });
  } catch {
    throw new RuleRefused('the rule signature is malformed');
  }
  if (!isAddressEqual(recovered, rule.owner)) {
    throw new RuleRefused(`the rule was signed by ${recovered}, not the owner ${rule.owner}`);
  }

  const { notBefore, notAfter } = readWindow(d, environment);
  let amountUnits: bigint | undefined;
  let rebuilt: Omit<Delegation, 'signature'>;
  try {
    if (ctx.kind === 'top-up') {
      amountUnits = readTopUpAmount(d, environment);
      rebuilt = buildTopUpDelegation({
        environment, from: d.delegator, to: d.delegate, notBefore, notAfter, amountUnits, capUnits: ctx.capUnits,
      });
    } else {
      rebuilt = buildBetDelegation({ environment, from: d.delegator, to: d.delegate, notBefore, notAfter });
    }
  } catch (err) {
    if (err instanceof RuleRefused) throw err;
    throw new RuleRefused(`the builder refuses this rule's parameters: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!sameCaveats(d.caveats, rebuilt.caveats)) {
    throw new RuleRefused("the rule's caveats differ from what the builder makes for the same parameters");
  }

  if (ctx.nowSeconds <= notBefore) {
    throw new RuleRefused(`the rule is not valid until ${new Date(notBefore * 1000).toISOString()}`);
  }
  if (ctx.nowSeconds >= notAfter) {
    throw new RuleRefused(`the rule expired at ${new Date(notAfter * 1000).toISOString()}`);
  }

  return {
    kind: ctx.kind,
    owner: rule.owner,
    account,
    delegation: d,
    notBefore,
    notAfter,
    ...(amountUnits !== undefined ? { amountUnits } : {}),
  };
}

/** A value as a refusal names it: a number as itself, so NaN and Infinity show as such; anything else as JSON. */
const shown = (value: unknown): string => {
  if (typeof value === 'number') return String(value);
  try {
    return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v)) ?? String(value);
  } catch {
    return String(value);
  }
};

/** A second as a number, and as a date where it is one. */
const second = (s: number): string => {
  const date = new Date(s * 1000);
  return Number.isNaN(date.getTime()) ? `${s}` : `${s} (${date.toISOString()})`;
};

/** An address in any letter case, as parseRule takes it: lower case, checksummed, or mixed case with a wrong checksum. */
const isAddressText = (a: unknown): a is Address => typeof a === 'string' && isAddress(a, { strict: false });

const sameAddress = (a: unknown, b: unknown): boolean => isAddressText(a) && isAddressText(b) && isAddressEqual(a, b);

function enforcerName(environment: SmartAccountsEnvironment, enforcer: Hex): string {
  const found = Object.entries(environment.caveatEnforcers).find(([, address]) => address !== undefined && sameAddress(enforcer, address));
  return found ? found[0] : 'an enforcer this environment does not name';
}

/** The first way two caveat lists differ, for a refusal: the count, or one caveat's enforcer, terms or args. */
function caveatDifference(environment: SmartAccountsEnvironment, got: Delegation['caveats'], want: Delegation['caveats']): string {
  if (got.length !== want.length) return `the rule has ${got.length} caveats, the rebuild ${want.length}`;
  for (let i = 0; i < got.length; i += 1) {
    const g = got[i]!;
    const w = want[i]!;
    if (!sameAddress(g.enforcer, w.enforcer)) {
      return `caveat ${i} is ${enforcerName(environment, g.enforcer)} ${g.enforcer}, the rebuild's is ${enforcerName(environment, w.enforcer)} ${w.enforcer}`;
    }
    const name = enforcerName(environment, w.enforcer);
    if (g.terms.toLowerCase() !== w.terms.toLowerCase()) return `caveat ${i}, ${name}, has terms ${g.terms}, the rebuild's are ${w.terms}`;
    if (g.args.toLowerCase() !== w.args.toLowerCase()) return `caveat ${i}, ${name}, has args ${g.args}, the rebuild's are ${w.args}`;
  }
  return 'the lists are equal';
}

/** What every setup check is given. */
interface SetupContextBase {
  /** The worker's address: the only delegate this check accepts, and the only agent a grant may name. */
  worker: Address;
  environment: SmartAccountsEnvironment;
  nowSeconds: number;
  /** The counterfactual smart-account address an owner gets (Hybrid, salt 0x). */
  accountFor(owner: Address): Promise<Address>;
}

/**
 * What verifySetupRule checks a rule against. Each value is the checker's own, never read from the rule: an approve
 * rule must set exactly `allowanceUnits`, and a grant rule must grant exactly `stakeCapUnits`, ending exactly
 * `grantSeconds` after its signing second.
 */
export type VerifySetupContext = SetupContextBase &
  (
    | {
        kind: 'approve';
        /** The allowance to the betting set's positions contract, in USDC base units. Exact, not a ceiling. */
        allowanceUnits: bigint;
      }
    | {
        kind: 'grant';
        /** The stake cap of the grant, in USDC base units. Exact, not a ceiling. */
        stakeCapUnits: bigint;
        /** How long the grant lasts after the signing second, `notBefore + CLOCK_SKEW_SECONDS`. */
        grantSeconds: number;
      }
  );

export interface VerifiedSetupRule {
  kind: 'approve' | 'grant';
  owner: Address;
  /** The smart account (the delegator). */
  account: Address;
  /** The signed delegation, as it will be redeemed. */
  delegation: Delegation;
  notBefore: number;
  notAfter: number;
  /** Approve rules only: the allowance the rule sets, in USDC base units. */
  allowanceUnits?: bigint;
  /** Grant rules only: the grant's stake cap, in USDC base units. */
  stakeCapUnits?: bigint;
  /** Grant rules only: the grant's end, in unix seconds. */
  endsAt?: number;
}

/**
 * Decides whether `ctx.worker` may redeem an approve or grant rule, before anything is sent. It checks what
 * verifyRule checks, in the same order: format ospex-rule/1, the kind, the chain, delegated to that worker, a root
 * delegation, from the account the owner derives, signed by that owner. Then it rebuilds the permission with this
 * package's builder from the checker's own values, never the rule's: the account it derived; the allowance; the
 * worker as the agent; the stake cap; and the end, from the rule's window and `grantSeconds`. It refuses the rule
 * unless every caveat equals the rebuild's, enforcer, terms and args, in order, unless its salt is the builders' salt,
 * the same text, and unless `nowSeconds` is a whole number of seconds above 0 inside the window. An address is the
 * same address in any letter case: the signature is recovered over the checksummed forms. Each refusal is a
 * RuleRefused that names the value that decided it.
 */
export async function verifySetupRule(rule: SignedRule, ctx: VerifySetupContext): Promise<VerifiedSetupRule> {
  const { environment } = ctx;
  if (typeof rule !== 'object' || rule === null) throw new RuleRefused(`the rule is not an object: ${shown(rule)}`);
  if (rule.format !== 'ospex-rule/1') throw new RuleRefused(`the rule is not in the ospex-rule/1 format, got ${shown(rule.format)}`);
  if (ctx.kind !== 'approve' && ctx.kind !== 'grant') {
    throw new RuleRefused(`verifySetupRule checks approve and grant rules, not a ${shown((ctx as { kind: unknown }).kind)} rule`);
  }
  if (rule.kind !== ctx.kind) throw new RuleRefused(`the rule is a ${shown(rule.kind)} rule, expected a ${ctx.kind} rule`);
  if (rule.chainId !== POLYGON_CHAIN_ID) throw new RuleRefused(`the rule is for chain ${shown(rule.chainId)}, not ${POLYGON_CHAIN_ID}`);

  const d = rule.delegation;
  if (typeof d !== 'object' || d === null) throw new RuleRefused(`the rule has no delegation: ${shown(d)}`);
  if (!isAddressText(ctx.worker)) throw new RuleRefused(`the checker's worker ${shown(ctx.worker)} is not an address`);
  const worker = getAddress(ctx.worker);
  if (!sameAddress(d.delegate, worker)) {
    throw new RuleRefused(`the rule delegates to ${shown(d.delegate)}, expected the worker ${worker}`);
  }
  if (typeof d.authority !== 'string' || d.authority.toLowerCase() !== ROOT_AUTHORITY.toLowerCase()) {
    throw new RuleRefused(`the rule is not a root delegation: its authority is ${shown(d.authority)}`);
  }

  if (!isAddressText(rule.owner)) throw new RuleRefused(`the rule's owner ${shown(rule.owner)} is not an address`);
  const account = await ctx.accountFor(getAddress(rule.owner));
  if (!sameAddress(d.delegator, account)) {
    throw new RuleRefused(`the rule's account ${shown(d.delegator)} is not the account ${account} that owner ${rule.owner} derives`);
  }

  let recovered: Address;
  try {
    recovered = await recoverDelegationSigner({
      delegation: {
        ...d,
        delegate: getAddress(d.delegate),
        delegator: getAddress(d.delegator),
        caveats: d.caveats.map((c) => ({ ...c, enforcer: getAddress(c.enforcer) })),
      },
      signature: d.signature,
      chainId: POLYGON_CHAIN_ID,
      delegationManager: environment.DelegationManager,
    });
  } catch {
    throw new RuleRefused(`the rule's signature ${shown(d.signature)} is malformed`);
  }
  if (!isAddressEqual(recovered, rule.owner)) {
    throw new RuleRefused(`the rule was signed by ${recovered}, not the owner ${rule.owner}`);
  }

  let window: { notBefore: number; notAfter: number };
  try {
    window = readWindow(d, environment);
  } catch (err) {
    if (!(err instanceof RuleRefused)) throw err;
    const timestamp = environment.caveatEnforcers.TimestampEnforcer;
    const terms = d.caveats.filter((c) => timestamp !== undefined && sameAddress(c.enforcer, timestamp)).map((c) => c.terms);
    throw new RuleRefused(`${err.message}: the rule's timestamp terms are ${shown(terms)}`);
  }
  const { notBefore, notAfter } = window;

  let rebuilt: Omit<Delegation, 'signature'>;
  try {
    const from = getAddress(account);
    if (ctx.kind === 'approve') {
      rebuilt = buildApproveDelegation({
        environment, from, to: worker, notBefore, notAfter,
        amountUnits: ctx.allowanceUnits,
      });
    } else {
      rebuilt = buildGrantDelegation({
        environment, from, to: worker, notBefore, notAfter,
        stakeCapUnits: ctx.stakeCapUnits,
        grantSeconds: ctx.grantSeconds,
      });
    }
  } catch (err) {
    throw new RuleRefused(`the builder refuses this rule's parameters: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!sameCaveats(d.caveats, rebuilt.caveats)) {
    throw new RuleRefused(`the rule's caveats differ from the rebuild from the checker's values: ${caveatDifference(environment, d.caveats, rebuilt.caveats)}`);
  }
  if (d.salt !== rebuilt.salt) {
    throw new RuleRefused(`the rule's salt ${shown(d.salt)} is not the builders' salt ${rebuilt.salt}`);
  }

  if (typeof ctx.nowSeconds !== 'number' || !Number.isSafeInteger(ctx.nowSeconds) || ctx.nowSeconds <= 0) {
    throw new RuleRefused(`the checker's clock is not a whole number of seconds above 0: nowSeconds is ${shown(ctx.nowSeconds)}`);
  }
  if (ctx.nowSeconds <= notBefore) {
    throw new RuleRefused(`the rule is not valid until after ${second(notBefore)}; now is ${second(ctx.nowSeconds)}`);
  }
  if (ctx.nowSeconds >= notAfter) {
    throw new RuleRefused(`the rule expired at ${second(notAfter)}; now is ${second(ctx.nowSeconds)}`);
  }

  return {
    kind: ctx.kind,
    owner: rule.owner,
    account,
    delegation: d,
    notBefore,
    notAfter,
    ...(ctx.kind === 'approve'
      ? { allowanceUnits: ctx.allowanceUnits }
      : { stakeCapUnits: ctx.stakeCapUnits, endsAt: notBefore + CLOCK_SKEW_SECONDS + ctx.grantSeconds }),
  };
}
