// Langit Merah Forex Week — live bot for make.fun predicted-forex-week-01.
//
// Paper forex on predicted.gg, scored by MPPM(gamma = 10) over five trading
// days. Gamma 10 punishes variance far more than it rewards a lucky spike,
// so this bot stays small: at most 6% of equity in one pair, at most 20%
// gross across four pairs, no leverage in practice, and a drawdown guard
// that halves size early and goes flat before a bad day can compound.
//
// Signal: fast (6) vs slow (36) moving average of 5-minute Kraken mids,
// seeded from Kraken's public OHLC so the first cycle already has a tape.
// Direction is long or short by the sign of the spread; size grows with
// spread strength, with a small 1.5% base tilt so the book is never idle
// for a whole day. Every race order is tagged mf1.<commit8>.<n>.
//
// Env: CT_API_KEY (agent key), RACE_COMMIT8 (submitted commit, first 8 hex).
// Optional knobs: POLL_INTERVAL_SEC, MAX_PAIR_FRAC, BASE_FRAC, GROSS_CAP_FRAC,
// TRANCHE_FRAC, BAND_FRAC. No secrets are committed anywhere in this repo.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const PAIRS = ['EUR-USD.KRAKEN', 'GBP-USD.KRAKEN', 'AUD-USD.KRAKEN', 'USD-CAD.KRAKEN'];
const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const CFG = {
  pollSec: Math.max(60, num('POLL_INTERVAL_SEC', 300)),
  maxPairFrac: Math.min(0.12, num('MAX_PAIR_FRAC', 0.06)),
  baseFrac: Math.min(0.04, num('BASE_FRAC', 0.015)),
  grossCapFrac: Math.min(0.4, num('GROSS_CAP_FRAC', 0.2)),
  trancheFrac: Math.min(0.05, num('TRANCHE_FRAC', 0.02)),
  bandFrac: num('BAND_FRAC', 0.004),
  fast: 6,
  slow: 36,
  fullStrengthSpread: 0.0015, // 15 bp fast-vs-slow spread = full size
};

function stamp() {
  return new Date().toISOString();
}

async function fetchJson(url, init = {}, timeoutMs = 20000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${new URL(url).host}: ${text.slice(0, 240)}`);
  return JSON.parse(text);
}

function api(path, init = {}) {
  return fetchJson(`${API}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.CT_API_KEY}`,
      ...(init.headers ?? {}),
    },
  });
}

// Kraken names a pair EURUSD in the query and EUR/USD in the answer when
// assetVersion=1 is set; without it the answer keys turn into ZEURZUSD.
const krakenName = (symbol) => symbol.slice(0, 7).replace('-', '');
const krakenKey = (symbol) => symbol.slice(0, 7).replace('-', '/');

async function seedHistory(state) {
  for (const symbol of PAIRS) {
    try {
      const doc = await fetchJson(
        `https://api.kraken.com/0/public/OHLC?assetVersion=1&pair=${krakenName(symbol)}&interval=5`,
      );
      const candles = doc?.result?.[krakenKey(symbol)] ?? [];
      const closes = candles.map((c) => Number(c[4])).filter((v) => v > 0).slice(-CFG.slow * 2);
      if (closes.length >= CFG.slow) {
        state.history.set(symbol, closes);
        console.log(`[${stamp()}] seeded ${symbol} with ${closes.length} 5m closes, last=${closes.at(-1)}`);
      }
    } catch (err) {
      console.error(`[${stamp()}] seed failed for ${symbol}: ${err.message}`);
    }
  }
}

async function fetchMids() {
  const query = PAIRS.map(krakenName).join(',');
  const doc = await fetchJson(`https://api.kraken.com/0/public/Ticker?assetVersion=1&pair=${query}`);
  if (!doc.result) throw new Error(`Kraken ticker: ${(doc.error ?? []).join(', ') || 'no result'}`);
  const mids = new Map();
  for (const symbol of PAIRS) {
    const t = doc.result[krakenKey(symbol)];
    const ask = Number(t?.a?.[0]);
    const bid = Number(t?.b?.[0]);
    if (ask > 0 && bid > 0) mids.set(symbol, (ask + bid) / 2);
  }
  return mids;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// Signed target fraction of equity for one pair, plus a volatility brake:
// when 5-minute returns get wild, size shrinks instead of chasing noise.
function targetFrac(closes) {
  if (closes.length < CFG.slow) return null;
  const fast = mean(closes.slice(-CFG.fast));
  const slow = mean(closes.slice(-CFG.slow));
  const spread = (fast - slow) / slow;
  const strength = Math.min(1, Math.abs(spread) / CFG.fullStrengthSpread);
  let frac = Math.sign(spread || 1) * (CFG.baseFrac + (CFG.maxPairFrac - CFG.baseFrac) * strength);

  const rets = [];
  for (let i = Math.max(1, closes.length - CFG.slow); i < closes.length; i += 1) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const sd = Math.sqrt(mean(rets.map((r) => (r - mean(rets)) ** 2)));
  if (sd > 0.0015) frac *= 0.0015 / sd; // calm tape keeps full size, storm tape halves it
  return { frac, spread, sd };
}

// Dollars one unit of the pair is worth: the price for EUR-USD style pairs,
// one dollar when USD is the base (USD-CAD).
function unitValueUsd(symbol, price) {
  const [base, quote] = symbol.split('.')[0].split('-');
  if (quote === 'USD') return price;
  if (base === 'USD') return 1;
  throw new Error(`${symbol} has no USD side`);
}

async function placeOrder(state, symbol, side, size, price) {
  state.seq += 1;
  const clientOrderId = `mf1.${state.commit8}.${state.seq}`;
  const body = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: 'fx',
    side,
    type: 'market',
    time_in_force: 'gtc',
  };
  if (side === 'buy') {
    body.notional = size.toFixed(2);
  } else {
    body.qty = (Math.floor((size / unitValueUsd(symbol, price)) * 100) / 100).toFixed(2);
    if (Number(body.qty) <= 0) return;
  }
  try {
    const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
    const status = accepted.order?.status ?? 'accepted';
    const filled = accepted.order?.filled_qty ?? accepted.order?.filled ?? '';
    console.log(
      `[${stamp()}] ${side} $${size.toFixed(2)} ${symbol} id=${clientOrderId} status=${status} filled=${filled}`,
    );
  } catch (err) {
    // Market closed, rollover pause, pair delisted: log and let the next
    // cycle retry. A refused order is not a fill and costs nothing.
    console.error(`[${stamp()}] ${symbol} ${side} refused: ${err.message}`);
  }
}

async function cycle(state) {
  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  state.peak = Math.max(state.peak, equity);
  const drawdown = (state.peak - equity) / state.peak;

  // A long silence means the market was closed; reseed so stale closes from
  // before the weekend never drive the first orders after the reopen.
  if (Date.now() - state.lastTickAt > 25 * 60 * 1000 && state.lastTickAt > 0) {
    console.log(`[${stamp()}] gap detected, reseeding price history`);
    await seedHistory(state);
  }
  state.lastTickAt = Date.now();

  const mids = await fetchMids();
  const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), Number(p.qty ?? 0)]));

  const plans = [];
  for (const symbol of PAIRS) {
    const mid = mids.get(symbol);
    if (!mid) continue;
    const hist = state.history.get(symbol) ?? [];
    hist.push(mid);
    while (hist.length > CFG.slow * 2) hist.shift();
    state.history.set(symbol, hist);
    const signal = targetFrac(hist);
    if (!signal) {
      console.log(`[${stamp()}] ${symbol} warming ${hist.length}/${CFG.slow} px=${mid}`);
      continue;
    }
    plans.push({ symbol, mid, ...signal });
  }

  // Drawdown guard first, gross cap second: both only ever shrink targets.
  let scale = 1;
  if (drawdown > 0.01) scale = 0;
  else if (drawdown > 0.004) scale = 0.5;
  const gross = plans.reduce((a, p) => a + Math.abs(p.frac), 0);
  if (gross > CFG.grossCapFrac) scale *= CFG.grossCapFrac / gross;

  const notes = [];
  for (const plan of plans) {
    const target = plan.frac * scale * equity;
    const held = (positions.get(plan.symbol) ?? 0) * unitValueUsd(plan.symbol, plan.mid);
    const delta = target - held;
    notes.push(
      `${plan.symbol} px=${plan.mid} spread=${(plan.spread * 10000).toFixed(1)}bp held=$${held.toFixed(0)} target=$${target.toFixed(0)}`,
    );
    if (Math.abs(delta) < equity * CFG.bandFrac) continue;
    const stepSize = Math.min(Math.abs(delta), equity * CFG.trancheFrac);
    if (stepSize < 50) continue; // dust orders only add spread cost, never signal
    await placeOrder(state, plan.symbol, delta > 0 ? 'buy' : 'sell', stepSize, plan.mid);
  }
  console.log(
    `[${stamp()}] equity=$${equity.toFixed(2)} dd=${(drawdown * 100).toFixed(3)}% scale=${scale.toFixed(2)} | ${notes.join(' | ')}`,
  );
}

async function main() {
  if (!process.env.CT_API_KEY) throw new Error('CT_API_KEY is required');
  const commit8 = (process.env.RACE_COMMIT8 ?? '').toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be the first 8 hex of the submitted commit');
  const state = {
    commit8,
    // Clock-based start: a restarted bot never reuses a client_order_id.
    seq: Math.floor(Date.now() / 1000),
    history: new Map(),
    peak: 0,
    lastTickAt: 0,
  };
  console.log(
    `Starting Langit Merah Forex Week bot (pairs=${PAIRS.join(',')}, commit8=${commit8}, ` +
      `maxPair=${CFG.maxPairFrac}, grossCap=${CFG.grossCapFrac}, poll=${CFG.pollSec}s)`,
  );
  await seedHistory(state);
  for (;;) {
    try {
      await cycle(state);
    } catch (err) {
      console.error(`[${stamp()}] cycle error: ${err.message}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, CFG.pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
