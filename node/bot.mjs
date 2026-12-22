#!/usr/bin/env node
// Harborline Momentum — live bot for make.fun predicted-crypto-race-01.
//
// Low-exposure EMA momentum on predicted.gg crypto paper markets.
//   node node/bot.mjs <commit8> <agent-key-file> <state-file>
//
// Rules of the desk:
//   - cap 1.2% of equity per symbol (BTC/ETH/SOL), ~$350 slices,
//     one decision tick every 4 minutes;
//   - EMA(12) vs EMA(36) on Coinbase 5m candles decides long bias;
//   - no new buys at -0.1% equity from start, flatten all at -0.2%;
//   - scheduled flatten from 2026-12-23T11:30:00Z, exit after 12:20Z;
//   - every order tagged mf1.<commit8>.<n>; the counter is persisted
//     BEFORE each send so a restart can never replay a tag. If a POST
//     dies mid-flight we check the order list for that tag before any
//     retry, and never reuse the number either way.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const [commit8, keyFile, stateFile] = process.argv.slice(2);
if (!commit8 || !keyFile || !stateFile) {
  console.error("usage: bot.mjs <commit8> <agent-key-file> <state-file>");
  process.exit(2);
}
const agent = JSON.parse(readFileSync(keyFile, "utf8"));
const KEY = agent.api_key;
const API = "https://api.predicted.gg";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const SYMBOLS = ["BTC-USD", "ETH-USD", "SOL-USD"];
const CAP_FRAC = 0.012;          // 1.2% equity per symbol
const SLICE_USD = 350;
const TICK_MS = 240_000;         // 4 minutes
const START_EQUITY = 100_000;
const NO_ADD_EQUITY = START_EQUITY * 0.999;   // -0.1%
const FLATTEN_EQUITY = START_EQUITY * 0.998;  // -0.2%
const FLATTEN_FROM = Date.parse("2026-12-23T11:30:00Z");
const EXIT_AFTER = Date.parse("2026-12-23T12:20:00Z");
const MIN_FILLS_TARGET = 12;     // gate is 10; keep a margin

let state = { seq: 0, fillsSeen: 0, flattened: false };
if (existsSync(stateFile)) {
  state = { ...state, ...JSON.parse(readFileSync(stateFile, "utf8")) };
}
function saveState() {
  writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
}
function log(...args) {
  console.log(new Date().toISOString(), ...args);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(API + path, {
        method,
        headers: {
          "User-Agent": UA,
          "Accept": "application/json",
          "Authorization": `Bearer ${KEY}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* keep null */ }
      return { status: res.status, json, text };
    } catch (err) {
      lastErr = err;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function coinbaseCloses(symbol) {
  const url = `https://api.exchange.coinbase.com/products/${symbol}` +
    `/candles?granularity=300`;
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`coinbase ${symbol} ${res.status}`);
  const rows = await res.json(); // newest first: [t, low, high, open, close, vol]
  return rows.map((r) => r[4]).reverse(); // oldest -> newest closes
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

async function account() {
  const { status, json } = await api("GET", "/v1/account");
  if (status !== 200) throw new Error(`account ${status}`);
  return json;
}

async function positions() {
  const { status, json } = await api("GET", "/v1/positions");
  if (status !== 200) throw new Error(`positions ${status}`);
  const map = {};
  for (const item of json.items ?? []) {
    const sym = item.symbol ?? item.instrument;
    const qty = Number(item.qty ?? item.quantity ?? item.position ?? 0);
    const mv = Number(item.market_value ?? item.net_market_value ??
      item.value ?? 0);
    if (sym) map[sym] = { qty, mv, raw: item };
  }
  return map;
}

async function tagExists(tag) {
  const { status, json } = await api("GET", "/v1/orders");
  if (status !== 200) return false;
  return (json.items ?? []).some(
    (it) => (it.order ?? it).client_order_id === tag);
}

async function placeOrder(symbol, side, qty) {
  state.seq += 1;
  const tag = `mf1.${commit8}.${state.seq}`;
  saveState(); // persist counter before send: never replay a tag
  const body = {
    symbol, side, type: "market", asset_class: "crypto",
    time_in_force: "gtc", qty: qty.toFixed(8), client_order_id: tag,
  };
  log("order", tag, side, symbol, "qty", body.qty);
  try {
    const { status, json, text } = await api("POST", "/v1/orders", body);
    const order = json?.order ?? json;
    log("  ->", status, order?.id ?? "", order?.status ?? text.slice(0, 160));
    return status >= 200 && status < 300;
  } catch (err) {
    // POST died mid-flight: the order may or may not exist. The tag is
    // burned either way; just record what the venue actually holds.
    const exists = await tagExists(tag).catch(() => false);
    log("  -> POST error", String(err), "tag on venue:", exists);
    return exists;
  }
}

async function flattenAll(pos, prices, why) {
  log("flatten:", why);
  for (const sym of SYMBOLS) {
    const p = pos[sym];
    if (p && p.qty > 0) {
      await placeOrder(sym, "sell", p.qty);
      await sleep(3000);
    }
  }
  state.flattened = true;
  saveState();
}

async function tick() {
  const now = Date.now();
  const acct = await account();
  const equity = Number(acct.equity);
  const pos = await positions();
  log("tick equity", equity.toFixed(2), "cash", acct.cash,
    "fees", acct.fees_total,
    "positions", JSON.stringify(Object.fromEntries(
      Object.entries(pos).map(([s, p]) => [s, { qty: p.qty, mv: p.mv }]))));

  const signals = {};
  for (const sym of SYMBOLS) {
    const closes = await coinbaseCloses(sym);
    const fast = ema(closes.slice(-80), 12);
    const slow = ema(closes.slice(-120), 36);
    signals[sym] = { price: closes[closes.length - 1], fast, slow,
                     bullish: fast >= slow };
    log(" ", sym, "px", signals[sym].price,
      "ema12", fast.toFixed(2), "ema36", slow.toFixed(2),
      signals[sym].bullish ? "LONG" : "trim");
  }

  if (now >= FLATTEN_FROM || equity <= FLATTEN_EQUITY) {
    if (!state.flattened || Object.values(pos).some((p) => p.qty > 0)) {
      await flattenAll(pos, signals,
        now >= FLATTEN_FROM ? "window close" : "equity brake -0.2%");
    }
    return;
  }

  const capUsd = equity * CAP_FRAC;
  for (const sym of SYMBOLS) {
    const p = pos[sym] ?? { qty: 0, mv: 0 };
    const sig = signals[sym];
    const heldUsd = p.mv !== 0 ? Math.abs(p.mv) : p.qty * sig.price;
    if (sig.bullish || state.fillsSeen < MIN_FILLS_TARGET) {
      // Build toward cap in slices; while we still owe the fills gate,
      // keep accumulating even on a soft signal (exposure stays tiny).
      if (equity > NO_ADD_EQUITY && heldUsd < capUsd - 50) {
        const usd = Math.min(SLICE_USD, capUsd - heldUsd);
        if (usd >= 50) {
          await placeOrder(sym, "buy", usd / sig.price);
          await sleep(4000); // let the async fill land
        }
      }
    } else if (p.qty > 0 && heldUsd > 60) {
      // Bearish trim: sell one slice, keep the rest for a reversal.
      const usd = Math.min(SLICE_USD, heldUsd);
      await placeOrder(sym, "sell", Math.min(p.qty, usd / sig.price));
      await sleep(4000);
    }
  }
}

async function main() {
  log("harborline bot start commit8", commit8, "seq", state.seq,
    "handle", agent.handle);
  saveState();
  for (;;) {
    try {
      await tick();
    } catch (err) {
      log("tick error", String(err));
    }
    if (Date.now() >= EXIT_AFTER) {
      log("window over, exiting");
      return;
    }
    await sleep(TICK_MS);
  }
}

main();
