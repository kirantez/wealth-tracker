const {
  $, esc, inr, short, pct, cls, row,
  okLoan, dm, drawChart, killChart, resizeCharts,
  moneyAxis, moneyTip, monthTotals, planFor
} = UI;

const AUTO_REFRESH_MS = 300000; // 5 minutes
let signedIn = false, lastC = null, activeTab = 'overview', isBgRefresh = false;

// ── BANNERS ──────────────────────────────────────────────────────────────
function banners(c, state) {
  const b = [];
  if (state.error) b.push(['bad', 'Load error: ' + state.error]);
  if (c) {
    if (c.missing.length)
      b.push(['warn', 'Missing settings: ' + c.missing.join(', ') + '. Open Settings to fill them in.']);
    if (c.loanError) b.push(['bad', 'Loan: ' + c.loanError]);
    if (c.invError)  b.push(['bad', 'Investments: ' + c.invError]);
    [...new Set(c.warnings)].forEach(w => b.push(['warn', w]));
  }
  $('banners').innerHTML = b.map(([k, t]) =>
    `<div class="banner ${k}">${esc(t)}</div>`).join('');
}

// ── 1. OVERVIEW ──────────────────────────────────────────────────────────
function renderOverview(c) {
  const L = okLoan(c) ? c.loan.summary : null;
  const T = c.inv ? c.inv.totals : null;
  const P = c.corpus;
  const k = (l, v, f, tone = '', cl = '') =>
    `<div class="kpi ${tone}"><div class="l">${l}</div><div class="v ${cl}">${v}</div><div class="f">${f}</div></div>`;

  const rows   = L ? c.loan.rows.filter(r => r.due <= c.asOf) : [];
  const rate   = L ? (rows.length ? rows[rows.length - 1] : c.loan.rows[0]).rate : null;
  const spread = T && T.xirrPct != null && rate != null ? T.xirrPct - rate : null;
  const atC    = P && P.atClosure;
  const m      = c.asOf.slice(0, 7);
  const t      = monthTotals(Store.state.raw, m);
  const usedTotal = t.emi + t.io + t.prepay + t.mf + t.etf;
  const budget = c.budget ?? 100000;

  $('kpis').innerHTML = [
    k('Loan Outstanding',
      L ? short(L.outstandingNow) : '—',
      L ? `Forecast closure <b>${L.actual.closure || '—'}</b> (${L.actual.label}) · <b>${L.monthsSaved ?? 0}m</b> saved`
        : 'Add a disbursement to forecast', 'c-sky'),
    k('Interest Paid',
      L ? short(L.interestPaidToDate) : '—',
      L ? `Projected total <b>${short(L.actual.totalInterest)}</b> · Saved <b class="pos">${short(L.interestSaved)}</b>`
        : 'No loan schedule yet', 'c-rose'),
    k('Portfolio Value',
      T ? short(T.value) : '—',
      atC ? `Est. at closure <b>${short(atC.futureValue)}</b> (${P.returnPct}% p.a., not guaranteed)`
           : `Invested ${T ? short(T.netInvested) : '₹0'}`, 'c-emerald'),
    k('Net Position',
      c.netPosition == null ? '—' : short(c.netPosition),
      atC ? `Projected at closure <b>${short(atC.futureValue)}</b> (loan ₹0)`
           : 'Portfolio minus outstanding loan',
      'c-amber', cls(c.netPosition)),
    k('Return vs Loan Rate',
      T ? pct(T.xirrPct) + ' XIRR' : '—',
      rate != null
        ? `Loan rate <b>${pct(rate)}</b>${spread != null ? ` · Spread <b class="${cls(spread)}">${spread >= 0 ? '+' : ''}${spread.toFixed(2)} pts</b>` : ''}`
        : 'Set rate in Settings'),
    k(`This Month (${m})`,
      inr(usedTotal),
      `Planned <b>${inr(c.planTotal)}</b> · Budget ref <b>${inr(budget)}</b> (${budget >= usedTotal ? inr(budget - usedTotal) + ' left' : inr(usedTotal - budget) + ' over'})`)
  ].join('');

  // Beat HL Interest
  if (okLoan(c) && P && L.actual.closure) {
    const remMonths    = InvestEngine.monthsUntil(L.actual.closure, c.asOf) || 0;
    const remInterest  = c.loan.rows.filter(r => r.status === 'projected').reduce((s, r) => s + r.interestA, 0);
    const curVal       = T ? T.value : 0;
    const projSip      = InvestEngine.project(curVal, P.plannedSip, P.returnPct, remMonths);
    const estGain      = projSip.futureValue - curVal - projSip.contributions;
    const beatDiff     = estGain - remInterest;
    const rateDiff     = rate != null ? P.returnPct - rate : null;
    const totalWithEtf = P.plannedSip + (c.plannedEtf || 0);
    const projAll      = c.plannedEtf > 0
      ? InvestEngine.project(curVal, totalWithEtf, P.returnPct, remMonths) : null;

    $('beatHL').innerHTML =
      row('Remaining EMI tenure (to smart closure)', `<b>${remMonths} months</b> (${LoanEngine.fmtMonths(remMonths)})`) +
      row('Fixed monthly SIP continued', inr(P.plannedSip)) +
      row('New SIP contributions over remaining EMIs', short(projSip.contributions)) +
      row('Est. total SIP corpus at closure', `<b class="pos">${short(projSip.futureValue)}</b>`) +
      (projAll ? row(`If MF SIP + ETF (${inr(totalWithEtf)}/m) continued`, `<b>${short(projAll.futureValue)}</b>`) : '') +
      row('Est. investment gain in remaining months', `<span class="pos">${short(estGain)}</span>`) +
      row('Remaining HL interest payable', `<span class="neg">${short(remInterest)}</span>`) +
      row('Rate comparison (Assumed Return vs HL ROI)',
        `${pct(P.returnPct)} vs ${pct(rate)}${rateDiff != null ? ` (<b class="${cls(rateDiff)}">${rateDiff >= 0 ? '+' : ''}${rateDiff.toFixed(2)} pts</b>)` : ''}`) +
      `<div class="beat-box ${beatDiff >= 0 ? '' : 'warn-box'}">
        <b>${beatDiff >= 0 ? 'Beating HL interest by' : 'Trailing HL interest by'}:
          ${short(Math.abs(beatDiff))}</b>
        <div class="muted" style="margin-top:.25rem">
          Estimated investment gain over the remaining ${remMonths} months
          (${pct(P.returnPct)} p.a., pre-tax, not guaranteed) vs. remaining HL interest.
        </div>
      </div>`;

    drawChart('beatHL', 'cBeatHL', {
      type: 'bar',
      data: {
        labels: ['Remaining HL Interest', 'New SIP Contributions', 'Est. Gain', 'Est. Corpus'],
        datasets: [{ label: 'Amount (₹)',
          data: [Math.round(remInterest), Math.round(projSip.contributions), Math.round(estGain), Math.round(projSip.futureValue)],
          backgroundColor: ['#e11d48', '#94a3b8', '#059669', '#4f46e5'] }]
      },
      options: { plugins: { legend: { display: false }, ...moneyTip }, scales: moneyAxis }
    });
  } else {
    $('beatHL').innerHTML = '<p class="muted">Needs a disbursement, rate, and assumed return to show corpus vs. HL interest.</p>';
    killChart('beatHL');
  }

  // Budget split chart
  $('allocMonth').textContent = `(${m})`;
  const pEmi = c.emi || 0, pPre = c.plannedPrepayment || 0;
  const pMf  = c.plannedSip || 0, pEtf = c.plannedEtf || 0;
  const pUnalloc = Math.max(0, budget - (pEmi + pPre + pMf + pEtf));
  const aLoan    = t.emi + t.io;
  const aUnspent = Math.max(0, budget - usedTotal);

  drawChart('alloc1L', 'cAlloc1L', {
    type: 'bar',
    data: {
      labels: ['EMI (Mandatory)', 'Prepayment', 'Mutual Funds', 'ETF', 'Unallocated / Left'],
      datasets: [
        { label: 'Planned (₹)',
          data: [pEmi, pPre, pMf, pEtf, pUnalloc],
          backgroundColor: '#94a3b8' },
        { label: 'Used This Month (₹)',
          data: [aLoan, t.prepay, t.mf, t.etf, aUnspent],
          backgroundColor: ['#0284c7', '#4f46e5', '#059669', '#d97706', '#cbd5e1'] }
      ]
    },
    options: { indexAxis: 'y', scales: { x: { ticks: { callback: v => short(v) } } }, plugins: moneyTip }
  });

  const dueRow = L ? c.loan.rows.find(r => r.month === m) : null;
  let emiTag = '<span class="tag">No EMI due</span>';
  if (dueRow) emiTag = aLoan > 0
    ? '<span class="tag good">EMI paid</span>'
    : dueRow.due <= c.asOf ? '<span class="tag bad">EMI missing</span>'
    : `<span class="tag info">Due ${dueRow.due.slice(8)}</span>`;

  $('allocSummary').innerHTML =
    row('EMI (mandatory) ' + emiTag, `${inr(aLoan)} / ${inr(pEmi)}`) +
    row('Principal prepayment (optional)', `${inr(t.prepay)} / ${inr(pPre)}`) +
    row('Mutual funds SIP (optional)', `${inr(t.mf)} / ${inr(pMf)}`) +
    row('ETF investment (optional)', `${inr(t.etf)} / ${inr(pEtf)}`) +
    row('<b>Total Used vs Budget</b>', `<b>${inr(usedTotal)} / ${inr(budget)}</b>`) +
    `<p class="muted" style="margin-top:.5rem">Unspent budget stays reserved for future expenses unless deployed.</p>`;

  $('closure').innerHTML = !okLoan(c)
    ? `<h2>Loan Closure</h2><p class="muted">${c.loanError
        ? esc(c.loanError)
        : 'No disbursement recorded yet. Add one in Quick Add.'}</p>`
    : `<h2>Loan Closure</h2>` +
      row('Contractual (EMI only)', `${L.contractual.closure} · ${L.contractual.label}`) +
      row('Smart (with prepayment)', `${L.actual.closure} · ${L.actual.label}`) +
      row('Tenure saved', `<span class="pos">${L.monthsSaved ?? 0} months</span>`) +
      row('Interest saved', `<span class="pos">${inr(L.interestSaved)}</span>`) +
      row('Current monthly EMI', inr(L.currentEmi));

  $('corpus').innerHTML = !P
    ? `<h2>Corpus Projection</h2><p class="muted">Set Assumed Return (%) in Settings.</p>`
    : `<h2>Corpus Projection <small class="muted">(estimate, not guaranteed)</small></h2>` +
      row('Assumed annual return', pct(P.returnPct)) +
      row('Fixed monthly SIP', inr(P.plannedSip)) +
      (P.atClosure
        ? row(`At smart closure (${P.atClosure.date})`, `<span class="pos">${short(P.atClosure.futureValue)}</span>`) +
          row('Total invested by closure', short(P.atClosure.invested))
        : '<p class="muted">Needs loan projection for target date.</p>') +
      (P.atContractualEnd
        ? row(`At contractual end (${P.atContractualEnd.date})`, short(P.atContractualEnd.futureValue))
        : '');

  if (okLoan(c)) {
    const rs = c.loan.rows;
    const dash = ctx => rs[ctx.p1DataIndex]?.status === 'projected' ? [6, 4] : undefined;
    drawChart('loan', 'cLoan', {
      type: 'line',
      data: {
        labels: rs.map(r => r.month),
        datasets: [
          { label: 'EMI-Only Baseline', data: rs.map(r => r.balanceC), borderColor: '#94a3b8', pointRadius: 0 },
          { label: 'Actual / Forecast', data: rs.map(r => r.balanceA), borderColor: '#4f46e5',
            backgroundColor: 'rgba(79,70,229,.08)', fill: true, pointRadius: 0, segment: { borderDash: dash } }
        ]
      },
      options: { scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 10 } } }, plugins: moneyTip }
    });
  } else killChart('loan');

  if (P && okLoan(c)) {
    const n = InvestEngine.monthsUntil(L.contractual.closure, c.asOf) || 0;
    const v = T.value;
    const labels = Array.from({ length: n + 1 }, (_, i) => i);
    drawChart('corpus', 'cCorpus', {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: `Projected (${P.returnPct}% est.)`,
            data: InvestEngine.series(v, P.plannedSip, P.returnPct, n),
            borderColor: '#059669', backgroundColor: 'rgba(5,150,105,.08)',
            fill: true, pointRadius: 0, borderDash: [6, 4] },
          { label: 'Contributions Only',
            data: labels.map(i => v + P.plannedSip * i),
            borderColor: '#94a3b8', pointRadius: 0 }
        ]
      },
      options: {
        scales: { ...moneyAxis, x: { title: { display: true, text: 'Months from today' }, ticks: { maxTicksLimit: 10 } } },
        plugins: moneyTip
      }
    });
  } else killChart('corpus');
}

// ── 3. INVESTMENTS ───────────────────────────────────────────────────────
function renderInv(c) {
  const f = c.inv ? c.inv.funds : [];
  $('funds').innerHTML = f.length
    ? '<table><tr><th>Fund</th><th>Class</th><th>Invested</th><th>Value</th><th>Gain</th><th>Return</th><th>XIRR</th></tr>' +
      f.map(x =>
        `<tr>
          <td>${esc(x.name)}${x.priceSource !== 'price' ? ' <small class="muted">(no price)</small>' : ''}</td>
          <td>${esc(x.assetClass)}</td>
          <td>${inr(x.netInvested)}</td>
          <td>${inr(x.value)}</td>
          <td class="${cls(x.gain)}">${inr(x.gain)}</td>
          <td class="${cls(x.gain)}">${pct(x.absReturnPct)}</td>
          <td>${pct(x.xirrPct)}${x.shortPeriod ? '*' : ''}</td>
        </tr>`).join('') +
      '</table><p class="muted">* Held under 1 year — short-period XIRR is unreliable.</p>'
    : '<p class="muted">No investments recorded yet. Add a Fund in Settings.</p>';

  const a = c.inv ? Object.entries(c.inv.allocation) : [];
  if (a.length && c.inv.totals.value > 0)
    drawChart('alloc', 'cAlloc', {
      type: 'doughnut',
      data: { labels: a.map(([k]) => k), datasets: [{ data: a.map(([, v]) => v.value), backgroundColor: ['#4f46e5', '#059669', '#f59e0b', '#0284c7', '#e11d48'] }] },
      options: { plugins: moneyTip }
    });
  else killChart('alloc');

  const mt = InvestEngine.monthly(
    InvestEngine.fromSheets({ invTxns: Store.state.raw.invTxns }).txns, c.asOf);
  if (mt.length)
    drawChart('inv', 'cInv', {
      data: {
        labels: mt.map(m => m.month),
        datasets: [
          { type: 'bar',  label: 'Monthly Invested',   data: mt.map(m => m.net),           backgroundColor: '#93c5fd' },
          { type: 'line', label: 'Cumulative Invested', data: mt.map(m => m.cumulativeNet), borderColor: '#4f46e5', pointRadius: 2 },
          { type: 'line', label: 'Current Value',
            data: mt.map((_, i) => i === mt.length - 1 ? c.inv.totals.value : null),
            borderColor: '#059669', pointRadius: 6 }
        ]
      },
      options: { scales: moneyAxis, plugins: moneyTip }
    });
  else killChart('inv');
}

// ── 4. MONTHLY REVIEW ────────────────────────────────────────────────────
function renderMonth(c) {
  if (!okLoan(c)) {
    $('monthTbl').innerHTML = '<p class="muted">No disbursement yet.</p>';
    return;
  }
  const raw = Store.state.raw, cur = c.asOf.slice(0, 7);
  const ms  = c.loan.rows.filter(r => r.month <= cur);
  $('monthTbl').innerHTML =
    '<table><tr><th>Month</th><th>Rate</th><th>EMI Due</th><th>Paid</th><th>Prepaid</th><th>Invested</th><th>Total Out</th><th>Planned</th><th>Status</th></tr>' +
    ms.slice().reverse().map(r => {
      const t       = monthTotals(raw, r.month);
      const p       = planFor(raw, r.month);
      const paid    = t.emi + t.io;
      const inv     = t.mf + t.etf;
      const total   = paid + t.prepay + inv;
      const planned = p ? r.emi + (+p.prepaymentTarget || 0) + (+p.sip || 0) + (+p.etf || 0) : null;
      let st = '<span class="tag good">EMI paid</span>';
      if (!paid)
        st = r.due <= c.asOf ? '<span class="tag bad">EMI missing</span>' : '<span class="tag info">Pending</span>';
      else if (paid < r.emi - 1 && !r.interestOnly)
        st = '<span class="tag bad">EMI short</span>';
      const skipped = p && ((t.prepay === 0 && +p.prepaymentTarget > 0) || (inv === 0 && (+p.sip > 0 || +p.etf > 0)));
      return `<tr>
        <td>${r.month}</td><td>${r.rate}%</td><td>${inr(r.emi)}</td>
        <td>${inr(paid)}</td><td>${inr(t.prepay)}</td><td>${inr(inv)}</td>
        <td>${inr(total)}</td><td>${planned == null ? '—' : inr(planned)}</td>
        <td>${st}${skipped && paid ? ' <span class="tag">optional skipped</span>' : ''}</td>
      </tr>`;
    }).join('') + '</table>';
}

// ── TAB WIRING ───────────────────────────────────────────────────────────
function showTab(t) {
  activeTab = t;
  document.querySelectorAll('.page').forEach(p => p.hidden = p.id !== 'p-' + t);
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  resizeCharts();
}

// ── MASTER RENDER ────────────────────────────────────────────────────────
function render(state) {
  $('refresh').hidden = !signedIn;
  $('signout').hidden = !signedIn;
  if (state.loadedAt) $('updated').textContent = 'Updated ' + state.loadedAt.toLocaleTimeString();
  if (!state.loaded) return banners(null, state);

  const c = state.computed;
  lastC = c;
  $('setup').hidden = true;
  $('tabs').hidden  = false;

  // Show Quick Add panel after sign-in
  QuickAdd.setPanelOpen(true);

  if (document.querySelectorAll('.page:not([hidden])').length === 0) showTab('overview');
  banners(c, state);

  try { renderOverview(c);        } catch (e) { console.error('renderOverview', e); }
  try { LoanDashboard.render(c);  } catch (e) { console.error('LoanDashboard', e); }
  try { renderInv(c);             } catch (e) { console.error('renderInv', e); }
  try { renderMonth(c);           } catch (e) { console.error('renderMonth', e); }
  try { Scenarios.render(c);      } catch (e) { console.error('Scenarios', e); }

  if (!(isBgRefresh && activeTab === 'settings'))
    try { Settings.render(c);     } catch (e) { console.error('Settings', e); }

  // Quick Add panel: on background refresh only refresh Recent Entries, not the whole form
  if (isBgRefresh)
    try { QuickAdd.renderRecent(); } catch (e) { console.error('QuickAdd.renderRecent', e); }
  else
    try { QuickAdd.render(c);     } catch (e) { console.error('QuickAdd', e); }
}

// ── CONNECT ──────────────────────────────────────────────────────────────
async function connect(interactive = true) {
  $('err').textContent = 'Connecting…';
  try {
    const id = $('sid').value.trim();
    if (id) Sheets.setId(id);
    if (!Sheets.getId()) throw new Error('Enter your Sheet ID.');
    await Auth.getToken(interactive);
    signedIn = true;
    const state = await Store.refresh();
    if (state.error) throw new Error(state.error);
    $('err').textContent = '';
    Store.stopAuto();
    setInterval(async () => {
      isBgRefresh = true;
      try { await Store.refresh(); } finally { isBgRefresh = false; }
    }, AUTO_REFRESH_MS);
  } catch (e) { $('err').textContent = e.message; }
}

// ── WIRE SCENARIO → LOAN DASHBOARD ───────────────────────────────────────
Scenarios.onChange(() => { if (lastC) LoanDashboard.render(lastC); });

// ── GLOBAL EVENTS ────────────────────────────────────────────────────────
Store.onChange(render);
$('connectForm').addEventListener('submit', e => { e.preventDefault(); void connect(true); });
$('refresh').onclick  = () => Store.refresh();
$('signout').onclick  = () => { Auth.signOut(); Store.stopAuto(); location.reload(); };
$('tabs').onclick     = e => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); };
document.addEventListener('click', e => { if (e.target.dataset.jump) showTab(e.target.dataset.jump); });

// ── THEME ─────────────────────────────────────────────────────────────────
$('sid').value = Sheets.getId() || '';
const th = localStorage.getItem('theme') || 'light';
document.documentElement.dataset.theme = th;
$('theme').textContent = th === 'dark' ? 'Light' : 'Dark';
$('theme').onclick = () => {
  const n = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = n;
  localStorage.setItem('theme', n);
  $('theme').textContent = n === 'dark' ? 'Light' : 'Dark';
};

// ── AUTO SIGN-IN ──────────────────────────────────────────────────────────
if (Sheets.getId() && Auth.isSignedIn()) void connect(false);