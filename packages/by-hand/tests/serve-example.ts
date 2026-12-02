// Starts the example's fakes for a manual run of the built command in a real terminal, and writes one JSON
// line: the node's and the courier's addresses on 127.0.0.1, the keystores folder, and the accounts. The keys and the
// password are the made-up test ones. It serves the quote screen or the set-up screen, and stops at Ctrl+C or after
// the given minutes (ten if none), then writes a second line: the requests each fake received, sends and posts.
//
//   npx tsx tests/serve-example.ts quote|setup [minutes]

import { example, MAKER, BETTOR } from './example.js';
import { record, wireQuote } from './fake-courier.js';

const screen = process.argv[2];
const minutes = Number(process.argv[3] ?? '10');
if ((screen !== 'quote' && screen !== 'setup') || !(minutes > 0)) {
  process.stderr.write('usage: serve-example.ts quote|setup [minutes]\n');
  process.exit(1);
}

const e = await example();

if (screen === 'quote') {
  e.chain.head(98_321_550n, 1_796_180_700n);
  e.chain.account(MAKER.address, { pol: 10n ** 18n / 2n, coin: 50_000n, allowance: 50_000n, registered: true });
  e.courier.bookBlock = { number: '98321556', hash: `0x${'cd'.repeat(32)}`, time: '1796180712' };
  e.courier.postOrder = (body, hash) => {
    e.courier.quotes.B = [wireQuote({ orderHash: hash, account: MAKER.address, positionType: 1, oddsTick: 167, remaining: 30_000n, payable: 30_000n, recordNumber: 1 })];
    return { status: 201, body: record(hash, 'rest', body.order, 'resting') };
  };
} else {
  e.chain.head(98_320_900n, 1_796_180_000n);
  e.chain.account(MAKER.address, { pol: 10n ** 18n / 2n, coin: 50_000n, allowance: 0n, registered: false, nonce: 4n });
  const finals = [98_320_912n, 98_320_931n];
  const mined = [98_320_905n, 98_320_920n];
  let sent = 0;
  let readsSinceSend = 0;
  let firstFinalRead = true;
  e.chain.onSend = (tx) => {
    const b = e.chain.block(mined[sent] as bigint, 1_796_180_100n + BigInt(sent) * 40n);
    e.chain.head(b.number, b.timestamp);
    e.chain.mine(tx, b);
    sent++;
    readsSinceSend = 0;
  };
  // The first final-block read comes after the unlock; each send's block becomes final at the second read after it.
  e.chain.intercept = (method, params) => {
    if (method !== 'eth_getBlockByNumber' || params[0] !== 'finalized') return undefined;
    if (firstFinalRead) {
      firstFinalRead = false;
      e.chain.final(98_320_901n, 1_796_180_002n);
    }
    if (sent > 0 && ++readsSinceSend >= 2) {
      const f = finals[sent - 1] as bigint;
      if (e.chain.finalized < f) e.chain.final(f, 1_796_180_200n + BigInt(sent) * 40n);
    }
    return undefined;
  };
}

process.stdout.write(
  `${JSON.stringify({ node: e.env.POLYGON_RPC_URL, courier: e.env.OSPEX_COURIER_URL, keystores: e.keystores.path, maker: MAKER.address, bettor: BETTOR.address })}\n`,
);

await new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, minutes * 60 * 1000);
  process.once('SIGINT', () => {
    clearTimeout(timer);
    resolve();
  });
});

const posts = e.courier.orderPosts.map((p) => p.order);
process.stdout.write(`${JSON.stringify({ nodeRequests: e.chain.requests.length, courierRequests: e.courier.received.length, sends: e.chain.sends.map((s) => s.hash), posts })}\n`);
await e.stop();
