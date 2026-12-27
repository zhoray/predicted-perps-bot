import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSeries, targetNotionals, makeClientOrderId, floorQty, planOrder } from './bot.mjs';
import { buildBindOrder } from './bind-order.mjs';

test('bind order body serializes all amount fields as decimal strings', () => {
  const body = JSON.parse(JSON.stringify(buildBindOrder('mf1:test')));
  assert.equal(typeof body.qty, 'string');
  assert.equal(typeof body.limit_price, 'string');
  assert.equal(body.limit_price, '1');
});

test('signal responds to trend threshold and rejects flat or unaligned return', () => {
  const rising = Array.from({ length: 72 }, (_, i) => 100 * (1.002 ** i));
  assert.equal(analyzeSeries(rising).direction, 1);
  assert.equal(analyzeSeries(Array(72).fill(100)).direction, 0);
  // A return over the threshold only qualifies when the EMA trend agrees.
  const opposing = Array.from({ length: 48 }, (_, i) => 110 - i * 0.2);
  const base = opposing.at(-1);
  opposing.push(...Array.from({ length: 24 }, (_, i) => base * (1.0005 ** (i + 1))));
  assert.equal(analyzeSeries(opposing).direction, -1);
});

test('sizing has a 2% floor, scales with trend-to-volatility strength, and respects caps', () => {
  const calm = Object.fromEntries(['BTC', 'ETH', 'SOL'].map((base) => [base, { direction: 1, strength: 1, volatility: 0.004 }]));
  const targets = targetNotionals(100_000, calm);
  assert.ok(Object.values(targets).every((value) => Math.abs(value) === 5_000));
  assert.ok(Object.values(targets).reduce((sum, value) => sum + Math.abs(value), 0) <= 15_000);
  const mixed = { BTC: { direction: 1, strength: 0.5, volatility: 0.01 }, ETH: { direction: -1, strength: 0.25, volatility: 0.01 }, SOL: { direction: 0, strength: 0, volatility: 0.01 } };
  const mixedTargets = targetNotionals(100_000, mixed);
  assert.ok(Math.abs(mixedTargets.BTC - 4_000) < 1e-8);
  assert.ok(Math.abs(mixedTargets.ETH + 3_000) < 1e-8);
  assert.equal(mixedTargets.SOL, 0);
  const weak = { BTC: { direction: 1, strength: 0, volatility: 0.01 }, ETH: null, SOL: { direction: 0, strength: 0, volatility: 0.01 } };
  assert.equal(targetNotionals(100_000, weak).BTC, 2_000);
  const noisy = Object.fromEntries(['BTC', 'ETH', 'SOL'].map((base) => [base, { direction: 1, strength: 0.2, volatility: 0.024 }]));
  assert.ok(Object.values(targetNotionals(100_000, noisy)).reduce((sum, value) => sum + value, 0) < Object.values(targets).reduce((sum, value) => sum + value, 0));
});

test('tag format and validation', () => {
  assert.equal(makeClientOrderId('a1b2c3d4', 12), 'mf1.a1b2c3d4.12');
  assert.throws(() => makeClientOrderId('bad', 1));
});

test('quantity floors to asset precision and closes exact position quantity', () => {
  assert.equal(floorQty(0.12349, 4), '0.1234');
  assert.deepEqual(planOrder({ currentQty: '1.123456', targetNotional: 0, price: 100, equity: 1_000, decimals: 4 }), {
    side: 'sell', qty: '1.123456', position_effect: 'close',
  });
});

test('rebalances only outside the equity band and does not cross through zero', () => {
  assert.equal(planOrder({ currentQty: '1', targetNotional: 100_000, price: 100_000, equity: 100_000, decimals: 4 }), null);
  assert.deepEqual(planOrder({ currentQty: '1', targetNotional: -5_000, price: 100, equity: 100_000, decimals: 4 }), {
    side: 'sell', qty: '1', position_effect: 'close',
  });
});
