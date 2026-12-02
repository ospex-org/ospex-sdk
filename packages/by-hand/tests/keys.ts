// The test keys and the test password. None of them is real.

import { keccak256, toBytes, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

// made up: the keccak256 of the label beside it; it holds nothing on any chain
export const MAKER_KEY: Hex = keccak256(toBytes('ospex by-hand fixture maker'));
// made up: the keccak256 of the label beside it; it holds nothing on any chain
export const BETTOR_KEY: Hex = keccak256(toBytes('ospex by-hand fixture bettor'));
// made up: the keccak256 of the label beside it; it holds nothing on any chain
export const STRANGER_KEY: Hex = keccak256(toBytes('ospex by-hand fixture stranger'));

export const MAKER = privateKeyToAccount(MAKER_KEY);
export const BETTOR = privateKeyToAccount(BETTOR_KEY);
export const STRANGER = privateKeyToAccount(STRANGER_KEY);

/** made up: the test keystores' password */
export const PASSWORD = 'a-made-up-password-for-tests';
