import { readFile, writeFile, rename } from 'node:fs/promises';

const ASSETS = [
  { base: 'BTC', symbol: 'BTC-PERP.HYPERLIQUID', decimals: 4 },
  { base: 'ETH', symbol: 'ETH-PERP.HYPERLIQUID', decimals: 3 },
  { base: 'SOL', symbol: 'SOL-PERP.HYPERLIQUID', decimals: 2 },
];
const HL_URL = 'https://api.hyperliquid.xyz/info';
const MAX_GROSS = 0.15;
const MIN_SYMBOL = 0.02;
const MAX_SYMBOL = 0.06;
const REBALANCE_BAND = 0.015;
const COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function ema(values, period) {
  if (!Array.isArray(values) || values.length < period) return NaN;
  const alpha = 2 / (period + 1);
  let result = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (const value of values.slice(period)) result = alpha * value + (1 - alpha) * result;
  return result;
}

export function stdev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
}

export function analyzeSeries(closes) {
  const prices = closes.map(Number).filter((x) => Number.isFinite(x) && x > 0);
  if (prices.length < 48) return { direction: 0, strength: 0, volatility: Infinity, trend: 0, return24h: 0 };
  const fast = ema(prices, 12);
  const slow = ema(prices, 48);
  const return24h = prices.length > 24 ? prices.at(-1) / prices.at(-25) - 1 : 0;
  const returns = prices.slice(1).map((p, i) => Math.log(p / prices[i]));
  const volatility = stdev(returns.slice(-72));
  const trend = fast / slow - 1;
  const trendSignal = Math.abs(trend) > 0.0008;
  const returnSignal = Math.abs(return24h) > 0.008 && Math.sign(trend) === Math.sign(return24h);
  const direction = trendSignal || returnSignal ? Math.sign(trend) : 0;
  const strength = direction ? Math.min(1, Math.abs(trend) / Math.max(volatility, 0.0001)) : 0;
  return { direction, strength, volatility, trend, return24h };
}

export function targetNotionals(equity, analyses) {
  const raw = ASSETS.map(({ base }) => {
    const a = analyses[base];
    if (!a || !a.direction || !Number.isFinite(a.volatility)) return 0;
    const size = MIN_SYMBOL + (MAX_SYMBOL - MIN_SYMBOL) * Math.min(1, Math.max(0, a.strength || 0));
    return a.direction * size * equity;
  });
  const gross = raw.reduce((sum, n) => sum + Math.abs(n), 0);
  const scale = gross > MAX_GROSS * equity ? MAX_GROSS * equity / gross : 1;
  return Object.fromEntries(ASSETS.map(({ base }, i) => [base, raw[i] * scale]));
}

export function makeClientOrderId(commit8, n) {
  if (!/^[a-f0-9]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be exactly 8 lowercase hexadecimal characters');
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('order counter must be a positive safe integer');
  return `mf1.${commit8}.${n}`;
}

export function floorQty(quantity, decimals) {
  const scale = 10 ** decimals;
  return (Math.floor(Math.max(0, quantity) * scale + 1e-9) / scale).toFixed(decimals);
}

function absoluteDecimalString(value) {
  const text = String(value).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) throw new Error(`invalid position quantity: ${text}`);
  return text.startsWith('-') ? text.slice(1) : text;
}

export function planOrder({ currentQty, targetNotional, price, equity, decimals, force = false }) {
  const current = Number(currentQty || 0);
  const currentValue = current * price;
  if (!force && Math.abs(targetNotional - currentValue) <= REBALANCE_BAND * equity) return null;
  const targetQty = targetNotional / price;
  if (targetNotional === 0 && current !== 0) {
    return { side: current > 0 ? 'sell' : 'buy', qty: absoluteDecimalString(currentQty), position_effect: 'close' };
  }
  // Do not cross through zero in one order; a later tick can establish the other side.
  if (current && targetQty && Math.sign(current) !== Math.sign(targetQty)) {
    return { side: current > 0 ? 'sell' : 'buy', qty: absoluteDecimalString(currentQty), position_effect: 'close' };
  }
  const delta = targetQty - current;
  if (!delta) return null;
  const qty = floorQty(Math.abs(delta), decimals);
  if (Number(qty) <= 0) return null;
  const reducing = current !== 0 && Math.sign(delta) !== Math.sign(current) && Math.abs(delta) <= Math.abs(current);
  return { side: delta > 0 ? 'buy' : 'sell', qty, position_effect: reducing ? 'close' : 'open' };
}

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
  const body = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.slice(0, 500)}`);
  try { return JSON.parse(body); } catch { throw new Error('API returned invalid JSON'); }
}

async function predicted(path, method = 'GET', payload) {
  return request(`${process.env.PREDICTED_API_URL || 'https://predicted.gg'}${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.CT_API_KEY}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
}

async function candles(base, now) {
  return request(HL_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin: base, interval: '1h', startTime: now - 73 * 3_600_000, endTime: now } }),
  });
}

function itemsOf(result) { return Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : []; }

async function saveState(path, state) {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}

function log(event, fields = {}) { console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields })); }

export async function runTick(env = process.env, now = Date.now()) {
  if (!env.CT_API_KEY) throw new Error('CT_API_KEY is required');
  const commit8 = env.RACE_COMMIT8;
  if (!/^[a-f0-9]{8}$/.test(commit8 || '')) throw new Error('RACE_COMMIT8 is required and must be 8 lowercase hex characters');
  const statePath = env.BOT_STATE || './bot-state.json';
  let state = { n: 0, peakEquity: 100_000, lastTick: null, cooldownUntil: 0 };
  try { state = { ...state, ...JSON.parse(await readFile(statePath, 'utf8')) }; }
  catch (error) { if (error.code !== 'ENOENT') throw new Error(`cannot read state: ${error.message}`); }
  const account = await predicted('/v1/account');
  const equity = Number(account.equity ?? account.account?.equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('account response has no valid equity');
  state.peakEquity = Math.max(Number(state.peakEquity) || equity, equity);
  const positionsResponse = await predicted('/v1/positions');
  const positions = itemsOf(positionsResponse);
  const positionBySymbol = new Map(positions.map((p) => [p.symbol, p]));
  const drawdown = (state.peakEquity - equity) / state.peakEquity;
  const emergency = equity < 97_000 || drawdown > 0.03;
  if (drawdown > 0.03) state.cooldownUntil = Math.max(Number(state.cooldownUntil) || 0, now + COOLDOWN_MS);
  const inCooldown = now < (Number(state.cooldownUntil) || 0);
  let targets = Object.fromEntries(ASSETS.map(({ base }) => [base, 0]));
  let analyses = {};
  if (!emergency && !inCooldown) {
    const results = await Promise.allSettled(ASSETS.map(async (asset) => {
      const rows = await candles(asset.base, now);
      return [asset.base, analyzeSeries(rows.map((row) => row.c))];
    }));
    for (let i = 0; i < results.length; i++) {
      if (results[i].status === 'fulfilled') analyses[results[i].value[0]] = results[i].value[1];
      else log('market_data_error', { base: ASSETS[i].base, message: results[i].reason.message });
    }
    if (Object.keys(analyses).length !== ASSETS.length) return { state, skipped: 'incomplete_market_data' };
    targets = targetNotionals(equity, analyses);
  }
  const mids = await request(HL_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'allMids' }) });
  const orders = [];
  for (const asset of ASSETS) {
    const position = positionBySymbol.get(asset.symbol);
    const qtyString = String(position?.qty ?? '0');
    const price = Number(mids[asset.base]);
    if (!Number.isFinite(price) || price <= 0) { log('price_missing', { base: asset.base }); continue; }
    const order = planOrder({ currentQty: qtyString, targetNotional: targets[asset.base], price, equity, decimals: asset.decimals, force: emergency });
    if (!order) continue;
    state.n = (Number(state.n) || 0) + 1;
    const payload = { client_order_id: makeClientOrderId(commit8, state.n), symbol: asset.symbol, asset_class: 'crypto', ...order, type: 'market', time_in_force: 'gtc' };
    try {
      const response = await predicted('/v1/orders', 'POST', payload);
      orders.push({ client_order_id: payload.client_order_id, symbol: asset.symbol, response });
      log('order_submitted', { client_order_id: payload.client_order_id, symbol: asset.symbol, side: order.side, qty: order.qty, position_effect: order.position_effect });
    } catch (error) {
      log('order_error', { client_order_id: payload.client_order_id, symbol: asset.symbol, message: error.message });
      // Keep the counter to avoid reusing a tag for a later, different request.
      await saveState(statePath, { ...state, lastTick: new Date(now).toISOString() });
      return { state, orders, error: error.message };
    }
  }
  state.lastTick = new Date(now).toISOString();
  await saveState(statePath, state);
  log('tick_complete', { equity, drawdown, emergency, inCooldown, targets, analyses, submitted: orders.length });
  return { state, orders, targets, analyses };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  runTick().catch((error) => {
    const configError = error.message.includes('required') || error.message.includes('RACE_COMMIT8');
    log(configError ? 'config_error' : 'tick_error', { message: error.message });
    process.exitCode = configError ? 2 : 0;
  });
}
