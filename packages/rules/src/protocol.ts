import { erc20Abi, getAbiItem, parseAbi, toFunctionSelector, type Address, type Hex } from 'viem';

export const POLYGON_CHAIN_ID = 137;
export const USDC_DECIMALS = 6;

// Addresses of record: the contracts repo's docs/DEPLOYMENT.md (current round).
export const USDC: Address = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';
export const MATCHING_MODULE: Address = '0x46Af20B6307Aa0Ec13de10EF58a02c5F1b5C9559';
/**
 * The spender the smart account approves. That allowance bounds the account's
 * stakes; a new market's creation fee is drawn through TreasuryModule instead.
 */
export const POSITION_MODULE: Address = '0x3C71fdB8ABF41487a512440e5ce6490158C26e56';
/**
 * Pulls the speculation-creation fee, which maker and taker split, on the first
 * fill of a new market only, when that fee is above zero. This package builds no
 * approval to it. It does not check what an account has approved to it before:
 * while the fee is above zero, an account whose allowance to it is zero, as a
 * new account's is, cannot pay its share, so it can take bets only in markets
 * that already exist.
 */
export const TREASURY_MODULE: Address = '0x07f357e67cc9B48D029b1E4C9B7F45569a2eB85C';

/** The public relay. `GET /v1/commitments/:hash` returns a quote's struct and signature. */
export const OSPEX_API_URL = 'https://api.ospex.org';

export const matchingModuleAbi = parseAbi([
  'struct OspexCommitment { address maker; uint256 contestId; address scorer; int32 lineTicks; uint8 positionType; uint16 oddsTick; uint256 riskAmount; uint256 nonce; uint256 expiry; }',
  'function matchCommitment(OspexCommitment commitment, bytes signature, uint256 takerDesiredRisk)',
  'event CommitmentMatched(bytes32 indexed commitmentHash, address indexed maker, address indexed taker, uint256 contestId, uint256 speculationId, address scorer, int32 lineTicks, uint8 makerPositionType, uint16 oddsTick, uint256 makerRisk, uint256 takerRisk, uint256 commitmentRiskAmount, uint256 nonce, uint256 expiry)',
]);

/**
 * The only method the bet rule permits. Derived from the ABI above
 * so the two cannot drift; tests pin it to the value the contracts repo's
 * build artifact reports.
 */
export const MATCH_COMMITMENT_SELECTOR: Hex = toFunctionSelector(
  getAbiItem({ abi: matchingModuleAbi, name: 'matchCommitment' }),
);

/** ERC-20 approve(address,uint256): the only method the top-up rule permits. */
export const APPROVE_SELECTOR: Hex = toFunctionSelector(getAbiItem({ abi: erc20Abi, name: 'approve' }));

/** EIP-712 domain and type of a maker's commitment, as MatchingModule hashes it. */
export const COMMITMENT_DOMAIN = {
  name: 'Ospex',
  version: '1',
  chainId: POLYGON_CHAIN_ID,
  verifyingContract: MATCHING_MODULE,
} as const;

export const COMMITMENT_TYPES = {
  OspexCommitment: [
    { name: 'maker', type: 'address' },
    { name: 'contestId', type: 'uint256' },
    { name: 'scorer', type: 'address' },
    { name: 'lineTicks', type: 'int32' },
    { name: 'positionType', type: 'uint8' },
    { name: 'oddsTick', type: 'uint16' },
    { name: 'riskAmount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
  ],
} as const;

/**
 * Errors a redemption can revert with, for reading a failed simulation. Written
 * from the contracts' sources; `Error(string)` (the enforcers' and USDC's
 * require messages) is decoded by viem without an entry here.
 */
export const revertErrorsAbi = parseAbi([
  // MatchingModule
  'error MatchingModule__InvalidSignature()',
  'error MatchingModule__OddsOutOfRange(uint16 oddsTick)',
  'error MatchingModule__CommitmentExpired()',
  'error MatchingModule__NonceTooLow()',
  'error MatchingModule__CommitmentCancelled()',
  'error MatchingModule__InvalidLotSize()',
  'error MatchingModule__InvalidMakerAddress()',
  'error MatchingModule__InvalidTakerDesiredRisk()',
  'error MatchingModule__InvalidFillMakerRisk()',
  'error MatchingModule__CommitmentFullyFilled()',
  'error MatchingModule__ContestAlreadyScored()',
  'error MatchingModule__ContestPastCooldown()',
  'error MatchingModule__LineTicksOutOfRange(int32 lineTicks)',
  // DelegationManager / DeleGator
  'error CannotUseADisabledDelegation()',
  'error InvalidAuthority()',
  'error InvalidDelegate()',
  'error InvalidDelegator()',
  'error InvalidEOASignature()',
  'error InvalidERC1271Signature()',
  'error EmptySignature()',
  'error BatchDataLengthMismatch()',
  'error EnforcedPause()',
  'error NotDelegationManager()',
  'error UnsupportedCallType(bytes1 callType)',
  'error UnsupportedExecType(bytes1 execType)',
  // OpenZeppelin SafeERC20
  'error SafeERC20FailedOperation(address token)',
]);

/**
 * The betting set: the eight contracts of the current round, in the order
 * entry 2 of the signpost records them, and as the contracts repo's
 * docs/DEPLOYMENT.md lists them. Frozen, so no caller can change a spender or a
 * target that this package's builders read.
 */
export const BETTING_SET: Readonly<{
  core: Address;
  markets: Address;
  positions: Address;
  matching: Address;
  moneylineScorer: Address;
  spreadScorer: Address;
  totalScorer: Address;
  relay: Address;
}> = Object.freeze({
  core: '0xC6AF9A48d56E2E58cD6331Cf0D665aBDdc99ffC1',
  markets: '0xc1Ba7Fa900974f806051CBa9F9047a53a18b9A62',
  positions: '0x305bD997C2F9780Ed2cb46Ab7d46A7cEdC545aca',
  matching: '0x313A01816Be4c56537B054FD7343145030AC0Ce2',
  moneylineScorer: '0x04cd55E6B929DE48F2CE29CeeD1D86C3920bC0bC',
  spreadScorer: '0x25aF853CC156722D8df37832C8968C7170e6e48A',
  totalScorer: '0x7F3941756F1333385782bbFfFdB360836E576cd6',
  relay: '0x65b448b2664b3a4bF0233254e9Ab30485Efcc7fc',
});

/** The signpost: the on-chain record of each set of contracts. */
export const SIGNPOST: Address = '0x6A487d62aA9D803cF465F3d8fcF363d6cEb1602A';

/** The signpost's entry for the betting set above. */
export const BETTING_SET_ENTRY = 2;

/**
 * What an account calls on the betting set's matching contract to set itself
 * up, and what a reader checks afterwards. Copied by signature from the
 * matching contract's source.
 */
export const bettingSetupAbi = parseAbi([
  'struct Line { uint256 gameId; address scorer; int32 lineTicks; }',
  'function grantAgentAndRegisterCourier(address agent, uint256 stakeCap, uint64 endsAt, Line[] lines, address courier) returns (uint32 number)',
  'function grantAgent(address agent, uint256 stakeCap, uint64 endsAt, Line[] lines) returns (uint32 number)',
  'function registerCourier(address courier)',
  'function getGrant(address account, uint32 number) view returns (address agent, uint64 endsAt, uint256 stakeCap, uint16 lineCount)',
  'function s_grantCount(address account) view returns (uint32)',
  'function s_currentGrant(address account) view returns (uint32)',
  'function isCourier(address account, address courier) view returns (bool)',
  'event AgentGranted(address indexed account, address indexed agent, uint32 number, uint256 stakeCap, uint64 endsAt, Line[] lines)',
  'event CourierRegistered(address indexed account, address indexed courier)',
]);

/** grantAgentAndRegisterCourier: the only method the grant permission permits. */
export const GRANT_AND_REGISTER_SELECTOR: Hex = toFunctionSelector(
  getAbiItem({ abi: bettingSetupAbi, name: 'grantAgentAndRegisterCourier' }),
);
