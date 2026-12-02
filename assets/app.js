'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const state = {
  prev: true,
  week: false,
  weeklies: true,
  spotLine: true,
  hist: { m1: true, spot: true, front: false },
};

let DATA = null;
let HISTORY = null;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const iso = (dateStr) => Date.parse(`${dateStr}T00:00:00Z`);

function nf(v, digits = 2) {
  return v == null || !Number.isFinite(v) ? '—' : v.toFixed(digits);
}

function signed(v, digits = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  if (Math.abs(v) < Math.pow(10, -digits) / 2) return (0).toFixed(digits);
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
}

function tone(v) {
  if (v == null || !Number.isFinite(v) || Math.abs(v) < 5e-4) return '';
  return v > 0 ? 'pos' : 'neg';
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function monthLabel(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${MONTHS[d.getUTCMonth()]} ’${String(d.getUTCFullYear()).slice(2)}`;
}

function fmtShort(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
}

function fmtDateCN(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}

function fmtBeijing(isoStr) {
  if (!isoStr) return '—';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(new Date(isoStr))
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} 北京时间`;
}

function niceTicks(lo, hi, count) {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  step *= mag;
  const start = Math.ceil(lo / step) * step;
  const out = [];
  for (let v = start; v <= hi + step * 1e-6; v += step) {
    out.push(Number(v.toFixed(6)));
  }
  return out;
}

function monthTicks(t0, t1) {
  const d = new Date(t0);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth() + 1;
  if (m > 11) {
    m = 0;
    y += 1;
  }
  let t = Date.UTC(y, m, 1);
  const out = [];
  while (t <= t1) {
    out.push(t);
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
    t = Date.UTC(y, m, 1);
  }
  return out;
}

function findCompare(label) {
  return (DATA?.compare || []).find((c) => c.label === label) || null;
}

function getCurve() {
  const contracts = DATA?.contracts || [];
  const monthly = contracts.filter((c) => c.kind === 'M');
  const m1 = monthly[0] || null;
  const m2 = monthly[1] || null;
  const last = contracts[contracts.length - 1] || null;
  const spread = m1 && m2 ? m2.price - m1.price : null;
  const slope = m1 && last ? (last.price / m1.price - 1) * 100 : null;
  return { contracts, monthly, m1, m2, last, spread, slope };
}

function structureState() {
  const { spread } = getCurve();
  if (spread == null) return 'flat';
  if (spread > 0.05) return 'contango';
  if (spread < -0.05) return 'backwardation';
  return 'flat';
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

document.addEventListener('DOMContentLoaded', init);

async function init() {
  bindControls();
  try {
    const bust = Math.floor(Date.now() / 60000);
    const [latest, history] = await Promise.all([
      fetchJson(`data/latest.json?v=${bust}`),
      fetchJson(`data/history.json?v=${bust}`),
    ]);
    DATA = latest;
    HISTORY = history;
    renderHeader();
    renderStats();
    renderTermChart();
    renderReadout();
    renderHistoryChart();
    renderTable();
    observeResize();
  } catch (err) {
    console.error(err);
    const banner = $('#errorBanner');
    banner.hidden = false;
    banner.textContent =
      '数据加载失败：' +
      err.message +
      '。请通过本地 HTTP 服务器预览（例如在项目目录运行 python -m http.server），或等待 GitHub Actions 生成数据。';
  }
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/* ------------------------------------------------------------------ */
/* header / stats / readout                                            */
/* ------------------------------------------------------------------ */

function renderHeader() {
  const s = DATA.spot;
  $('#settleDate').textContent = fmtDateCN(DATA.settlementDate);

  if (s && s.value != null) {
    $('#spotValue').textContent = nf(s.value);
    const change = $('#spotChange');
    if (s.change != null && s.changePct != null) {
      const up = s.change >= 0;
      change.className = `spot-change ${up ? 'pos' : 'neg'}`;
      change.textContent = `${up ? '▲' : '▼'} ${nf(Math.abs(s.change))} (${nf(Math.abs(s.changePct))}%)`;
    } else {
      change.textContent = '—';
    }
    $('#spotDate').textContent = fmtShort(s.date);
  }

  const when = fmtBeijing(DATA.generatedAt);
  $('#updatedAt').textContent = `更新于 ${when}`;
  $('#footerUpdated').textContent =
    `最近更新：${when} · 结算日 ${DATA.settlementDate} · ` +
    `${DATA.meta.contractCount} 个在挂合约 · 数据每日自动抓取`;
}

function renderStats() {
  const { m1, m2, last, spread, slope } = getCurve();
  const spreadPct = m1 && spread != null ? (spread / m1.price) * 100 : null;

  const cards = [
    {
      k: '首月期货 M1',
      v: m1 ? nf(m1.price) : '—',
      s: m1 ? `${monthLabel(m1.expiry)} · ${m1.dte} 天到期` : '—',
      cls: '',
    },
    {
      k: '次月期货 M2',
      v: m2 ? nf(m2.price) : '—',
      s: m2 ? `${monthLabel(m2.expiry)} · ${m2.dte} 天到期` : '—',
      cls: '',
    },
    {
      k: 'M1–M2 价差',
      v: signed(spread),
      s: spreadPct == null ? '—' : `${signed(spreadPct)}% · ${spread >= 0 ? '远月升水' : '近月升水'}`,
      cls: tone(spread),
    },
    {
      k: '远月合约',
      v: last ? nf(last.price) : '—',
      s: last ? `${monthLabel(last.expiry)} · 斜率 ${signed(slope)}%` : '—',
      cls: '',
    },
  ];

  $('#stats').innerHTML = cards
    .map(
      (c) => `<div class="stat">
        <div class="k">${c.k}</div>
        <div class="v ${c.cls}">${c.v}</div>
        <div class="s">${c.s}</div>
      </div>`
    )
    .join('');
}

function renderReadout() {
  const st = structureState();
  const { m1, m2, last, spread, slope } = getCurve();
  const spot = DATA.spot?.value ?? null;
  const badge = $('#structureBadge');
  const labels = {
    contango: '正向市场 · Contango',
    backwardation: '反向市场 · Backwardation',
    flat: '平坦 · Flat',
  };
  badge.className = `badge ${st}`;
  badge.textContent = labels[st];

  const copy = {
    contango:
      '远月价格高于近月，曲线向上倾斜。市场预期未来波动率高于当前水平，常见于风险事件消退后、或波动率处于低位时。',
    backwardation:
      '近月价格高于远月，曲线向下倾斜。通常反映短期风险事件冲击，市场愿意为眼前的确定性支付溢价。',
    flat: '近月与次月价格接近，曲线基本水平，市场对短期与中期波动率的定价分歧不大。',
  }[st];

  const spreadPct = m1 && spread != null ? (spread / m1.price) * 100 : null;
  const basis = spot != null && m1 ? spot - m1.price : null;

  $('#readout').innerHTML = `
    <p class="readout-title">${{ contango: '曲线向上，波动率预期抬升', backwardation: '曲线倒挂，短期风险溢价升高', flat: '曲线走平，预期分歧有限' }[st]}</p>
    <p class="readout-copy">${copy}</p>
    <dl class="facts">
      <div class="fact"><dt>M1 – M2 价差</dt><dd class="${tone(spread)}">${signed(spread)}<small>${spreadPct == null ? '' : signed(spreadPct) + '%'}</small></dd></div>
      <div class="fact"><dt>首月 → 末月斜率</dt><dd class="${tone(slope)}">${slope == null ? '—' : signed(slope) + '%'}<small>${last ? monthLabel(last.expiry) : ''}</small></dd></div>
      <div class="fact"><dt>现货 − M1</dt><dd class="${tone(basis)}">${signed(basis)}<small>${spot == null ? '' : 'VIX ' + nf(spot)}</small></dd></div>
      <div class="fact"><dt>M1 到期</dt><dd>${m1 ? fmtShort(m1.expiry) : '—'}<small>${m1 ? m1.dte + ' 天' : ''}</small></dd></div>
    </dl>`;
}

/* ------------------------------------------------------------------ */
/* term structure chart                                                */
/* ------------------------------------------------------------------ */

function renderTermChart() {
  const host = $('#termChart');
  if (!host) return;
  const width = Math.max(host.clientWidth || 0, 300);
  const compact = width < 660;
  const height = compact ? 320 : 424;
  const pad = { t: 20, r: compact ? 16 : 28, b: 42, l: compact ? 46 : 56 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;

  const t0 = iso(DATA.settlementDate);
  const maxT = Math.max(...DATA.contracts.map((c) => iso(c.expiry)));
  const x = (t) => pad.l + ((t - t0) / Math.max(maxT - t0, 1)) * plotW;

  const cur = DATA.contracts.filter(
    (c) => (state.weeklies || c.kind === 'M') && iso(c.expiry) >= t0
  );
  if (!cur.length) {
    host.innerHTML = '<div class="chart-empty">暂无合约数据</div>';
    return;
  }

  const compares = [
    { key: 'week', label: '一周前', color: '#a78bfa', dash: '6 5', date: findCompare('week')?.date },
    { key: 'prev', label: '上一交易日', color: '#94a3b8', dash: '2 4', date: findCompare('prev')?.date },
  ]
    .map((d) => {
      const cmp = findCompare(d.key);
      if (!cmp) return null;
      return {
        ...d,
        date: cmp.date,
        points: cmp.contracts
          .filter((c) => iso(c.expiry) >= t0)
          .map((c) => ({ ...c, t: iso(c.expiry) })),
      };
    })
    .filter(Boolean)
    .filter((d) => state[d.key] && d.points.length);

  const prices = cur.map((c) => c.price).concat(compares.flatMap((d) => d.points.map((p) => p.price)));
  const spotVal = DATA.spot?.value ?? null;
  if (state.spotLine && spotVal != null) prices.push(spotVal);

  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  const padY = Math.max((hi - lo) * 0.14, 0.2);
  lo -= padY;
  hi += padY;
  const yTicks = niceTicks(lo, hi, 5);
  lo = Math.min(lo, yTicks[0]);
  hi = Math.max(hi, yTicks[yTicks.length - 1]);
  const y = (v) => pad.t + plotH * (1 - (v - lo) / Math.max(hi - lo, 1e-6));

  const pts = cur.map((c) => ({ c, px: x(iso(c.expiry)), py: y(c.price) }));
  const linePath = pts
    .map((p, i) => `${i ? 'L' : 'M'}${p.px.toFixed(2)},${p.py.toFixed(2)}`)
    .join(' ');
  const areaPath =
    `${linePath} L${pts[pts.length - 1].px.toFixed(2)},${(pad.t + plotH).toFixed(2)}` +
    ` L${pts[0].px.toFixed(2)},${(pad.t + plotH).toFixed(2)} Z`;

  let svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="VIX 期货期限结构曲线">`;
  svg += `<defs>
    <linearGradient id="tArea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.24"/>
      <stop offset="72%" stop-color="#2dd4bf" stop-opacity="0.02"/>
      <stop offset="100%" stop-color="#2dd4bf" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="tLine" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#2dd4bf"/>
      <stop offset="100%" stop-color="#60a5fa"/>
    </linearGradient>
  </defs>`;

  // horizontal grid
  for (const v of yTicks) {
    const gy = y(v);
    svg += `<line x1="${pad.l}" x2="${width - pad.r}" y1="${gy.toFixed(2)}" y2="${gy.toFixed(2)}" stroke="rgba(148,163,184,.10)" />`;
    svg += `<text x="${pad.l - 10}" y="${(gy + 3.5).toFixed(2)}" text-anchor="end" class="axis">${v.toFixed(1)}</text>`;
  }

  // x axis ticks
  const ticks = monthTicks(t0, maxT);
  const shown = compact ? ticks.filter((_, i) => i % 2 === 0) : ticks;
  const axisY = pad.t + plotH;
  svg += `<line x1="${pad.l}" x2="${width - pad.r}" y1="${axisY}" y2="${axisY}" stroke="rgba(148,163,184,.18)" />`;
  for (const t of shown) {
    const d = new Date(t);
    const m = d.getUTCMonth();
    const label = `${MONTHS[m]}${m === 0 ? ` ’${String(d.getUTCFullYear()).slice(2)}` : ''}`;
    const tx = x(t);
    svg += `<line x1="${tx.toFixed(2)}" x2="${tx.toFixed(2)}" y1="${axisY}" y2="${axisY + 4}" stroke="rgba(148,163,184,.22)" />`;
    svg += `<text x="${tx.toFixed(2)}" y="${height - 14}" text-anchor="middle" class="axis">${label}</text>`;
  }

  // settlement-day marker (left edge)
  svg += `<line x1="${pad.l + 0.5}" x2="${pad.l + 0.5}" y1="${pad.t}" y2="${axisY}" stroke="rgba(148,163,184,.16)" stroke-dasharray="3 4" />`;

  // spot line
  if (state.spotLine && spotVal != null) {
    const sy = y(spotVal);
    svg += `<line x1="${pad.l}" x2="${width - pad.r}" y1="${sy.toFixed(2)}" y2="${sy.toFixed(2)}" stroke="#fbbf24" stroke-opacity=".5" stroke-dasharray="3 5" />`;
    svg += `<text x="${width - pad.r - 2}" y="${(sy - 7).toFixed(2)}" text-anchor="end" class="spot-text">现货 ${nf(spotVal)}</text>`;
  }

  // compare curves
  for (const d of compares) {
    const p = d.points
      .slice()
      .sort((a, b) => a.t - b.t)
      .map((pt, i) => `${i ? 'L' : 'M'}${x(pt.t).toFixed(2)},${y(pt.price).toFixed(2)}`)
      .join(' ');
    svg += `<path d="${p}" fill="none" stroke="${d.color}" stroke-width="1.6" stroke-dasharray="${d.dash}" stroke-opacity=".85" stroke-linecap="round" stroke-linejoin="round" />`;
  }

  // main curve
  svg += `<path d="${areaPath}" fill="url(#tArea)" />`;
  svg += `<path d="${linePath}" fill="none" stroke="url(#tLine)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" pathLength="1" class="line-main draw" />`;

  // points
  for (const p of pts) {
    if (p.c.kind === 'M') {
      svg += `<circle cx="${p.px.toFixed(2)}" cy="${p.py.toFixed(2)}" r="4" fill="#0b1220" stroke="#2dd4bf" stroke-width="2.1" />`;
    } else {
      svg += `<circle cx="${p.px.toFixed(2)}" cy="${p.py.toFixed(2)}" r="2.4" fill="#2dd4bf" opacity=".8" />`;
    }
  }

  // last value label
  const lastP = pts[pts.length - 1];
  if (lastP) {
    const right = lastP.px > width - pad.r - 46;
    svg += `<text x="${(lastP.px + (right ? -8 : 8)).toFixed(2)}" y="${(lastP.py - 11).toFixed(2)}" text-anchor="${right ? 'end' : 'start'}" class="end-label">${nf(lastP.c.price)}</text>`;
  }

  // hover layer
  svg += `<rect id="tHoverRect" x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair" />`;
  svg += `<g id="tHover"></g>`;
  svg += '</svg>';

  host.innerHTML = svg;
  const svgEl = host.querySelector('svg');
  const hoverG = $('#tHover', svgEl);
  const rect = $('#tHoverRect', svgEl);
  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.style.display = 'none';
  host.appendChild(tip);

  const prevCmp = findCompare('prev');
  const prevMap = new Map((prevCmp?.contracts || []).map((c) => [c.symbol, c.price]));

  const hide = () => {
    tip.style.display = 'none';
    hoverG.innerHTML = '';
  };

  rect.addEventListener('pointermove', (ev) => {
    const box = svgEl.getBoundingClientRect();
    if (!box.width) return;
    const mx = ((ev.clientX - box.left) / box.width) * width;
    let best = null;
    let bestDist = Infinity;
    for (const p of pts) {
      const dist = Math.abs(p.px - mx);
      if (dist < bestDist) {
        bestDist = dist;
        best = p;
      }
    }
    if (!best || bestDist > (compact ? 34 : 28)) {
      hide();
      return;
    }

    const c = best.c;
    const basis = spotVal != null ? c.price - spotVal : null;
    const prevPrice = prevMap.get(c.symbol);
    const chg = prevPrice != null ? c.price - prevPrice : null;
    tip.innerHTML = `
      <div class="tip-head"><span class="tag ${c.kind === 'M' ? 'm' : 'w'}">${c.kind === 'M' ? '月度' : '周度'}</span>${esc(c.symbol)}</div>
      <div class="tip-row"><span>到期</span><b>${c.expiry} · ${c.dte} 天</b></div>
      <div class="tip-row"><span>结算价</span><b>${nf(c.price, 4)}</b></div>
      <div class="tip-row"><span>较现货</span><b class="${tone(basis)}">${signed(basis)}</b></div>
      <div class="tip-row"><span>较上日</span><b class="${tone(chg)}">${signed(chg)}</b></div>`;

    const px = (best.px / width) * box.width;
    const py = (best.py / height) * box.height;
    const tipHalf = Math.min(120, box.width / 2 - 12);
    tip.style.left = `${Math.min(Math.max(px, tipHalf + 6), box.width - tipHalf - 6)}px`;
    tip.style.top = `${py}px`;
    tip.classList.toggle('below', py < 140);
    tip.style.display = 'block';

    hoverG.innerHTML = `
      <line x1="${best.px.toFixed(2)}" x2="${best.px.toFixed(2)}" y1="${pad.t}" y2="${pad.t + plotH}" stroke="rgba(226,232,240,.22)" stroke-dasharray="2 4" />
      <circle cx="${best.px.toFixed(2)}" cy="${best.py.toFixed(2)}" r="7" fill="none" stroke="#2dd4bf" stroke-opacity=".6" />`;
  });
  rect.addEventListener('pointerleave', hide);

  renderTermLegend();
}

function renderTermLegend() {
  const parts = [
    `<span><i style="background:linear-gradient(90deg,#2dd4bf,#60a5fa)"></i>${fmtShort(DATA.settlementDate)} 结算曲线</span>`,
  ];
  const prev = findCompare('prev');
  const week = findCompare('week');
  if (state.prev && prev) {
    parts.push(`<span><i style="background:var(--prev)"></i>上一交易日 ${fmtShort(prev.date)}</span>`);
  }
  if (state.week && week) {
    parts.push(`<span><i style="background:var(--week)"></i>一周前 ${fmtShort(week.date)}</span>`);
  }
  if (state.spotLine && DATA.spot) {
    parts.push(`<span><i style="background:var(--spot);height:2px"></i>现货 VIX ${nf(DATA.spot.value)}</span>`);
  }
  if (!state.weeklies) {
    parts.push('<span><i style="background:transparent;border:1px solid var(--line-strong);height:6px;width:6px;border-radius:50%"></i>仅显示月度合约</span>');
  }
  $('#termLegend').innerHTML = parts.join('');
}

/* ------------------------------------------------------------------ */
/* history chart                                                       */
/* ------------------------------------------------------------------ */

function renderHistoryChart() {
  const host = $('#historyChart');
  if (!host) return;
  const days = (HISTORY?.days || []).filter((d) => d.front != null).slice(-160);

  $('#historySub').textContent = days.length
    ? `${days[0].d} — ${days[days.length - 1].d} · ${days.length} 个交易日`
    : '数据积累中';

  if (days.length < 3) {
    host.innerHTML = '<div class="chart-empty">历史数据积累中，页面每日更新后将逐步丰富。</div>';
    return;
  }

  const width = Math.max(host.clientWidth || 0, 280);
  const compact = width < 480;
  const height = compact ? 214 : 252;
  const pad = { t: 16, r: compact ? 14 : 20, b: 30, l: compact ? 42 : 48 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;

  const defs = [
    { key: 'm1', field: 'm1', label: '首月 M1', color: '#2dd4bf', width: 2.1 },
    { key: 'front', field: 'front', label: '近月合约', color: '#94a3b8', width: 1.5 },
    { key: 'spot', field: 'spot', label: 'VIX 现货', color: '#fbbf24', width: 1.5 },
  ].filter((d) => state.hist[d.key]);

  const values = [];
  for (const d of days) {
    for (const def of defs) {
      if (d[def.field] != null) values.push(d[def.field]);
    }
  }
  if (!defs.length || !values.length) {
    host.innerHTML = '<div class="chart-empty">请选择至少一条曲线。</div>';
    return;
  }

  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const padY = Math.max((hi - lo) * 0.12, 0.15);
  lo -= padY;
  hi += padY;
  const yTicks = niceTicks(lo, hi, 6);
  lo = Math.min(lo, yTicks[0]);
  hi = Math.max(hi, yTicks[yTicks.length - 1]);

  const t0 = iso(days[0].d);
  const t1 = iso(days[days.length - 1].d);
  const x = (t) => pad.l + ((t - t0) / Math.max(t1 - t0, 1)) * plotW;
  const y = (v) => pad.t + plotH * (1 - (v - lo) / Math.max(hi - lo, 1e-6));

  let svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="VIX 近月走势">`;
  svg += `<defs>
    <linearGradient id="hArea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#2dd4bf" stop-opacity="0"/>
    </linearGradient>
  </defs>`;

  for (const v of yTicks) {
    const gy = y(v);
    svg += `<line x1="${pad.l}" x2="${width - pad.r}" y1="${gy.toFixed(2)}" y2="${gy.toFixed(2)}" stroke="rgba(148,163,184,.10)" />`;
    svg += `<text x="${pad.l - 8}" y="${(gy + 3.5).toFixed(2)}" text-anchor="end" class="axis">${v.toFixed(1)}</text>`;
  }

  const axisY = pad.t + plotH;
  svg += `<line x1="${pad.l}" x2="${width - pad.r}" y1="${axisY}" y2="${axisY}" stroke="rgba(148,163,184,.16)" />`;
  const xTicks = monthTicks(t0, t1);
  const step = compact ? 2 : 1;
  xTicks.forEach((t, i) => {
    if (i % step !== 0) return;
    const d = new Date(t);
    const m = d.getUTCMonth();
    const label = `${MONTHS[m]}${m === 0 ? ` ’${String(d.getUTCFullYear()).slice(2)}` : ''}`;
    svg += `<text x="${x(t).toFixed(2)}" y="${height - 10}" text-anchor="middle" class="axis">${label}</text>`;
  });

  // area under M1
  if (state.hist.m1) {
    const m1Pts = days.filter((d) => d.m1 != null).map((d) => ({ px: x(iso(d.d)), py: y(d.m1) }));
    if (m1Pts.length > 1) {
      const path = m1Pts.map((p, i) => `${i ? 'L' : 'M'}${p.px.toFixed(2)},${p.py.toFixed(2)}`).join(' ');
      svg += `<path d="${path} L${m1Pts[m1Pts.length - 1].px.toFixed(2)},${axisY} L${m1Pts[0].px.toFixed(2)},${axisY} Z" fill="url(#hArea)" />`;
    }
  }

  for (const def of defs) {
    const pts = days.filter((d) => d[def.field] != null).map((d) => ({ px: x(iso(d.d)), py: y(d[def.field]), v: d[def.field] }));
    if (pts.length < 2) continue;
    const path = pts.map((p, i) => `${i ? 'L' : 'M'}${p.px.toFixed(2)},${p.py.toFixed(2)}`).join(' ');
    svg += `<path d="${path}" fill="none" stroke="${def.color}" stroke-width="${def.width}" stroke-linecap="round" stroke-linejoin="round" ${def.key === 'm1' ? 'pathLength="1" class="draw"' : ''} />`;
    if (def.key === 'm1') {
      const last = pts[pts.length - 1];
      svg += `<circle cx="${last.px.toFixed(2)}" cy="${last.py.toFixed(2)}" r="3.4" fill="#0b1220" stroke="${def.color}" stroke-width="2" />`;
      const right = last.px > width - pad.r - 42;
      svg += `<text x="${(last.px + (right ? -8 : 8)).toFixed(2)}" y="${(last.py - 9).toFixed(2)}" text-anchor="${right ? 'end' : 'start'}" class="end-label">${nf(last.v)}</text>`;
    }
  }

  svg += `<rect id="hHoverRect" x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair" />`;
  svg += `<g id="hHover"></g>`;
  svg += '</svg>';

  host.innerHTML = svg;
  const svgEl = host.querySelector('svg');
  const hoverG = $('#hHover', svgEl);
  const rect = $('#hHoverRect', svgEl);
  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.style.display = 'none';
  host.appendChild(tip);

  const hide = () => {
    tip.style.display = 'none';
    hoverG.innerHTML = '';
  };

  rect.addEventListener('pointermove', (ev) => {
    const box = svgEl.getBoundingClientRect();
    if (!box.width) return;
    const mx = ((ev.clientX - box.left) / box.width) * width;
    let best = null;
    let bestDist = Infinity;
    for (const d of days) {
      const dist = Math.abs(x(iso(d.d)) - mx);
      if (dist < bestDist) {
        bestDist = dist;
        best = d;
      }
    }
    if (!best || bestDist > 30) {
      hide();
      return;
    }

    const rows = defs
      .map((def) => {
        const v = best[def.field];
        if (v == null) return '';
        return `<div class="tip-row"><span>${def.label}</span><b style="color:${def.color}">${nf(v)}</b></div>`;
      })
      .join('');

    tip.innerHTML = `<div class="tip-head">${best.d}</div>${rows}`;
    const pySvg = Math.min(
      ...defs.map((def) => (best[def.field] != null ? y(best[def.field]) : Infinity))
    );
    if (!Number.isFinite(pySvg)) {
      hide();
      return;
    }
    const px = (x(iso(best.d)) / width) * box.width;
    const py = pySvg;
    const tipHalf = Math.min(110, box.width / 2 - 12);
    tip.style.left = `${Math.min(Math.max(px, tipHalf + 6), box.width - tipHalf - 6)}px`;
    tip.style.top = `${(py / height) * box.height}px`;
    tip.classList.toggle('below', py < 110);
    tip.style.display = 'block';

    hoverG.innerHTML = `<line x1="${x(iso(best.d)).toFixed(2)}" x2="${x(iso(best.d)).toFixed(2)}" y1="${pad.t}" y2="${axisY}" stroke="rgba(226,232,240,.22)" stroke-dasharray="2 4" />
      <circle cx="${x(iso(best.d)).toFixed(2)}" cy="${py.toFixed(2)}" r="4.5" fill="#0b1220" stroke="#2dd4bf" stroke-width="2" />`;
  });
  rect.addEventListener('pointerleave', hide);
}

/* ------------------------------------------------------------------ */
/* table                                                               */
/* ------------------------------------------------------------------ */

function renderTable() {
  const prev = findCompare('prev');
  const prevMap = new Map((prev?.contracts || []).map((c) => [c.symbol, c.price]));
  const spot = DATA.spot?.value ?? null;
  const monthly = DATA.contracts.filter((c) => c.kind === 'M').length;
  const weekly = DATA.contracts.length - monthly;

  $('#tableSub').textContent = `${DATA.contracts.length} 个在挂合约 · ${monthly} 个月度 · ${weekly} 个周度`;
  $('#contractRows').innerHTML = DATA.contracts
    .map((c) => {
      const basis = spot != null ? c.price - spot : null;
      const prevPrice = prevMap.get(c.symbol);
      const chg = prevPrice != null ? c.price - prevPrice : null;
      return `<tr class="${c.kind === 'M' ? 'monthly' : 'weekly'}">
        <td><span class="sym">${esc(c.symbol)}</span></td>
        <td><span class="tag ${c.kind === 'M' ? 'm' : 'w'}">${c.kind === 'M' ? '月度' : '周度'}</span></td>
        <td class="muted">${c.expiry}</td>
        <td class="num">${c.dte} 天</td>
        <td class="num strong">${nf(c.price)}</td>
        <td class="num ${tone(basis)}">${signed(basis)}</td>
        <td class="num ${tone(chg)}">${signed(chg)}</td>
      </tr>`;
    })
    .join('');
}

/* ------------------------------------------------------------------ */
/* controls / resize                                                   */
/* ------------------------------------------------------------------ */

function bindControls() {
  $$('#curveControls .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.series;
      state[key] = !state[key];
      btn.classList.toggle('on', state[key]);
      if (DATA) renderTermChart();
    });
  });

  $$('#histControls .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.h;
      state.hist[key] = !state.hist[key];
      btn.classList.toggle('on', state.hist[key]);
      if (DATA && HISTORY) renderHistoryChart();
    });
  });
}

function observeResize() {
  const observed = new Map();
  let timer = null;
  const ro = new ResizeObserver((entries) => {
    let changed = false;
    for (const entry of entries) {
      const w = entry.contentRect.width;
      if (observed.get(entry.target) !== w) {
        observed.set(entry.target, w);
        changed = true;
      }
    }
    if (!changed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!DATA) return;
      renderTermChart();
      renderHistoryChart();
    }, 140);
  });
  ro.observe($('#termChart'));
  ro.observe($('#historyChart'));
}
