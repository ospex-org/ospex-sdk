import { decodeEventLog, decodeFunctionData, encodeFunctionData, getAddress, type Address } from 'viem';
import { isRevert, type Log } from './chain.js';
import type { Context, RunState } from './context.js';
import type { Args } from './main.js';
import { openSigning } from './main.js';
import { CLOSED, GAME_STATUS, MARKET_STATUS, OUTCOME, SIDE, nameOrStop, readGame, readMarket, refusalName, showGame } from './market.js';
import { commas, pol, say, usdc } from './render.js';
import { COIN_ABI, POSITIONS_ABI, TRANSFER_ABI, type BettingSet } from './set.js';
import { atFinal, sendOne, type Call, type Reported } from './send.js';
import * as W from './words.js';

type ClaimArgs = Extract<Args, { command: 'claim' }>;

/** One account's record on one side of a market, as the positions contract stores it. */
interface Position {
  risk: bigint;
  profit: bigint;
  side: number;
  claimed: boolean;
}

/** The positions contract's refusal of a side with nothing to pay. */
const NO_PAYOUT = 'OspexPositions__NoPayout';

/**
 * claimPosition(marketId, side) on the verified set's positions contract: the sender's own claim, paid to the sender.
 * With it, the check of a signed calldata against it.
 */
export function claimCall(set: Pick<BettingSet, 'positions'>, market: bigint, side: number): Call {
  return {
    to: set.positions,
    data: encodeFunctionData({ abi: POSITIONS_ABI, functionName: 'claimPosition', args: [market, side] }),
    isThisCall: (data) => {
      const call = decodeFunctionData({ abi: POSITIONS_ABI, data });
      return call.functionName === 'claimPosition' && call.args[0] === market && call.args[1] === side;
    },
  };
}

/** The coin's transfers from the positions contract to the account, in a receipt's events; null when they cannot be read. */
export function paymentsTo(logs: readonly Log[] | null, set: BettingSet, account: Address): bigint[] | null {
  if (logs === null) return null;
  const paid: bigint[] = [];
  for (const log of logs) {
    const [signature, ...rest] = log.topics;
    if (log.address !== set.coin || signature === undefined) continue;
    try {
      const event = decodeEventLog({ abi: TRANSFER_ABI, data: log.data, topics: [signature, ...rest] });
      if (getAddress(event.args.from) === set.positions && getAddress(event.args.to) === account) paid.push(event.args.value);
    } catch {
      continue;
    }
  }
  return paid;
}

/**
 * `claim <label> --game <id> --team home|away`: the account's own position on that team in the game's moneyline
 * market, paid to it by one transaction, after its screen and its yes. What stands is read at one final block, and the
 * claim simulated there as the account: the payout shown is that call's return value, and a refusal sends nothing.
 */
export async function claim(ctx: Context, run: RunState, args: ClaimArgs): Promise<number> {
  const { node, set, key, secrets } = await openSigning(ctx, args.label, args.keystores);
  const side = SIDE[args.team];
  const { block, value } = await atFinal(node, async (at) => {
    const balance = await node.balance(key.address, at);
    const coin = await node.view<bigint>(COIN_ABI, set.coin, 'balanceOf', [key.address], at);
    const game = await readGame(ctx, node, set, args.game, at, secrets);
    const market = game === null ? null : await readMarket(node, set, args.game, at);
    if (market === null) return { balance, coin, game, market, position: null, simulated: null };
    const position = await node.view<Position>(POSITIONS_ABI, set.positions, 'getPosition', [market.id, key.address, side], at);
    const simulated = await node.call<bigint>(POSITIONS_ABI, set.positions, 'claimPosition', [market.id, side], at, key.address);
    return { balance, coin, game, market, position, simulated };
  });
  const at = commas(block.number);
  const { game, market, position, simulated } = value;
  if (game === null) {
    say(ctx, W.K1(args.game.toString()));
    return 1;
  }
  const gameStatus = nameOrStop(ctx, GAME_STATUS, game.status, 'The game status');
  if (market === null || position === null || simulated === null) {
    say(ctx, W.M1(args.game.toString()));
    return 1;
  }
  const marketStatus = nameOrStop(ctx, MARKET_STATUS, market.status, 'The market status');
  const outcome = nameOrStop(ctx, OUTCOME, market.outcome, 'The market outcome');
  const id = market.id.toString();
  const team = args.team === 'home' ? game.home : game.away;
  if (market.status !== CLOSED) {
    say(ctx, W.C6(id, args.label, args.game.toString()));
    return 1;
  }
  if (position.risk === 0n) {
    say(ctx, W.C7(args.label, team, args.team, id));
    return 1;
  }
  if (position.claimed) {
    say(ctx, W.C8(args.label, team, args.team, id));
    return 0;
  }
  if (isRevert(simulated)) {
    const refusal = refusalName(simulated, POSITIONS_ABI);
    if (refusal === NO_PAYOUT) {
      say(ctx, W.C9(team, args.team, outcome));
      return 1;
    }
    say(ctx, W.C10(at, refusal));
    return refusal === W.UNREAD_REFUSAL ? 2 : 1;
  }
  const payout = BigInt(simulated);

  say(ctx, '');
  say(ctx, W.C1(args.label, key.address));
  say(ctx, W.C2(at, pol(value.balance), usdc(value.coin)));
  showGame(ctx, args.game, game, gameStatus, market, marketStatus, outcome);
  say(ctx, W.C3(args.label, team, args.team, usdc(position.risk), usdc(position.profit)));
  say(ctx, W.C4(at, usdc(payout)));
  say(ctx, W.C5(set.positions, usdc(payout)));

  await sendOne(
    ctx,
    run,
    node,
    key,
    args.label,
    'claim',
    claimCall(set, market.id, side),
    async (anchor) => {
      const after = await node.view<Position>(POSITIONS_ABI, set.positions, 'getPosition', [market.id, key.address, side], anchor);
      const coin = await node.view<bigint>(COIN_ABI, set.coin, 'balanceOf', [key.address], anchor);
      return { claimed: after.claimed, coin };
    },
    (final) => {
      say(ctx, W.M6(final.hash, commas(final.block.number)));
      let code: Reported = 0;
      const paid = paymentsTo(final.receipt.logs, set, key.address);
      if (paid !== null && paid.length === 1 && paid[0] === payout) say(ctx, W.C11(usdc(payout)));
      else {
        say(ctx, W.C12(usdc(payout)));
        code = 1;
      }
      if (final.effect.claimed) say(ctx, W.C13);
      else {
        say(ctx, W.C14);
        code = 1;
      }
      say(ctx, W.C15(usdc(final.effect.coin)));
      return code;
    },
  );
  return 0;
}
