// Every sentence the tool prints, one constant or function each, named by its row id. Nothing else is printed:
// render.ts fills these from checked values only.

// ── Arguments and settings ──────────────────────────────────────────────

export const A1 = (name: string): string => `${name} is not set. Set it in this window, then run this again.`;
export const A2 = (name: string): string => `${name} must be an https address, or an http address on this machine.`;
export const A3 = 'The price must be American odds from -10000 to -100 or from +100 to +10000, such as -110 or +150.';
export const A3d = 'With --odds decimal, the price must be decimal odds from 1.01 to 101.00 with at most two places, such as 1.91 or 2.50.';
export const A4 = 'The stake must be USDC in steps of 0.0001, above zero, such as 0.01.';
export const A5 = '--team must be home or away.';
export const A6 = "--game must be a game's number on the games set, such as 12.";
export const A7 = "A label is a keystore's file name: letters, digits and hyphens.";
export const A8 = "Commands: setup, quote, bet, record, stop. The package's README shows each one.";
export const A9 = '--odds must be american or decimal.';
export const A10 = "Commands: setup, quote, bet, record, stop, settle, claim. The package's README shows each one.";

// ── Unlock ──────────────────────────────────────────────────────────────

/** The password prompt. It goes to stderr, and ends without a line break. */
export const U1 = (label: string): string => `Password for ${label} (it does not show as you type): `;
export const U2 = (label: string): string => `That password does not open ${label}. Type it again, or press Ctrl+C to stop.`;
export const U3 = 'This needs a window that can hide your typing. Run it in PowerShell. Nothing was signed.';
export const U4 = (label: string, address: string): string => `${label} is ${address}.`;
export const U5 = (label: string): string => `There is no keystore named ${label} in the keystores folder. Check the name. Nothing was signed.`;
export const U6 = (label: string): string => `${label} is not a keystore this tool can open. Nothing was signed.`;

// ── The set ─────────────────────────────────────────────────────────────

export const G1 = (status: 'building' | 'live', block: string): string =>
  `The betting set: entry 2 on the signpost (${status}), read at block ${block}. Every contract's code matches the entry.`;
export const G2 = 'The courier serves the same set.';
export const G3 = (id: string): string => `The node is on chain ${id}, not Polygon (137). Check POLYGON_RPC_URL. Nothing was signed.`;

// ── Faults ──────────────────────────────────────────────────────────────

export const X1 = (check: string): string => `The betting set does not match its signpost entry: ${check}. Do not use it; report it. Nothing was signed.`;
export const X2 = (field: string, theirs: string, ours: string): string =>
  `The courier serves another set: its ${field} is ${theirs}, the signpost's is ${ours}. Check OSPEX_COURIER_URL. Nothing was posted.`;
export const X3 = (method: string): string => `The node did not give a usable answer to ${method} after two requests. Stopped; nothing more will be signed.`;
export const X3b = (route: string): string => `The courier did not give a usable answer to ${route} after two requests. Stopped reading.`;
export const X3bRead = (hash: string): string => `Read the same record before signing again: ospex-by-hand record ${hash}`;
export const X4 = (ours: string): string => `The courier's record does not match this order's hash or fields. Do not sign again. Read its record: ospex-by-hand record ${ours}`;
export const X5 = (block: string, filled: string): string => `Final block ${block}: the refused bet shows ${filled} USDC filled. That contradicts its refusal. Do not sign again; report it.`;
export const X6 = (route: string): string => `The courier's answer to ${route} is not one this tool can read. Nothing more will be signed.`;
export const X6Read = (hash: string): string => `Read the record before signing again: ospex-by-hand record ${hash}`;
export const X7 = "The signature failed this tool's format or account check. Nothing was posted in this attempt. Report it.";
export const X8 = (theirs: string, ours: string): string => `The matching contract's hash, ${theirs}, is not this tool's, ${ours}. Nothing was posted in this attempt. Report it.`;
export const X9 = 'The fields to post do not match the fields shown and signed. Nothing was posted in this attempt. Report it.';
export const X10 = 'The courier returned text this tool will not display. Only its checked record fields are shown.';
export const E1 = 'This tool stopped on something it does not expect. Nothing more will be signed. Report it.';
/** E1's order line, also appended to X3 once an order signature exists. */
export const E1Order = (hash: string): string => `Read its record before signing again: ospex-by-hand record ${hash}`;
/** E1's transaction line, also appended to X3 once a set-up send was attempted. */
export const E1Transaction = (hash: string): string => `Transaction ${hash} may still land. Reconcile it before any new send.`;

// ── The game and the account ────────────────────────────────────────────

export const K1 = (id: string): string => `Game ${id} is not on the games set. Check its number. Nothing more will be signed.`;
export const K2 = (id: string): string => `Game ${id} has no start time on the chain yet. Choose another game, or wait for its start time. Nothing more will be signed.`;
export const K3 = (id: string, time: string): string =>
  `Game ${id} has reached the quote's last usable signing block before its start time, ${time}. Choose a later game. Nothing more will be signed.`;
export const K3b = (id: string, time: string): string =>
  `Game ${id} has reached the last usable signing block before bets close at ${time}. Choose another game. Nothing more will be signed.`;
export const K4 = (id: string): string => `Game ${id} has ended. Choose another game. Nothing more will be signed.`;
export const K5 = (label: string): string => `${label} has not registered the relay. Run setup first. Nothing more will be signed.`;
export const K6 = (label: string, balance: string, allowance: string, stake: string): string =>
  `${label} holds ${balance} USDC and allows the positions contract ${allowance} USDC; this needs ${stake}. Review the balance and allowance before another signing attempt. Nothing more will be signed.`;
export const K7 = (cap: string): string => `Bets are capped at ${cap} USDC until the cap is lifted. Bet ${cap} USDC or less. Nothing more will be signed.`;
export const K8 = (team: string, typed: string, best: string, type: string): string =>
  `No quote among the book pages read meets ${team} at ${typed}. The best price in those pages is ${best}; to take it, type --price ${type}. Read the book again, or change the price. Nothing more will be signed.`;
export const K8b = (team: string): string => `The book pages read hold no quote that offers ${team}. Read the book again later. Nothing more will be signed.`;

// ── The quote ───────────────────────────────────────────────────────────

export const Q1 = 'THE QUOTE';
export const Q2 = (id: string, league: string, away: string, home: string): string => `Game ${id}, ${league}: ${away} (away) at ${home} (home).`;
export const Q3 = (time: string): string => `Start time on the chain: ${time}.`;
export const Q4 = (team: string, side: 'home' | 'away', price: string): string => `This quote offers a bettor ${team} (${side}) at ${price}.`;
export const Q5 = (asked: string, tick: string, price: string): string => `You asked for ${asked}. The quote's step is ${tick}; a bettor's price there, rounded down, is ${price}.`;
export const Q6 = (label: string, team: string, side: 'home' | 'away', price: string): string => `If it fills, ${label} holds ${team} (${side}) at ${price}.`;
export const Q7 = (stake: string, win: string, team: string): string => `Stake: ${stake} USDC. Filled in full, it wins ${win} USDC if the ${team} win.`;
export const Q8 = (time: string): string => `It ends at that start time, ${time}. No minimum fill.`;
export const Q10 = 'Type yes to sign this quote and post it. Anything else stops.';
export const Q11 = 'Stopped. Nothing more will be signed.';
export const Q12 = (label: string): string => `Signed. The signature is ${label}'s.`;
export const Q13 = (hash: string): string => `The matching contract's hash is the same: ${hash}.`;
export const Q14 = 'Posted. The courier answered 201 and recorded the quote as resting.';
export const Q15 = (state: string): string => `The courier had this order already. Its record: ${state}.`;
export const Q16 = (code: string): string => `The courier refused the quote: ${code}.`;
export const Q17 = (block: string, remaining: string, payable: string): string => `On the book at block ${block}: ${remaining} USDC left, ${payable} USDC payable.`;
export const Q18 = (hash: string): string => `To read it again: ospex-by-hand record ${hash}`;
export const Q19 = (block: string, hash: string): string => `The quote is not on the book's page read at block ${block}. Read it again: ospex-by-hand record ${hash}`;
export const Q20 = (hash: string): string => `The courier's answer did not arrive. The quote may be on record. Read its record: ospex-by-hand record ${hash}`;

// ── The bet ─────────────────────────────────────────────────────────────

export const B1 = 'THE BET';
export const B2 = (team: string, side: 'home' | 'away', typed: string): string => `Bet: ${team} (${side}). You typed ${typed}.`;
export const B3 = (stake: string, label: string): string => `Stake: ${stake} USDC, from ${label}.`;
export const B4 = (block: string, price: string, payable: string): string => `On the book at block ${block}: the best quote is ${price}, with ${payable} USDC payable.`;
export const B20 = (price: string): string => `You take: ${price}`;
export const B21 = (price: string): string => `Never worse than: ${price}`;
export const B5 = (filled: string, win: string, team: string): string => `Book arithmetic estimates that ${filled} USDC of the stake can fill, to win ${win} USDC if the ${team} win.`;
export const B5Rest = (rest: string): string => `${rest} USDC is left by this estimate.`;
export const B6 = "The courier's checks decide the fill. This estimate uses the pages read and is not a fill guarantee.";
export const B7 = 'It ends 30 seconds after the chain block read after your yes. No minimum fill.';
export const B7fNonce = "set after yes (grant 0; current version; order number: the larger of the current floor and the new block's time)";
export const B7fExpiry = "set after yes: the new block's time plus 30 seconds";
export const B8 = 'Type yes to sign this bet and post it. Anything else stops.';
export const B9 = (block: string, time: string, end: string, expiry: string): string => `Built at block ${block}, whose time is ${time}. It ends at ${end} (${expiry}).`;
export const B10Queued = 'Posted. The courier answered 202: the bet is queued.';
export const B10Had = (state: string): string => `The courier had this bet already. Its record: ${state}.`;
export const B11 = (time: string, state: string): string => `${time}  ${state}.`;
export const B11Queued = (time: string, turn: 'waiting its turn' | 'being checked' | 'being signed and handed to the chain'): string => `${time}  queued: ${turn}.`;
export const B12 = (state: string): string => `The bet's record has ended: ${state}.`;
export const B13Code = (code: string): string => `The courier refused the bet: ${code}.`;
export const B13State = (state: string): string => `The bet's record: ${state}.`;
export const B13Proof = 'This answer alone is not proof that nothing was sent. No new bet will be signed without the refusal and final-chain checks.';
export const B14 = (time: string): string => `Waiting for a final block at or past its end, ${time}, before a new bet.`;
export const B15 = (block: string, time: string, filled: string): string => `Final block ${block}, at ${time}: the refused bet filled ${filled} USDC. It cannot fill now.`;
export const B16 = 'Type yes to sign a new bet with the same team, price and stake, and a new 30 seconds. Anything else stops.';
export const B17 = (hash: string): string => `The courier's answer did not arrive. The bet may be on record. Do not sign another bet. Read its record: ospex-by-hand record ${hash}`;
export const B18 = (hash: string): string => `Stopped reading. The record still changes at the courier. Read it: ospex-by-hand record ${hash}`;
export const B19 = (hash: string): string => `The courier cannot yet say what became of this bet. Do not sign another bet. Read its record: ospex-by-hand record ${hash}`;

// ── Set-up ──────────────────────────────────────────────────────────────

export const S1 = (label: string, address: string): string => `SET-UP FOR ${label} (${address})`;
export const S2 = (block: string, pol: string, usdc: string, allowance: string, registered: 'yes' | 'no'): string =>
  `At block ${block}: ${pol} POL, ${usdc} USDC. Allowance to the positions contract: ${allowance} USDC. Relay registered: ${registered}.`;
export const S3Approval = '1 of 2. The approval.';
export const S3Registration = '2 of 2. The registration.';
export const S4 = (positions: string): string => `This lets the verified positions contract, ${positions}, take up to 0.05 USDC from this account.`;
export const S5 = 'It sets the allowance to 0.05 USDC; it does not add to it. A later change does not undo uses already mined.';
export const S6 = (relay: string): string => `This names our relay, ${relay}, as a courier this account allows.`;
export const S7 = 'Undoing it is another transaction, and undoes nothing already mined.';
export const S8 = (max: string, tip: string, limit: string, cost: string): string => `Fee: max ${max} gwei, priority ${tip} gwei, gas limit ${limit}. The most it can cost: ${cost} POL.`;
export const S9 = 'Type yes to sign and send it. Anything else stops.';
export const S10a = (hash: string): string => `Prepared transaction ${hash}. No send has been attempted.`;
export const S10 = (hash: string): string => `Sent: ${hash}. Waiting for it in a final block.`;
export const S11Approval = (block: string): string => `In final block ${block}: the allowance is 0.05 USDC.`;
export const S11Registration = (block: string): string => `In final block ${block}: the relay is registered.`;
export const S12Approval = (block: string): string => `The approval is in place: 0.05 USDC at block ${block}.`;
export const S12Registration = (block: string): string => `The relay is registered at block ${block}.`;
export const S13 = (label: string): string => `Set-up is done for ${label}.`;
export const S14 = (label: string, pol: string, cost: string): string => `${label} holds ${pol} POL; this may cost up to ${cost} POL. Add POL first. This transaction was not sent.`;
/** The commands that send a transaction: the send path's sentences name the one that sent it. */
export type Sender = 'setup' | 'settle' | 'claim';

export const S15 = (hash: string, block: string, sender: Sender): string =>
  `Transaction ${hash} is in a final block ${block}, and the chain refused it. Only this transaction's fee was spent. Reconcile this receipt before any new ${sender} send.`;
export const S16 = (hash: string, sender: Sender): string =>
  `The node gave no clear answer to the send. Transaction ${hash} may be on its way. Do not send again. Reconcile this transaction read-only before another ${sender} run.`;
export const S17 = (hash: string, sender: Sender): string =>
  `Stopped waiting. Transaction ${hash} may still land. Reconcile this transaction read-only before another ${sender} run.`;
export const S18Approval = (block: string, allowance: string): string => `In final block ${block} the allowance reads ${allowance} USDC, not 0.05. Stop and report it.`;
export const S18Registration = (block: string): string => `In final block ${block} the relay is not registered. Stop and report it.`;
export const S19 = 'The signed transaction is not the one shown. This transaction was not sent. Report it.';
export const S20 = (cost: string): string => `Fee paid: ${cost} POL.`;

export const M1 = (id: string): string => `Game ${id} has no moneyline market on the chain: no bet on it has filled. Nothing was sent.`;
export const M2 = (home: string, homeScore: string, away: string, awayScore: string): string => `Score on the chain: ${home} ${homeScore}, ${away} ${awayScore}.`;
export const M3 = (status: string): string => `The game reads ${status} on the chain; it has no score.`;
export const M4 = (market: string, status: string, outcome: string): string => `Market ${market}, the moneyline on this game: ${status}, outcome ${outcome}.`;
export const M5 = (what: 'The game status' | 'The market status' | 'The market outcome', raw: string): string =>
  `${what} reads ${raw}, a value this tool cannot read. Report it.`;
export const M6 = (hash: string, block: string): string => `Transaction ${hash} is in final block ${block}.`;
/** What L8 and C10 name when the contract's refusal is not one of its errors this tool knows. */
export const UNREAD_REFUSAL = 'a refusal this tool cannot read';

export const L1 = (label: string, address: string): string => `SETTLE FROM ${label} (${address})`;
export const L2 = (block: string, pol: string): string => `At final block ${block}: ${pol} POL.`;
export const L3 = (market: string): string => `This closes market ${market} from that score. It moves no USDC. This account pays its fee.`;
export const L4 = (market: string, block: string, outcome: string): string => `Market ${market} is already closed at final block ${block}, outcome ${outcome}. Nothing was sent.`;
export const L5 = (id: string, status: string): string =>
  `Game ${id} reads ${status} on the chain, not Scored. This tool settles a market only from a scored game. Nothing was sent.`;
export const L6 = (market: string, status: string, outcome: string): string => `Market ${market} at that block: ${status}, outcome ${outcome}.`;
export const L7 = (market: string, status: string): string => `Market ${market} at that block reads ${status}, not Closed. Stop and report it.`;
export const L8 = (block: string, what: string): string => `The markets contract refuses this settle at block ${block}: ${what}. Nothing was sent. Report it.`;

export const C1 = (label: string, address: string): string => `CLAIM FOR ${label} (${address})`;
export const C2 = (block: string, pol: string, usdc: string): string => `At final block ${block}: ${pol} POL, ${usdc} USDC.`;
export const C3 = (label: string, team: string, side: 'home' | 'away', risk: string, profit: string): string =>
  `${label}'s position on ${team} (${side}): risk ${risk} USDC, profit ${profit} USDC, not claimed.`;
export const C4 = (block: string, payout: string): string => `The positions contract's own answer at block ${block}: this claim pays ${payout} USDC.`;
export const C5 = (positions: string, payout: string): string => `The positions contract, ${positions}, pays ${payout} USDC to this account.`;
export const C6 = (market: string, label: string, id: string): string =>
  `Market ${market} is not closed yet. Settle it first: ospex-by-hand settle ${label} --game ${id}. Nothing was sent.`;
export const C7 = (label: string, team: string, side: 'home' | 'away', market: string): string => `${label} holds no position on ${team} (${side}) in market ${market}. Nothing was sent.`;
export const C8 = (label: string, team: string, side: 'home' | 'away', market: string): string =>
  `${label}'s position on ${team} (${side}) in market ${market} is already claimed. Nothing was sent.`;
export const C9 = (team: string, side: 'home' | 'away', outcome: string): string =>
  `The position on ${team} (${side}) has no payout: the market's outcome is ${outcome}. Nothing was sent.`;
export const C10 = (block: string, what: string): string => `The positions contract refuses this claim at block ${block}: ${what}. Nothing was sent. Report it.`;
export const C11 = (amount: string): string => `In its receipt: the positions contract sent ${amount} USDC to this account.`;
export const C12 = (payout: string): string => `Its receipt does not show one payment of ${payout} USDC from the positions contract to this account. Stop and report it.`;
export const C13 = 'At that block the position reads claimed.';
export const C14 = 'At that block the position does not read claimed. Stop and report it.';
export const C15 = (usdc: string): string => `This account at that block: ${usdc} USDC.`;

// ── The stop ────────────────────────────────────────────────────────────

export const T1 = 'THE STOP';
export const T2 = (hash: string, team: string, price: string, stake: string, time: string): string =>
  `This takes quote ${hash} off this courier's book: ${team} at ${price}, ${stake} USDC, ending ${time}.`;
export const T3 = 'It does not cancel the quote on the chain.';
export const T4 = 'Type yes to sign this stop and post it. Anything else stops.';
export const T5Posted = (status: 'stopped' | 'already stopped'): string => `Posted. The courier answered: ${status}.`;
export const T5Refused = (code: string): string => `The courier refused the stop: ${code}.`;
export const T5HandOff = 'A fill already handed to the chain may still land; this stop does not undo it.';
export const T6 = (label: string): string => `This order is not a quote of ${label}. Nothing was signed.`;
export const T7 = (hash: string): string =>
  `The courier's answer did not arrive. Read the quote's record first: ospex-by-hand record ${hash}. Repeating this stop does not undo a fill already handed to the chain.`;
export const T8 = 'This quote is not a moneyline quote with a line of 0. This tool stops only those. Nothing was signed.';

// ── A record ────────────────────────────────────────────────────────────

export const R1 = (hash: string, kind: 'bet' | 'quote', id: string, state: string): string => `Order ${hash}, a ${kind} on game ${id}: ${state}.`;
export const R2 = (state: string): string => `The record has ended: ${state}.`;
export const R3 = (hash: string): string => `The courier has no order ${hash}. Check the hash.`;

// ── The drift test ──────────────────────────────────────────────────────

export const D1 = (field: string): string => `The courier's fixture differs at ${field}.`;
export const D2 = (field: string): string => `The courier's fixture cannot be read at ${field}.`;
export const D3 = "the courier's checkout is missing";

// ── The courier's codes ─────────────────────────────────────────────────

/**
 * Every code in the table of codes of the courier's API reference (docs/API.md in ospex-org/ospex-courier, at the
 * commit the cross-check test names): the codes this tool prints by name. Any other code is unknown: X6, and never a reason
 * to post again or to sign again.
 */
export const KNOWN_CODES: ReadonlySet<string> = new Set([
  'HTTPS_REQUIRED',
  'NOT_FOUND',
  'INVALID_PARAM',
  'BODY_TOO_LARGE',
  'RATE_LIMIT_EXCEEDED',
  'BAD_SIGNATURE',
  'AGENT_NOT_LIVE',
  'NOT_REGISTERED',
  'ROLE_CONFLICT',
  'PRICE_OUT_OF_RANGE',
  'STAKE_NOT_IN_LOTS',
  'MIN_FILL_ABOVE_STAKE',
  'UNKNOWN_MARKET_CONTRACT',
  'INVALID_LINE',
  'AGENT_STAKE_ABOVE_CAP',
  'LINE_NOT_IN_GRANT',
  'GRANT_GONE',
  'STOPPED',
  'UNKNOWN_GAME',
  'NO_WRITTEN_START',
  'REPORTERS_NOT_THE_PUBLISHED_LIST',
  'GAME_ENDED',
  'BETS_CLOSED',
  'CANCELLED',
  'EXPIRED',
  'FILLED',
  'TOO_MANY_QUOTES',
  'ABOVE_CAP',
  'EXPIRY_TOO_FAR',
  'QUEUE_FULL',
  'NODE_UNUSABLE',
  'NOT_TAKING_BETS',
  'BET_LAPSED',
  'NO_DEPTH',
  'ONLY_YOUR_OWN_QUOTES',
  'NOT_ENOUGH_DEPTH',
  'DEPTH_BEYOND_BOUND',
  'CANNOT_PAY',
  'COURIER_CANNOT_SEND',
  'CROSS_WOULD_REVERT',
  'CROSS_TOO_LARGE',
  'COURIER_FAULT',
  'NOT_YOUR_ORDER',
  'NOT_THE_GRANTS_AGENT',
  'UNKNOWN_ORDER',
  'ORIGINAL_NOT_THE_HASH',
  'TOO_MANY_STOPS_AHEAD',
  'CHAIN_UNREACHABLE',
  'DATABASE_UNREADABLE',
  'NOT_READY',
  'INTERNAL_ERROR',
  'STOPPED_AT_GATE',
  'COURIER_RESTARTED',
  'NODE_REFUSED',
  'ACCOUNT_PAUSED',
]);
