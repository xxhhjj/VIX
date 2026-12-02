#!/usr/bin/env node
/**
 * Build data/latest.json + data/history.json from:
 *   - Cboe daily futures settlement CSV (VIX futures, product "VX")
 *   - CNBC quote/chart API (.VIX spot)
 *
 * Usage:
 *   node scripts/fetch-data.mjs [--days=140] [--date=YYYY-MM-DD]
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');
const LATEST_FILE = path.join(DATA_DIR, 'latest.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

const MAX_HISTORY_DAYS = 750;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const args = new Map();
for (const token of process.argv.slice(2)) {
  const m = token.match(/^--([^=]+)(?:=(.+))?$/);
  if (m) args.set(m[1], m[2] ?? '1');
}
const BACKFILL_DAYS = Number(args.get('days') || 140);
const DATE_OVERRIDE = args.get('date') || null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function isWeekend(dateStr) {
  const w = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  return w === 0 || w === 6;
}

function todayNY() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function fetchText(url, headers = {}, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Accept: '*/*',
          'Accept-Language': 'en-US,en;q=0.9',
          ...headers,
        },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return { text: await res.text(), res };
    } catch (err) {
      lastErr = err;
      if (i < tries - 1) await sleep(700 * (i + 1));
    }
  }
  throw lastErr;
}

function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0].split(',').map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(',');
    const row = {};
    header.forEach((h, i) => (row[h] = (cells[i] || '').trim()));
    return row;
  });
}

const settlementCache = new Map();

async function fetchSettlement(requestedDate) {
  if (settlementCache.has(requestedDate)) return settlementCache.get(requestedDate);
  const promise = (async () => {
    const url = `https://www.cboe.com/us/futures/market_statistics/settlement/csv/?dt=${requestedDate}`;
    const { text, res } = await fetchText(url);
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/FuturesSettlements_(\d{4}-\d{2}-\d{2})\.csv/);
    const actualDate = m ? m[1] : requestedDate;

    const rows = parseCsv(text).filter(
      (r) => r.Product === 'VX' && r.Symbol && r['Expiration Date'] && r.Price
    );

    const seen = new Set();
    const contracts = rows
      .map((row) => {
        const symbol = row.Symbol;
        const expiry = row['Expiration Date'];
        const price = Number.parseFloat(row.Price);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !Number.isFinite(price)) return null;
        // Contracts settling on the settlement date are already expired at the close.
        if (expiry <= actualDate) return null;
        const kind = /^VX\d{1,2}\//.test(symbol) ? 'W' : /^VX\//.test(symbol) ? 'M' : null;
        if (!kind) return null;
        const key = `${symbol}|${expiry}`;
        if (seen.has(key)) return null;
        seen.add(key);
        const dte = Math.round(
          (Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${actualDate}T00:00:00Z`)) / 86400000
        );
        return { symbol, expiry, price, kind, dte };
      })
      .filter(Boolean)
      .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.symbol.localeCompare(b.symbol));

    return { date: actualDate, contracts };
  })();
  settlementCache.set(requestedDate, promise);
  try {
    return await promise;
  } catch (err) {
    settlementCache.delete(requestedDate);
    throw err;
  }
}

async function fetchSpot() {
  const bars = new Map();
  let quote = null;

  try {
    const { text } = await fetchText(
      'https://ts-api.cnbc.com/harmony/app/charts/1Y.json?symbol=.VIX&isEOD=true',
      { Origin: 'https://www.cnbc.com', Referer: 'https://www.cnbc.com/' }
    );
    const json = JSON.parse(text);
    for (const bar of json?.barData?.priceBars || []) {
      const ts = String(bar.tradeTime || '');
      if (ts.length < 8) continue;
      const d = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`;
      const close = Number.parseFloat(bar.close);
      if (Number.isFinite(close)) bars.set(d, close);
    }
  } catch (err) {
    console.warn(`[warn] CNBC history unavailable: ${err.message}`);
  }

  try {
    const { text } = await fetchText(
      'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=.VIX&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1',
      { Referer: 'https://www.cnbc.com/' }
    );
    const q = JSON.parse(text)?.FormattedQuoteResult?.FormattedQuote?.[0];
    if (q && q.last_time) {
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(q.last_time));
      const value = Number.parseFloat(q.last);
      const prevClose = Number.parseFloat(q.previous_day_closing);
      if (Number.isFinite(value)) {
        quote = {
          date,
          value,
          prevClose: Number.isFinite(prevClose) ? prevClose : null,
          change: Number.parseFloat(q.change),
          changePct: Number.parseFloat(String(q.change_pct).replace('%', '')),
        };
      }
    }
  } catch (err) {
    console.warn(`[warn] CNBC quote unavailable: ${err.message}`);
  }

  if (quote && Number.isFinite(quote.value)) bars.set(quote.date, quote.value);
  return { bars, quote };
}

function spotForDate(bars, date) {
  const v = bars.get(date);
  return Number.isFinite(v) ? v : null;
}

function previousBarClose(bars, date) {
  const dates = [...bars.keys()].filter((d) => d < date).sort();
  if (!dates.length) return null;
  return bars.get(dates[dates.length - 1]);
}

async function loadJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

function historyEntry(settlement, bars) {
  const front = settlement.contracts[0];
  if (!front || front.dte > 75) return null;
  const monthlies = settlement.contracts.filter((c) => c.kind === 'M');
  return {
    d: settlement.date,
    spot: spotForDate(bars, settlement.date),
    front: front.price,
    m1: monthlies[0]?.price ?? null,
    m2: monthlies[1]?.price ?? null,
    m3: monthlies[2]?.price ?? null,
  };
}

async function findEarlierSession(beforeDate, sessionsBack) {
  const found = [];
  let cursor = beforeDate;
  for (let guard = 0; guard < 40 && found.length < sessionsBack; guard++) {
    cursor = addDays(cursor, -1);
    if (isWeekend(cursor)) continue;
    let s;
    try {
      s = await fetchSettlement(cursor);
    } catch (err) {
      console.warn(`[warn] settlement ${cursor} failed: ${err.message}`);
      continue;
    }
    if (!s.contracts.length) continue;
    if (s.date >= beforeDate) continue;
    if (found.some((x) => x.date === s.date)) continue;
    found.push(s);
  }
  return found[sessionsBack - 1] || null;
}

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });

  const today = DATE_OVERRIDE || todayNY();
  const existingHistory = await loadJson(HISTORY_FILE);
  const historyByDate = new Map(
    (existingHistory?.days || []).filter((d) => d && d.d).map((d) => [d.d, d])
  );
  const lastKnown = [...historyByDate.keys()].sort().pop() || null;

  const { bars, quote } = await fetchSpot();

  // Determine which settlement dates we still need.
  const datesToFetch = [];
  if (!lastKnown) {
    for (let d = addDays(today, -BACKFILL_DAYS); d <= today; d = addDays(d, 1)) {
      if (!isWeekend(d)) datesToFetch.push(d);
    }
  } else {
    for (let d = addDays(lastKnown, 1); d <= today; d = addDays(d, 1)) {
      if (!isWeekend(d)) datesToFetch.push(d);
    }
    // Refresh the last 5 weekdays in case an earlier run hit a holiday fallback.
    for (let i = 1; i <= 7; i++) {
      const d = addDays(today, -i);
      if (!isWeekend(d) && d > (lastKnown || '') && !datesToFetch.includes(d)) datesToFetch.push(d);
    }
  }

  let processed = 0;
  for (const d of datesToFetch) {
    let settlement;
    try {
      settlement = await fetchSettlement(d);
    } catch (err) {
      console.warn(`[warn] settlement ${d} failed: ${err.message}`);
      continue;
    }
    const entry = historyEntry(settlement, bars);
    if (entry) historyByDate.set(entry.d, entry);
    processed++;
    await sleep(120);
  }

  // Always resolve the freshest settlement file (today, or the last trading day).
  let latest = null;
  for (let i = 0; i < 10 && !latest; i++) {
    const d = addDays(today, -i);
    if (isWeekend(d)) continue;
    try {
      const s = await fetchSettlement(d);
      if (s.contracts.length) latest = s;
    } catch (err) {
      console.warn(`[warn] latest settlement ${d} failed: ${err.message}`);
    }
  }
  if (!latest) {
    const cached = [...settlementCache.values()];
    const resolved = await Promise.allSettled(cached);
    for (const r of resolved) {
      if (r.status === 'fulfilled' && r.value?.contracts?.length) {
        if (!latest || r.value.date > latest.date) latest = r.value;
      }
    }
  }
  if (!latest) throw new Error('Could not resolve a settlement date from Cboe');

  const latestEntry = historyEntry(latest, bars);
  if (latestEntry) historyByDate.set(latestEntry.d, latestEntry);

  const prevSession = await findEarlierSession(latest.date, 1);
  const weekSession = await findEarlierSession(latest.date, 5);

  // Spot snapshot aligned to the settlement date.
  let spot = null;
  if (quote && quote.date === latest.date && Number.isFinite(quote.value)) {
    const value = quote.value;
    const prevClose = Number.isFinite(quote.prevClose)
      ? quote.prevClose
      : previousBarClose(bars, latest.date);
    const change = Number.isFinite(quote.change) ? quote.change : (prevClose != null ? value - prevClose : null);
    const changePct =
      Number.isFinite(quote.changePct) ? quote.changePct : prevClose ? (change / prevClose) * 100 : null;
    spot = { value, prevClose, change, changePct, date: quote.date };
  } else {
    const value = spotForDate(bars, latest.date);
    const prevClose = previousBarClose(bars, latest.date);
    if (value != null) {
      const change = prevClose != null ? value - prevClose : null;
      spot = {
        value,
        prevClose,
        change,
        changePct: prevClose ? (change / prevClose) * 100 : null,
        date: latest.date,
      };
    }
  }

  const days = [...historyByDate.values()]
    .filter((d) => d.front != null)
    .sort((a, b) => a.d.localeCompare(b.d))
    .slice(-MAX_HISTORY_DAYS);
  const updated = days.length ? days[days.length - 1].d : latest.date;

  const latestPayload = {
    settlementDate: latest.date,
    generatedAt: new Date().toISOString(),
    spot,
    contracts: latest.contracts,
    compare: [
      prevSession
        ? { label: 'prev', date: prevSession.date, contracts: prevSession.contracts }
        : null,
      weekSession
        ? { label: 'week', date: weekSession.date, contracts: weekSession.contracts }
        : null,
    ].filter(Boolean),
    meta: {
      source: 'Cboe daily futures settlement',
      spotSource: 'CNBC (.VIX)',
      contractCount: latest.contracts.length,
      weeklyCount: latest.contracts.filter((c) => c.kind === 'W').length,
    },
  };
  const historyPayload = { updated, days };

  const existingLatest = await loadJson(LATEST_FILE);
  const latestChanged =
    !existingLatest ||
    JSON.stringify({ ...existingLatest, generatedAt: null }) !==
      JSON.stringify({ ...latestPayload, generatedAt: null });
  const historyChanged =
    !existingHistory ||
    JSON.stringify(existingHistory.days || []) !== JSON.stringify(days) ||
    existingHistory.updated !== updated;

  if (!latestChanged && !historyChanged) {
    console.log(`No new settlement data (${latest.date}); files unchanged.`);
  } else {
    if (latestChanged) {
      await fs.writeFile(LATEST_FILE, JSON.stringify(latestPayload, null, 2) + '\n');
    }
    if (historyChanged) {
      await fs.writeFile(HISTORY_FILE, JSON.stringify(historyPayload, null, 2) + '\n');
    }
    console.log(
      `Wrote ${latest.contracts.length} contracts for ${latest.date}; history ${days.length} sessions; ` +
        `spot ${spot ? spot.value : 'n/a'}`
    );
  }

  console.log(
    `Done. fetched=${processed} prev=${prevSession?.date || '-'} week=${weekSession?.date || '-'}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
