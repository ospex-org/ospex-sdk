import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CaveatType,
  Implementation,
  ROOT_AUTHORITY,
  ScopeType,
  createDelegation,
  getSmartAccountsEnvironment,
  signDelegation,
  toMetaMaskSmartAccount,
  type Delegation,
} from '@metamask/smart-accounts-kit';
import { createPublicClient, encodeFunctionData, erc20Abi, getAddress, http, isAddress, keccak256, toBytes, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';
import { ANY_DELEGATE } from '../src/delegation.js';
import { APPROVE_SELECTOR, BETTING_SET, GRANT_AND_REGISTER_SELECTOR, POLYGON_CHAIN_ID, POSITION_MODULE, USDC, bettingSetupAbi } from '../src/protocol.js';
import { parseRule, serializeRule, signApproveRule, signGrantRule, signTopUpRule, type SignedRule } from '../src/rules.js';
import { recoverDelegationSigner } from '../src/verifyDelegation.js';
import { RuleRefused, verifyRule, verifySetupRule, type VerifySetupContext } from '../src/verifyRule.js';

// The checker of the two setup rules, approve and grant, and the functions that sign them. Nothing here touches a
// chain: the client only gives the Kit a chain id, and deriving a counterfactual address makes no call.

interface SetupVector {
  selectors: { label: string; selector: Hex }[];
  cases: { label: string; calldata: Hex }[];
}
const vector = JSON.parse(readFileSync(new URL('../vectors/setup.json', import.meta.url), 'utf8')) as SetupVector;
function fromVector<T extends { label: string }>(list: T[], label: string): T {
  const found = list.find((c) => c.label === label);
  assert.ok(found, `setup.json has "${label}"`);
  return found;
}
const APPROVE_CALLDATA = fromVector(vector.cases, 'the approve').calldata;
const GRANT_CALLDATA = fromVector(vector.cases, 'the grant').calldata;
const GRANT_CALLDATA_OTHER = fromVector(vector.cases, 'the grant, another agent').calldata;
const GRANT_SIG = fromVector(vector.selectors, 'grantAgentAndRegisterCourier').selector;
const APPROVE_SIG = fromVector(vector.selectors, 'approve').selector;

// Each fixture key is keccak256 of its label's UTF-8 bytes: public, and holding nothing.
const fixtureKey = (name: string) => keccak256(toBytes(`ospex-rules setup fixture: ${name}`));
const fixture = (name: string) => privateKeyToAccount(fixtureKey(name));
const owner = fixture('owner');
const stranger = fixture('stranger');
// The delegate is the vector's stand-in address. It never signs here, so it needs no key.
const WORKER: Address = '0x2222222222222222222222222222222222222222';
const OTHER: Address = '0x3333333333333333333333333333333333333333';

const client = createPublicClient({ chain: polygon, transport: http('http://127.0.0.1:9') });
const environment = getSmartAccountsEnvironment(137);
const smartFor = (signer: ReturnType<typeof fixture>) =>
  toMetaMaskSmartAccount({ client, implementation: Implementation.Hybrid, deployParams: [signer.address, [], [], []], deploySalt: '0x', signer: { account: signer } });
const accountFor = async (o: Address) =>
  (await toMetaMaskSmartAccount({ client, implementation: Implementation.Hybrid, deployParams: [o, [], [], []], deploySalt: '0x' })).address;
const account = await smartFor(owner);
const strangerAccount = await smartFor(stranger);

// The example: signed at S, the window a minute before S to an hour after it, the grant ending thirty days after S.
const S = 1_797_296_400;
const NOT_BEFORE = 1_797_296_340;
const NOT_AFTER = 1_797_300_000;
const ENDS_AT = 1_799_888_400;
const THIRTY_DAYS = 2_592_000;
const A = 10_000n;
const C = 10_000n;
const NOW = S + 30;
// An amount unequal to A and C, so a value read from the wrong one is caught.
const UNEQUAL = 20_000n;
// The builders' salt. They set none, so the Kit's default is theirs: one fixed value.
const BUILDERS_SALT = '0x00';

const approve = await signApproveRule({ account, owner: owner.address, worker: WORKER, amountUnits: A, nowSeconds: S });
const grant = await signGrantRule({ account, owner: owner.address, worker: WORKER, stakeCapUnits: C, grantSeconds: THIRTY_DAYS, nowSeconds: S });

type Kind = 'approve' | 'grant';
const signed: Record<Kind, SignedRule> = { approve, grant };

function ctx(kind: Kind, over: Record<string, unknown> = {}): VerifySetupContext {
  const base = { worker: WORKER, environment, nowSeconds: NOW, accountFor };
  const values = kind === 'approve' ? { kind, allowanceUnits: A } : { kind, stakeCapUnits: C, grantSeconds: THIRTY_DAYS };
  return { ...base, ...values, ...over } as VerifySetupContext;
}

async function refused(name: string, rule: SignedRule, c: VerifySetupContext, pattern: RegExp) {
  await assert.rejects(
    verifySetupRule(rule, c),
    (err: unknown) => {
      assert.ok(err instanceof RuleRefused, `${name}: a RuleRefused, got ${String(err)}`);
      assert.match(err.message, pattern, `${name}: refused by its deciding check`);
      return true;
    },
    `${name}: refused`,
  );
}

async function passes(name: string, rule: SignedRule, c: VerifySetupContext) {
  await assert.doesNotReject(verifySetupRule(rule, c), `${name}: accepted`);
}

type Unsigned = Omit<Delegation, 'signature'>;
type Caveat = Delegation['caveats'][number];
const unsignedOf = (rule: SignedRule): Unsigned => {
  const { signature: _signature, ...rest } = rule.delegation;
  return rest;
};

/**
 * A policy variant, signed by the correct owner on the correct domain, and recovered to that owner before the
 * checker sees it: so the checker cannot refuse it for its signature, only for what it grants.
 */
async function resigned(kind: Kind, delegation: Unsigned): Promise<SignedRule> {
  const signature = await account.signDelegation({ delegation, chainId: 137 });
  const recovered = await recoverDelegationSigner({ delegation, signature, chainId: 137, delegationManager: environment.DelegationManager });
  assert.equal(recovered, owner.address, 'the variant is signed by the owner');
  return { format: 'ospex-rule/1', kind, chainId: 137, owner: owner.address, delegation: { ...delegation, signature } };
}

// The variants are built outside the package's builders, with the Kit's own createDelegation.
const approveData = (spender: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] });
type Line = { gameId: bigint; scorer: Address; lineTicks: number };
const grantData = (agent: Address, cap: bigint, endsAt: number, lines: Line[] = [], courier: Address = BETTING_SET.relay) =>
  encodeFunctionData({ abi: bettingSetupAbi, functionName: 'grantAgentAndRegisterCourier', args: [agent, cap, BigInt(endsAt), lines, courier] });

function variant(kind: Kind, o: { calldata?: Hex; selector?: Hex; notAfter?: number } = {}): Unsigned {
  const approveKind = kind === 'approve';
  return createDelegation({
    environment,
    from: account.address,
    to: WORKER,
    scope: {
      type: ScopeType.FunctionCall,
      targets: [approveKind ? USDC : BETTING_SET.matching],
      selectors: [o.selector ?? (approveKind ? APPROVE_SELECTOR : GRANT_AND_REGISTER_SELECTOR)],
      exactCalldata: { calldata: o.calldata ?? (approveKind ? APPROVE_CALLDATA : GRANT_CALLDATA) },
    },
    caveats: [
      { type: CaveatType.LimitedCalls, limit: 1 },
      { type: CaveatType.Timestamp, afterThreshold: NOT_BEFORE, beforeThreshold: o.notAfter ?? NOT_AFTER },
    ],
  });
}

const SIX = ['AllowedTargetsEnforcer', 'AllowedMethodsEnforcer', 'ValueLteEnforcer', 'ExactCalldataEnforcer', 'LimitedCallsEnforcer', 'TimestampEnforcer'];
const enforcers = environment.caveatEnforcers as Record<string, Address | undefined>;
const [OTHER_ENFORCER_NAME, OTHER_ENFORCER] = (() => {
  const nonce = enforcers.NonceEnforcer;
  if (nonce) return ['NonceEnforcer', nonce] as const;
  const found = Object.entries(enforcers).find(([n, a]) => !SIX.includes(n) && a !== undefined);
  assert.ok(found && found[1]);
  return [found[0], found[1]] as const;
})();
const word = (n: bigint) => n.toString(16).padStart(64, '0');
const flipFirstByte = (hex: Hex): Hex => `0x${(parseInt(hex.slice(2, 4), 16) ^ 1).toString(16).padStart(2, '0')}${hex.slice(4)}`;

test('sign, serialize, parse, verify: each setup rule verifies for its worker, with what it sets, and the text round trip is lossless', async () => {
  const a = await verifySetupRule(parseRule(serializeRule(approve)), ctx('approve'));
  assert.equal(a.kind, 'approve');
  assert.equal(a.owner, owner.address);
  assert.equal(a.account, account.address);
  assert.equal(a.notBefore, NOT_BEFORE);
  assert.equal(a.notAfter, NOT_AFTER);
  assert.equal(a.allowanceUnits, A);
  assert.equal(a.stakeCapUnits, undefined);
  assert.equal(a.endsAt, undefined);

  const g = await verifySetupRule(parseRule(serializeRule(grant)), ctx('grant'));
  assert.equal(g.kind, 'grant');
  assert.equal(g.account, account.address);
  assert.equal(g.stakeCapUnits, C);
  assert.equal(g.endsAt, ENDS_AT);
  assert.equal(g.allowanceUnits, undefined);

  assert.deepEqual(parseRule(serializeRule(approve)), approve);
  assert.deepEqual(parseRule(serializeRule(grant)), grant);
});

test('signApproveRule and signGrantRule: the kind, format, chain, owner, account and delegate; the exact caveats and calldata; the window and the end; the domain', async () => {
  const expected: Record<Kind, string[]> = {
    approve: [USDC.slice(2), APPROVE_SIG.slice(2), word(0n), APPROVE_CALLDATA.slice(2), word(1n), word(BigInt(NOT_BEFORE)).slice(32) + word(BigInt(NOT_AFTER)).slice(32)],
    grant: [BETTING_SET.matching.slice(2), GRANT_SIG.slice(2), word(0n), GRANT_CALLDATA.slice(2), word(1n), word(BigInt(NOT_BEFORE)).slice(32) + word(BigInt(NOT_AFTER)).slice(32)],
  };
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    assert.equal(rule.kind, kind, `${kind}: the rule's kind is ${kind}`);
    assert.equal(rule.format, 'ospex-rule/1', `${kind}: the format`);
    assert.equal(rule.chainId, 137, `${kind}: the chain`);
    assert.equal(rule.owner, owner.address, `${kind}: the owner`);
    assert.equal(rule.delegation.delegator, account.address, `${kind}: the owner's account`);
    assert.equal(rule.delegation.delegate.toLowerCase(), WORKER, `${kind}: the worker`);
    assert.equal(rule.delegation.authority, ROOT_AUTHORITY, `${kind}: a root delegation`);
    assert.deepEqual(
      rule.delegation.caveats.map((c) => c.enforcer.toLowerCase()),
      SIX.map((n) => enforcers[n]?.toLowerCase()),
      `${kind}: the six enforcers, in order`,
    );
    assert.deepEqual(rule.delegation.caveats.map((c) => c.terms.slice(2).toLowerCase()), expected[kind].map((t) => t.toLowerCase()), `${kind}: each caveat's terms`);
    for (const c of rule.delegation.caveats) assert.equal(c.args, '0x00', `${kind}: the Kit's args`);
    const recover = (chainId: number, delegationManager: Address) =>
      recoverDelegationSigner({ delegation: rule.delegation, signature: rule.delegation.signature, chainId, delegationManager });
    assert.equal(await recover(137, environment.DelegationManager), owner.address, `${kind}: signed on chain 137's DelegationManager domain`);
    assert.notEqual(await recover(1, environment.DelegationManager), owner.address, `${kind}: not on another chain's domain`);
  }
  // The grant's calldata pins the end at the signing second plus thirty days.
  assert.ok(GRANT_CALLDATA.toLowerCase().includes(word(BigInt(ENDS_AT))), 'the end in the calldata is S + 30 days');
});

test('signApproveRule refuses a signature that does not recover to the declared owner; the true owner is accepted', async () => {
  await assert.rejects(signApproveRule({ account, owner: stranger.address, worker: WORKER, amountUnits: A, nowSeconds: S }), /expected the owner/, 'approve: a wrong owner is refused');
  await assert.doesNotReject(signApproveRule({ account, owner: owner.address, worker: WORKER, amountUnits: A, nowSeconds: S }), 'approve: the owner is accepted');
});

test('signGrantRule refuses a signature that does not recover to the declared owner; the true owner is accepted', async () => {
  await assert.rejects(
    signGrantRule({ account, owner: stranger.address, worker: WORKER, stakeCapUnits: C, grantSeconds: THIRTY_DAYS, nowSeconds: S }),
    /expected the owner/,
    'grant: a wrong owner is refused',
  );
  await assert.doesNotReject(signGrantRule({ account, owner: owner.address, worker: WORKER, stakeCapUnits: C, grantSeconds: THIRTY_DAYS, nowSeconds: S }), 'grant: the owner is accepted');
});

test('verifyRule refuses an approve or grant context by name, before its old branches; a top-up rule still verifies', async () => {
  for (const kind of ['approve', 'grant'] as const) {
    await assert.rejects(
      verifyRule(signed[kind], { kind, worker: WORKER, environment, nowSeconds: NOW, accountFor, capUnits: A }),
      (err: unknown) => err instanceof RuleRefused && err.message === `verifyRule checks top-up and bet rules, not a "${kind}" rule; verifySetupRule checks approve and grant rules`,
      `verifyRule refuses a ${kind} context`,
    );
  }
  const topUp = await signTopUpRule({ account, owner: owner.address, worker: WORKER, amountUnits: A, capUnits: UNEQUAL, nowSeconds: S });
  await assert.doesNotReject(verifyRule(topUp, { kind: 'top-up', worker: WORKER, environment, nowSeconds: NOW, accountFor, capUnits: UNEQUAL }));
});

test('verifySetupRule refuses a top-up or bet context, and a rule of the other kind, by name; the right kind passes', async () => {
  await refused('a top-up context', approve, { ...ctx('approve'), kind: 'top-up' } as unknown as VerifySetupContext, /checks approve and grant rules, not a "top-up" rule/);
  await refused('a bet context', grant, { ...ctx('grant'), kind: 'bet' } as unknown as VerifySetupContext, /checks approve and grant rules, not a "bet" rule/);
  await refused('an approve rule for a grant check', approve, ctx('grant'), /is a "approve" rule, expected a grant rule/);
  await refused('a grant rule for an approve check', grant, ctx('approve'), /is a "grant" rule, expected a approve rule/);
  await passes('the approve', approve, ctx('approve'));
  await passes('the grant', grant, ctx('grant'));
});

// The format tag is not signed, so these rules are otherwise valid, and only the format check can refuse them.
test('a format that is missing or another, given to the checker directly, is refused with the value; both kinds pass', async () => {
  for (const kind of ['approve', 'grant'] as const) {
    await refused(`${kind}, format ospex-rule/2`, { ...signed[kind], format: 'ospex-rule/2' } as unknown as SignedRule, ctx(kind), /not in the ospex-rule\/1 format, got "ospex-rule\/2"/);
    const { format: _omit, ...noFormat } = signed[kind];
    await refused(`${kind}, no format`, noFormat as unknown as SignedRule, ctx(kind), /not in the ospex-rule\/1 format, got undefined/);
    await passes(kind, signed[kind], ctx(kind));
  }
});

test("another chain's label, and a signature over another chain's domain, are each refused by their own check; chain 137 passes", async () => {
  for (const kind of ['approve', 'grant'] as const) {
    await refused(`${kind}, chain label 1`, { ...signed[kind], chainId: 1 }, ctx(kind), /is for chain 1, not 137/);
    const delegation = unsignedOf(signed[kind]);
    const signature = await account.signDelegation({ delegation, chainId: 1 });
    await refused(`${kind}, signed on chain 1's domain`, { ...signed[kind], delegation: { ...delegation, signature } }, ctx(kind), /was signed by 0x[0-9a-fA-F]{40}, not the owner/);
    await passes(kind, signed[kind], ctx(kind));
  }
});

test('another worker, ANY_DELEGATE as the delegate, and a non-root authority are each refused; the worker passes', async () => {
  for (const kind of ['approve', 'grant'] as const) {
    await refused(`${kind}, checked for another worker`, signed[kind], ctx(kind, { worker: OTHER }), /delegates to "0x2222222222222222222222222222222222222222", expected the worker 0x3333/);
    const open = await resigned(kind, { ...unsignedOf(signed[kind]), delegate: ANY_DELEGATE });
    await refused(`${kind}, delegated to ANY_DELEGATE`, open, ctx(kind), /delegates to "0x0000000000000000000000000000000000000a11", expected the worker/);
    const child = await resigned(kind, { ...unsignedOf(signed[kind]), authority: keccak256(toBytes('another delegation')) });
    await refused(`${kind}, not a root delegation`, child, ctx(kind), /is not a root delegation: its authority is "0x[0-9a-f]{64}"/);
    await passes(kind, signed[kind], ctx(kind));
  }
});

test("a delegator that is not the owner's account, a signer that is not the owner, and bytes changed after signing are each refused; the owner's rule passes", async () => {
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    await refused(`${kind}, the owner named as the stranger`, { ...rule, owner: stranger.address }, ctx(kind), /is not the account 0x[0-9a-fA-F]{40} that owner 0x[0-9a-fA-F]{40} derives/);
    const strangers = unsignedOf(rule);
    const fromStrangersAccount: Unsigned = { ...strangers, delegator: strangerAccount.address };
    const strangerSigned = await strangerAccount.signDelegation({ delegation: fromStrangersAccount, chainId: 137 });
    await refused(`${kind}, the stranger's account as delegator`, { ...rule, delegation: { ...fromStrangersAccount, signature: strangerSigned } }, ctx(kind), /is not the account/);
    const byStranger = await signDelegation({ privateKey: keccak256(toBytes('ospex-rules setup fixture: stranger')), delegation: unsignedOf(rule), delegationManager: environment.DelegationManager, chainId: 137 });
    await refused(`${kind}, signed by the stranger's key`, { ...rule, delegation: { ...unsignedOf(rule), signature: byStranger } }, ctx(kind), new RegExp(`was signed by ${stranger.address}, not the owner`));
    const tampered = rule.delegation.caveats.map((c, i) => (i === 3 ? { ...c, terms: kind === 'approve' ? approveData(BETTING_SET.positions, A + 1n) : grantData(WORKER, C + 1n, ENDS_AT) } : c));
    await refused(`${kind}, calldata changed after signing`, { ...rule, delegation: { ...rule.delegation, caveats: tampered } }, ctx(kind), /was signed by 0x[0-9a-fA-F]{40}, not the owner/);
    await passes(kind, rule, ctx(kind));
  }
});

test("each caveat in turn, owner-signed: its enforcer changed, its terms changed by one byte, missing, repeated, swapped, or followed by an extra caveat, is refused by name; the permission as built passes", async () => {
  for (const kind of ['approve', 'grant'] as const) {
    const base = unsignedOf(signed[kind]);
    const caveats = (): Caveat[] => base.caveats.map((c) => ({ ...c }));
    const extra: Caveat = { enforcer: OTHER_ENFORCER, terms: `0x${word(0n)}`, args: '0x00' };
    for (let i = 0; i < 6; i += 1) {
      const name = SIX[i]!;
      const isTime = name === 'TimestampEnforcer';
      const j = Math.min(i, 4);
      const cases: [string, Caveat[], RegExp][] = [
        ['its enforcer changed', caveats().map((c, k) => (k === i ? { ...c, enforcer: OTHER_ENFORCER } : c)),
          isTime ? /expected exactly one timestamp caveat, found 0/ : new RegExp(`caveat ${i} is ${OTHER_ENFORCER_NAME} 0x[0-9a-fA-F]{40}, the rebuild's is ${name}`)],
        ['its terms changed by one byte', caveats().map((c, k) => (k === i ? { ...c, terms: flipFirstByte(c.terms) } : c)),
          isTime ? /timestamp caveat is out of range: the rule's timestamp terms are/ : new RegExp(`caveat ${i}, ${name}, has terms`)],
        ['missing', caveats().filter((_c, k) => k !== i),
          isTime ? /expected exactly one timestamp caveat, found 0/ : /the rule has 5 caveats, the rebuild 6/],
        ['repeated', caveats().flatMap((c, k) => (k === i ? [c, { ...c }] : [c])),
          isTime ? /expected exactly one timestamp caveat, found 2/ : /the rule has 7 caveats, the rebuild 6/],
        [`swapped with caveat ${j === i ? i + 1 : i - 1}`, (() => { const cs = caveats(); [cs[j], cs[j + 1]] = [cs[j + 1]!, cs[j]!]; return cs; })(),
          new RegExp(`caveat ${j} is ${SIX[j + 1]} 0x[0-9a-fA-F]{40}, the rebuild's is ${SIX[j]}`)],
        ['followed by an extra caveat', caveats().flatMap((c, k) => (k === i ? [c, extra] : [c])), /the rule has 7 caveats, the rebuild 6/],
      ];
      for (const [what, changed, pattern] of cases) {
        await refused(`${kind}, ${name} ${what}`, await resigned(kind, { ...base, caveats: changed }), ctx(kind), pattern);
      }
    }
    await passes(`${kind}, as built and re-signed`, await resigned(kind, base), ctx(kind));
  }
});

test("caveat args are not signed: changed args under the original signature are refused by the rebuild; the Kit's 0x00 passes", async () => {
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    for (let i = 0; i < 6; i += 1) {
      for (const args of ['0x01', '0x', '0x0000'] as const) {
        const caveats = rule.delegation.caveats.map((c, k) => (k === i ? { ...c, args } : c));
        const changed: SignedRule = { ...rule, delegation: { ...rule.delegation, caveats } };
        const recovered = await recoverDelegationSigner({ delegation: changed.delegation, signature: changed.delegation.signature, chainId: 137, delegationManager: environment.DelegationManager });
        assert.equal(recovered, owner.address, `${kind}, caveat ${i} args ${args}: the signature still recovers to the owner`);
        await refused(`${kind}, ${SIX[i]} args ${args}`, changed, ctx(kind), new RegExp(`caveat ${i}, ${SIX[i]}, has args ${args}, the rebuild's are 0x00`));
      }
    }
    await passes(kind, rule, ctx(kind));
  }
});

test('the approve, owner-signed: another spender, A + 1 and A - 1 are each refused; exactly A passes', async () => {
  const exactCalldataTerms = /caveat 3, ExactCalldataEnforcer, has terms/;
  await refused("approve, the spender v2's PositionModule", await resigned('approve', variant('approve', { calldata: approveData(POSITION_MODULE, A) })), ctx('approve'), exactCalldataTerms);
  await refused('approve, A + 1', await resigned('approve', variant('approve', { calldata: approveData(BETTING_SET.positions, A + 1n) })), ctx('approve'), exactCalldataTerms);
  await refused('approve, A - 1', await resigned('approve', variant('approve', { calldata: approveData(BETTING_SET.positions, A - 1n) })), ctx('approve'), exactCalldataTerms);
  await passes('approve, exactly A, built outside the builder', await resigned('approve', variant('approve')), ctx('approve'));
});

test('the grant, owner-signed: another agent, C + 1, C - 1, E + 1, E - 1, one line, another courier, and grantAgent alone are each refused; the exact grant passes', async () => {
  const exactCalldataTerms = /caveat 3, ExactCalldataEnforcer, has terms/;
  const line: Line = { gameId: 1n, scorer: BETTING_SET.moneylineScorer, lineTicks: 0 };
  const variants: [string, Unsigned, RegExp][] = [
    ['another agent', variant('grant', { calldata: GRANT_CALLDATA_OTHER }), exactCalldataTerms],
    ['C + 1', variant('grant', { calldata: grantData(WORKER, C + 1n, ENDS_AT) }), exactCalldataTerms],
    ['C - 1', variant('grant', { calldata: grantData(WORKER, C - 1n, ENDS_AT) }), exactCalldataTerms],
    ['E + 1', variant('grant', { calldata: grantData(WORKER, C, ENDS_AT + 1) }), exactCalldataTerms],
    ['E - 1', variant('grant', { calldata: grantData(WORKER, C, ENDS_AT - 1) }), exactCalldataTerms],
    ['one line', variant('grant', { calldata: grantData(WORKER, C, ENDS_AT, [line]) }), exactCalldataTerms],
    ['another courier', variant('grant', { calldata: grantData(WORKER, C, ENDS_AT, [], OTHER) }), exactCalldataTerms],
    [
      'grantAgent in place of the combined call',
      variant('grant', {
        selector: encodeFunctionData({ abi: bettingSetupAbi, functionName: 'grantAgent', args: [WORKER, C, BigInt(ENDS_AT), []] }).slice(0, 10) as Hex,
        calldata: encodeFunctionData({ abi: bettingSetupAbi, functionName: 'grantAgent', args: [WORKER, C, BigInt(ENDS_AT), []] }),
      }),
      /caveat 1, AllowedMethodsEnforcer, has terms/,
    ],
  ];
  for (const [what, delegation, pattern] of variants) {
    await refused(`grant, ${what}`, await resigned('grant', delegation), ctx('grant'), pattern);
  }
  await passes('grant, exact, built outside the builder', await resigned('grant', variant('grant')), ctx('grant'));
});

test("the checker's own values are exact: an allowance, a stake cap or a grantSeconds one off in the context is refused; the exact values pass", async () => {
  const exactCalldataTerms = /caveat 3, ExactCalldataEnforcer, has terms/;
  await refused('approve, checked for A + 1', approve, ctx('approve', { allowanceUnits: A + 1n }), exactCalldataTerms);
  await refused('approve, checked for A - 1', approve, ctx('approve', { allowanceUnits: A - 1n }), exactCalldataTerms);
  await refused('grant, checked for C + 1', grant, ctx('grant', { stakeCapUnits: C + 1n }), exactCalldataTerms);
  await refused('grant, checked for C - 1', grant, ctx('grant', { stakeCapUnits: C - 1n }), exactCalldataTerms);
  await refused('grant, checked for grantSeconds + 1', grant, ctx('grant', { grantSeconds: THIRTY_DAYS + 1 }), exactCalldataTerms);
  await refused('grant, checked for grantSeconds - 1', grant, ctx('grant', { grantSeconds: THIRTY_DAYS - 1 }), exactCalldataTerms);
  await passes('approve, exact', approve, ctx('approve'));
  await passes('grant, exact', grant, ctx('grant'));
});

test("a missing or mistyped value in the checker's context is refused by the builder, with the value; the right type passes", async () => {
  await refused('approve, no allowance', approve, ctx('approve', { allowanceUnits: undefined }), /builder refuses this rule's parameters: buildApproveDelegation: the amount must be a positive bigint .*got undefined/);
  await refused('grant, a stake cap as a number', grant, ctx('grant', { stakeCapUnits: 10_000 }), /buildGrantDelegation: the stake cap must be a positive bigint .*got 10000/);
  await refused('grant, grantSeconds as a string', grant, ctx('grant', { grantSeconds: '2592000' }), /buildGrantDelegation: grantSeconds must be a positive whole number of seconds, got 2592000/);
  await passes('approve', approve, ctx('approve'));
  await passes('grant', grant, ctx('grant'));
});

test("the window: 3,660 seconds wide passes; 3,661 is refused by the builder's window check, named", async () => {
  for (const kind of ['approve', 'grant'] as const) {
    await refused(`${kind}, 3,661 seconds`, await resigned(kind, variant(kind, { notAfter: NOT_BEFORE + 3_661 })), ctx(kind), /builder refuses this rule's parameters: .*window exceeds 3660 seconds/);
    await passes(`${kind}, 3,660 seconds, built outside the builder`, await resigned(kind, variant(kind, { notAfter: NOT_BEFORE + 3_660 })), ctx(kind));
  }
});

test('the clock: refused at notBefore and at notAfter, to the second; accepted one second inside each', async () => {
  for (const kind of ['approve', 'grant'] as const) {
    await refused(`${kind}, now at notBefore`, signed[kind], ctx(kind, { nowSeconds: NOT_BEFORE }), /is not valid until after 1797296340 .*now is 1797296340/);
    await passes(`${kind}, now at notBefore + 1`, signed[kind], ctx(kind, { nowSeconds: NOT_BEFORE + 1 }));
    await passes(`${kind}, now at notAfter - 1`, signed[kind], ctx(kind, { nowSeconds: NOT_AFTER - 1 }));
    await refused(`${kind}, now at notAfter`, signed[kind], ctx(kind, { nowSeconds: NOT_AFTER }), /expired at 1797300000 .*now is 1797300000/);
  }
});

// Never-line 5's independent pin: the top-up rule's window, as literals, not computed from the constant it uses.
test('the top-up window is as it was: signed at S, from S - 60 to S + 3,600, 3,660 seconds wide', async () => {
  const topUp = await signTopUpRule({ account, owner: owner.address, worker: WORKER, amountUnits: 1_000_000n, capUnits: 2_000_000n, nowSeconds: 1_797_296_400 });
  const timestamp = topUp.delegation.caveats.find((c) => c.enforcer.toLowerCase() === enforcers.TimestampEnforcer?.toLowerCase());
  assert.ok(timestamp, 'the top-up rule has a timestamp caveat');
  const notBefore = Number(BigInt(`0x${timestamp.terms.slice(2, 34)}`));
  const notAfter = Number(BigInt(`0x${timestamp.terms.slice(34)}`));
  assert.equal(notBefore, 1_797_296_340, "the top-up's notBefore is S - 60");
  assert.equal(notAfter, 1_797_300_000, "the top-up's notAfter is S + 3,600");
  assert.equal(notAfter - notBefore, 3_660, "the top-up's window is 3,660 seconds");
});

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Clocks that are not a whole number of seconds above 0: each case's label, its value, and the value as a refusal shows it.
const BAD_CLOCKS: [string, unknown, string][] = [
  ['NaN', Number.NaN, 'NaN'],
  ['a missing value', undefined, 'undefined'],
  ['Infinity', Number.POSITIVE_INFINITY, 'Infinity'],
  ['-Infinity', Number.NEGATIVE_INFINITY, '-Infinity'],
  ['0', 0, '0'],
  ['-1', -1, '-1'],
  ['1.5', 1.5, '1.5'],
  ['a string of digits inside the window', String(NOW), `"${NOW}"`],
  ['a fraction inside the window', NOW + 0.5, String(NOW + 0.5)],
];
for (const kind of ['approve', 'grant'] as const) {
  test(`${kind}: a clock that is not a whole number of seconds above 0 is refused by name, each beside a real second that passes`, async () => {
    for (const [label, value, asShown] of BAD_CLOCKS) {
      const c = ctx(kind);
      if (value === undefined) delete (c as { nowSeconds?: number }).nowSeconds;
      else (c as { nowSeconds: unknown }).nowSeconds = value;
      await refused(`${kind}, nowSeconds ${label}`, signed[kind], c, new RegExp(`^the checker's clock is not a whole number of seconds above 0: nowSeconds is ${esc(asShown)}$`));
      await passes(`${kind}, beside nowSeconds ${label}, a real second inside the window`, signed[kind], ctx(kind, { nowSeconds: NOW }));
    }
  });
}

// Salts that are not the builders': another value, and the same value written longer, which the text comparison refuses.
const OTHER_SALTS: Hex[] = ['0x01', '0x0000'];

test("the salt: an owner-signed approve and grant with another salt are each refused by name; the builders' own salt passes", async () => {
  for (const kind of ['approve', 'grant'] as const) {
    assert.equal(signed[kind].delegation.salt, BUILDERS_SALT, `${kind}: the builders' salt`);
    for (const salt of OTHER_SALTS) {
      const otherSalt = await resigned(kind, { ...unsignedOf(signed[kind]), salt });
      await refused(`${kind}, salt ${salt}`, otherSalt, ctx(kind), new RegExp(`^the rule's salt "${salt}" is not the builders' salt ${BUILDERS_SALT}$`));
    }
    await passes(`${kind}, the builders' salt, re-signed`, await resigned(kind, unsignedOf(signed[kind])), ctx(kind));
  }
});

// A wrong checksum: the first letter a to f of the checksummed form, its case swapped.
const wrongChecksum = (a: Address): Address => {
  const sum = getAddress(a);
  const i = [...sum].findIndex((ch, k) => k > 1 && /[a-fA-F]/.test(ch));
  const ch = sum[i]!;
  return (sum.slice(0, i) + (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()) + sum.slice(i + 1)) as Address;
};
const forms = (a: Address): [string, Address][] => {
  const wrong = wrongChecksum(a);
  assert.equal(isAddress(wrong, { strict: true }), false, `${wrong} is a wrong checksum`);
  return [['lower case', a.toLowerCase() as Address], ['checksummed', getAddress(a)], ['mixed case, a wrong checksum', wrong]];
};
// A worker whose address has the letters a to f. A stand-in address, not a key.
const LETTERS: Address = '0xabcdef0123456789abcdef0123456789abcdef01';

test('an address is the same address in any letter case: the account, the worker and an enforcer, each lower case, checksummed, or mixed case with a wrong checksum, pass; another account is refused', async () => {
  const toLetters: Record<Kind, SignedRule> = {
    approve: await signApproveRule({ account, owner: owner.address, worker: LETTERS, amountUnits: A, nowSeconds: S }),
    grant: await signGrantRule({ account, owner: owner.address, worker: LETTERS, stakeCapUnits: C, grantSeconds: THIRTY_DAYS, nowSeconds: S }),
  };
  for (const kind of ['approve', 'grant'] as const) {
    for (const [form, w] of forms(LETTERS)) {
      await passes(`${kind}, the checker's worker ${form}`, toLetters[kind], ctx(kind, { worker: w }));
      const rule = toLetters[kind];
      await passes(`${kind}, the rule's delegate ${form}`, { ...rule, delegation: { ...rule.delegation, delegate: w } }, ctx(kind, { worker: LETTERS }));
    }
    const rule = signed[kind];
    for (const [form, a] of forms(account.address)) {
      await passes(`${kind}, the rule's account ${form}`, { ...rule, delegation: { ...rule.delegation, delegator: a } }, ctx(kind));
    }
    for (const [form, e] of forms(rule.delegation.caveats[0]!.enforcer)) {
      const caveats = rule.delegation.caveats.map((c, i) => (i === 0 ? { ...c, enforcer: e } : c));
      await passes(`${kind}, caveat 0's enforcer ${form}`, { ...rule, delegation: { ...rule.delegation, caveats } }, ctx(kind));
    }
    const otherAccount = strangerAccount.address.toLowerCase() as Address;
    await refused(`${kind}, another account, lower case`, { ...rule, delegation: { ...rule.delegation, delegator: otherAccount } }, ctx(kind), /is not the account/);
  }
});

/** The caller's own error, thrown by an accountFor for an owner that is an address. */
const LOOKUP_FAILED = new Error("the caller's account lookup failed");

const throughParseRule = (rule: SignedRule, ownerText: Address): SignedRule => parseRule(serializeRule({ ...rule, owner: ownerText }));

for (const kind of ['approve', 'grant'] as const) {
  test(`${kind}, through parseRule, with the Kit's own derivation as accountFor: the owner lower case, checksummed, or mixed case with a wrong checksum passes and derives the one account; another owner is refused by name`, async () => {
    const rule = signed[kind];
    for (const [form, text] of forms(owner.address)) {
      const parsed = throughParseRule(rule, text);
      assert.equal(parsed.owner, text, `${kind}, the rule's owner ${form}: parseRule keeps its text`);
      await passes(`${kind}, the rule's owner ${form}, through parseRule`, parsed, ctx(kind));
      const verified = await verifySetupRule(parsed, ctx(kind));
      assert.equal(verified.owner, text, `${kind}, the rule's owner ${form}: the owner's text is unchanged`);
      assert.equal(verified.account, account.address, `${kind}, the rule's owner ${form}: the derivation answers the owner's account`);
    }
    for (const [form, text] of forms(stranger.address)) {
      await refused(
        `${kind}, another owner ${form}, through parseRule`,
        throughParseRule(rule, text),
        ctx(kind),
        new RegExp(`^the rule's account "${rule.delegation.delegator}" is not the account ${strangerAccount.address} that owner ${text} derives$`),
      );
    }
  });

  test(`${kind}, through parseRule: an accountFor that throws for an owner that is an address passes its own error on unchanged, not as a RuleRefused; the Kit's derivation passes`, async () => {
    const failing = async (_o: Address): Promise<Address> => {
      throw LOOKUP_FAILED;
    };
    for (const [form, text] of forms(owner.address)) {
      const parsed = throughParseRule(signed[kind], text);
      await assert.rejects(
        verifySetupRule(parsed, ctx(kind, { accountFor: failing })),
        (err: unknown) => err === LOOKUP_FAILED,
        `${kind}, the rule's owner ${form}, an accountFor that throws: its own error comes through unchanged`,
      );
      await passes(`${kind}, the rule's owner ${form}, beside it, with the Kit's derivation`, parsed, ctx(kind));
    }
  });
}

test("a caveat's terms in upper case: the code accepts them today, as the same bytes; the rule as signed passes", async () => {
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    const caveats = rule.delegation.caveats.map((c) => ({ ...c, terms: `0x${c.terms.slice(2).toUpperCase()}` as Hex }));
    await passes(`${kind}, every caveat's terms in upper case, under the original signature`, { ...rule, delegation: { ...rule.delegation, caveats } }, ctx(kind));
    await passes(kind, rule, ctx(kind));
  }
});

test('a worker or an owner that is not an address, a rule that is not an object and a rule with no delegation are refused by name, never thrown as another error; the rule passes', async () => {
  for (const kind of ['approve', 'grant'] as const) {
    for (const [bad, asShown] of [['bad', '"bad"'], ['0x1234', '"0x1234"'], [undefined, 'undefined'], [42, '42']] as const) {
      await refused(`${kind}, the checker's worker ${asShown}`, signed[kind], ctx(kind, { worker: bad }), new RegExp(`^the checker's worker ${esc(asShown)} is not an address$`));
      await refused(`${kind}, the rule's owner ${asShown}`, { ...signed[kind], owner: bad as unknown as Address }, ctx(kind), new RegExp(`^the rule's owner ${esc(asShown)} is not an address$`));
    }
    await refused(`${kind}, the rule null`, null as unknown as SignedRule, ctx(kind), /^the rule is not an object: null$/);
    const { delegation: _d, ...noDelegation } = signed[kind];
    await refused(`${kind}, no delegation`, noDelegation as unknown as SignedRule, ctx(kind), /^the rule has no delegation: undefined$/);
    await passes(kind, signed[kind], ctx(kind));
  }
});

test('the order: verifyRule with a wrong format and the kind approve speaks of the format first; a top-up with the right format passes', async () => {
  await assert.rejects(
    verifyRule({ ...approve, format: 'ospex-rule/2' } as unknown as SignedRule, { kind: 'approve', worker: WORKER, environment, nowSeconds: NOW, accountFor, capUnits: A }),
    (err: unknown) => err instanceof RuleRefused && err.message === 'the rule is not in the ospex-rule/1 format',
    'the format speaks first',
  );
  const topUp = await signTopUpRule({ account, owner: owner.address, worker: WORKER, amountUnits: A, capUnits: UNEQUAL, nowSeconds: S });
  await assert.doesNotReject(verifyRule(topUp, { kind: 'top-up', worker: WORKER, environment, nowSeconds: NOW, accountFor, capUnits: UNEQUAL }));
});

test("the order: each step before the account's lookup refuses before accountFor is called; with every step right, accountFor is reached", async () => {
  let calls = 0;
  const throwing = async (_o: Address): Promise<Address> => {
    calls += 1;
    throw new Error('accountFor was called');
  };
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    const steps: [string, SignedRule, VerifySetupContext, RegExp][] = [
      ['1, the format', { ...rule, format: 'ospex-rule/2' } as unknown as SignedRule, ctx(kind, { accountFor: throwing }), /not in the ospex-rule\/1 format/],
      ['2, the context kind', rule, ctx(kind, { kind: 'top-up', accountFor: throwing }), /checks approve and grant rules, not a "top-up" rule/],
      ['3, the rule kind', signed[kind === 'approve' ? 'grant' : 'approve'], ctx(kind, { accountFor: throwing }), /expected a (approve|grant) rule/],
      ['4, the chain', { ...rule, chainId: 1 }, ctx(kind, { accountFor: throwing }), new RegExp(`is for chain 1, not ${POLYGON_CHAIN_ID}`)],
      ['5, the worker not an address', rule, ctx(kind, { worker: 'bad', accountFor: throwing }), /the checker's worker "bad" is not an address/],
      ['5, the delegate', rule, ctx(kind, { worker: OTHER, accountFor: throwing }), new RegExp(`expected the worker ${OTHER}`)],
      ['6, the authority', { ...rule, delegation: { ...rule.delegation, authority: keccak256(toBytes('another delegation')) } }, ctx(kind, { accountFor: throwing }), /is not a root delegation/],
      ['7, the owner not an address', { ...rule, owner: 'bad' as Address }, ctx(kind, { accountFor: throwing }), /the rule's owner "bad" is not an address/],
    ];
    for (const [step, r, c, pattern] of steps) {
      calls = 0;
      await refused(`${kind}, step ${step}, with an accountFor that throws`, r, c, pattern);
      assert.equal(calls, 0, `${kind}, step ${step}: refused before accountFor is called`);
    }
    calls = 0;
    await assert.rejects(verifySetupRule(rule, ctx(kind, { accountFor: throwing })), /^Error: accountFor was called$/, `${kind}: with every step right, accountFor is reached`);
    assert.equal(calls, 1);
  }
});

// The refusal of a rule whose exact calldata differs from the rebuild's.
const EXACT_CALLDATA_DIFFERS = /caveat 3, ExactCalldataEnforcer, has terms/;

// A timestamp caveat's terms: after, then before, each 16 bytes.
const timestampTerms = (after: bigint, before: bigint) => `0x${after.toString(16).padStart(32, '0')}${before.toString(16).padStart(32, '0')}` as Hex;

test("the order: an expired clock, or a clock that is not a second, with a wrong caveat is refused for the caveat, which the order's list puts first", async () => {
  const aPlusOne = await resigned('approve', variant('approve', { calldata: approveData(BETTING_SET.positions, A + 1n) }));
  await refused('approve A + 1, at notAfter', aPlusOne, ctx('approve', { nowSeconds: NOT_AFTER }), EXACT_CALLDATA_DIFFERS);
  await refused('approve A + 1, nowSeconds NaN', aPlusOne, ctx('approve', { nowSeconds: Number.NaN }), EXACT_CALLDATA_DIFFERS);
  await refused('the approve as signed, at notAfter', approve, ctx('approve', { nowSeconds: NOT_AFTER }), new RegExp(`expired at ${NOT_AFTER}`));
  await passes('the approve as signed, inside the window', approve, ctx('approve'));
});

test('a malformed signature, timestamp terms not 32 bytes, and a before above the safe range alone are each refused by name; the signed window passes', async () => {
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    for (const signature of ['0x', '0x1234'] as const) {
      await refused(`${kind}, signature ${signature}`, { ...rule, delegation: { ...rule.delegation, signature } }, ctx(kind), new RegExp(`^the rule's signature "${signature}" is malformed$`));
    }
    const withTerms = async (terms: Hex) =>
      resigned(kind, { ...unsignedOf(rule), caveats: rule.delegation.caveats.map((c, i) => (i === 5 ? { ...c, terms } : c)) });
    const window = timestampTerms(BigInt(NOT_BEFORE), BigInt(NOT_AFTER));
    await refused(`${kind}, timestamp terms of 31 bytes`, await withTerms(window.slice(0, -2) as Hex), ctx(kind), /^timestamp caveat terms are not 32 bytes: /);
    await refused(`${kind}, timestamp terms of 33 bytes`, await withTerms(`${window}00`), ctx(kind), /^timestamp caveat terms are not 32 bytes: /);
    await refused(`${kind}, before above the safe range alone`, await withTerms(timestampTerms(BigInt(NOT_BEFORE), BigInt(Number.MAX_SAFE_INTEGER) + 1n)), ctx(kind), /^timestamp caveat is out of range: /);
    await passes(`${kind}, the signed window, its terms made by hand`, await withTerms(window), ctx(kind));
  }
});

test('owner-signed: a notBefore of 0, a notAfter of 0, and a notAfter at or below notBefore are each refused by the window check; the signed window passes', async () => {
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    const withWindow = async (after: number, before: number) =>
      resigned(kind, { ...unsignedOf(rule), caveats: rule.delegation.caveats.map((c, i) => (i === 5 ? { ...c, terms: timestampTerms(BigInt(after), BigInt(before)) } : c)) });
    const positive = /builder refuses this rule's parameters: .*notBefore and notAfter must be positive unix seconds/;
    const ordered = /builder refuses this rule's parameters: .*notAfter must be after notBefore/;
    await refused(`${kind}, notBefore 0`, await withWindow(0, NOT_AFTER), ctx(kind), positive);
    await refused(`${kind}, notAfter 0`, await withWindow(NOT_BEFORE, 0), ctx(kind), positive);
    await refused(`${kind}, notAfter = notBefore`, await withWindow(NOT_BEFORE, NOT_BEFORE), ctx(kind), ordered);
    await refused(`${kind}, notAfter = notBefore - 1`, await withWindow(NOT_BEFORE, NOT_BEFORE - 1), ctx(kind), ordered);
    await passes(`${kind}, the signed window`, await withWindow(NOT_BEFORE, NOT_AFTER), ctx(kind));
  }
});

test("a grant whose grantSeconds puts its end at or before notAfter is refused by name; one second later passes", async () => {
  const toNotAfter = NOT_AFTER - S;
  const oneHourOne = await signGrantRule({ account, owner: owner.address, worker: WORKER, stakeCapUnits: C, grantSeconds: toNotAfter + 1, nowSeconds: S });
  await passes('grant, the end one second after notAfter', oneHourOne, ctx('grant', { grantSeconds: toNotAfter + 1 }));
  await refused('grant, the end at notAfter', oneHourOne, ctx('grant', { grantSeconds: toNotAfter }), new RegExp(`buildGrantDelegation: the grant's end must be after notAfter ${NOT_AFTER}, got ${NOT_AFTER}$`));
  await refused('grant, the end before notAfter', oneHourOne, ctx('grant', { grantSeconds: toNotAfter - 1 }), new RegExp(`buildGrantDelegation: the grant's end must be after notAfter ${NOT_AFTER}, got ${NOT_AFTER - 1}$`));
});

// Another DelegationManager: a stand-in address, not a deployed contract.
const OTHER_DELEGATION_MANAGER: Address = '0x00000000000000000000000000000000000000d1';

test("a signature by the owner's key over another DelegationManager's domain is refused as another signer; the rule passes", async () => {
  const key = fixtureKey('owner');
  for (const kind of ['approve', 'grant'] as const) {
    const rule = signed[kind];
    const otherDomain = await signDelegation({ privateKey: key, delegation: unsignedOf(rule), delegationManager: OTHER_DELEGATION_MANAGER, chainId: POLYGON_CHAIN_ID });
    const sameDomain = await signDelegation({ privateKey: key, delegation: unsignedOf(rule), delegationManager: environment.DelegationManager, chainId: POLYGON_CHAIN_ID });
    await refused(`${kind}, another DelegationManager's domain`, { ...rule, delegation: { ...rule.delegation, signature: otherDomain } }, ctx(kind), /was signed by 0x[0-9a-fA-F]{40}, not the owner/);
    await passes(`${kind}, the owner's key over this DelegationManager's domain`, { ...rule, delegation: { ...rule.delegation, signature: sameDomain } }, ctx(kind));
  }
});

test('an allowance and a stake cap that differ, 20,000 and 10,000, in one context: each rule passes with its own value; exchanged, each is refused', async () => {
  const approve20k = await signApproveRule({ account, owner: owner.address, worker: WORKER, amountUnits: UNEQUAL, nowSeconds: S });
  const both = { worker: WORKER, environment, nowSeconds: NOW, accountFor, grantSeconds: THIRTY_DAYS };
  const values = { ...both, allowanceUnits: UNEQUAL, stakeCapUnits: C };
  const exchanged = { ...both, allowanceUnits: C, stakeCapUnits: UNEQUAL };
  await passes('approve 20,000, the shared context', approve20k, { ...values, kind: 'approve' } as VerifySetupContext);
  await passes('grant 10,000, the shared context', grant, { ...values, kind: 'grant' } as VerifySetupContext);
  await refused('approve 20,000, the values exchanged', approve20k, { ...exchanged, kind: 'approve' } as VerifySetupContext, EXACT_CALLDATA_DIFFERS);
  await refused('grant 10,000, the values exchanged', grant, { ...exchanged, kind: 'grant' } as VerifySetupContext, EXACT_CALLDATA_DIFFERS);
});

test('parseRule and serializeRule take the four kinds, and refuse any other by name', () => {
  for (const rule of [approve, grant]) assert.doesNotThrow(() => parseRule(serializeRule(rule)));
  assert.throws(() => parseRule(JSON.stringify({ ...approve, kind: 'withdraw' })), /^Error: rule: kind must be top-up, bet, approve or grant, got "withdraw"$/);
  assert.throws(() => serializeRule({ ...approve, kind: 'withdraw' } as unknown as SignedRule), /^Error: serializeRule: kind must be top-up, bet, approve or grant, got "withdraw"$/);
});
