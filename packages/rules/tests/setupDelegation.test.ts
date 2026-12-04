import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { getSmartAccountsEnvironment } from '@metamask/smart-accounts-kit';
import { decodeFunctionData, erc20Abi, type Address, type Hex } from 'viem';
import {
  ANY_DELEGATE,
  CLOCK_SKEW_SECONDS,
  approveCalldata,
  buildApproveDelegation,
  buildGrantDelegation,
  grantCalldata,
  type ApproveDelegationArgs,
  type GrantDelegationArgs,
} from '../src/delegation.js';
import { BETTING_SET, GRANT_AND_REGISTER_SELECTOR, USDC, bettingSetupAbi } from '../src/protocol.js';

const environment = getSmartAccountsEnvironment(137);

// Two arbitrary, distinct addresses. Not keys, not wallets.
const ACCOUNT: Address = '0x1111111111111111111111111111111111111111';
const WORKER: Address = '0x2222222222222222222222222222222222222222';
const OTHER: Address = '0x3333333333333333333333333333333333333333';

// The example, as frozen literals: signed at S = 1797296400, the window a minute before S to an hour after it,
// the grant ending thirty days after S, an allowance and a cap of 10,000 units each.
const S = 1_797_296_400;
const NOT_BEFORE = 1_797_296_340;
const NOT_AFTER = 1_797_300_000;
const THIRTY_DAYS = 2_592_000;
const ENDS_AT = 1_799_888_400;
const A = 10_000n;
const C = 10_000n;
// An allowance unequal to the stake cap C, so a value read from the wrong one is caught.
const ALLOWANCE_ABOVE_C = 20_000n;
// The builders' salt. They set none, so the Kit's default is theirs: one fixed value.
const BUILDERS_SALT = '0x00';

// Made by Foundry's cast, independent of viem, which the package uses, and frozen in vectors/setup.json with each
// command beside its output.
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
const APPROVE_SIG = fromVector(vector.selectors, 'approve').selector;
const GRANT_SIG = fromVector(vector.selectors, 'grantAgentAndRegisterCourier').selector;
const APPROVE_CALLDATA = fromVector(vector.cases, 'the approve').calldata;
const GRANT_CALLDATA = fromVector(vector.cases, 'the grant').calldata;
const GRANT_CALLDATA_OTHER = fromVector(vector.cases, 'the grant, another agent').calldata;

const UINT256_MAX = 2n ** 256n - 1n;

function approveArgs(over: Partial<ApproveDelegationArgs> = {}): ApproveDelegationArgs {
  return { environment, from: ACCOUNT, to: WORKER, notBefore: NOT_BEFORE, notAfter: NOT_AFTER, amountUnits: A, ...over };
}

function grantArgs(over: Partial<GrantDelegationArgs> = {}): GrantDelegationArgs {
  return {
    environment,
    from: ACCOUNT,
    to: WORKER,
    notBefore: NOT_BEFORE,
    notAfter: NOT_AFTER,
    stakeCapUnits: C,
    grantSeconds: THIRTY_DAYS,
    ...over,
  };
}

function enforcer(name: string): Hex {
  const address = environment.caveatEnforcers[name];
  assert.ok(address, `environment has no ${name}`);
  return address;
}

// Terms layouts, as the enforcer contracts read them: targets are packed 20-byte addresses, methods packed
// 4-byte selectors, valueLte one uint256, exact calldata the calldata itself, limited calls one uint256, and
// timestamp (uint128 after, uint128 before).
const strip = (hex: Hex): string => hex.slice(2).toLowerCase();
const word = (n: bigint): string => n.toString(16).padStart(64, '0');

type Built = ReturnType<typeof buildApproveDelegation>;

function caveatFor(delegation: Built, name: string) {
  const matches = delegation.caveats.filter((c) => c.enforcer.toLowerCase() === enforcer(name).toLowerCase());
  assert.equal(matches.length, 1, `expected exactly one ${name} caveat, got ${matches.length}`);
  const [only] = matches;
  assert.ok(only);
  return only;
}

const SIX = [
  'AllowedTargetsEnforcer',
  'AllowedMethodsEnforcer',
  'ValueLteEnforcer',
  'ExactCalldataEnforcer',
  'LimitedCallsEnforcer',
  'TimestampEnforcer',
];

function namesOf(delegation: Built): string[] {
  const byAddress = new Map(Object.entries(environment.caveatEnforcers).map(([n, a]) => [a.toLowerCase(), n]));
  return delegation.caveats.map((c) => byAddress.get(c.enforcer.toLowerCase()) ?? `unknown ${c.enforcer}`);
}

function checkShape(d: Built, target: Address, selector: string, calldata: Hex) {
  assert.equal(d.delegator.toLowerCase(), ACCOUNT);
  assert.equal(d.delegate.toLowerCase(), WORKER);
  assert.equal(d.authority, `0x${'f'.repeat(64)}`, 'a root delegation');
  assert.equal(d.signature, '0x', 'unsigned: signing is a separate step');
  assert.equal(d.salt, BUILDERS_SALT, "the builders' salt, the Kit's default 0x00");
  assert.equal(strip(caveatFor(d, 'AllowedTargetsEnforcer').terms), strip(target));
  assert.equal(strip(caveatFor(d, 'AllowedMethodsEnforcer').terms), strip(selector as Hex));
  assert.equal(strip(caveatFor(d, 'ValueLteEnforcer').terms), word(0n));
  assert.equal(strip(caveatFor(d, 'ExactCalldataEnforcer').terms), strip(calldata));
  assert.equal(strip(caveatFor(d, 'LimitedCallsEnforcer').terms), word(1n), 'used once');
  const window = strip(caveatFor(d, 'TimestampEnforcer').terms);
  assert.equal(window.length, 64);
  assert.equal(BigInt(`0x${window.slice(0, 32)}`), BigInt(NOT_BEFORE));
  assert.equal(BigInt(`0x${window.slice(32)}`), BigInt(NOT_AFTER));
  // The Kit fills every caveat's args with 0x00; args are not signed, and a checker compares them.
  for (const c of d.caveats) assert.equal(c.args, '0x00', 'each caveat carries the args the Kit gives, 0x00');
  assert.deepEqual([...namesOf(d)].sort(), [...SIX].sort(), 'exactly the six enforcers, nothing else granted');
  assert.deepEqual(namesOf(d), SIX, 'the six enforcers, in the order the builder gives them');
}

test("the example's clock: a minute before S to an hour after it, 3,660 seconds; the end thirty days after S", () => {
  assert.equal(NOT_BEFORE, S - 60);
  assert.equal(NOT_AFTER, S + 3_600);
  assert.equal(NOT_AFTER - NOT_BEFORE, 3_660);
  assert.equal(ENDS_AT, S + 30 * 86_400);
  assert.equal(CLOCK_SKEW_SECONDS, 60);
});

test('the selectors are the ones cast gives', () => {
  assert.equal(GRANT_AND_REGISTER_SELECTOR, GRANT_SIG);
  assert.equal(strip(APPROVE_CALLDATA).slice(0, 8), strip(APPROVE_SIG));
  assert.equal(strip(GRANT_CALLDATA).slice(0, 8), strip(GRANT_SIG));
});

test('the approve permission: USDC, approve, value 0, exactly approve(positions, A), once, inside the window', () => {
  assert.equal(approveCalldata(A), APPROVE_CALLDATA);
  const d = buildApproveDelegation(approveArgs());
  checkShape(d, USDC, APPROVE_SIG, APPROVE_CALLDATA);
});

test('the grant permission: matching, the one method, value 0, exactly the call with the delegate, C, E, no lines and the relay, once, inside the window', () => {
  assert.equal(grantCalldata(WORKER, C, ENDS_AT), GRANT_CALLDATA);
  const d = buildGrantDelegation(grantArgs());
  checkShape(d, BETTING_SET.matching, GRANT_SIG, GRANT_CALLDATA);
});

test("the grant's agent is always the delegate, its courier always the relay, its list always empty", () => {
  const other = buildGrantDelegation(grantArgs({ to: OTHER }));
  const calldata = caveatFor(other, 'ExactCalldataEnforcer').terms;
  assert.equal(calldata.toLowerCase(), GRANT_CALLDATA_OTHER);
  const decoded = decodeFunctionData({ abi: bettingSetupAbi, data: calldata });
  assert.equal(decoded.functionName, 'grantAgentAndRegisterCourier');
  const [agent, stakeCap, endsAt, lines, courier] = decoded.args as readonly [Address, bigint, bigint, readonly unknown[], Address];
  assert.equal(agent.toLowerCase(), OTHER);
  assert.equal(stakeCap, C);
  assert.equal(endsAt, BigInt(ENDS_AT));
  assert.deepEqual(lines, []);
  assert.equal(courier.toLowerCase(), BETTING_SET.relay.toLowerCase());
});

test("the approve's spender is always the betting set's positions contract", () => {
  const decoded = decodeFunctionData({
    abi: [{ type: 'function', name: 'approve', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' }],
    data: approveCalldata(7n),
  });
  const [spender, amount] = decoded.args as readonly [Address, bigint];
  assert.equal(spender.toLowerCase(), BETTING_SET.positions.toLowerCase());
  assert.equal(amount, 7n);
});

test('the betting set is frozen: no caller can change a spender or a target the builders read', () => {
  assert.equal(Object.isFrozen(BETTING_SET), true);
  assert.throws(() => {
    (BETTING_SET as { positions: Address }).positions = OTHER;
  }, TypeError);
  assert.equal(BETTING_SET.positions, '0x305bD997C2F9780Ed2cb46Ab7d46A7cEdC545aca');
});

// Each refusal is paired with an acceptance a hair away, so a builder that refuses everything cannot pass.

test('a window of exactly 3,660 seconds is accepted; one second more is refused, with the values', () => {
  for (const build of [
    (nb: number, na: number) => buildApproveDelegation(approveArgs({ notBefore: nb, notAfter: na })),
    (nb: number, na: number) => buildGrantDelegation(grantArgs({ notBefore: nb, notAfter: na })),
  ]) {
    assert.doesNotThrow(() => build(NOT_BEFORE, NOT_BEFORE + 3_660));
    assert.throws(() => build(NOT_BEFORE, NOT_BEFORE + 3_661), (e: Error) => {
      assert.match(e.message, /window exceeds 3660 seconds/);
      assert.match(e.message, new RegExp(`notBefore ${NOT_BEFORE}, notAfter ${NOT_BEFORE + 3_661}`));
      return true;
    });
  }
});

test('an inverted, zero or fractional window is refused; the smallest valid window is accepted', () => {
  for (const build of [
    (o: { notBefore?: number; notAfter?: number }) => buildApproveDelegation(approveArgs(o)),
    (o: { notBefore?: number; notAfter?: number }) =>
      buildGrantDelegation(grantArgs({ ...o, grantSeconds: 4_000 })),
  ]) {
    assert.throws(() => build({ notAfter: NOT_BEFORE }), /after notBefore/);
    assert.throws(() => build({ notAfter: NOT_BEFORE - 1 }), /after notBefore/);
    assert.throws(() => build({ notBefore: 0 }), /positive unix seconds/);
    assert.throws(() => build({ notAfter: 0 }), /positive unix seconds/);
    assert.throws(() => build({ notAfter: Number.NaN }), /positive unix seconds/);
    assert.throws(() => build({ notBefore: NOT_BEFORE + 0.5 }), /positive unix seconds/);
    assert.doesNotThrow(() => build({ notAfter: NOT_BEFORE + 1 }));
  }
});

test('a notBefore and notAfter above the safe-integer range are refused by name, with the values; the example pair is accepted', () => {
  const big = Number.MAX_SAFE_INTEGER + 1;
  const width = NOT_AFTER - NOT_BEFORE;
  const builds: [string, (nb: number, na: number) => unknown][] = [
    ['buildApproveDelegation', (nb, na) => buildApproveDelegation(approveArgs({ notBefore: nb, notAfter: na }))],
    ['buildGrantDelegation', (nb, na) => buildGrantDelegation(grantArgs({ notBefore: nb, notAfter: na }))],
  ];
  for (const [fn, build] of builds) {
    assert.throws(() => build(big, big + width), (e: Error) => {
      assert.equal(e.message, `${fn}: notBefore must be a positive whole number of seconds, got ${big} (from ${ACCOUNT}, to ${WORKER}, notBefore ${big}, notAfter ${big + width})`);
      return true;
    }, `${fn}: MAX_SAFE_INTEGER + 1 is refused by name`);
    assert.throws(() => build(big - width, big), (e: Error) => {
      assert.equal(e.message, `${fn}: notAfter must be a positive whole number of seconds, got ${big} (from ${ACCOUNT}, to ${WORKER}, notBefore ${big - width}, notAfter ${big})`);
      return true;
    }, `${fn}: a safe notBefore with a notAfter above the range is refused by name`);
    assert.doesNotThrow(() => build(NOT_BEFORE, NOT_AFTER), `${fn}: the example's safe pair is accepted`);
  }
});

test('an allowance and a stake cap that differ, 20,000 and 10,000: the approve pins 20,000, the grant 10,000', () => {
  const approve = buildApproveDelegation(approveArgs({ amountUnits: ALLOWANCE_ABOVE_C }));
  const grant = buildGrantDelegation(grantArgs({ stakeCapUnits: C }));
  const approved = decodeFunctionData({ abi: erc20Abi, data: caveatFor(approve, 'ExactCalldataEnforcer').terms });
  assert.equal(approved.functionName, 'approve');
  assert.equal(approved.args[0].toLowerCase(), BETTING_SET.positions.toLowerCase());
  assert.equal(approved.args[1], ALLOWANCE_ABOVE_C, 'the approve pins the allowance, 20,000');
  const granted = decodeFunctionData({ abi: bettingSetupAbi, data: caveatFor(grant, 'ExactCalldataEnforcer').terms });
  assert.equal(granted.functionName, 'grantAgentAndRegisterCourier');
  assert.equal(granted.args[1], C, 'the grant pins the stake cap, 10,000');
});

test('an open delegation and a self-delegation are refused; a distinct delegate is accepted', () => {
  assert.throws(() => buildApproveDelegation(approveArgs({ to: ANY_DELEGATE })), /open delegation/);
  assert.throws(() => buildApproveDelegation(approveArgs({ to: ACCOUNT })), /must not be the granting account/);
  assert.throws(() => buildGrantDelegation(grantArgs({ to: ANY_DELEGATE })), /open delegation/);
  assert.throws(() => buildGrantDelegation(grantArgs({ to: ACCOUNT })), /must not be the granting account/);
  assert.throws(() => buildGrantDelegation(grantArgs({ to: 'not an address' as Address })), /must be addresses/);
  assert.doesNotThrow(() => buildApproveDelegation(approveArgs({ to: OTHER })));
  assert.doesNotThrow(() => buildGrantDelegation(grantArgs({ to: OTHER })));
});

test('an amount or a cap of 0, of 2^256, or not a bigint is refused with its value; 1 and 2^256 - 1 are accepted', () => {
  const cases: [string, (u: unknown) => unknown][] = [
    ['buildApproveDelegation', (u) => buildApproveDelegation(approveArgs({ amountUnits: u as bigint }))],
    ['buildGrantDelegation', (u) => buildGrantDelegation(grantArgs({ stakeCapUnits: u as bigint }))],
    ['approveCalldata', (u) => approveCalldata(u as bigint)],
    ['grantCalldata', (u) => grantCalldata(WORKER, u as bigint, ENDS_AT)],
  ];
  for (const [fn, build] of cases) {
    for (const bad of [0n, -1n, UINT256_MAX + 1n, 10_000, '10000']) {
      assert.throws(() => build(bad), (e: Error) => {
        assert.ok(e.message.startsWith(`${fn}: `), e.message);
        assert.ok(e.message.endsWith(`got ${String(bad)}`), e.message);
        return true;
      });
    }
    assert.doesNotThrow(() => build(1n));
    assert.doesNotThrow(() => build(UINT256_MAX));
  }
});

test('an end at notAfter is refused, with the values; one second later is accepted', () => {
  const atNotAfter = NOT_AFTER - NOT_BEFORE - CLOCK_SKEW_SECONDS;
  assert.throws(() => buildGrantDelegation(grantArgs({ grantSeconds: atNotAfter })), (e: Error) => {
    assert.equal(e.message, `buildGrantDelegation: the grant's end must be after notAfter ${NOT_AFTER}, got ${NOT_AFTER}`);
    return true;
  });
  const d = buildGrantDelegation(grantArgs({ grantSeconds: atNotAfter + 1 }));
  const decoded = decodeFunctionData({ abi: bettingSetupAbi, data: caveatFor(d, 'ExactCalldataEnforcer').terms });
  assert.equal(decoded.args[2], BigInt(NOT_AFTER + 1));
});

test('grantSeconds of 0, negative, fractional, unsafe or not a number is refused with its value; 1 is accepted where the end clears notAfter', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '2592000']) {
    assert.throws(() => buildGrantDelegation(grantArgs({ grantSeconds: bad as number })), (e: Error) => {
      assert.equal(e.message, `buildGrantDelegation: grantSeconds must be a positive whole number of seconds, got ${String(bad)}`);
      return true;
    });
  }
  // A one-second grant clears notAfter only with a window that ends at the signing second.
  assert.doesNotThrow(() =>
    buildGrantDelegation(grantArgs({ notAfter: NOT_BEFORE + CLOCK_SKEW_SECONDS, grantSeconds: 1 })),
  );
});

test('grantCalldata refuses an agent that is not an address and an end that is not whole seconds; the example is accepted', () => {
  assert.throws(() => grantCalldata('0x1234' as Address, C, ENDS_AT), /grantCalldata: the agent must be an address, got 0x1234/);
  assert.throws(() => grantCalldata(WORKER, C, 0), /grantCalldata: the end must be a positive whole number of seconds, got 0/);
  assert.throws(() => grantCalldata(WORKER, C, ENDS_AT + 0.5), /got 1799888400.5/);
  assert.equal(grantCalldata(WORKER, C, ENDS_AT), GRANT_CALLDATA);
});

test('the window comes from the inputs alone: the same inputs build the same permission', () => {
  assert.deepEqual(buildApproveDelegation(approveArgs()), buildApproveDelegation(approveArgs()));
  assert.deepEqual(buildGrantDelegation(grantArgs()), buildGrantDelegation(grantArgs()));
  assert.notDeepEqual(buildGrantDelegation(grantArgs()), buildGrantDelegation(grantArgs({ grantSeconds: THIRTY_DAYS + 1 })));
});
