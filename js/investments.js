const Investments = (() => {
  const { $, esc, inr, short, pct, cls, drawChart, killChart, moneyAxis, moneyTip } = UI;
  let lastC = null;

  // ── Helpers ───────────────────────────────────────────────────────────
  function fmtDate(d) { return d ? String(d).slice(0, 10) : '—'; }

  function goalMonths(c) {
    try {
      const comp = Scenarios.getComparison(c);
      if (comp?.chosenRes?.months) return comp.chosenRes.months;
    } catch {}
    const cfg = Store.state.raw?.config || {};
    return Number(cfg.tenureMonths) || 240;
  }

  function projectGoal(currentValue, monthlySip, annualReturn, months) {
    const r = (Number(annualReturn) || 0) / 1200;
    let v = Math.max(0, Number(currentValue) || 0);
    const sip = Math.max(0, Number(monthlySip) || 0);
    const n   = Math.max(0, Math.round(Number(months) || 0));
    if (r === 0) return { corpus: v + sip * n, contributions: sip * n };
    for (let i = 0; i < n; i++) v = v * (1 + r) + sip;
    return { corpus: v, contributions: sip * n };
  }

  // ── Build enriched fund list ──────────────────────────────────────────
  function buildFundData(c) {
    const raw = Store.state.raw || {};
    const today = Store.today();
    const normId = v => String(v || '').trim().toLowerCase();

    const activeFunds = (raw.funds || []).filter(
      f => f.active !== false && String(f.active).toUpperCase() !== 'FALSE'
    );

    const invByFund = new Map(
      (c?.inv?.funds || []).map(f => [normId(f.id), f])
    );

    // Price history per fund. Future-dated rows are ignored.
    const pricesByFund = new Map();
    for (const p of raw.prices || []) {
      const id = normId(p.fundId);
      const date = LoanEngine.normDate(p.date);
      const price = Number(p.price);
      if (!id || !date || !Number.isFinite(price) || price <= 0) continue;
      if (date > today) continue;
      if (!pricesByFund.has(id)) pricesByFund.set(id, []);
      pricesByFund.get(id).push({ date, price });
    }
    for (const rows of pricesByFund.values()) {
      rows.sort((a, b) => a.date.localeCompare(b.date));
    }

    // Price on or before a transaction date (never the latest quote)
    function priceOnOrBefore(fundId, txDate) {
      const date = LoanEngine.normDate(txDate);
      let found = null;
      for (const item of pricesByFund.get(fundId) || []) {
        if (item.date <= date) found = item; else break;
      }
      return found ? found.price : null;
    }

    return activeFunds.map(fund => {
      const id = normId(fund.id);
      const inv = invByFund.get(id) || {};

      // ── Current NAV: used only to value today's holding ──
      const history = pricesByFund.get(id) || [];
      let current = history.length ? history[history.length - 1] : null;

      const cached = NavFetch.getCached(fund.id);
      if (cached && cached.price > 0) {
        const cacheDate = LoanEngine.normDate(cached.date);
        if (!current || cached.live || cacheDate >= current.date) {
          current = {
            date: cacheDate, price: Number(cached.price),
            live: Boolean(cached.live), ts: cached.ts
          };
        }
      }
      if (!current && Number(inv.price) > 0) {
        current = { date: LoanEngine.normDate(inv.priceDate), price: Number(inv.price) };
      }
      const currentNAV = current && current.price > 0 ? current.price : null;

      // ── Active SIP ──
      const monthlySip = (raw.sipPlan || [])
        .filter(p => {
          const from = LoanEngine.normDate(p.fromDate);
          const to = LoanEngine.normDate(p.toDate);
          return normId(p.fundId) === id && (!from || from <= today) && (!to || to >= today);
        })
        .reduce((s, p) => s + (Number(p.amount) || 0), 0);

      // ── Transactions ──
      const txns = (raw.invTxns || [])
        .filter(tx => normId(tx.fundId) === id)
        .slice()
        .sort((a, b) => LoanEngine.normDate(a.date).localeCompare(LoanEngine.normDate(b.date)));

      const buys = txns.filter(tx => ['SIP', 'Lumpsum', 'Buy'].includes(tx.type));
      const sells = txns.filter(tx => tx.type === 'Sell');

      const totalBought = buys.reduce((s, tx) => s + (Number(tx.amount) || 0), 0);
      const totalSold = sells.reduce((s, tx) => s + (Number(tx.amount) || 0), 0);

      // Units come from the transaction's own NAV, never the current NAV
      function unitsFor(tx) {
        const recorded = Number(tx.units) || 0;
        if (recorded > 0) return recorded;
        const amount = Number(tx.amount) || 0;
        const nav = Number(tx.nav) || priceOnOrBefore(id, tx.date) || 0;
        return amount > 0 && nav > 0 ? amount / nav : null;
      }

      let unitsBought = 0, unitsSold = 0, missing = 0;
      for (const tx of buys) {
        const u = unitsFor(tx);
        if (u == null) missing++; else unitsBought += u;
      }
      for (const tx of sells) {
        const u = unitsFor(tx);
        if (u == null) missing++; else unitsSold += u;
      }

      const unitsHeld = Math.max(0, unitsBought - unitsSold);
      const averagePurchaseNAV = unitsBought > 0 ? totalBought / unitsBought : null;
      const hasTxns = buys.length > 0 || sells.length > 0;

      const currentValue =
        hasTxns && missing === 0 && currentNAV != null ? unitsHeld * currentNAV
        : (!hasTxns && currentNAV != null ? 0 : null);

      const cumulativePL = currentValue != null ? totalSold + currentValue - totalBought : null;
      const absoluteReturnPct =
        totalBought > 0 && cumulativePL != null ? (cumulativePL / totalBought) * 100 : null;

      return {
        id: fund.id,
        name: fund.name || fund.id,
        type: fund.type || 'MF',
        assetClass: fund.assetClass || 'Equity',
        schemeCode: fund.schemeCode || fund.scheme_code || '',
        ticker: fund.ticker || fund.nse_ticker || '',
        totalBought, totalSold, netInvested: totalBought - totalSold,
        unitsBought, unitsSold, unitsHeld, averagePurchaseNAV,
        currentNAV,
        navDate: current ? current.date : null,
        navTs: current ? current.ts || null : null,
        navLive: Boolean(current && current.live),
        currentValue, cumulativePL, gain: cumulativePL, absoluteReturnPct,
        xirrPct: inv.xirrPct ?? null,
        shortPeriod: inv.shortPeriod ?? false,
        monthlySip, txnCount: txns.length,
        missingHistoricalPriceCount: missing
      };
    });
  }

  // ── KPI strip ─────────────────────────────────────────────────────────
function renderKPIs(funds, c) {
  const kpiEl = $('invKpis');
  if (!kpiEl) return;

  const invested = funds.reduce((sum, f) => sum + f.totalBought, 0);
  const valuedFunds = funds.filter(f => f.currentValue != null);
  const marketValue = valuedFunds.reduce((sum, f) => sum + f.currentValue, 0);
  const cumulativePL = funds.reduce(
    (sum, f) => sum + (f.cumulativePL ?? 0), 0
  );

  const incompleteFunds = funds.filter(
    f => (f.totalBought > 0 || f.totalSold > 0) && f.cumulativePL == null
  );
  const xirr = c?.inv?.totals?.xirrPct ?? null;

  const months = goalMonths(c);
  const cfg = Store.state.raw?.config || {};
  const returnPct = Number(cfg.assumedReturnPct) || 10;
  const monthlySip = funds.reduce((sum, f) => sum + f.monthlySip, 0);
  const goal = projectGoal(marketValue, monthlySip, returnPct, months);

  const k = (label, value, footer, tone = '', valueClass = '') =>
    `<div class="kpi ${tone}">
      <div class="l">${label}</div>
      <div class="v ${valueClass}">${value}</div>
      <div class="f">${footer}</div>
    </div>`;

  const plLabel = incompleteFunds.length
    ? `Partial · ${incompleteFunds.length} fund(s) need NAV/transaction data`
    : `Market value: <b>${short(marketValue)}</b> · Realized + unrealized`;

  kpiEl.innerHTML = [
    k(
      'Total Purchase Contributions',
      short(invested),
      `${funds.length} fund(s) · ${funds.filter(f => f.monthlySip > 0).length} active SIP(s)`,
      'c-sky'
    ),
    k(
      'Cumulative P/L',
      incompleteFunds.length ? `Partial ${short(cumulativePL)}` : short(cumulativePL),
      plLabel,
      'c-emerald',
      cls(cumulativePL)
    ),
    k(
      'Portfolio XIRR',
      xirr != null ? pct(xirr) : '—',
      'Portfolio XIRR from recorded investment cash flows'
    ),
    k(
      'Projected Corpus',
      short(goal.corpus),
      `In ${months}m · assumed ${returnPct}% p.a. · SIP ${inr(monthlySip)}/mo; estimate, not guaranteed`,
      'c-amber'
    )
  ].join('');
}

  // ── Fund cards ────────────────────────────────────────────────────────
function renderFundCards(funds, c) {
  const el = $('invFundCards'); if (!el) return;
  const rem    = goalMonths(c);
  const cfg    = Store.state.raw?.config || {};
  const retPct = Number(cfg.assumedReturnPct) || 10;

  if (!funds.length) {
    el.innerHTML = '<p class="muted">No active funds. Add one in Settings.</p>';
    return;
  }

  el.innerHTML = `<div class="inv-fund-grid">${funds.map(f => {
    const navBadge = f.currentNAV != null
      ? `<span class="nav-badge ${f.navLive ? 'live' : 'stale'}">
           ${f.navLive ? '● ' : ''}₹${Number(f.currentNAV).toFixed(2)}
           <span style="font-weight:400;opacity:.8">
             ${f.navTs ? NavFetch.ageLabel(f.navTs) : 'as of ' + fmtDate(f.navDate)}
           </span>
         </span>`
      : `<span class="nav-badge stale">No NAV — click ⟳</span>`;

    const gc = cls(f.cumulativePL);
    const plHtml = `
      <div class="inv-pl-row">
        <div class="inv-pl-cell"><span class="l">Invested</span>
          <span class="v">${short(f.totalBought)}</span></div>
        <div class="inv-pl-cell"><span class="l">Current Value</span>
          <span class="v ${gc}">${f.currentValue != null ? short(f.currentValue) : '—'}</span></div>
        <div class="inv-pl-cell"><span class="l">Cumulative P/L</span>
          <span class="v ${gc}">${f.cumulativePL != null ? short(f.cumulativePL) : 'Incomplete'}</span></div>
        <div class="inv-pl-cell"><span class="l">Abs Return</span>
          <span class="v ${gc}">${f.absoluteReturnPct != null ? pct(f.absoluteReturnPct) : '—'}</span></div>
        <div class="inv-pl-cell"><span class="l">Avg Purchase NAV</span>
          <span class="v">${f.averagePurchaseNAV != null ? inr(f.averagePurchaseNAV) : '—'}</span></div>
        <div class="inv-pl-cell"><span class="l">Current NAV</span>
          <span class="v">${f.currentNAV != null ? inr(f.currentNAV) : '—'}</span></div>
        <div class="inv-pl-cell"><span class="l">Units Held</span>
          <span class="v">${f.unitsHeld != null ? Number(f.unitsHeld).toFixed(3) : '—'}</span></div>
        <div class="inv-pl-cell"><span class="l">XIRR</span>
          <span class="v">${f.xirrPct != null ? pct(f.xirrPct) + (f.shortPeriod ? '*' : '') : '—'}</span></div>
      </div>`;

    const incompleteWarn = f.missingHistoricalPriceCount > 0
      ? `<p class="muted" style="font-size:.76rem;color:var(--rose)">
           ⚠ ${f.missingHistoricalPriceCount} transaction(s) have no NAV/units, so units and P/L are incomplete.
         </p>` : '';

    const noNavWarn = (!f.schemeCode && !f.ticker)
      ? `<p class="muted" style="font-size:.76rem;color:var(--amber)">
           ⚠ Add ${f.type === 'ETF' ? 'an NSE ticker or AMFI scheme code' : 'an AMFI scheme code'}
           in the Funds sheet for live NAV.</p>` : '';

    const curV = f.currentValue ?? f.totalBought ?? 0;
    const tgt  = projectGoal(curV, f.monthlySip, retPct, rem).corpus;
    const prog = tgt > 0 ? Math.min(100, curV / tgt * 100) : 0;
    const goalHtml = f.monthlySip > 0
      ? `<div class="goal-bar-wrap">
           <div class="goal-bar-labels"><span>Goal (${rem}m · ${retPct}% est.)</span>
             <span>${short(curV)} of ${short(tgt)}</span></div>
           <div class="goal-bar-track"><div class="goal-bar-fill" style="width:${prog.toFixed(1)}%"></div></div>
           <div class="goal-bar-labels"><span>SIP ${inr(f.monthlySip)}/mo</span>
             <span>${prog.toFixed(1)}% there</span></div>
         </div>`
      : `<p class="muted" style="font-size:.78rem">No active SIP — goal projection not available.</p>`;

    return `
      <div class="inv-fund-card ${f.type === 'ETF' ? 'etf-card' : 'mf-card'}">
        <div class="inv-fund-top">
          <div>
            <div class="inv-fund-name">${esc(f.name)}</div>
            <div class="inv-fund-meta">
              <span class="tag ${f.type === 'ETF' ? 'good' : 'info'}">${esc(f.type)}</span>
              <span class="tag">${esc(f.assetClass)}</span>
              ${f.schemeCode ? `<span class="muted" style="font-size:.73rem">SC: ${esc(f.schemeCode)}</span>` : ''}
              ${f.ticker ? `<span class="muted" style="font-size:.73rem">${esc(f.ticker)}</span>` : ''}
            </div>
          </div>
          ${navBadge}
        </div>
        ${plHtml}${incompleteWarn}${noNavWarn}${goalHtml}
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.3rem;font-size:.77rem;color:var(--muted)">
          <span>${f.txnCount} txn(s) · NAV date: ${fmtDate(f.navDate)}</span>
          <div style="display:flex;gap:.3rem">
            <button type="button" class="btn-xs" data-inv-nav="${esc(f.id)}">⟳ NAV</button>
            <button type="button" class="btn-xs" data-inv-txn="${esc(f.id)}">Txns</button>
          </div>
        </div>
      </div>`;
  }).join('')}</div>`;
}

  // ── Charts ────────────────────────────────────────────────────────────
  function renderCharts(funds) {
    const byClass = {};
    funds.forEach(f => {
      const v = f.currentValue ?? f.netInvested ?? 0;
      byClass[f.assetClass] = (byClass[f.assetClass] || 0) + v;
    });
    const ae = Object.entries(byClass).filter(([, v]) => v > 0);
    if (ae.length) {
      drawChart('alloc', 'cAlloc', {
        type: 'doughnut',
        data: {
          labels: ae.map(([k]) => k),
          datasets: [{
            data: ae.map(([, v]) => Math.round(v)),
            backgroundColor: ['#4f46e5','#059669','#f59e0b','#0284c7','#e11d48','#8b5cf6']
          }]
        },
        options: {
          plugins: {
            ...moneyTip,
            legend: { position: 'bottom', labels: { font: { size: 11 } } }
          }
        }
      });
    } else killChart('alloc');

    if (funds.length) {
      const labels = funds.map(f => f.name.length > 16 ? f.name.slice(0, 16) + '…' : f.name);
      drawChart('inv', 'cInv', {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: 'Invested',
              data: funds.map(f => Math.round(f.netInvested)),
              backgroundColor: '#94a3b8' },
            { label: 'Current Value',
              data: funds.map(f => Math.round(f.currentValue ?? f.netInvested ?? 0)),
              backgroundColor: funds.map(f => (f.gain ?? 0) >= 0 ? '#059669' : '#e11d48') }
          ]
        },
        options: {
          scales: {
            ...moneyAxis,
            x: { ticks: { maxRotation: 30, font: { size: 10 } } }
          },
          plugins: moneyTip
        }
      });
    } else killChart('inv');
  }

  // ── NAV refresh for single fund ───────────────────────────────────────
  // async function refreshSingleNav(fundId) {
  //   const raw  = Store.state.raw || {};
  //   const fund = (raw.funds || []).find(f => String(f.id) === String(fundId));
  //   if (!fund) {
  //     console.warn('refreshSingleNav: fund not found', fundId);
  //     return;
  //   }
  //   const statusEl = $('navStatus');
  //   if (statusEl) statusEl.textContent = `Fetching ${fund.name}…`;

  //   // Enrich fund object with scheme/ticker fields before passing to NavFetch
  //   const enriched = {
  //     ...fund,
  //     schemeCode: String(fund.schemeCode || fund.scheme_code || fund['Scheme Code'] || '').trim(),
  //     ticker:     String(fund.ticker || fund.nse_ticker || fund['NSE Ticker'] || '').trim()
  //   };

  //   const r = await NavFetch.fetchOne(enriched);
  //   if (r && !r.fromCache && r.price) {
  //     try {
  //       await Sheets.add('Prices', {
  //         date:   r.date || Store.today(),
  //         fundId: fund.id,
  //         price:  r.price,
  //         source: r.source || 'live'
  //       });
  //       await Store.refresh();
  //       if (statusEl)
  //         statusEl.textContent = `${fund.name}: ₹${Number(r.price).toFixed(2)} updated ✓`;
  //     } catch (e) {
  //       if (statusEl) statusEl.textContent = `${fund.name}: save failed — ${e.message}`;
  //     }
  //   } else if (r?.price) {
  //     if (statusEl)
  //       statusEl.textContent =
  //         `${fund.name}: ₹${Number(r.price).toFixed(2)} (cached ${NavFetch.ageLabel(r.ts)})`;
  //     if (lastC) render(lastC); // re-render with cached price
  //   } else {
  //     if (statusEl)
  //       statusEl.textContent =
  //         `${fund.name}: NAV not found — ` +
  //         (enriched.type === 'MF'
  //           ? 'add AMFI Scheme Code in Settings.'
  //           : 'check NSE Ticker in Settings.');
  //     console.warn('No NAV result for', fund.name, enriched);
  //   }
  // }
  async function refreshSingleNav(fundId) {
  const fund = (Store.state.raw?.funds || []).find(f => String(f.id) === String(fundId));
  const statusEl = $('navStatus');
  if (!fund) return;
  if (statusEl) statusEl.textContent = `Fetching ${fund.name}…`;
  try {
    const r = await NavFetch.fetchOne(fund, { force: true });
    await Sheets.add('Prices', {
      date: r.date || Store.today(), fundId: fund.id, price: r.price, source: r.source
    });
    await Store.refresh();
    if (statusEl) statusEl.textContent = `${fund.name}: ₹${Number(r.price).toFixed(2)} ✓`;
  } catch (e) {
    if (statusEl) statusEl.textContent = `${fund.name}: ${e.message}`;
    console.warn(e);
  }
}

  // ── Refresh all NAVs ──────────────────────────────────────────────────
  async function refreshAllNavs() {
    const raw   = Store.state.raw || {};
    const funds = (raw.funds || [])
      .filter(f => f.active !== false && String(f.active).toUpperCase() !== 'FALSE')
      .map(f => ({
        ...f,
        schemeCode: String(f.schemeCode || f.scheme_code || f['Scheme Code'] || '').trim(),
        ticker:     String(f.ticker || f.nse_ticker || f['NSE Ticker'] || '').trim()
      }));

    if (!funds.length) {
      const s = $('navStatus');
      if (s) s.textContent = 'No funds found — add a fund in Settings first.';
      return;
    }

    const btn      = $('refreshNav');
    const statusEl = $('navStatus');
    if (btn) { btn.disabled = true; btn.textContent = '⟳ Fetching…'; }

    const { results, errors } = await NavFetch.refreshAll(funds, (i, total, name) => {
      if (statusEl) statusEl.textContent = `Fetching ${i}/${total}: ${name}…`;
    });

    try { await Store.refresh(); } catch {}

    const updEl = $('navUpdatedAt');
    if (updEl) updEl.textContent = `NAV last refreshed: ${new Date().toLocaleTimeString()}`;

    const live  = results.filter(r => !r.fromCache).length;
    const cache = results.filter(r => r.fromCache).length;
    if (statusEl)
      statusEl.textContent =
        `${live} updated · ${cache} from cache` +
        (errors.length ? ` · ${errors.length} failed` : ' ✓');

    if (btn) { btn.disabled = false; btn.textContent = '⟳ Refresh NAV'; }
    if (errors.length) console.warn('NAV fetch errors:', errors);
  }

  // ── Bind events (called from render, safe to call multiple times) ─────
  // We bind directly on stable container elements so the button
  // does not need to exist at bind time.
  function bindEvents() {
    // Refresh all NAVs button — bind on document once
    if (!Investments._navBtnBound) {
      Investments._navBtnBound = true;
      document.addEventListener('click', async e => {
        if (e.target.id === 'refreshNav' || e.target.closest('#refreshNav')) {
          await refreshAllNavs();
        }
      });
    }

    // Per-fund buttons delegated on invFundCards container
    if (!Investments._cardBound) {
      Investments._cardBound = true;
      document.addEventListener('click', async e => {
        // Per-fund NAV refresh
        if (e.target.dataset.invNav) {
          await refreshSingleNav(e.target.dataset.invNav);
          return;
        }
        // View transactions
        if (e.target.dataset.invTxn) {
          const fundId = e.target.dataset.invTxn;
          document.querySelector('[data-tab="txn"]')?.click();
          setTimeout(() => {
            const sel = $('txnFund');
            if (sel) { sel.value = fundId; sel.dispatchEvent(new Event('change')); }
          }, 100);
        }
      });
    }
  }

  // ── Public render ──────────────────────────────────────────────────────
  function render(c) {
    lastC = c;
    bindEvents();
    const funds = buildFundData(c);
    renderKPIs(funds, c);
    renderFundCards(funds, c);
    renderCharts(funds);
  }

  return { render, refreshAllNavs };
})();