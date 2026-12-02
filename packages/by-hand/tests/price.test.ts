// Prices: every allowed American input, every allowed decimal input and every tick, swept with exact integer
// inequalities, and the named examples.

import './guard.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  betLimit,
  bettorAmerican,
  bettorPrice,
  decimalDown,
  displayDiffers,
  exactDecimal,
  highestMeetingTick,
  makerAmerican,
  makerPrice,
  meets,
  parseAmerican,
  parseDecimal,
  quoteTick,
  typedText,
  typeToTake,
  MAX_TICK,
  MIN_TICK,
  type Typed,
} from '../src/price.js';

/** Every allowed typed price: 19,802 American and 10,000 decimal. */
function allTyped(): Typed[] {
  const out: Typed[] = [];
  for (let a = -10_000; a <= -100; a++) out.push({ odds: 'american', american: a });
  for (let a = 100; a <= 10_000; a++) out.push({ odds: 'american', american: a });
  for (let n = MIN_TICK; n <= MAX_TICK; n++) out.push({ odds: 'decimal', hundredths: n });
  return out;
}

/** An American price's exact decimal, as a fraction. */
function americanDecimal(text: string): { num: number; den: number } {
  const a = Number(text);
  return a >= 100 ? { num: 100 + a, den: 100 } : { num: -a + 100, den: -a };
}

/** A shown decimal's exact value, as thousandths. */
function shownThousandths(text: string): number {
  const [whole, part = ''] = text.split('.') as [string, string?];
  return Number(whole) * 1000 + Number(part.padEnd(3, '0'));
}

/** Whether p/q <= r/s, for positive integers. */
const atMost = (p: number, q: number, r: number, s: number): boolean => BigInt(p) * BigInt(s) <= BigInt(r) * BigInt(q);

describe('price', () => {
  it('reads American and decimal prices exactly, and refuses the rest', () => {
    assert.equal(parseAmerican('+150'), 150);
    assert.equal(parseAmerican('150'), 150);
    assert.equal(parseAmerican('-110'), -110);
    assert.equal(parseAmerican('100'), 100);
    assert.equal(parseAmerican('-100'), -100);
    assert.equal(parseAmerican('+10000'), 10_000);
    assert.equal(parseAmerican('-10000'), -10_000);
    for (const bad of ['99', '-99', '+10001', '-10001', '1.5', '+-110', 'abc', '', ' 150', '0', '+0', '1e3', '0x96']) assert.equal(parseAmerican(bad), null, bad);
    assert.equal(parseDecimal('1.9'), 190);
    assert.equal(parseDecimal('2.50'), 250);
    assert.equal(parseDecimal('1.01'), 101);
    assert.equal(parseDecimal('101.00'), 10_100);
    assert.equal(parseDecimal('2'), 200);
    for (const bad of ['1.00', '1', '101.01', '1.919', '-1.5', '', '1.', '.5', '1e2', '2,50']) assert.equal(parseDecimal(bad), null, bad);
  });

  it('the bet limit is never above the typed price, for every allowed price', () => {
    for (const t of allTyped()) {
      const d = exactDecimal(t);
      const b = betLimit(t);
      assert.ok(b >= MIN_TICK && b <= MAX_TICK, `${typedText(t)}: ${b}`);
      assert.ok(atMost(b, 100, d.num, d.den), `${typedText(t)}: ${b}`);
      // And it is the nearest step: one more is above the typed price.
      assert.ok(!atMost(b + 1, 100, d.num, d.den), `${typedText(t)}: ${b} is not the nearest step`);
    }
  });

  it('a quote at exactly the typed price is always met', () => {
    let pairs = 0;
    for (const t of allTyped()) {
      const d = exactDecimal(t);
      const b = betLimit(t);
      // The maker tick whose bettor decimal is exactly d: R/(R-100) = num/den, R = 100 num / (num - den).
      if (d.num === d.den) continue;
      const r = (100 * d.num) / (d.num - d.den);
      if (!Number.isInteger(r) || r < MIN_TICK || r > MAX_TICK) continue;
      pairs++;
      assert.ok(meets(b, r), `${typedText(t)} does not meet a quote at its own price (tick ${r})`);
    }
    assert.ok(pairs > 100);
  });

  it('never worse than is the worst price the limit can meet: the highest meeting tick meets, the next does not', () => {
    for (let b = MIN_TICK; b <= MAX_TICK; b++) {
      const h = highestMeetingTick(b);
      assert.ok(meets(b, h), `limit ${b}`);
      if (h < MAX_TICK) assert.ok(!meets(b, h + 1), `limit ${b}`);
      // Every meeting quote returns at least B/100: the return falls as the tick rises, so the highest is the least.
      assert.ok(atMost(b, 100, h, h - 100), `limit ${b}`);
      // The displayed never-worse price is at most the exact return at that tick, in both displays.
      const am = americanDecimal(bettorAmerican(h));
      assert.ok(atMost(am.num, am.den, h, h - 100), `limit ${b}: ${bettorAmerican(h)}`);
      assert.ok(atMost(shownThousandths(bettorPrice(h, 'decimal')), 1000, h, h - 100), `limit ${b}`);
    }
  });

  it('what to type to take a quote always meets that quote, in both displays', () => {
    for (let r = MIN_TICK; r <= MAX_TICK; r++) {
      const american = parseAmerican(typeToTake(r, 'american'));
      assert.ok(american !== null, `tick ${r}`);
      assert.ok(meets(betLimit({ odds: 'american', american }), r), `tick ${r}: ${typeToTake(r, 'american')}`);
      const decimal = parseDecimal(typeToTake(r, 'decimal'));
      assert.ok(decimal !== null, `tick ${r}`);
      assert.ok(meets(betLimit({ odds: 'decimal', hundredths: decimal }), r), `tick ${r}: ${typeToTake(r, 'decimal')}`);
    }
  });

  it("a quote's tick never gives a bettor more than the maker typed, and is the lowest that does not", () => {
    for (const t of allTyped()) {
      const d = exactDecimal(t);
      const r = quoteTick(t);
      assert.ok(r >= MIN_TICK && r <= MAX_TICK, `${typedText(t)}: ${r}`);
      assert.ok(atMost(r, r - 100, d.num, d.den), `${typedText(t)}: tick ${r}`);
      if (r - 1 >= MIN_TICK) assert.ok(!atMost(r - 1, r - 101, d.num, d.den), `${typedText(t)}: tick ${r - 1} is lower`);
    }
  });

  it('no displayed price is better than the exact price, at every tick', () => {
    for (let r = MIN_TICK; r <= MAX_TICK; r++) {
      const b = americanDecimal(bettorAmerican(r));
      assert.ok(atMost(b.num, b.den, r, r - 100), `bettor at ${r}: ${bettorAmerican(r)}`);
      assert.ok(atMost(shownThousandths(bettorPrice(r, 'decimal')), 1000, r, r - 100), `bettor at ${r}`);
      const m = americanDecimal(makerAmerican(r));
      assert.ok(atMost(m.num, m.den, r, 100), `maker at ${r}: ${makerAmerican(r)}`);
      assert.ok(atMost(shownThousandths(makerPrice(r, 'decimal')), 1000, r, 100), `maker at ${r}`);
    }
  });

  it('a bet at -110 has limit 190, meets a quote at -110, and never worse than reads -111', () => {
    const t: Typed = { odds: 'american', american: -110 };
    assert.equal(betLimit(t), 190);
    assert.ok(meets(190, 210));
    assert.equal(bettorPrice(210, 'american'), '-110');
    assert.equal(bettorPrice(highestMeetingTick(190), 'american'), '-111');
    // The decimal display of the same bet against the same quote, typed as 1.90.
    const d: Typed = { odds: 'decimal', hundredths: 190 };
    assert.equal(betLimit(d), 190);
    assert.equal(bettorPrice(210, 'decimal'), '1.909');
    assert.equal(bettorPrice(highestMeetingTick(190), 'decimal'), '1.90');
  });

  it('the limit is B/100 at most the typed price, and a meeting quote may return less than the typed price', () => {
    // -110 is 1.90909...; its limit is 190; the highest tick it meets, 211, returns 211/111 = 1.9009.
    const t: Typed = { odds: 'american', american: -110 };
    const d = exactDecimal(t);
    assert.equal(highestMeetingTick(190), 211);
    assert.ok(atMost(190, 100, 211, 111), 'at least B/100');
    assert.ok(!atMost(d.num, d.den, 211, 111), 'less than the typed price, as the rule allows');
  });

  it('a typed decimal of 1.91 is limit 191, which does not meet a quote at tick 210', () => {
    assert.equal(betLimit({ odds: 'decimal', hundredths: 191 }), 191);
    assert.equal(meets(191, 210), false);
  });

  it('-300 has limit 133 and never worse than reads -303', () => {
    assert.equal(betLimit({ odds: 'american', american: -300 }), 133);
    assert.equal(bettorPrice(highestMeetingTick(133), 'american'), '-303');
  });

  it('+150 has limit 250 and +149 has limit 249', () => {
    assert.equal(betLimit({ odds: 'american', american: 150 }), 250);
    assert.equal(betLimit({ odds: 'american', american: 149 }), 249);
    assert.equal(betLimit({ odds: 'decimal', hundredths: 249 }), 249);
  });

  it('a quote typed at +150 or 2.50 is tick 167, shown to a bettor as +149 or 2.492', () => {
    assert.equal(quoteTick({ odds: 'american', american: 150 }), 167);
    assert.equal(quoteTick({ odds: 'american', american: 151 }), 167);
    assert.equal(quoteTick({ odds: 'decimal', hundredths: 250 }), 167);
    assert.equal(bettorPrice(167, 'american'), '+149');
    assert.equal(bettorPrice(167, 'decimal'), '2.492');
    assert.equal(makerPrice(167, 'american'), '-150');
  });

  it('a bet typed at +150 does not meet a quote typed at +150, and is told to type +149', () => {
    assert.equal(meets(betLimit({ odds: 'american', american: 150 }), 167), false);
    assert.equal(typeToTake(167, 'american'), '+149');
    assert.equal(typeToTake(167, 'decimal'), '2.49');
    assert.ok(meets(betLimit({ odds: 'american', american: 149 }), 167));
  });

  it('even money is tick 200, shown as +100 or 2.00', () => {
    assert.equal(bettorPrice(200, 'american'), '+100');
    assert.equal(makerPrice(200, 'american'), '+100');
    assert.equal(bettorPrice(200, 'decimal'), '2.00');
    assert.equal(quoteTick({ odds: 'american', american: 100 }), 200);
    assert.equal(quoteTick({ odds: 'american', american: -100 }), 200);
    assert.equal(betLimit({ odds: 'american', american: -100 }), 200);
  });

  it('says the price differs only when the shown price is not the typed one; +100 and -100 count equal', () => {
    assert.equal(displayDiffers({ odds: 'american', american: 150 }, 167), true);
    assert.equal(displayDiffers({ odds: 'american', american: -110 }, 210), false);
    assert.equal(displayDiffers({ odds: 'american', american: 100 }, 200), false);
    assert.equal(displayDiffers({ odds: 'american', american: -100 }, 200), false);
    assert.equal(displayDiffers({ odds: 'decimal', hundredths: 250 }, 167), true);
    assert.equal(displayDiffers({ odds: 'decimal', hundredths: 200 }, 200), false);
    assert.equal(displayDiffers({ odds: 'decimal', hundredths: 300 }, 150), false);
  });

  it('decimal prices are rounded down to three places, trailing zeros trimmed to two', () => {
    assert.equal(decimalDown({ num: 210, den: 110 }), '1.909');
    assert.equal(decimalDown({ num: 190, den: 100 }), '1.90');
    assert.equal(decimalDown({ num: 167, den: 67 }), '2.492');
    assert.equal(decimalDown({ num: 250, den: 100 }), '2.50');
    assert.equal(decimalDown({ num: 10_100, den: 100 }), '101.00');
    assert.equal(typedText({ odds: 'decimal', hundredths: 190 }), '1.90');
    assert.equal(typedText({ odds: 'american', american: 149 }), '+149');
  });
});
