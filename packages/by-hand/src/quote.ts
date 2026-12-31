// `quote`: one resting order. --team and --price name the bet it offers, so the quote's own side is the other team.

import { packNonce, type OspexOrder } from '@ospex/rules';
import { Halt, type Context, type RunState } from './context.js';
import { ROUTES } from './courier.js';
import type { Args } from './main.js';
import { openSigning } from './main.js';
import { freezeOrder, hashOf, recordIsOurs, signAndCheck } from './order.js';
import { precheck } from './game.js';
import { bettorPrice, displayDiffers, makerPrice, quoteTick, typedText } from './price.js';
import { promptYes } from './prompt.js';
import { commas, dayTime, field, noteProse, say, usdc } from './render.js';
import { MONEYLINE_LINE } from './set.js';
import * as W from './words.js';

type QuoteArgs = Extract<Args, { command: 'quote' }>;

export async function quote(ctx: Context, run: RunState, args: QuoteArgs): Promise<number> {
  const { node, courier, set, key, secrets } = await openSigning(ctx, args.label, args.keystores);
  const pre = await precheck(ctx, node, set, { id: args.game, scorer: set.moneyline, lineTicks: MONEYLINE_LINE, account: key.address, label: args.label, stake: args.stake, role: 'rest', secrets });
  const game = pre.game;
  ctx.trace?.('build');

  const tick = quoteTick(args.typed);
  // Side A (0) is home and side B (1) is away: the quote holds the team the bet does not.
  const positionType: 0 | 1 = args.team === 'home' ? 1 : 0;
  const ownSide = args.team === 'home' ? 'away' : 'home';
  const betTeam = args.team === 'home' ? game.home : game.away;
  const ownTeam = args.team === 'home' ? game.away : game.home;
  const orderNumber = pre.floor > pre.block.timestamp ? pre.floor : pre.block.timestamp;
  const order: Readonly<OspexOrder> = freezeOrder({
    account: key.address,
    gameId: game.id,
    scorer: set.moneyline,
    lineTicks: MONEYLINE_LINE,
    positionType,
    oddsTick: tick,
    riskAmount: args.stake,
    nonce: packNonce(pre.version, 0, orderNumber),
    expiry: game.start,
    minFill: 0n,
  });
  const hash = hashOf(order, set.matching);
  const win = (args.stake / 100n) * BigInt(tick - 100);

  say(ctx, '');
  say(ctx, W.Q1);
  say(ctx, W.Q2(game.id.toString(), game.league, game.away, game.home));
  say(ctx, W.Q3(dayTime(ctx, game.start)));
  say(ctx, W.Q4(betTeam, args.team, bettorPrice(tick, args.odds)));
  if (displayDiffers(args.typed, tick)) say(ctx, W.Q5(typedText(args.typed), String(tick), bettorPrice(tick, args.odds)));
  say(ctx, W.Q6(args.label, ownTeam, ownSide, makerPrice(tick, args.odds)));
  say(ctx, W.Q7(usdc(args.stake), usdc(win), ownTeam));
  say(ctx, W.Q8(dayTime(ctx, game.start)));
  say(ctx, '');
  say(ctx, field('account', order.account));
  say(ctx, field('gameId', order.gameId.toString()));
  say(ctx, field('scorer', `${order.scorer} (moneyline)`));
  say(ctx, field('lineTicks', String(order.lineTicks)));
  say(ctx, field('positionType', `${order.positionType} (${ownSide})`));
  say(ctx, field('oddsTick', String(order.oddsTick)));
  say(ctx, field('riskAmount', `${order.riskAmount} (${usdc(order.riskAmount)} USDC)`));
  say(ctx, field('nonce', `${order.nonce} (version ${pre.version}, grant 0, order number ${orderNumber})`));
  say(ctx, field('expiry', `${order.expiry} (${dayTime(ctx, order.expiry)})`));
  say(ctx, field('minFill', order.minFill.toString()));
  say(ctx, field('order hash', hash));
  say(ctx, '');

  if (!(await promptYes(ctx, ctx.stdout, W.Q10))) {
    say(ctx, W.Q11);
    throw new Halt(1);
  }

  const checked = await signAndCheck(ctx, run, node, set, key, args.label, 'rest', order, hash);
  ctx.trace?.('post');
  run.posted = true;
  const answer = await courier.postOrder(checked.body);
  switch (answer.kind) {
    case 'none':
      say(ctx, W.Q20(hash));
      return 2;
    case 'over':
      say(ctx, W.X11(ROUTES.post, answer.over));
      say(ctx, W.Q21(hash));
      return 2;
    case 'unreadable':
    case 'unknown code':
      say(ctx, W.X6('POST /v1/orders'));
      say(ctx, W.X6Read(hash));
      return 2;
    case 'refusal':
      say(ctx, W.Q16(answer.code));
      if (answer.prose) noteProse(ctx, run);
      return 1;
    case 'record':
      break;
  }
  const record = answer.record;
  if (!recordIsOurs(record, hash, 'rest', order)) {
    say(ctx, W.X4(hash));
    return 2;
  }
  if (answer.status === 200) {
    say(ctx, W.Q15(record.state));
    if (record.prose) noteProse(ctx, run);
    say(ctx, W.Q18(hash));
    return 0;
  }
  if (answer.status !== 201 || record.state !== 'resting') {
    say(ctx, W.X6('POST /v1/orders'));
    say(ctx, W.X6Read(hash));
    return 2;
  }
  say(ctx, W.Q14);
  if (record.prose) noteProse(ctx, run);

  const side = positionType === 0 ? 'A' : 'B';
  const { pages, quotes } = await courier.readSide(game.id, set.moneyline, MONEYLINE_LINE, side, { until: hash });
  const found = quotes.find((q) => q.orderHash === hash.toLowerCase());
  if (found === undefined) {
    say(ctx, W.Q19(commas((pages[pages.length - 1] as { block: bigint }).block), hash));
  } else {
    const page = pages.find((p) => p.quotes.some((q) => q.orderHash === found.orderHash)) as { block: bigint };
    say(ctx, W.Q17(commas(page.block), usdc(found.remaining), usdc(found.payable)));
  }
  say(ctx, W.Q18(hash));
  return 0;
}
