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
export const A10 = "Commands: setup, quote, bet, record, stop, settle, claim, approve. The package's README shows each one.";
export const A11 = 'The amount must be plain USDC with at most six decimal places, such as 1.234567 or 0. Nothing was signed.';
export const A12 = 'That amount is too large for an approval. Nothing was signed.';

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
export const X11 = (route: string, over: string): string => `The courier's answer to ${route} was refused: it holds ${over}. Nothing of it was used, and this command signs nothing more.`;
/** What an answer over a bound holds, for X11. */
export const OVER = {
  bytes: (most: string): string => `more than ${most} bytes`,
  quotes: (most: number): string => `more than ${most} quotes on one side`,
  results: (asked: number): string => `more results than the ${asked} ${asked === 1 ? 'order' : 'orders'} asked about`,
} as const;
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
/** After X11, once a quote was posted. */
export const Q21 = (hash: string): string => `The quote may be on record. Do not sign another quote. Read its record: ospex-by-hand record ${hash}`;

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
export const B17 = (hash: string): string => `The courier's answer did not arrive. ${B22(hash)}`;
export const B18 = (hash: string): string => `Stopped reading. The record still changes at the courier. Read it: ospex-by-hand record ${hash}`;
export const B19 = (hash: string): string => `The courier cannot yet say what became of this bet. Do not sign another bet. Read its record: ospex-by-hand record ${hash}`;
/** After X11, once a bet was posted. */
export const B22 = (hash: string): string => `The bet may be on record. Do not sign another bet. Read its record: ospex-by-hand record ${hash}`;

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
export type Sender = 'setup' | 'settle' | 'claim' | 'approve';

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

// ── The approval ────────────────────────────────────────────────────────

export const V1 = (label: string, address: string): string => `APPROVAL FOR ${label} (${address})`;
export const V1b = (block: string, hash: string): string => `Read at final block ${block}, ${hash}.`;
export const V2 = (chain: string, coin: string): string => `Chain: Polygon (${chain}). Coin: USDC, ${coin}.`;
export const V3 = (positions: string): string => `Spender: the positions contract, ${positions}.`;
export const V4 = (registered: 'yes' | 'no'): string => `Relay registered: ${registered}.`;
export const V5 = 'This account has not registered the relay. This approval does not register it.';
export const V6 = (amount: string, block: string): string => `The allowance is already ${amount} USDC at final block ${block}. Nothing was signed.`;
export const V7 = (old: string, amount: string): string => `Allowance for the positions contract: ${old} USDC now, ${amount} USDC after this.`;
export const V8 = (old: string, amount: string): string => `This lowers it from ${old} to ${amount} USDC.`;
export const V9 = 'Once this lands, the positions contract can draw no more USDC from this account. Signed quotes are not cancelled.';
export const V10 = (amount: string): string => `This sets the allowance to ${amount} USDC. It does not add to it.`;
export const V11 = 'No USDC moves now. USDC already drawn is not given back.';
export const V11b = 'The old allowance can still be used until this lands.';
export const V12 = 'Quotes signed earlier that the old allowance was too small for can fill once this lands.';
export const V13 = (block: string, amount: string): string => `In final block ${block}: the allowance is ${amount} USDC.`;
export const V14 = (block: string, read: string, amount: string): string => `In final block ${block} the allowance reads ${read} USDC, not ${amount}. Stop and report it.`;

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
const readQuoteFirst = (hash: string): string => `Read the quote's record first: ospex-by-hand record ${hash}. Repeating this stop does not undo a fill already handed to the chain.`;
export const T7 = (hash: string): string => `The courier's answer did not arrive. ${readQuoteFirst(hash)}`;
export const T8 = 'This quote is not a moneyline quote with a line of 0. This tool stops only those. Nothing was signed.';
/** After X11, once a stop was posted. */
export const T9 = (hash: string): string => `The stop may have happened. ${readQuoteFirst(hash)}`;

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

// ── The payout command ──────────────────────────────────────────────────

/** The payout command's record lines, R1 to R21: one line in its record for each event, beginning with the UTC time. */
export const PAYOUT_RECORD = {
  R1: (time: string, m: string, g: string, hash: string, n: string, cost: string): string => `${time} settle market ${m} (game ${g}): sent ${hash}, nonce ${n}, at most ${cost} POL`,
  R2: (time: string, m: string, g: string, b: string, status: string, outcome: string, fee: string): string =>
    `${time} settle market ${m} (game ${g}): final at block ${b}: ${status}, outcome ${outcome}; fee ${fee} POL`,
  R3: (time: string, m: string, owner: string, side: string, hash: string, n: string, cost: string): string =>
    `${time} claim market ${m}, ${owner} side ${side}: sent ${hash}, nonce ${n}, at most ${cost} POL`,
  R4: (time: string, m: string, owner: string, side: string, b: string, amount: string, fee: string): string =>
    `${time} claim market ${m}, ${owner} side ${side}: final at block ${b}: paid ${amount} USDC to its owner; fee ${fee} POL`,
  R5: (time: string, id: string, b: string, refusal: string, fee: string, k: string): string => `${time} ${id}: refused in final block ${b}: ${refusal}; fee ${fee} POL; strike ${k} of 2`,
  R6: (time: string, id: string, b: string, refusal: string, k: string): string => `${time} ${id}: refused before sending, at block ${b}: ${refusal}; strike ${k} of 2`,
  R7: (time: string, id: string): string => `${time} ${id}: held after its retry; notification pending.`,
  R8: (time: string, id: string): string => `${time} ${id}: cleared by hand`,
  R9: (time: string, hash: string): string => `${time} transaction ${hash}: this pass's ten-minute deadline passed; its final outcome is not yet recorded; read again at the next pass`,
  R10: (time: string, hash: string, n: string): string =>
    `${time} transaction ${hash}: outcome unknown; nonce ${n} and its maximum fee remain reserved; no new transaction is signed.`,
  R11: (time: string, id: string, b: string): string => `${time} ${id}: already paid at block ${b}, not by this program`,
  R12: (time: string, cause: string): string => `${time} stopped: ${cause}`,
  R13: (time: string, condition: string): string => `${time} going again: ${condition}`,
  R14: (time: string, sentence: string): string => `${time} told the operator: ${sentence}`,
  R15: (time: string, code: string): string => `${time} could not tell the operator: the tell program ended with ${code}; tried again at the next pass`,
  R16: (time: string, method: string): string => `${time} the node did not answer ${method}; the pass sent nothing more`,
  R21: (time: string): string => `${time} this pass's ten-minute deadline passed; no transaction is now in flight; the pass sent nothing more`,
  R17: (time: string, m: string, total: string, b: string, records: string): string =>
    `${time} market ${m}: unpaid total ${total} USDC; payout coverage incomplete at final block ${b}; known unresolved records ${records}.`,
  R18: (time: string, address: string, b: string): string => `${time} made: settlement wallet ${address}, nonce 0, at final block ${b}`,
  R19: (time: string): string => `${time} halted: cleared by hand`,
  R20: (time: string, address: string, finding: string, b: string): string =>
    `${time} the settlement wallet ${address} ${finding}, read at final block ${b}; this finding does not stop payouts`,
} as const;

/** The payout command's sentences to Slack, P1 to P11 and the [FYI] sentence, each sent once by the tell program. */
export const PAYOUT_TELL = {
  P1: (m: string, game: string, reason: string): string =>
    `[ACTION] Payout stuck: market ${m} of game ${game} is scored and not closed, so its winners are not paid. Its settle failed twice: ${reason}. It is not sent again until you clear it; every other payout goes on. To try it once more, tell your agent: payout clear settle-${m}`,
  P2: (amount: string, owner: string, m: string, game: string, reason: string, id: string): string =>
    `[ACTION] Payout stuck: ${amount} USDC owed to ${owner} on market ${m} of game ${game} is not paid. Its claim failed twice: ${reason}. It stays owed and is not sent again until you clear it; every other payout goes on. To try it once more, tell your agent: payout clear ${id}`,
  P3: (hash: string, what: string, time: string, n: string): string =>
    `[ACTION] Payout waiting: transaction ${hash}, the ${what}, was prepared at ${time} UTC and has no reconciled final outcome after two looks. Nothing else is signed while it remains unresolved. It is at https://polygonscan.com/tx/${hash}; that page may not yet show it. Tell your agent: reconcile payout transaction ${hash} and its nonce ${n}, then report.`,
  P4: (pol: string, cost: string, waiting: string, address: string): string =>
    `[ACTION] Payouts stopped: the settlement wallet holds ${pol} POL, less than the next payout's most possible fee of ${cost} POL. Waiting: ${waiting}. Send 1 POL to the settlement wallet ${address} on Polygon. The next pass rechecks funds and the remaining safety checks before sending.`,
  P5: (day: string, spent: string, reserved: string, cap: string, waiting: string, local: string, capPlusOne: string): string =>
    `[ACTION] Payouts stopped at the fee cap for ${day} UTC: ${spent} POL paid and ${reserved} POL reserved against ${cap} POL. The next eligible send would exceed that budget. Waiting: ${waiting}. Eligible payouts are reconsidered after 00:00 UTC, ${local} CT; a new day does not clear an unresolved transaction. To change the cap, tell your agent: set the payout cap to ${capPlusOne} POL.`,
  P6: (address: string, finding: string, b: string, waiting: string): string =>
    `[ACTION] Payouts stopped: the settlement wallet ${address} ${finding}, read at final block ${b}. This finding stops payouts, and nothing more is sent while it stands. Waiting: ${waiting}. Nothing for you to do on the box. Tell your agent: read the settlement wallet ${address} and report what it did and what it was given`,
  FYI: (address: string, finding: string, b: string): string =>
    `[FYI] The settlement wallet ${address} ${finding}, read at final block ${b}. Payouts go on. The program still sends only its two calls. Nothing for you to do.`,
  P7: (what: string, waiting: string, time: string): string =>
    `[ACTION] Payouts stopped: ${what}. Nothing more is sent until this is read and cleared. Waiting: ${waiting}. Nothing for you to do on the box. Tell your agent: read the payout record at ${time} UTC and report.`,
  P8: (method: string): string =>
    `[ACTION] Payouts paused: the Polygon node did not answer ${method} at two passes in a row. Nothing is lost; payouts go on when it answers. Nothing for you to do on the box. Tell your agent: check the payout program's Polygon node`,
  P9: (condition: string): string => `[FYI] Payout checks can run again: ${condition}. Eligible payouts will be reconsidered; held or unresolved items remain waiting.`,
  P10: "[ACTION] The payout program stopped on an error and did not finish its pass. Some payouts may wait. Nothing for you to do on the box. Tell your agent: the payout program failed; read journalctl --user -u ospex-payout.service and report",
  P11: (m: string, game: string, total: string, b: string, records: string): string =>
    `[ACTION] Payout check incomplete on market ${m} of game ${game}: the positions contract holds ${total} USDC, and the records read at final block ${b} do not account for every unpaid amount. Known unresolved records: ${records}. Proven payouts may go on; this market is not recorded as complete. Tell your agent: read market ${m}'s records and its unpaid total, and report.`,
} as const;

/** A count's ending: none for one, s for every other count, zero included. */
const plural = (count: string): string => (count === '1' ? '' : 's');

/** What fills the payout sentences' places: a finding, a cause, a condition, a reason, what is waiting. */
export const PAYOUT_PARTS = {
  permit: 'has given a USDC approval by signature',
  code: 'has code',
  sender: "is the relay's sender",
  role: (role: string): string => `holds the timelock's ${role} role`,
  reporter: 'was approved as a reporter',
  credit: (x: string): string => `holds a games credit of ${x} USDC`,
  usdc: (x: string): string => `holds ${x} USDC`,
  approval: (account: string): string => `was given a USDC approval by ${account}`,
  courier: (account: string): string => `was registered as a courier by ${account}`,
  agent: (account: string): string => `was granted as an agent by ${account}`,
  foreign: (n: string): string => `the settlement wallet sent a transaction this program did not send (nonce ${n})`,
  claimReadBack: (hash: string, amount: string, owner: string): string => `the claim ${hash} is final, but its receipt does not show ${amount} USDC paid to ${owner} alone`,
  settleReadBack: (hash: string, m: string): string => `the settle ${hash} is final, but market ${m} does not read closed`,
  signed: 'the signed transaction is not the one prepared',
  stateMissing: "the program's state file is missing",
  stateUnread: "the program's safety state could not be read or verified",
  stateUncommitted: "the program's safety state could not be committed",
  stateOlder: "the program's state is older than its safety checkpoint",
  set: (check: string): string => `the betting set does not match its signpost entry: ${check}`,
  wrongKey: (label: string): string => `the keystore ${label} is not the settlement wallet`,
  holdsPol: (pol: string): string => `the settlement wallet holds ${pol} POL`,
  answers: 'the Polygon node answers',
  final: (hash: string, b: string): string => `transaction ${hash} is in final block ${b}`,
  findingGone: "the settlement wallet's stop finding no longer reads",
  refusedFinal: (b: string, refusal: string): string => `refused in final block ${b}: ${refusal}`,
  refusedBefore: (refusal: string): string => `refused before sending: ${refusal}`,
  complete: (c: string, total: string, k: string, s: string): string =>
    `${c} payout${plural(c)} of ${total} USDC in all to ${k} account${plural(k)}, and ${s} market${plural(s)} to close`,
  partial: (c: string, total: string, k: string, s: string): string =>
    `at least ${c} payout${plural(c)} of ${total} USDC in all to ${k} account${plural(k)}, and ${s} market${plural(s)} to close; the rest is not yet known, because the chain census could not finish`,
  incomplete: 'not yet known, because the chain census could not finish',
  noneFound: 'none found',
  game: (id: string, away: string, home: string): string => `${id}, ${away} at ${home}`,
  settleWhat: (m: string): string => `settle of market ${m}`,
  claimWhat: (m: string, owner: string, side: string): string => `claim of market ${m} for ${owner} side ${side}`,
  noExit: 'no exit code',
  otherPayout: (now: string, read: string): string => `the call now pays ${now} USDC, not the ${read} USDC read at the final block`,
  capCause: (day: string): string => `the fee cap for ${day} UTC`,
  polCause: (pol: string, cost: string): string => `the settlement wallet holds ${pol} POL, less than ${cost} POL`,
  findingCause: (address: string, finding: string): string => `the settlement wallet ${address} ${finding}`,
} as const;

/** The payout command's lines at --init, I1 to I6. */
export const PAYOUT_INIT = {
  I1: (address: string): string =>
    `Made the settlement wallet ${address}. Its keystore and its password file can be read by this user account and root; processes with this account's access share that access.`,
  I2: (b: string, pol: string, usdc: string, credit: string, permits: string, code: string, n: string): string =>
    `Read at final block ${b}: POL ${pol}, USDC ${usdc}, games credit ${credit}, permit count ${permits}, code ${code}, nonce ${n}.`,
  I3: (sender: string, roles: string, approvals: string, grants: string): string =>
    `Relay sender: ${sender}. Timelock roles: ${roles}. Approvals to it: ${approvals}. Courier, agent or reporter grants to it: ${grants}.`,
  I4: (address: string): string => `Send 1 POL to the settlement wallet ${address} on Polygon.`,
  I5: (what: string): string => `Not made: ${what}. Nothing was written.`,
  I6: (address: string): string =>
    `Initialization incomplete for ${address}. Do not fund it. Its staged files are retained; tell your agent to read the initialization status and report. No state is ready for sending.`,
} as const;

/** What fills the init lines' places. */
export const PAYOUT_INIT_PARTS = {
  none: 'none',
  present: 'present',
  notThis: 'not this wallet',
  this: 'THIS WALLET',
  state: 'a state',
  keystore: 'a keystore',
  password: 'a password file',
} as const;

/** The payout command's usage, the line the README's payout section shows. */
export const PAYOUT_USAGE = 'payout <label> [--keystores <folder>] [--show | --clear <id> | --init]';

/** The payout command's own screen lines: its inputs, its lock, --clear and --show. */
export const PAYOUT_SCREEN = {
  path: (name: string): string => `${name} must be an absolute path.`,
  cap: (name: string): string => `${name} must be POL as a decimal, such as 2.`,
  origin: (name: string): string => `${name} must be timer or failure, or not set.`,
  busy: 'Another payout run held the lock for 15 minutes. Nothing was read or sent.',
  notHeld: (id: string): string => `Nothing is held under ${id}. Nothing was changed.`,
  notHalted: 'The payout program is not halted. Nothing was changed.',
  owed: (list: string): string => `Owed: ${list}.`,
  unresolved: (list: string): string => `Unresolved: ${list}.`,
  held: (list: string): string => `Held: ${list}.`,
  inFlight: (x: string): string => `In flight: ${x}.`,
  fees: (day: string, spent: string, reserved: string, cap: string): string => `Fees for ${day} UTC: ${spent} POL paid and ${reserved} POL reserved, of ${cap} POL.`,
  halted: (x: string): string => `Halted: ${x}.`,
  none: 'none',
} as const;

// ── take ────────────────────────────────────────────────────────────────

/** `take`'s own usage line. */
export const TAKE_USAGE =
  'take <label> --game <id> --market moneyline|spread|total --side home|away|over|under [--line-ticks <whole number>] --stake <USDC> --decision <name> [--keystores <folder>]';

/** `take --init`'s own usage line. */
export const TAKE_INIT_USAGE = 'take <label> --init [--keystores <folder>]';

const KEYSTORE_THERE = (label: string): string => `There is already a keystore named ${label} in the keystores folder.`;
const NOTHING_WRITTEN = 'Nothing was written.';

/** `take --init`'s own lines: each is written to stderr, beside the result's one line on stdout. */
export const TAKE_INIT = {
  made: (label: string, address: string, name: string): string =>
    `Made ${label}: ${address}. Its keystore is in the keystores folder and its password is in the file named by ${name}. Keep both: without either, the account is lost.`,
  keystore: (label: string): string => `${KEYSTORE_THERE(label)} ${NOTHING_WRITTEN}`,
  password: (name: string, label: string): string =>
    `The file named by ${name} is already there, and there is no keystore named ${label}. ${NOTHING_WRITTEN} If a stopped run of take ${label} --init left that file, it guards nothing and can be removed by hand. If it is another account's, keep it: without it that account is lost. Name another file in ${name}.`,
  both: (name: string, label: string): string =>
    `${KEYSTORE_THERE(label)} The file named by ${name} is already there too. ${NOTHING_WRITTEN} If a run of take ${label} --init was stopped before it said made, send no money to ${label} until setup has opened it.`,
  onePath: (name: string, label: string): string => `The file named by ${name} would be the keystore named ${label} itself. ${NOTHING_WRITTEN} Name another file in ${name}.`,
  folder: `The keystores folder could not be made. ${NOTHING_WRITTEN}`,
  passwordTaken: (name: string): string => `Something else made the file named by ${name} while this run was making it. It is as it was, and this run wrote no file.`,
  passwordNotMade: (name: string): string => `The file named by ${name} could not be written. No key was made. If this run left a part of it, that part guards nothing and can be removed by hand.`,
  keystoreTaken: (name: string, label: string): string =>
    `Something else made a keystore named ${label} while this run was making one. It is as it was. The file that this run made, named by ${name}, guards nothing and can be removed by hand.`,
  keystoreNotMade: (name: string, label: string): string =>
    `The keystore named ${label} could not be written. No key was made. The file that this run made, named by ${name}, guards nothing and can be removed by hand, and so can a part of the keystore if this run left one.`,
  notProved: (label: string): string => `${label} did not open again from its two files as the key that was made. Send no money to it.`,
} as const;

/** `take`'s own lines: each is written to stderr, beside the result's one line on stdout. */
export const TAKE = {
  market: '--market must be moneyline, spread or total.',
  side: (first: string, second: string): string => `--side must be ${first} or ${second} for this market.`,
  line: "--line-ticks is the contract's line in tenths, a whole number: the home team's handicap for a spread, the total for a total. Both need it, and a moneyline takes none.",
  decision: "A decision's name is 1 to 100 letters, digits, points, underscores and hyphens, and it starts with a letter or a digit.",
  passwordFile: (name: string): string => `The file named by ${name} could not be used: it must be a regular file of 1 KiB at most that neither its group nor others can read. Nothing was signed.`,
  wrongPassword: (name: string, label: string): string => `The password in the file named by ${name} does not open ${label}. Nothing was signed.`,
  folder: (name: string): string => `${name} does not name a folder that is there. This tool never makes it. Nothing was signed.`,
  busy: "Another run of take held the lock until this run's 15 minutes were over. This run signed nothing.",
  noLock: 'This system gave no lock: take needs the flock program, and a state folder it can write to. Nothing was signed.',
  unread: "This decision's record cannot be read, so whether it has a bet is not known. This run signed nothing.",
  otherPick: 'This decision already names another pick. Nothing was signed.',
  earlier: (block: string): string => `Final block ${block}: this decision's earlier order filled nothing.`,
  bet: (away: string, home: string, market: string, side: string, stake: string, price: string): string =>
    `${away} (away) at ${home} (home), ${market}, ${side}: ${stake} USDC against the best quote, ${price}.`,
  started: (id: string): string => `Game ${id} has started, or starts before another block can hold a bet. Nothing was signed.`,
  noQuote: 'The book holds no quote on the other side of this line. Nothing was signed.',
  nothingFits: (stake: string): string => `${stake} USDC is under the smallest fill the best quote takes. Nothing was signed.`,
  sameOrder: 'Another decision has already signed this same order. Nothing was signed.',
  notSaved: 'The record could not be saved. Nothing was signed.',
  notNoted: 'The record could not be brought up to date. The next run reads the chain again.',
  notKept: 'The ending could not be saved, so it is not told as known. The next run reads the chain again.',
  seen: (block: string, filled: string): string => `Final block ${block}: the bet has filled ${filled} USDC so far.`,
  filled: (filled: string, wins: string, block: string): string => `Final block ${block}: the bet is filled, ${filled} USDC to win ${wins} USDC.`,
  notFilled: (block: string, reason: string | null): string => `Final block ${block}: the bet filled nothing.${reason === null ? '' : ` The reason given: ${reason}.`}`,
  notKnown: 'What became of this bet is not known yet. Run the same decision again: it reads the chain before anything else.',
  mayBeOnRecord: 'The bet may be on record. It is not posted again: what became of it is read from the chain.',
  interrupted: 'Stopped before its end.',
  deadline: 'The 15 minutes a run has are over.',
} as const;

// ── sign-entry ──────────────────────────────────────────────────────────

/** `sign-entry`'s own usage line, with what it does not check. */
export const SIGN_ENTRY_USAGE =
  "sign-entry <label> <entry file> [--keystores <folder>]. It checks the entry's text, format, game.id and author, and nothing else, so a file that is no good entry of its format can still be signed.";

const gamesDiffer = (its: string, signposts: string): string => `The recorder names another games set: its own is ${its}, the signpost's is ${signposts}. Report it.`;

/** `sign-entry`'s own lines: each is written to stderr, beside the result's one line on stdout. */
export const SIGN_ENTRY = {
  gamesDiffer: (its: string, signposts: string): string => `${gamesDiffer(its, signposts)} Nothing was signed.`,
  file: 'The entry file could not be read. Nothing was signed.',
  size: (most: number): string => `An entry is 1 to ${most} bytes, and this file is not. Nothing was signed.`,
  text: 'The entry is not UTF-8 text, or it starts with a byte-order mark. Nothing was signed.',
  form: "The entry must be a JSON object with a format, a game whose id is the game's number, and an author, which is an address in lower case. Nothing was signed.",
  format: "The entry's format is not one that this version knows. Nothing was signed.",
  noStart: (id: string): string => `The games set gives no start for game ${id}. Nothing was signed.`,
  secret: (label: string): string => `The entry holds the password or the key of ${label}. Nothing was signed.`,
  author: (label: string, address: string): string => `The entry's author is not ${label}, which is ${address}. Nothing was signed.`,
  differs: "The signature that was made is not the author's over this entry, so it was dropped. Report it.",
  signed: (label: string, format: string, game: string): string => `${label} signed a ${format} entry on game ${game}. Nothing was sent.`,
  withheld: "A line is left out here: it would hold the keystore's password or key, or a part of the node's address.",
  unsaid:
    "The result is left out: it would hold the keystore's password or key, or a part of the node's address. If a signature was made, it is not given out. Give the keystore another password, or use another address for the node, and run the command again.",
} as const;

/** `read-entries`' own usage line. */
export const READ_ENTRIES_USAGE = 'read-entries <entrants file> --from <block>';

/** `read-entries`' own lines: each is written to stderr, beside the result's one line on stdout. */
export const READ_ENTRIES = {
  gamesDiffer: (its: string, signposts: string): string => `${gamesDiffer(its, signposts)} Nothing was read.`,
  noCode: "There is no contract at the recorder's address on this chain.",
  entrants: 'The entrants file must be a JSON list, with an entrant, an address in lower case, a first block and a last block or null in each row. Nothing was read.',
  notFinal: (from: bigint, final: bigint): string => `Block ${from} is not final yet: the last final block is ${final}. Nothing was read.`,
  read: (entries: number, faulty: number): string => `Entries read: ${entries}. With something wrong: ${faulty}.`,
  incomplete: (through: string | null): string => (through === null ? 'The first range could not be read whole.' : `Nothing after block ${through} could be read whole. Start the next read there.`),
} as const;

/** `send-entries`' own usage line. */
export const SEND_ENTRIES_USAGE = 'send-entries <label> [<entry file>...] [--keystores <folder>]';

/** Why an entry is not further, by the name in its line: a name that is not here is the recorder's own, and is printed as it is. */
const WHY_NOT_FURTHER: Record<string, string> = {
  ENTRY_NAME: "its file's name is not an entrant, a game's number and a market, or it holds the wallet's password or the node's address",
  ENTRY_FILE: 'its file could not be read',
  ENTRY_SIZE: 'its file is not an entry',
  ENTRY_TEXT: 'its file is not an entry',
  ENTRY_FORM: 'its file is not an entry',
  UNKNOWN_FORMAT: 'its format is not one that this version knows',
  ENTRY_HOLDS_SECRET: "its text holds the wallet's password or key, or the node's address",
  NOT_SIGNED: "its author's signature is not beside it: run sign-entry on it",
  END_NOT_SHOWN: 'an earlier pass proved its end, and the final block that the node gives now does not show it. Nothing is sent for it, and the next pass looks again',
  SignatureExpired: "its author's signature has expired",
  AlreadyRecorded: 'the recorder has it, and no final block shows it yet',
  OVER_CAP: 'it would cost more than the cap',
  SHORT_OF_POL: 'the wallet holds too little POL',
  BEHIND: 'it waits behind another entry',
  NOT_NEXT: 'another transaction of the wallet must go first',
  NONCE_NOT_FINAL: "the network counts its transaction's nonce as taken, and no final block shows by what yet",
  ATTEMPT_OVER: "every signature that it was sent with expired before the recorder had it, so that attempt is over: it goes again only with a new signature of its author's",
  KEPT_FILE: "the pass's own file on it could not be read, so nothing is signed for it",
  OTHER_WALLET: 'its saved transaction is of another wallet, so nothing is sent or signed for it',
  FAILED: 'its transaction failed, and the next pass looks at it again',
  NONCE_TAKEN: "another transaction of the wallet took its transaction's place, and the next pass sends it again",
};

const andBehind = (behind: readonly string[]): string => (behind.length === 0 ? '' : ` Entries that wait behind it: ${behind.join(', ')}.`);

/** `send-entries`' own lines: each is written to stderr, beside the result's one line on stdout. */
export const SEND_ENTRIES = {
  gamesDiffer: (its: string, signposts: string): string => `${gamesDiffer(its, signposts)} Nothing was sent.`,
  noCode: "There is no contract at the recorder's address on this chain.",
  folder: (name: string): string => `${name} must name a folder that is already there. Nothing was sent.`,
  noLock: 'This system gave no lock, so nothing was sent.',
  busy: 'Another pass is sending from this folder. Nothing was sent.',
  place: (at: number): string => `entry ${at}`,
  filePlace: (at: number): string => `file ${at}`,
  withheld: "A line is left out here: it would hold the wallet's password or key, or a part of the node's address.",
  unsaid:
    "The result is left out: it would hold the wallet's password or key, or a part of the node's address. No end counts as said, and the entries stay in the pass's folder. Give the wallet another password, or use another address for the node, and run the command again.",
  notOut:
    'The result could not be written out whole. No end counts as said by it. See that there is room where it goes, or that the program that reads it still runs, and run the command again.',
  notMoved: (entry: string, setting: string): string =>
    `The pass's own file on ${entry} could not be moved. The next pass says its end again. Look at the folder of ${setting}: this command must be able to write there, and its disk must have room.`,
  unread: (file: string): string =>
    `The folder of open entries has a file that could not be read: ${file}. It is left as it is, and nothing is signed for its entry. The other entries go on. Put back a good copy of it, or move it out of that folder once you have settled what became of its transactions.`,
  otherWallet: (entry: string, wallet: string, setting: string): string =>
    `${entry} has a saved transaction of a wallet that is not ${wallet}, so nothing is sent or signed for it. The other entries go on. Keep one folder of ${setting} for one wallet.`,
  holdsPlace: (entry: string, file: string, behind: readonly string[]): string =>
    `${entry} has a signed transaction that is in no block yet, and its text now holds the wallet's password or key, or a part of the node's address, so nothing of it is sent again.${andBehind(behind)} To free its place, take the entry's file away, and ${file} out of the pass's folder: the next pass uses that place.`,
  deadline: 'The 10 minutes that a pass has are over. The next pass goes on from here.',
  differs: 'The transaction that was signed is not the one that was prepared, so it was not sent. Report it.',
  overCap: (entry: string, most: string, cap: string, setting: string, behind: readonly string[]): string =>
    `${entry} can cost up to ${most} POL, and ${setting} allows ${cap} POL, so that fee is not paid.${andBehind(behind)} The next pass tries again. To pay more, raise ${setting}.`,
  short: (entry: string, most: string, balance: string, wallet: string, behind: readonly string[]): string =>
    `${entry} can cost up to ${most} POL, and the wallet holds ${balance} POL.${andBehind(behind)} Send POL to ${wallet}. The next pass tries again.`,
  entry: (entry: string, state: string, reason: string | null): string => `${entry}: ${state}${reason === null ? '' : `, ${WHY_NOT_FURTHER[reason] ?? reason}`}.`,
} as const;
