# Changelog

All notable changes to `@ospex/rules` are recorded here. It is versioned and released on its own tag (`rules-v<ver>`), separately from `@ospex/sdk` and `@ospex/cli`.

## 0.3.0

Adds the two one-use permissions an Ospex account signs to set itself up on the betting set, and a strict check of each. The top-up and bet rules, and `verifyRule`'s answers for them, do not change.

- `BETTING_SET`: the eight contracts of the betting set, by role, as entry 2 (`BETTING_SET_ENTRY`) of the signpost (`SIGNPOST`) records them. It is frozen.
- `bettingSetupAbi` and `GRANT_AND_REGISTER_SELECTOR`: the matching contract's grant and courier functions, views and events.
- `buildApproveDelegation`, with `approveCalldata`: one call, `USDC.approve(positions, amount)`, value 0, used once, within its window.
- `buildGrantDelegation`, with `grantCalldata`: one call on the matching contract, `grantAgentAndRegisterCourier(delegate, stakeCap, endsAt, [], relay)`, value 0, used once, within its window. The agent is always the permission's delegate, the courier is always the betting set's relay, and the list of lines is empty. The grant ends `grantSeconds` after the signing second, which is the window's `notBefore` plus `CLOCK_SKEW_SECONDS`.
- `signApproveRule` and `signGrantRule` build and sign them as rules of kind `approve` and `grant`, with the top-up rule's window: from a minute before the signing time to an hour after it. `RuleKind` gains the two kinds, and the format stays `ospex-rule/1`. A `parseRule` from 0.2.0 or earlier refuses the new kinds.
- `verifySetupRule` checks an approve or grant rule. It checks what `verifyRule` checks, in the same order, then rebuilds the permission from the checker's own values, never the rule's: the account, the allowance, the worker as the agent, the stake cap, and the end from the window and `grantSeconds`. It refuses any difference in a caveat's enforcer, terms or args, or in the salt, and names it. The allowance and the stake cap must be exact, not ceilings. `nowSeconds` must be a whole number of seconds above 0, and the worker and the owner must be addresses, in any letter case; anything else is refused by name.
- `verifyRule` refuses a context of kind `approve` or `grant`, by name.
- `parseRule` and `serializeRule` take the four kinds and refuse any other, by name.
- A frozen test vector ships in the package, as `@ospex/rules/vectors/setup.json`: the selectors and an example's calldata, made by Foundry's `cast`, and the eight addresses with their source.

## 0.2.0

Adds the v3 order and the courier's stop. The top-up and bet rules do not change.

- The order: its ten fields (`OspexOrder`), its EIP-712 type (`ORDER_TYPE`, `ORDER_TYPES`) and domain (`orderDomain`: "Ospex", version "3", the chain and the matching contract), and `orderHash`, which equals the matching contract's `getOrderHash`.
- The courier's stop: `STOP_TYPES`, `stopDomain` ("Ospex Courier", version "1", the chain and the relay) and `stopDigest`, over the account and the order hashes in the order given.
- `packNonce` and `splitNonce`: the nonce's version (128 bits), grant (32 bits) and order number (96 bits).
- `signOrder` and `signStop` hand the caller's signer (`TypedDataSigner`) the typed data once, and return only a 65-byte signature with `v` 27 or 28 and `s` in the lower half of the curve's order, that recovers to the signer's address. An order whose nonce has grant 0 must be signed by its own account; that is checked before the signer is called.
- Every order, stop, nonce and domain field is checked for shape and range before it is hashed or signed, and every field or signature refusal raised by this package throws `OrderRefused`, naming the function, the field and the value. Live state (the account's version, a grant, the floor, the balance, an expiry still ahead) is not checked.
- The signer must implement `TypedDataSigner`; a missing `signTypedData` method throws `TypeError`, and exceptions from that method propagate.
- Frozen test vectors ship in the package, as `@ospex/rules/vectors/orders.json`, `stops.json` and `signatures.json`: order digests from the matching contract, stop digests from the courier, and signatures from a reference signer, each with its provenance.

## 0.1.0

First release.

- `signTopUpRule` builds and signs the top-up rule: one call, which the worker has an hour to make, setting the account's USDC allowance to PositionModule to `amount`, at most a caller-supplied cap. It sets the allowance rather than adding to it, and the allowance does not expire with the rule.
- `signBetRule` builds and signs the bet rule: repeated calls to `MatchingModule.matchCommitment` with no native value and no per-bet or per-day limit, for 30 days. The builder and `verifyRule` accept windows of up to 90 days.
- `verifyRule` refuses a rule unless it is in the `ospex-rule/1` format, its caveats match what the builder makes for the same parameters, it is signed by the account's owner, delegated to the given worker, and inside its window.
- `serializeRule` / `parseRule` carry a rule as text in the `ospex-rule/1` format.
