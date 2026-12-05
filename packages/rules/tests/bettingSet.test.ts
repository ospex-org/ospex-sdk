import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Address, Hex } from 'viem';
import { approveCalldata, grantCalldata } from '../src/delegation.js';
import { APPROVE_SELECTOR, BETTING_SET, BETTING_SET_ENTRY, GRANT_AND_REGISTER_SELECTOR, SIGNPOST } from '../src/protocol.js';

// The betting set's addresses and the setup calls' bytes, against setup.json: the addresses as the contracts'
// deployment record lists them, the bytes as Foundry's cast made them, neither by this package.

interface SetupVector {
  selectors: { label: string; selector: Hex }[];
  cases: { label: string; calldata: Hex }[];
  bettingSet: { signpost: Address; entry: number; contracts: { role: string; address: Address }[] };
}
const vector = JSON.parse(readFileSync(new URL('../vectors/setup.json', import.meta.url), 'utf8')) as SetupVector;
const calldata = (label: string): Hex => {
  const found = vector.cases.find((c) => c.label === label);
  assert.ok(found, `setup.json has "${label}"`);
  return found.calldata;
};
const selector = (label: string): Hex => {
  const found = vector.selectors.find((s) => s.label === label);
  assert.ok(found, `setup.json has the selector "${label}"`);
  return found.selector;
};

test("BETTING_SET is the vector's eight contracts, by role, in entry 2's order, each address exactly as recorded", () => {
  assert.deepEqual(
    Object.entries(BETTING_SET).map(([role, address]) => ({ role, address })),
    vector.bettingSet.contracts,
    'the eight roles and addresses, in order',
  );
});

test('the signpost and the entry are the vector\'s', () => {
  assert.equal(SIGNPOST, vector.bettingSet.signpost);
  assert.equal(BETTING_SET_ENTRY, vector.bettingSet.entry);
});

test('the selectors are the ones cast gives', () => {
  assert.equal(GRANT_AND_REGISTER_SELECTOR, selector('grantAgentAndRegisterCourier'));
  assert.equal(APPROVE_SELECTOR.toLowerCase(), selector('approve'));
});

test("the setup calls' calldata is the bytes cast gives, for the example and for another agent", () => {
  assert.equal(approveCalldata(10_000n), calldata('the approve'));
  assert.equal(grantCalldata('0x2222222222222222222222222222222222222222', 10_000n, 1_799_888_400), calldata('the grant'));
  assert.equal(grantCalldata('0x3333333333333333333333333333333333333333', 10_000n, 1_799_888_400), calldata('the grant, another agent'));
  assert.notEqual(calldata('the grant'), calldata('the grant, another agent'));
});
