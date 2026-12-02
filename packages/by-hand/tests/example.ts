// The approved screens' world: game 431 on the games set, Minnesota Timberwolves (away) at Portland Trail Blazers
// (home), NBA, start Tue 12/1 10:00 PM CST. The prices, the clock, the block numbers and the accounts are made up, as
// the approved screens mark them.

import type { Address } from 'viem';
import { FakeChain, SET } from './fake-chain.js';
import { FakeCourier } from './fake-courier.js';
import { BETTOR, BETTOR_KEY, MAKER, MAKER_KEY, PASSWORD, STRANGER, STRANGER_KEY } from './keys.js';
import { keystoresFolder, keystoreText, type Folder } from './keystore-maker.js';
import { world, type Typed, type World, type WorldOptions } from './world.js';

export const GAME = 431n;
/** Tue 12/1 10:00 PM CST. */
export const START = 1_796_184_000n;
export const MAKER_LABEL = 'ospex-test-maker';
export const BETTOR_LABEL = 'ospex-test-bettor';
export const STRANGER_LABEL = 'ospex-test-stranger';

export interface Example {
  chain: FakeChain;
  courier: FakeCourier;
  keystores: Folder;
  env: Record<string, string>;
  origins: string[];
  /** A world for one command in this example. */
  world(typed: readonly Typed[], options?: Partial<WorldOptions>): World;
  stop(): Promise<void>;
}

export const POL = 10n ** 18n;

/** The example, its fakes started and its three keystores written. */
export async function example(): Promise<Example> {
  const chain = new FakeChain();
  const courier = new FakeCourier();
  chain.games.set(GAME, {
    status: 2,
    league: 'nba',
    home: 'Portland Trail Blazers',
    away: 'Minnesota Timberwolves',
    date: START,
    start: START,
    window: 10_800n,
  });
  const ready = { pol: POL / 2n, coin: 50_000n, allowance: 50_000n, registered: true };
  chain.account(MAKER.address, ready);
  chain.account(BETTOR.address, ready);
  chain.account(STRANGER.address, ready);
  chain.head(98_321_550n, 1_796_180_700n);
  chain.final(98_321_520n, 1_796_180_640n);
  chain.head(98_321_550n, 1_796_180_700n);
  const node = await chain.server.start();
  const courierOrigin = await courier.server.start();
  const keystores = await keystoresFolder();
  await keystores.write(MAKER_LABEL, keystoreText(MAKER_KEY, PASSWORD));
  await keystores.write(BETTOR_LABEL, keystoreText(BETTOR_KEY, PASSWORD));
  await keystores.write(STRANGER_LABEL, keystoreText(STRANGER_KEY, PASSWORD));
  const env = { POLYGON_RPC_URL: node, OSPEX_COURIER_URL: courierOrigin };
  const origins = [node, courierOrigin];
  return {
    chain,
    courier,
    keystores,
    env,
    origins,
    world: (typed, options = {}) => world({ env, origins, typed, ...options }),
    stop: async () => {
      await chain.server.stop();
      await courier.server.stop();
      await keystores.remove();
    },
  };
}

/** The keystores flag for this example's folder. */
export const keystoresFlag = (e: Example): string[] => ['--keystores', e.keystores.path];

export type { Address };
export { SET, MAKER, BETTOR, STRANGER, PASSWORD };
