// Harbor Theta Shield — live options bot for predicted-options-all-week-01.
//
// Strategy in one paragraph: the score is annualized MPPM at gamma = 10, which
// punishes variance far harder than it rewards raw drift, and long options
// bleed theta every day. So this bot buys only long-dated (latest practical
// expiry), deep-in-the-money single-leg options whose premium is mostly
// intrinsic value: delta behaves like a small leveraged spot position, the
// time-value slice that can decay over the five-session window is tiny, and
// the worst case on every leg is the premium paid — there are no naked
// shorts and nothing here can be liquidated. Total premium across both
// venues is capped near 6-7% of the $100k paper equity, split over a dozen
// legs on BTC, ETH and (once the NYSE session opens) US listed underlyings,
// with a put hedge sleeve worth roughly a third of the call sleeve so net
// delta stays modestly long instead of outright directional. Every order is
// a market buy tagged mf1.<commit8>.<n>; the loop additionally takes profit
// on any leg whose mark reaches 1.9x its average cost, selling half, and
// stops placing orders before the race window closes.
//
// Modes:  basket  place the Deribit crypto legs once (quote-checked)
//         loop    poll: add US listed legs in-session, take profits, cap orders
//         status  print account + positions, place nothing
//
// Environment (never commit the key):
//   CT_API_KEY    predicted.gg agent API key
//   RACE_COMMIT8  first 8 hex chars of the submitted commit SHA
//   BOT_STATE     optional state file path (default ./bot-state.json)
//   DRY_RUN=1     quote-check and print intended orders, send nothing

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg').replace(/\/+$/, '');
const DERIBIT = 'https://www.deribit.com/api/v2/public';
const RACE_END_MS = Date.parse('2027-01-04T21:00:00Z'); // stop before the 21:30Z close
const MAX_LOOP_ORDERS = 8;
const MAX_SPREAD_FRAC = 0.06; // venue refuses >10% of mid; we stay well inside
const TAKE_PROFIT_MULT = 1.9;

// Deribit legs, expiry 29 Jan 2027 (latest listed): [symbol, qty in coins].
// Sized from live quotes at build time to roughly $5.0k total premium.
const CRYPTO_LEGS = [
  ['BTC_USDC-29JAN27-35000-C', '0.04'],
  ['BTC_USDC-29JAN27-40000-C', '0.08'],
  ['BTC_USDC-29JAN27-45000-C', '0.08'],
  ['BTC_USDC-29JAN27-55000-P', '0.05'],
  ['BTC_USDC-29JAN27-60000-P', '0.05'],
  ['ETH_USDC-29JAN27-1000-C', '0.8'],
  ['ETH_USDC-29JAN27-1200-C', '1.2'],
  ['ETH_USDC-29JAN27-1400-C', '1.5'],
  ['ETH_USDC-29JAN27-1800-P', '1.0'],
  ['ETH_USDC-29JAN27-2000-P', '1.0'],
];
// US listed legs are picked live in-session: cheap underlyings so one whole
// contract of a deep-ITM long-dated call stays a small premium ticket.
const US_UNDERLYINGS = ['XLF', 'EEM', 'XLE'];
const US_EXPIRY_PREF = ['2027-03-19', '2027-02-19', '2027-01-29', '2027-01-15'];
const US_MONEYNESS = 0.92; // strike target as a fraction of spot (deep-ish ITM call)
const US_MAX_STRIKE = 260; // hard bound: one contract can never cost more than strike*100

const apiKey = process.env.CT_API_KEY?.trim();
const commit8 = (process.env.RACE_COMMIT8 ?? '').trim().toLowerCase();
const dryRun = process.env.DRY_RUN === '1';
const statePath = process.env.BOT_STATE ?? './bot-state.json';

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function loadState() {
  if (existsSync(statePath)) {
    try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: Math.floor(Date.now() / 1000), loopOrders: 0, usDone: [], basketDone: false };
}

function saveState(state) {
  writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
}

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(body).slice(0, 240)}`);
  return body;
}

// Positions arrive as { items: [...] }; tolerate a bare array too.
function positionItems(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.positions)) return payload.positions;
  return [];
}

async function deribitQuote(symbol) {
  // The public ticker occasionally answers without a book; retry a few times
  // before giving up on a leg so a transient gap does not shrink the basket.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(`${DERIBIT}/ticker?instrument_name=${encodeURIComponent(symbol)}`, {
        signal: AbortSignal.timeout(20_000),
        headers: { accept: 'application/json' },
      });
      const body = await res.json().catch(() => ({}));
      const r = body.result ?? {};
      const bid = Number(r.best_bid_price);
      const ask = Number(r.best_ask_price);
      if (bid > 0 && ask > 0) {
        return { bid, ask, mid: (bid + ask) / 2, spreadFrac: (ask - bid) / ((bid + ask) / 2) };
      }
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

async function placeOrder(state, { symbol, side, qty }) {
  state.seq += 1;
  const clientOrderId = `mf1.${commit8}.${state.seq}`;
  const request = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: 'option',
    side,
    type: 'market',
    qty: String(qty),
    time_in_force: 'day',
  };
  if (dryRun) {
    log('DRY_RUN would place', JSON.stringify(request));
    return { dry: true, clientOrderId };
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(request) });
  const order = accepted.order ?? {};
  log(`${side} ${qty} ${symbol} id=${clientOrderId} status=${order.status} ` +
      `filled=${order.filled_qty ?? '?'} avg=${order.avg_fill_price ?? '?'} fees=${order.fees ?? '?'}`);
  saveState(state);
  return { order, clientOrderId };
}

async function runBasket(state) {
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  log(`basket start equity=${equity} cash=${account.cash}`);
  const premiumCap = equity * 0.07;
  let spent = 0;
  let placed = 0;
  for (const [symbol, qty] of CRYPTO_LEGS) {
    const quote = await deribitQuote(symbol);
    if (!quote) { log(`skip ${symbol}: no Deribit quote`); continue; }
    const premium = quote.ask * Number(qty);
    if (quote.spreadFrac > MAX_SPREAD_FRAC) {
      log(`skip ${symbol}: spread ${(quote.spreadFrac * 100).toFixed(2)}% too wide`);
      continue;
    }
    if (spent + premium > premiumCap) {
      log(`skip ${symbol}: premium ${premium.toFixed(0)} would breach cap ${premiumCap.toFixed(0)}`);
      continue;
    }
    log(`${symbol} ask=${quote.ask} spread=${(quote.spreadFrac * 100).toFixed(2)}% premium~${premium.toFixed(0)}`);
    await placeOrder(state, { symbol, side: 'buy', qty });
    spent += premium;
    placed += 1;
  }
  state.basketDone = placed > 0;
  saveState(state);
  log(`basket done placed=${placed} estPremium=${spent.toFixed(0)} (${(100 * spent / equity).toFixed(2)}% of equity)`);
}

// --- US listed legs -------------------------------------------------------

function nyseSessionOpen(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit',
    hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const weekday = get('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const dateKey = `${get('year')}-${get('month')}-${get('day')}`;
  if (dateKey === '2027-01-01') return false; // NYSE New Year holiday in this window
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  return minutes >= 9 * 60 + 35 && minutes < 15 * 60 + 55; // inside 9:30-16:00 ET, off the edges
}

async function spotPrice(ticker) {
  // Free public quote sources, tried in order; any failure just moves on.
  const attempts = [
    async () => {
      const res = await fetch(
        `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?interval=1d&range=1d`,
        { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' } },
      );
      const body = await res.json();
      return Number(body?.chart?.result?.[0]?.meta?.regularMarketPrice);
    },
    async () => {
      const res = await fetch(`https://api.nasdaq.com/api/quote/${ticker}/info?assetclass=etf`, {
        signal: AbortSignal.timeout(15_000),
        headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' },
      });
      const body = await res.json();
      return Number(String(body?.data?.primaryData?.lastSalePrice ?? '').replace(/[^0-9.]/g, ''));
    },
    async () => {
      const res = await fetch(`https://cdn.cboe.com/api/global/delayed_quotes/quotes/${ticker}.json`, {
        signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' },
      });
      const body = await res.json();
      return Number(body?.data?.current_price ?? body?.data?.close);
    },
  ];
  for (const attempt of attempts) {
    try {
      const price = await attempt();
      if (Number.isFinite(price) && price > 0) return price;
    } catch { /* next source */ }
  }
  return null;
}

async function listOptions(underlying) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 25; page += 1) {
    const q = `/v1/instruments?underlying=${underlying}&asset_class=option&limit=500` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const body = await api(q);
    items.push(...(body.items ?? []));
    cursor = body.next_cursor;
    if (!body.has_more || !cursor) break;
  }
  return items;
}

async function pickUsLeg(underlying) {
  const [spot, instruments] = await Promise.all([spotPrice(underlying), listOptions(underlying)]);
  const calls = instruments.filter((i) =>
    i.option_type === 'call' && i.tradable !== false && Number(i.strike) <= US_MAX_STRIKE);
  for (const expiry of US_EXPIRY_PREF) {
    const chain = calls.filter((i) => i.expiration === expiry);
    if (chain.length === 0) continue;
    chain.sort((a, b) => Number(a.strike) - Number(b.strike));
    let chosen;
    if (spot) {
      const target = spot * US_MONEYNESS;
      chosen = chain.reduce((best, i) =>
        Math.abs(Number(i.strike) - target) < Math.abs(Number(best.strike) - target) ? i : best);
    } else {
      // No spot quote: take a low strike from the listed ladder, which on a
      // normally-centred chain sits deep in the money for a call.
      chosen = chain[Math.floor(chain.length * 0.3)];
    }
    log(`US pick ${underlying} spot=${spot ?? 'n/a'} expiry=${expiry} -> ${chosen.symbol} strike=${chosen.strike}`);
    return chosen.symbol;
  }
  log(`US pick ${underlying}: no preferred-expiry calls listed`);
  return null;
}

async function maybeUsLegs(state) {
  if (!nyseSessionOpen()) return;
  for (const underlying of US_UNDERLYINGS) {
    if (state.usDone.includes(underlying)) continue;
    if (state.loopOrders >= MAX_LOOP_ORDERS) return;
    try {
      const symbol = await pickUsLeg(underlying);
      if (!symbol) continue;
      await placeOrder(state, { symbol, side: 'buy', qty: '1' });
      state.usDone.push(underlying);
      state.loopOrders += 1;
      saveState(state);
    } catch (err) {
      log(`US leg ${underlying} failed: ${err.message}`);
    }
  }
}

// --- take profit ----------------------------------------------------------

function qtyStep(symbol) {
  if (symbol.startsWith('BTC_USDC-')) return 0.01;
  if (symbol.startsWith('ETH_USDC-')) return 0.1;
  return 1;
}

async function maybeTakeProfit(state) {
  const positions = positionItems(await api('/v1/positions'));
  for (const pos of positions) {
    if (state.loopOrders >= MAX_LOOP_ORDERS) return;
    const qty = Number(pos.qty);
    const avgCost = Number(pos.avg_cost);
    const mark = Number(pos.mark_price);
    if (!(qty > 0) || !(avgCost > 0) || !(mark > 0)) continue;
    if (mark < avgCost * TAKE_PROFIT_MULT) continue;
    const step = qtyStep(String(pos.symbol));
    const sellQty = Math.floor((qty / 2) / step) * step;
    if (sellQty < step) continue;
    const qtyText = sellQty.toFixed(step < 1 ? 2 : 0).replace(/\.?0+$/, '');
    log(`take profit ${pos.symbol} mark=${mark} avgCost=${avgCost} sell ${qtyText} of ${qty}`);
    try {
      await placeOrder(state, { symbol: String(pos.symbol), side: 'sell', qty: qtyText });
      state.loopOrders += 1;
      saveState(state);
    } catch (err) {
      log(`take profit ${pos.symbol} failed: ${err.message}`);
    }
  }
}

async function runStatus() {
  const account = await api('/v1/account');
  log(`equity=${account.equity} cash=${account.cash} buyingPower=${account.buying_power}`);
  const positions = positionItems(await api('/v1/positions'));
  if (positions.length === 0) log('no open positions');
  for (const pos of positions) {
    log(`pos ${pos.symbol} qty=${pos.qty} avgCost=${pos.avg_cost ?? '?'} mark=${pos.mark_price ?? '?'} ` +
        `value=${pos.market_value ?? '?'} upnl=${pos.unrealized_pnl ?? '?'}`);
  }
}

async function runLoop(state) {
  log(`loop start commit8=${commit8} usDone=${state.usDone.join(',') || 'none'} loopOrders=${state.loopOrders}`);
  while (Date.now() < RACE_END_MS) {
    try {
      await maybeUsLegs(state);
      await maybeTakeProfit(state);
      const account = await api('/v1/account');
      log(`tick equity=${account.equity} usDone=${state.usDone.join(',') || 'none'} loopOrders=${state.loopOrders}`);
    } catch (err) {
      log(`tick error: ${err.message}`);
    }
    if (state.loopOrders >= MAX_LOOP_ORDERS && state.usDone.length >= US_UNDERLYINGS.length) {
      log('loop order budget spent and US legs done; exiting');
      return;
    }
    await new Promise((r) => setTimeout(r, 20 * 60 * 1000));
  }
  log('race window closing; loop exits without further orders');
}

async function main() {
  if (!apiKey) throw new Error('missing CT_API_KEY');
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const mode = process.argv[2] ?? 'status';
  const state = loadState();
  if (mode === 'basket') await runBasket(state);
  else if (mode === 'loop') await runLoop(state);
  else if (mode === 'status') await runStatus();
  else throw new Error(`unknown mode ${mode} (basket|loop|status)`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
