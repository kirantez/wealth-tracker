const {
  $, esc, inr, short, pct, cls, row,
  okLoan, dm, drawChart, killChart, resizeCharts,
  moneyAxis, moneyTip, monthTotals, planFor
} = UI;

const AUTO_REFRESH_MS = 300000; // 5 minutes
let signedIn = false, lastC = null, activeTab = 'overview', isBgRefresh = false;

// ── REFRESH BUTTON FIX ────────────────────────────────────────────────────
// Wire refresh button once here — not inside render() so it is never lost
function wireRefresh() {
  const btn = $('refresh');
  if (!btn) return;
  btn.onclick = async () => {
    btn.disabled = true;
    btn.textContent = '⟳ Refreshing…';
    try { await Store.refresh(); }
    finally {
      btn.disabled = false;
      btn.textContent = '⟳ Refresh';
    }
  };
}

// ── BANNERS ───────────────────────────────────────────────────────────────
function banners(c, state) {
  const b = [];
  if (state.error) b.push(['bad', 'Load error: ' + state.error]);
  if (c) {
    if (c.missing.length)
      b.push(['warn', 'Missing settings: ' + c.missing.join(', ') + '. Open Settings to fill them in.']);
    if (c.loanError)  b.push(['bad',  'Loan: '        + c.loanError]);
    if (c.invError)   b.push(['bad',  'Investments: ' + c.invError]);
    [...new Set(c.warnings)].forEach(w => b.push(['warn', w]));
  }
  $('banners').innerHTML = b.map(([k, t]) =>
    `<div class="banner ${k}">${esc(t)}</div>`).join('');
}

// ── 1. OVERVIEW ───────────────────────────────────────────────────────────
function renderOverview(c) {
  const L  = okLoan(c) ? c.loan.summary : null;
  const T  = c.inv ? c.inv.totals : null;
  const P  = c.corpus;
  const k  = (l, v, f, tone = '', cl = '') =>
    `<div class="kpi ${tone}"><div class="l">${l}</div><div class="v ${cl}">${v}</div><div class="f">${f}</div></div>`;

  const rows   = L ? c.loan.rows.filter(r => r.due <= c.asOf) : [];
  const rate   = L ? (rows.length ? rows[rows.length - 1] : c.loan.rows[0]).rate : null;
  const spread = T && T.xirrPct != null && rate != null ? T.xirrPct - rate : null;
  const atC    = P && P.atClosure;
  const m      = c.asOf.slice(0, 7);
  const t      = monthTotals(Store.state.raw, m);
  const used   = t.emi + t.io + t.prepay + t.mf + t.etf;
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
      atC
        ? `Est. at closure <b>${short(atC.futureValue)}</b> (${P.returnPct}% p.a., not guaranteed)`
        : `Invested ${T ? short(T.netInvested) : '₹0'}`, 'c-emerald'),
    k('Net Position',
      c.netPosition == null ? '—' : short(c.netPosition),
      atC ? `Projected at closure <b>${short(atC.futureValue)}</b> (loan ₹0)`
           : 'Portfolio minus outstanding loan',
      'c-amber', cls(c.netPosition)),
    k('Return vs Loan Rate',
      T ? pct(T.xirrPct) + ' XIRR' : '—',
      rate != null
        ? `Loan rate <b>${pct(rate)}</b>${spread != null
            ? ` · Spread <b class="${cls(spread)}">${spread >= 0 ? '+' : ''}${spread.toFixed(2)} pts</b>`
            : ''}`
        : 'Set rate in Settings'),
    k(`This Month (${m})`,
      inr(used),
      `Planned <b>${inr(c.planTotal)}</b> · Budget <b>${inr(budget)}</b> `+
      `(${budget >= used ? inr(budget - used) + ' left' : inr(used - budget) + ' over'})`)
  ].join('');

  // Beat HL
  if (okLoan(c) && P && L.actual.closure) {
    const remM   = InvestEngine.monthsUntil(L.actual.closure, c.asOf) || 0;
    const remInt = c.loan.rows.filter(r => r.status === 'projected').reduce((s, r) => s + r.interestA, 0);
    const curV   = T ? T.value : 0;
    const proj   = InvestEngine.project(curV, P.plannedSip, P.returnPct, remM);
    const gain   = proj.futureValue - curV - proj.contributions;
    const beat   = gain - remInt;
    const rdiff  = rate != null ? P.returnPct - rate : null;
    const twEtf  = P.plannedSip + (c.plannedEtf || 0);
    const projA  = c.plannedEtf > 0 ? InvestEngine.project(curV, twEtf, P.returnPct, remM) : null;

    $('beatHL').innerHTML =
      row('Remaining EMI tenure', `<b>${remM} months</b> (${LoanEngine.fmtMonths(remM)})`) +
      row('Fixed monthly SIP', inr(P.plannedSip)) +
      row('New SIP contributions', short(proj.contributions)) +
      row('Est. SIP corpus at closure', `<b class="pos">${short(proj.futureValue)}</b>`) +
      (projA ? row(`MF + ETF (${inr(twEtf)}/m)`, `<b>${short(projA.futureValue)}</b>`) : '') +
      row('Est. investment gain', `<span class="pos">${short(gain)}</span>`) +
      row('Remaining HL interest', `<span class="neg">${short(remInt)}</span>`) +
      row('Return vs Loan Rate',
        `${pct(P.returnPct)} vs ${pct(rate)}`+
        (rdiff != null ? ` (<b class="${cls(rdiff)}">${rdiff >= 0 ? '+' : ''}${rdiff.toFixed(2)} pts</b>)` : '')) +
      `<div class="beat-box ${beat >= 0 ? '' : 'warn-box'}">
        <b>${beat >= 0 ? 'Beating HL interest by' : 'Trailing HL interest by'}: ${short(Math.abs(beat))}</b>
        <div class="muted" style="margin-top:.25rem">
          Estimated investment gain over the remaining ${remM} months
          (${pct(P.returnPct)} p.a., pre-tax, not guaranteed) vs. remaining HL interest.
        </div>
      </div>`;

    drawChart('beatHL', 'cBeatHL', {
      type: 'bar',
      data: {
        labels: ['Remaining HL Interest', 'New SIP Contributions', 'Est. Gain', 'Est. Corpus'],
        datasets: [{ label: 'Amount (₹)',
          data: [Math.round(remInt), Math.round(proj.contributions), Math.round(gain), Math.round(proj.futureValue)],
          backgroundColor: ['#e11d48', '#94a3b8', '#059669', '#4f46e5'] }]
      },
      options: { plugins: { legend: { display: false }, ...moneyTip }, scales: moneyAxis }
    });
  } else {
    $('beatHL').innerHTML =
      '<p class="muted">Needs a disbursement, rate, and assumed return to show corpus vs. HL interest.</p>';
    killChart('beatHL');
  }

  // Budget split
  $('allocMonth').textContent = `(${m})`;
  const pEmi     = c.emi || 0, pPre = c.plannedPrepayment || 0;
  const pMf      = c.plannedSip || 0, pEtf = c.plannedEtf || 0;
  const pUnalloc = Math.max(0, budget - (pEmi + pPre + pMf + pEtf));
  const aLoan    = t.emi + t.io;
  const aUnspent = Math.max(0, budget - used);

  drawChart('alloc1L', 'cAlloc1L', {
    type: 'bar',
    data: {
      labels: ['EMI', 'Prepayment', 'Mutual Funds', 'ETF', 'Unallocated'],
      datasets: [
        { label: 'Planned (₹)',
          data: [pEmi, pPre, pMf, pEtf, pUnalloc], backgroundColor: '#94a3b8' },
        { label: 'Used This Month (₹)',
          data: [aLoan, t.prepay, t.mf, t.etf, aUnspent],
          backgroundColor: ['#0284c7','#4f46e5','#059669','#d97706','#cbd5e1'] }
      ]
    },
    options: { indexAxis: 'y', scales: { x: { ticks: { callback: v => short(v) } } }, plugins: moneyTip }
  });

  const dueRow = L ? c.loan.rows.find(r => r.month === m) : null;
  let emiTag   = '<span class="tag">No EMI due</span>';
  if (dueRow) emiTag = aLoan > 0
    ? '<span class="tag good">EMI paid</span>'
    : dueRow.due <= c.asOf
      ? '<span class="tag bad">EMI missing</span>'
      : `<span class="tag info">Due ${dueRow.due.slice(8)}</span>`;

  $('allocSummary').innerHTML =
    row('EMI (mandatory) ' + emiTag,         `${inr(aLoan)} / ${inr(pEmi)}`) +
    row('Principal prepayment (optional)',    `${inr(t.prepay)} / ${inr(pPre)}`) +
    row('Mutual funds SIP (optional)',        `${inr(t.mf)} / ${inr(pMf)}`) +
    row('ETF investment (optional)',          `${inr(t.etf)} / ${inr(pEtf)}`) +
    row('<b>Total Used vs Budget</b>',        `<b>${inr(used)} / ${inr(budget)}</b>`) +
    `<p class="muted" style="margin-top:.5rem">
      Unspent budget stays reserved for future expenses unless deployed.
    </p>`;

  $('closure').innerHTML = !okLoan(c)
    ? `<h2>Loan Closure</h2><p class="muted">${c.loanError
        ? esc(c.loanError) : 'No disbursement yet. Add one in Quick Add.'}</p>`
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
        ? row(`At smart closure (${P.atClosure.date})`,
              `<span class="pos">${short(P.atClosure.futureValue)}</span>`) +
          row('Total invested by closure', short(P.atClosure.invested))
        : '<p class="muted">Needs loan projection for target date.</p>') +
      (P.atContractualEnd
        ? row(`At contractual end (${P.atContractualEnd.date})`,
              short(P.atContractualEnd.futureValue)) : '');

  if (okLoan(c)) {
    const rs   = c.loan.rows;
    const dash = ctx => rs[ctx.p1DataIndex]?.status === 'projected' ? [6, 4] : undefined;
    drawChart('loan', 'cLoan', {
      type: 'line',
      data: {
        labels: rs.map(r => r.month),
        datasets: [
          { label: 'EMI-Only Baseline',
            data: rs.map(r => r.balanceC), borderColor: '#94a3b8', pointRadius: 0 },
          { label: 'Actual / Forecast',
            data: rs.map(r => r.balanceA), borderColor: '#4f46e5',
            backgroundColor: 'rgba(79,70,229,.08)', fill: true, pointRadius: 0,
            segment: { borderDash: dash } }
        ]
      },
      options: {
        scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 10 } } },
        plugins: moneyTip
      }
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

// ── 4. MONTHLY REVIEW ─────────────────────────────────────────────────────
function renderMonth(c) {
  if (!okLoan(c)) {
    $('monthTbl').innerHTML = '<p class="muted">No disbursement yet.</p>';
    return;
  }
  const raw = Store.state.raw, cur = c.asOf.slice(0, 7);
  const ms  = c.loan.rows.filter(r => r.month <= cur);
  $('monthTbl').innerHTML =
    '<table><tr><th>Month</th><th>Rate</th><th>EMI Due</th><th>Paid</th>' +
    '<th>Prepaid</th><th>Invested</th><th>Total Out</th><th>Planned</th><th>Status</th></tr>' +
    ms.slice().reverse().map(r => {
      const t       = monthTotals(raw, r.month);
      const p       = planFor(raw, r.month);
      const paid    = t.emi + t.io, inv = t.mf + t.etf;
      const total   = paid + t.prepay + inv;
      const planned = p
        ? r.emi + (+p.prepaymentTarget || 0) + (+p.sip || 0) + (+p.etf || 0)
        : null;
      let st = '<span class="tag good">EMI paid</span>';
      if (!paid)
        st = r.due <= c.asOf
          ? '<span class="tag bad">EMI missing</span>'
          : '<span class="tag info">Pending</span>';
      else if (paid < r.emi - 1 && !r.interestOnly)
        st = '<span class="tag bad">EMI short</span>';
      const skipped = p &&
        ((t.prepay === 0 && +p.prepaymentTarget > 0) ||
         (inv === 0 && (+p.sip > 0 || +p.etf > 0)));
      return `<tr>
        <td>${r.month}</td><td>${r.rate}%</td><td>${inr(r.emi)}</td>
        <td>${inr(paid)}</td><td>${inr(t.prepay)}</td><td>${inr(inv)}</td>
        <td>${inr(total)}</td><td>${planned == null ? '—' : inr(planned)}</td>
        <td>${st}${skipped && paid ? ' <span class="tag">optional skipped</span>' : ''}</td>
      </tr>`;
    }).join('') + '</table>';
}

// ── TAB WIRING ────────────────────────────────────────────────────────────
function showTab(t) {
  activeTab = t;
  document.querySelectorAll('.page')
    .forEach(p => p.hidden = p.id !== 'p-' + t);
  document.querySelectorAll('#tabs button')
    .forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  resizeCharts();
}

// ── MASTER RENDER ─────────────────────────────────────────────────────────
function render(state) {
  // Always keep refresh button visible and functional when signed in
  $('refresh').hidden = !signedIn;
  $('signout').hidden = !signedIn;

  if (state.loadedAt)
    $('updated').textContent = 'Updated ' + state.loadedAt.toLocaleTimeString();
  if (!state.loaded) return banners(null, state);

  const c = state.computed;
  lastC   = c;
  $('setup').hidden = true;
  $('tabs').hidden  = false;

  // Show Quick Add panel after first successful load
  QuickAdd.setPanelOpen(true);

  if (document.querySelectorAll('.page:not([hidden])').length === 0)
    showTab('overview');

  banners(c, state);

  // Always render Overview and Investments (live NAV cache may have changed)
  try { renderOverview(c);       } catch (e) { console.error('renderOverview', e); }
  try { Investments.render(c);   } catch (e) { console.error('Investments', e); }
  try { renderMonth(c);          } catch (e) { console.error('renderMonth', e); }

  // Loan Dashboard
  try { LoanDashboard.render(c); } catch (e) { console.error('LoanDashboard', e); }

  // Scenarios (skip full re-render during background refresh to avoid resetting sliders)
  if (!isBgRefresh)
    try { Scenarios.render(c);   } catch (e) { console.error('Scenarios', e); }

  // Transactions tab
  try { Transactions.render(c);  } catch (e) { console.error('Transactions', e); }

  // Settings (skip during background refresh)
  if (!(isBgRefresh && activeTab === 'settings'))
    try { Settings.render(c);    } catch (e) { console.error('Settings', e); }

  // Quick Add: on background refresh only refresh Recent Entries
  if (isBgRefresh)
    try { QuickAdd.renderRecent(); } catch (e) { console.error('QuickAdd.renderRecent', e); }
  else
    try { QuickAdd.render(c);    } catch (e) { console.error('QuickAdd', e); }
}

// ── CONNECT ───────────────────────────────────────────────────────────────
async function connect(interactive = true) {
  $('err').textContent = 'Connecting…';
  try {
    const id = $('sid').value.trim();
    if (id) Sheets.setId(id);
    if (!Sheets.getId()) throw new Error('Enter your Sheet ID.');
    await Auth.getToken(interactive);
    signedIn = true;

    // Show and wire the refresh button immediately after sign-in
    $('refresh').hidden = false;
    wireRefresh();

    const state = await Store.refresh();
    if (state.error) throw new Error(state.error);
    $('err').textContent = '';

    Store.stopAuto();
    setInterval(async () => {
      isBgRefresh = true;
      try { await Store.refresh(); }
      finally { isBgRefresh = false; }
    }, AUTO_REFRESH_MS);

  } catch (e) { $('err').textContent = e.message; }
}

// ── WIRE SCENARIO → LOAN DASHBOARD ───────────────────────────────────────
Scenarios.onChange(() => { if (lastC) LoanDashboard.render(lastC); });

// ── Wire Transactions Edit → Quick Add pre-fill ───────────────────────────
// Transactions calls QuickAdd.setPrefill(data) directly — no extra wiring needed.

// ── GLOBAL EVENTS ─────────────────────────────────────────────────────────
Store.onChange(render);
$('connectForm').addEventListener('submit', e => { e.preventDefault(); void connect(true); });
$('signout').onclick = () => { Auth.signOut(); Store.stopAuto(); location.reload(); };
$('tabs').onclick    = e => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); };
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

// ── Wire refresh button on page load (before sign-in, it stays hidden) ────
wireRefresh();

// ── AUTO SIGN-IN ──────────────────────────────────────────────────────────
if (Sheets.getId() && Auth.isSignedIn()) void connect(false);