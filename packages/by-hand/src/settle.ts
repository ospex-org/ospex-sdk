import { decodeFunctionData, encodeFunctionData } from 'viem';
import { isRevert, Unexpected } from './chain.js';
import type { Context, RunState } from './context.js';
import type { Args } from './main.js';
import { openSigning } from './main.js';
import { CLOSED, GAME_STATUS, MARKET_STATUS, OUTCOME, SCORED, nameOrStop, named, readGame, readMarket, refusalName, showGame } from './market.js';
import { commas, pol, say } from './render.js';
import { MARKETS_ABI, type BettingSet } from './set.js';
import { atFinal, sendOne, type Call } from './send.js';
import * as W from './words.js';

type SettleArgs = Extract<Args, { command: 'settle' }>;

/** settleMarket(marketId) on the verified set's markets contract, and the check of a signed calldata against it. */
export function settleCall(set: Pick<BettingSet, 'markets'>, market: bigint): Call {
  return {
    to: set.markets,
    data: encodeFunctionData({ abi: MARKETS_ABI, functionName: 'settleMarket', args: [market] }),
    isThisCall: (data) => {
      const call = decodeFunctionData({ abi: MARKETS_ABI, data });
      return call.functionName === 'settleMarket' && call.args[0] === market;
    },
  };
}

/**
 * `settle <label> --game <id>`: the game's moneyline market closed from the game's score, by one transaction from the
 * account, after its screen and its yes. What stands is read at one final block, the settle simulated there as the
 * account; a game that is not scored, a market already closed or a refusal there sends nothing.
 */
export async function settle(ctx: Context, run: RunState, args: SettleArgs): Promise<number> {
  const { node, set, key, secrets } = await openSigning(ctx, args.label, args.keystores);
  const { block, value } = await atFinal(node, async (at) => {
    const balance = await node.balance(key.address, at);
    const game = await readGame(ctx, node, set, args.game, at, secrets);
    const market = game === null ? null : await readMarket(node, set, args.game, at);
    const simulated = market === null ? null : await node.callRaw(set.markets, settleCall(set, market.id).data, at, key.address);
    return { balance, game, market, simulated };
  });
  const at = commas(block.number);
  const { game, market, simulated } = value;
  if (game === null) {
    say(ctx, W.K1(args.game.toString()));
    return 1;
  }
  const gameStatus = nameOrStop(ctx, GAME_STATUS, game.status, 'The game status');
  if (market === null || simulated === null) {
    say(ctx, W.M1(args.game.toString()));
    return 1;
  }
  const marketStatus = nameOrStop(ctx, MARKET_STATUS, market.status, 'The market status');
  const outcome = nameOrStop(ctx, OUTCOME, market.outcome, 'The market outcome');
  if (market.status === CLOSED) {
    say(ctx, W.L4(market.id.toString(), at, outcome));
    return 0;
  }
  if (game.status !== SCORED) {
    say(ctx, W.L5(args.game.toString(), gameStatus));
    return 1;
  }
  if (isRevert(simulated)) {
    const refusal = refusalName(simulated, MARKETS_ABI);
    say(ctx, W.L8(at, refusal));
    return refusal === W.UNREAD_REFUSAL ? 2 : 1;
  }

  say(ctx, '');
  say(ctx, W.L1(args.label, key.address));
  say(ctx, W.L2(at, pol(value.balance)));
  showGame(ctx, args.game, game, gameStatus, market, marketStatus, outcome);
  say(ctx, W.L3(market.id.toString()));

  const id = market.id;
  await sendOne(
    ctx,
    run,
    node,
    key,
    args.label,
    'settle',
    settleCall(set, id),
    (anchor) => readMarket(node, set, args.game, anchor),
    (final) => {
      say(ctx, W.M6(final.hash, commas(final.block.number)));
      const read = final.effect;
      if (read === null || read.id !== id) throw new Unexpected('getMarketId');
      const status = named(MARKET_STATUS, read.status);
      const result = named(OUTCOME, read.outcome);
      if (status === null) {
        say(ctx, W.M5('The market status', String(read.status)));
        return 2;
      }
      if (result === null) {
        say(ctx, W.M5('The market outcome', String(read.outcome)));
        return 2;
      }
      if (read.status !== CLOSED) {
        say(ctx, W.L7(id.toString(), status));
        return 1;
      }
      say(ctx, W.L6(id.toString(), status, result));
      return 0;
    },
  );
  return 0;
}
