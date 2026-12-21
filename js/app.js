const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inr = n => n == null ? '—' : (n < 0 ? '-' : '') + '₹' + Math.abs(Math.round(n)).toLocaleString('en-IN');
const short = n => {
  if (n == null) return '—';
  const a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 1e7) return `${s}₹${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${s}₹${(a / 1e5).toFixed(2)} L`;
  return inr(n);
};
const pct = n => n == null ? '—' : n.toFixed(2) + '%';
const cls = n => n == null ? '' : n >= 0 ? 'pos' : 'neg';
const row = (a, b) => `<div class="row"><span>${a}</span><b>${b}</b></div>`;
const okLoan = c => c.loan && c.loan.status === 'OK';
const dm = d => LoanEngine.normDate(d).slice(0, 7);
const makeUid = () => (Sheets.uid ? Sheets.uid() : Date.now().toString(36) + Math.random().toString(36).slice(2, 6));

const AUTO_REFRESH_MS = 300000; // 5 minutes
let charts = {}, wiValue = null, signedIn = false, lastC = null;
let qaMode = 'month', simDisbs = [], activeTab = 'overview', isBgRefresh = false;

function draw(key, id, cfg) {
  if (charts[key]) charts[key].destroy();
  charts[key] = new Chart($(id), cfg);
}
function kill(key) { if (charts[key]) { charts[key].destroy(); delete charts[key]; } }
const moneyAxis = { y: { ticks: { callback: v => short(v) } } };
const moneyTip = { tooltip: { callbacks: { label: i => `${i.dataset.label || i.label}: ${inr(i.raw)}` } } };

function monthTotals(raw, m) {
  const t = { emi: 0, io: 0, prepay: 0, mf: 0, etf: 0 };
  const fMap = Object.fromEntries((raw.funds || []).map(f => [f.id, f.type]));
  (raw.loanTxns || []).forEach(x => {
    if (dm(x.date) !== m) return;
    const a = +x.amount || 0;
    if (x.type === 'EMI') t.emi += a; else if (x.type === 'InterestOnly') t.io += a; else if (x.type === 'Prepayment') t.prepay += a;
  });
  (raw.invTxns || []).forEach(x => {
    if (dm(x.date) !== m) return;
    if (['SIP', 'Lumpsum', 'Buy'].includes(x.type)) {
      const a = +x.amount || 0;
      if (fMap[x.fundId] === 'ETF' || x.type === 'Buy') t.etf += a; else t.mf += a;
    }
  });
  return t;
}

function planFor(raw, m) {
  let hit = null;
  (raw.planSplit || []).forEach(p => {
    const d = dm(p.effectiveDate);
    if (d && d <= m && (!hit || d >= hit.d)) hit = { ...p, d };
  });
  return hit;
}
const nextYM = ym => {
  const [y, m] = ym.split('-').map(Number), i = y * 12 + m;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};

// ---------- BANNERS ----------
function banners(c, state) {
  const b = [];
  if (state.error) b.push(['bad', 'Load error: ' + state.error]);
  if (c) {
    if (c.missing.length) b.push(['warn', 'Missing settings: ' + c.missing.join(', ') + '. Open the Settings tab to fill them in.']);
    if (c.loanError) b.push(['bad', 'Loan: ' + c.loanError]);
    if (c.invError) b.push(['bad', 'Investments: ' + c.invError]);
    [...new Set(c.warnings)].forEach(w => b.push(['warn', w]));
  }
  $('banners').innerHTML = b.map(([k, t]) => `<div class="banner ${k}">${esc(t)}</div>`).join('');
}

// ---------- 1. OVERVIEW ----------
function renderOverview(c) {
  const L = okLoan(c) ? c.loan.summary : null, T = c.inv ? c.inv.totals : null, P = c.corpus;
  const k = (l, v, f, tone = '', cl = '') =>
    `<div class="kpi ${tone}"><div class="l">${l}</div><div class="v ${cl}">${v}</div><div class="f">${f}</div></div>`;

  const rows = L ? c.loan.rows.filter(r => r.due <= c.asOf) : [];
  const rate = L ? (rows.length ? rows[rows.length - 1] : c.loan.rows[0]).rate : null;
  const spread = T && T.xirrPct != null && rate != null ? T.xirrPct - rate : null;
  const atC = P && P.atClosure;

  const m = c.asOf.slice(0, 7), t = monthTotals(Store.state.raw, m);
  const usedTotal = t.emi + t.io + t.prepay + t.mf + t.etf;
  const budget = c.budget ?? 100000;

  $('kpis').innerHTML = [
    k('Loan Outstanding', L ? short(L.outstandingNow) : '—',
      L ? `Forecast closure <b>${L.actual.closure || '—'}</b> (${L.actual.label}) · <b>${L.monthsSaved ?? 0}m</b> saved` : 'Add a disbursement to forecast', 'c-sky'),
    k('Interest Paid', L ? short(L.interestPaidToDate) : '—',
      L ? `Projected total <b>${short(L.actual.totalInterest)}</b> · Saved <b class="pos">${short(L.interestSaved)}</b>` : 'No loan schedule yet', 'c-rose'),
    k('Portfolio Value', T ? short(T.value) : '—',
      atC ? `Est. at closure <b>${short(atC.futureValue)}</b> (${P.returnPct}% p.a., not guaranteed)` : `Invested ${T ? short(T.netInvested) : '₹0'}`, 'c-emerald'),
    k('Net Position', c.netPosition == null ? '—' : short(c.netPosition),
      atC ? `Projected at closure <b>${short(atC.futureValue)}</b> (loan ₹0)` : 'Portfolio minus outstanding loan', 'c-amber', cls(c.netPosition)),
    k('Return vs Loan Rate', T ? pct(T.xirrPct) + ' XIRR' : '—',
      rate != null ? `Loan rate <b>${pct(rate)}</b>${spread != null ? ` · Spread <b class="${cls(spread)}">${spread >= 0 ? '+' : ''}${spread.toFixed(2)} pts</b>` : ''}` : 'Set rate in Settings'),
    k(`This Month (${m})`, inr(usedTotal),
      `Planned <b>${inr(c.planTotal)}</b> · Budget ref <b>${inr(budget)}</b> (${budget >= usedTotal ? inr(budget - usedTotal) + ' left' : inr(usedTotal - budget) + ' over'})`)
  ].join('');

  // Remaining EMI Horizon: SIP Corpus vs HL Interest
  if (okLoan(c) && P && L.actual.closure) {
    const remMonths = InvestEngine.monthsUntil(L.actual.closure, c.asOf) || 0;
    const remInterest = c.loan.rows
      .filter(r => r.status === 'projected')
      .reduce((s, r) => s + r.interestA, 0);
    const curVal = T ? T.value : 0;
    const projSip = InvestEngine.project(curVal, P.plannedSip, P.returnPct, remMonths);
    const estGainInRem = projSip.futureValue - curVal - projSip.contributions;
    const beatDiff = estGainInRem - remInterest;
    const rateDiff = rate != null ? P.returnPct - rate : null;

    const totalWithEtf = P.plannedSip + (c.plannedEtf || 0);
    const projAll = c.plannedEtf > 0 ? InvestEngine.project(curVal, totalWithEtf, P.returnPct, remMonths) : null;

    $('beatHL').innerHTML =
      row('Remaining EMI tenure (to smart closure)', `<b>${remMonths} months</b> (${LoanEngine.fmtMonths(remMonths)})`) +
      row('Fixed monthly SIP continued', inr(P.plannedSip)) +
      row('New SIP contributions over remaining EMIs', short(projSip.contributions)) +
      row('Est. total SIP corpus at closure', `<b class="pos">${short(projSip.futureValue)}</b> (${inr(projSip.futureValue)})`) +
      (projAll ? row(`If MF SIP + ETF (${inr(totalWithEtf)}/m) continued`, `<b>${short(projAll.futureValue)}</b>`) : '') +
      row('Est. investment gain in remaining months', `<span class="pos">${short(estGainInRem)}</span>`) +
      row('Remaining HL interest payable', `<span class="neg">${short(remInterest)}</span>`) +
      row('Rate comparison (Assumed Return vs HL ROI)', `${pct(P.returnPct)} vs ${pct(rate)}${rateDiff != null ? ` (<b class="${cls(rateDiff)}">${rateDiff >= 0 ? '+' : ''}${rateDiff.toFixed(2)} pts</b>)` : ''}`) +
      `<div class="beat-box ${beatDiff >= 0 ? '' : 'warn-box'}">
        <b>${beatDiff >= 0 ? 'Beating HL interest by' : 'Trailing HL interest by'}: ${short(Math.abs(beatDiff))} (${inr(Math.abs(beatDiff))})</b>
        <div class="muted" style="margin-top:.25rem">Compares estimated investment gain over the remaining ${remMonths} months (${pct(P.returnPct)} p.a. assumed, pre-tax, not guaranteed) against remaining HL interest cost.</div>
      </div>`;

    draw('beatHL', 'cBeatHL', {
      type: 'bar',
      data: {
        labels: ['Remaining HL Interest', 'New SIP Contributions', 'Est. Gain (Rem. Months)', 'Est. Corpus at Closure'],
        datasets: [{
          label: 'Amount (₹)',
          data: [Math.round(remInterest), Math.round(projSip.contributions), Math.round(estGainInRem), Math.round(projSip.futureValue)],
          backgroundColor: ['#e11d48', '#94a3b8', '#059669', '#4f46e5']
        }]
      },
      options: { plugins: { legend: { display: false }, ...moneyTip }, scales: moneyAxis }
    });
  } else {
    $('beatHL').innerHTML = '<p class="muted">Needs a loan disbursement, interest rate, and assumed return (%) to forecast remaining EMI months vs. SIP corpus.</p>';
    kill('beatHL');
  }

  // 1L Budget Split & Usage
  $('allocMonth').textContent = `(${m})`;
  const pEmi = c.emi || 0, pPre = c.plannedPrepayment || 0, pMf = c.plannedSip || 0, pEtf = c.plannedEtf || 0;
  const pUnalloc = Math.max(0, budget - (pEmi + pPre + pMf + pEtf));
  const aLoan = t.emi + t.io, aUnspent = Math.max(0, budget - usedTotal);

  draw('alloc1L', 'cAlloc1L', {
    type: 'bar',
    data: {
      labels: ['EMI (Mandatory)', 'Prepayment', 'Mutual Funds', 'ETF', 'Unallocated / Left'],
      datasets: [
        { label: 'Planned (₹)', data: [pEmi, pPre, pMf, pEtf, pUnalloc], backgroundColor: '#94a3b8' },
        { label: 'Used This Month (₹)', data: [aLoan, t.prepay, t.mf, t.etf, aUnspent], backgroundColor: ['#0284c7', '#4f46e5', '#059669', '#d97706', '#cbd5e1'] }
      ]
    },
    options: { indexAxis: 'y', scales: { x: { ticks: { callback: v => short(v) } } }, plugins: moneyTip }
  });

  const dueRow = L ? c.loan.rows.find(r => r.month === m) : null;
  let emiTag = '<span class="tag">No EMI due</span>';
  if (dueRow) emiTag = aLoan > 0 ? '<span class="tag good">EMI paid</span>'
    : dueRow.due <= c.asOf ? '<span class="tag bad">EMI missing</span>' : `<span class="tag info">Due ${dueRow.due.slice(8)}</span>`;

  $('allocSummary').innerHTML =
    row('EMI (mandatory) ' + emiTag, `${inr(aLoan)} / ${inr(pEmi)}`) +
    row('Principal prepayment (optional)', `${inr(t.prepay)} / ${inr(pPre)}`) +
    row('Mutual funds SIP (optional)', `${inr(t.mf)} / ${inr(pMf)}`) +
    row('ETF investment (optional)', `${inr(t.etf)} / ${inr(pEtf)}`) +
    row('<b>Total Used vs Budget</b>', `<b>${inr(usedTotal)} / ${inr(budget)}</b>`) +
    `<p class="muted" style="margin-top:.5rem">Unspent budget or skipped prepayments/investments stay reserved for future expenses unless deployed.</p>`;

  $('closure').innerHTML = !okLoan(c)
    ? `<h2>Loan Closure</h2><p class="muted">${c.loanError ? esc(c.loanError) : 'No disbursement recorded yet. Add one in Quick Add or simulate tranches in Loan Dashboard.'}</p>`
    : `<h2>Loan Closure <small class="muted">(projected on drawn amount)</small></h2>` +
      row('Contractual closure (EMI only)', `${L.contractual.closure} · ${L.contractual.label}`) +
      row('Smart closure (with prepayment)', `${L.actual.closure} · ${L.actual.label}`) +
      row('Tenure saved', `<span class="pos">${L.monthsSaved ?? 0} months</span>`) +
      row('Interest saved', `<span class="pos">${inr(L.interestSaved)}</span>`) +
      row('Current monthly EMI', inr(L.currentEmi));

  $('corpus').innerHTML = !P
    ? `<h2>Corpus Projection</h2><p class="muted">Set Assumed Return (%) in Settings.</p>`
    : `<h2>Corpus Projection <small class="muted">(estimate, not guaranteed)</small></h2>` +
      row('Assumed annual return', pct(P.returnPct)) +
      row('Fixed monthly SIP', inr(P.plannedSip)) +
      (P.atClosure ? row(`At smart closure (${P.atClosure.date})`, `<span class="pos">${short(P.atClosure.futureValue)}</span>`) +
        row('Total invested by closure', short(P.atClosure.invested)) : '<p class="muted">Needs loan projection for target date.</p>') +
      (P.atContractualEnd ? row(`At contractual end (${P.atContractualEnd.date})`, short(P.atContractualEnd.futureValue)) : '');

  if (okLoan(c)) {
    const rs = c.loan.rows;
    const dash = ctx => rs[ctx.p1DataIndex] && rs[ctx.p1DataIndex].status === 'projected' ? [6, 4] : undefined;
    draw('loan', 'cLoan', {
      type: 'line',
      data: {
        labels: rs.map(r => r.month),
        datasets: [
          { label: 'EMI-Only Baseline', data: rs.map(r => r.balanceC), borderColor: '#94a3b8', pointRadius: 0 },
          { label: 'Actual / Forecast', data: rs.map(r => r.balanceA), borderColor: '#4f46e5', backgroundColor: 'rgba(79,70,229,.08)', fill: true, pointRadius: 0, segment: { borderDash: dash } }
        ]
      },
      options: { scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 10 } } }, plugins: moneyTip }
    });
  } else kill('loan');

  if (P && okLoan(c)) {
    const n = InvestEngine.monthsUntil(L.contractual.closure, c.asOf) || 0, v = T.value;
    const labels = Array.from({ length: n + 1 }, (_, i) => i);
    draw('corpus', 'cCorpus', {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: `Projected (${P.returnPct}% est.)`, data: InvestEngine.series(v, P.plannedSip, P.returnPct, n), borderColor: '#059669', backgroundColor: 'rgba(5,150,105,.08)', fill: true, pointRadius: 0, borderDash: [6, 4] },
          { label: 'Contributions Only', data: labels.map(i => v + P.plannedSip * i), borderColor: '#94a3b8', pointRadius: 0 }
        ]
      },
      options: { scales: { ...moneyAxis, x: { title: { display: true, text: 'Months from today' }, ticks: { maxTicksLimit: 10 } } }, plugins: moneyTip }
    });
  } else kill('corpus');
}

// ---------- 2. LOAN DASHBOARD ----------
function renderLoan(c) {
  const raw = Store.state.raw, cfg = raw.config || {};
  const ok = okLoan(c);
  const sanc = Number(cfg.sanctionedAmount) || 0;
  const origRate = Number(cfg.originalRatePct) || null;
  const tenure = Number(cfg.tenureMonths) || 0;

  let origRows = null, origSummary = null;
  if (sanc > 0 && origRate && tenure && cfg.startDate && cfg.emiDay) {
    try {
      const origRes = LoanEngine.build({
        config: { startDate: LoanEngine.normDate(cfg.startDate), emiDay: cfg.emiDay, tenureMonths: tenure },
        disbursements: [{ date: LoanEngine.normDate(cfg.startDate), amount: sanc }],
        rateHistory: [{ effectiveDate: LoanEngine.normDate(cfg.startDate), ratePct: origRate }],
        emiHistory: [], loanTxns: [], plannedPrepayment: 0, asOf: '1900-01-01'
      });
      origRows = origRes.rows; origSummary = origRes.summary;
    } catch {}
  }

  const L = ok ? c.loan.summary : null;
  $('loanMetrics').innerHTML = [
    `<div class="kpi c-sky"><div class="l">Sanctioned vs Disbursed</div><div class="v">${short(L ? L.disbursedToDate : 0)} / ${short(sanc)}</div><div class="f">Remaining undrawn: <b>${short(Math.max(0, sanc - (L ? L.disbursedToDate : 0)))}</b></div></div>`,
    `<div class="kpi"><div class="l">Original Sanction Plan</div><div class="v">${origSummary ? origSummary.contractual.label : 'Set Original Rate'}</div><div class="f">${origSummary ? `EMI ${inr(origSummary.currentEmi)} · Interest ${short(origSummary.contractual.totalInterest)}` : 'Optional baseline in Settings'}</div></div>`,
    `<div class="kpi c-emerald"><div class="l">Smart Strategy Forecast</div><div class="v">${L ? L.actual.label : '—'}</div><div class="f">${L ? `Closes <b>${L.actual.closure}</b> · Interest <b>${short(L.actual.totalInterest)}</b>` : 'No disbursement yet'}</div></div>`,
    `<div class="kpi c-amber"><div class="l">Saved vs EMI-Only</div><div class="v pos">${L ? short(L.interestSaved) : '—'}</div><div class="f">${L ? `<b>${L.monthsSaved ?? 0} months</b> earlier than contractual` : ''}</div></div>`
  ].join('');

  if (ok || origRows) {
    const labels = (ok ? c.loan.rows : origRows).map(r => r.month);
    const datasets = [];
    if (origRows) datasets.push({ label: 'Original Sanction Plan (100% drawn)', data: labels.map((_, i) => origRows[i] ? origRows[i].balanceC : 0), borderColor: '#94a3b8', borderDash: [3, 3], pointRadius: 0 });
    if (ok) {
      datasets.push({ label: 'Contractual (EMI only on drawn)', data: c.loan.rows.map(r => r.balanceC), borderColor: '#f59e0b', pointRadius: 0 });
      datasets.push({ label: 'Smart Strategy (actual + prepay)', data: c.loan.rows.map(r => r.balanceA), borderColor: '#4f46e5', backgroundColor: 'rgba(79,70,229,.1)', fill: true, pointRadius: 0 });
    }
    draw('loanPlan', 'cLoanPlan', { type: 'line', data: { labels, datasets }, options: { scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 10 } } }, plugins: moneyTip } });
  } else kill('loanPlan');

  const actualD = (raw.disbursements || []).map(d => ({ date: LoanEngine.normDate(d.date), amount: Number(d.amount) || 0, sim: false })).filter(d => d.date && d.amount > 0);
  const allD = [...actualD, ...simDisbs.map(d => ({ ...d, sim: true }))].sort((a, b) => a.date.localeCompare(b.date));
  if (allD.length || sanc > 0) {
    let cumA = 0, cumS = 0;
    const dLabels = allD.length ? allD.map(d => d.date) : [c.asOf];
    const serA = [], serS = [];
    allD.forEach(d => {
      if (!d.sim) cumA += d.amount;
      cumS += d.amount;
      serA.push(d.sim ? null : cumA);
      serS.push(cumS);
    });
    draw('disb', 'cDisb', {
      type: 'line',
      data: {
        labels: dLabels,
        datasets: [
          { label: 'Actual Disbursed', data: allD.length ? serA : [0], borderColor: '#0284c7', backgroundColor: 'rgba(2,132,199,.12)', fill: true, stepped: true, pointRadius: 4 },
          { label: 'With Simulated Tranches', data: allD.length ? serS : [0], borderColor: '#8b5cf6', borderDash: [5, 4], stepped: true, pointRadius: 4 },
          ...(sanc > 0 ? [{ label: 'Sanctioned Ceiling', data: dLabels.map(() => sanc), borderColor: '#e11d48', borderDash: [3, 3], pointRadius: 0 }] : [])
        ]
      },
      options: { scales: moneyAxis, plugins: moneyTip }
    });
  } else kill('disb');

  if (simDisbs.length && c.loanInput) {
    try {
      const simRes = LoanEngine.build({ ...c.loanInput, disbursements: [...c.loanInput.disbursements, ...simDisbs] });
      const ss = simRes.summary;
      $('disbSimOut').innerHTML = simRes.status === 'OK'
        ? `Simulation (${simDisbs.length} tranche${simDisbs.length > 1 ? 's' : ''}): EMI <b>${inr(ss.currentEmi)}</b> · Closes <b>${ss.actual.closure}</b> (${ss.actual.label}) · Interest <b>${short(ss.actual.totalInterest)}</b>`
        : 'Add a Rate in Settings to simulate.';
    } catch (e) { $('disbSimOut').textContent = 'Simulation note: ' + e.message; }
  } else {
    $('disbSimOut').textContent = simDisbs.length ? 'Save Settings & Rate first to simulate payoff.' : 'No simulated tranches added.';
  }

  if (!ok) { kill('year'); $('yearTbl').innerHTML = $('sched').innerHTML = '<p class="muted">No disbursement yet.</p>'; return; }
  const by = {};
  c.loan.rows.forEach(r => {
    const y = r.month.slice(0, 4), o = by[y] || (by[y] = { y, interest: 0, principal: 0, prepay: 0, bal: 0 });
    o.interest += r.interestA; o.principal += r.emiPrincipalA; o.prepay += r.prepaymentA; o.bal = r.balanceA;
  });
  const ys = Object.values(by);
  draw('year', 'cYear', {
    type: 'bar',
    data: {
      labels: ys.map(o => o.y),
      datasets: [
        { label: 'Interest', data: ys.map(o => Math.round(o.interest)), backgroundColor: '#fb7185' },
        { label: 'Principal (EMI)', data: ys.map(o => Math.round(o.principal)), backgroundColor: '#4f46e5' },
        { label: 'Prepayment', data: ys.map(o => Math.round(o.prepay)), backgroundColor: '#10b981' }
      ]
    },
    options: { scales: { x: { stacked: true }, y: { stacked: true, ticks: { callback: v => short(v) } } }, plugins: moneyTip }
  });
  $('yearTbl').innerHTML = '<table><tr><th>Year</th><th>Interest</th><th>Principal</th><th>Prepaid</th><th>Balance</th></tr>' +
    ys.map(o => `<tr><td>${o.y}</td><td>${inr(o.interest)}</td><td>${inr(o.principal)}</td><td>${inr(o.prepay)}</td><td>${inr(o.bal)}</td></tr>`).join('') + '</table>';
  $('sched').innerHTML = '<table><tr><th>Month</th><th>Rate</th><th>EMI</th><th>Interest</th><th>Principal</th><th>Prepaid</th><th>Balance</th><th>Status</th></tr>' +
    c.loan.rows.map(r => `<tr class="${r.status === 'projected' ? 'proj' : ''}"><td>${r.month}</td><td>${r.rate}%</td><td>${inr(r.emi)}</td><td>${inr(r.interestA)}</td><td>${inr(r.emiPrincipalA)}</td><td>${inr(r.prepaymentA)}</td><td>${inr(r.balanceA)}</td><td>${r.status === 'unrecorded' ? '<span class="tag bad">unrecorded</span>' : r.status}</td></tr>`).join('') + '</table>';
}

// ---------- 3. INVESTMENTS ----------
function renderInv(c) {
  const f = c.inv ? c.inv.funds : [];
  $('funds').innerHTML = f.length
    ? '<table><tr><th>Fund</th><th>Class</th><th>Invested</th><th>Value</th><th>Gain</th><th>Return</th><th>XIRR</th></tr>' +
      f.map(x => `<tr><td>${esc(x.name)}${x.priceSource !== 'price' ? ' <small class="muted">(no price)</small>' : ''}</td><td>${esc(x.assetClass)}</td><td>${inr(x.netInvested)}</td><td>${inr(x.value)}</td><td class="${cls(x.gain)}">${inr(x.gain)}</td><td class="${cls(x.gain)}">${pct(x.absReturnPct)}</td><td>${pct(x.xirrPct)}${x.shortPeriod ? '*' : ''}</td></tr>`).join('') +
      '</table><p class="muted">* Held under 1 year: short-period XIRR is unreliable.</p>'
    : '<p class="muted">No investments recorded yet. Add a Fund in Settings or Quick Add.</p>';

  const a = c.inv ? Object.entries(c.inv.allocation) : [];
  if (a.length && c.inv.totals.value > 0)
    draw('alloc', 'cAlloc', { type: 'doughnut', data: { labels: a.map(([k]) => k), datasets: [{ data: a.map(([, v]) => v.value), backgroundColor: ['#4f46e5', '#059669', '#f59e0b', '#0284c7', '#e11d48'] }] }, options: { plugins: moneyTip } });
  else kill('alloc');

  const mt = InvestEngine.monthly(InvestEngine.fromSheets({ invTxns: Store.state.raw.invTxns }).txns, c.asOf);
  if (mt.length)
    draw('inv', 'cInv', {
      data: {
        labels: mt.map(m => m.month),
        datasets: [
          { type: 'bar', label: 'Monthly Invested', data: mt.map(m => m.net), backgroundColor: '#93c5fd' },
          { type: 'line', label: 'Cumulative Invested', data: mt.map(m => m.cumulativeNet), borderColor: '#4f46e5', pointRadius: 2 },
          { type: 'line', label: 'Current Value', data: mt.map((_, i) => i === mt.length - 1 ? c.inv.totals.value : null), borderColor: '#059669', pointRadius: 6 }
        ]
      },
      options: { scales: moneyAxis, plugins: moneyTip }
    });
  else kill('inv');
}

// ---------- 4. MONTHLY ----------
function renderMonth(c) {
  if (!okLoan(c)) return $('monthTbl').innerHTML = '<p class="muted">No disbursement yet.</p>';
  const raw = Store.state.raw, cur = c.asOf.slice(0, 7);
  const ms = c.loan.rows.filter(r => r.month <= cur);
  $('monthTbl').innerHTML = '<table><tr><th>Month</th><th>Rate</th><th>EMI Due</th><th>Paid</th><th>Prepaid</th><th>Invested</th><th>Total Out</th><th>Planned</th><th>Status</th></tr>' +
    ms.slice().reverse().map(r => {
      const t = monthTotals(raw, r.month), p = planFor(raw, r.month);
      const paid = t.emi + t.io, inv = t.mf + t.etf, total = paid + t.prepay + inv;
      const planned = p ? r.emi + (+p.prepaymentTarget || 0) + (+p.sip || 0) + (+p.etf || 0) : null;
      let st = '<span class="tag good">EMI paid</span>';
      if (!paid) st = r.due <= c.asOf ? '<span class="tag bad">EMI missing</span>' : '<span class="tag info">Pending</span>';
      else if (paid < r.emi - 1 && !r.interestOnly) st = '<span class="tag bad">EMI short</span>';
      const skipped = p && ((t.prepay === 0 && +p.prepaymentTarget > 0) || (inv === 0 && (+p.sip > 0 || +p.etf > 0)));
      return `<tr><td>${r.month}</td><td>${r.rate}%</td><td>${inr(r.emi)}</td><td>${inr(paid)}</td><td>${inr(t.prepay)}</td><td>${inr(inv)}</td><td>${inr(total)}</td><td>${planned == null ? '—' : inr(planned)}</td><td>${st}${skipped && paid ? ' <span class="tag">optional skipped</span>' : ''}</td></tr>`;
    }).join('') + '</table>';
}

// ---------- 5. SCENARIOS ----------
function renderScen(c) {
  const ok = okLoan(c);
  $('whatif').hidden = !ok;
  if (!ok) { $('retTbl').innerHTML = $('rateTbl').innerHTML = '<p class="muted">No disbursement yet.</p>'; return; }
  if (wiValue == null) wiValue = c.plannedPrepayment;
  $('wi').value = wiValue; $('wiVal').textContent = inr(wiValue);
  const s = Store.whatIf(wiValue).summary, p = c.corpus;
  let cp = '';
  if (p && s.actual.closure) {
    const m = InvestEngine.monthsUntil(s.actual.closure, c.asOf);
    cp = row('Corpus at that closure (est.)', short(InvestEngine.project(c.inv.totals.value, p.plannedSip, p.returnPct, m).futureValue));
  }
  $('wiOut').innerHTML = row('Projected closure', `${s.actual.closure} · ${s.actual.label}`) + row('Months saved', s.monthsSaved ?? '—') + row('Interest saved', `<span class="pos">${inr(s.interestSaved)}</span>`) + cp;
  $('sens').innerHTML = '<table><tr><th>Prepay / Month</th><th>Closure</th><th>Tenure</th><th>Interest Saved</th></tr>' +
    Store.sensitivity([0, 10000, 20000, 30000, 40000, 50000, 60000]).map(x => `<tr><td>${inr(x.prepayment)}</td><td>${x.closure || '—'}</td><td>${x.label}</td><td>${inr(x.interestSaved)}</td></tr>`).join('') + '</table>';

  if (p) {
    const m1 = InvestEngine.monthsUntil(c.loan.summary.actual.closure, c.asOf), v = c.inv.totals.value;
    $('retTbl').innerHTML = '<table><tr><th>Return (est.)</th><th>At Smart Closure</th><th>At Contractual End</th></tr>' +
      [8, 10, 12].map(r => {
        const a = InvestEngine.project(v, p.plannedSip, r, m1).futureValue;
        const b = c.corpus.atContractualEnd ? InvestEngine.project(v, p.plannedSip, r, InvestEngine.monthsUntil(c.loan.summary.contractual.closure, c.asOf)).futureValue : null;
        return `<tr><td>${r}%</td><td>${short(a)}</td><td>${short(b)}</td></tr>`;
      }).join('') + '</table><p class="muted">Estimates only, pre-tax. Not guaranteed.</p>';
  } else $('retTbl').innerHTML = '<p class="muted">Set Assumed Return (%) in Settings.</p>';

  const rows = c.loan.rows.filter(r => r.due <= c.asOf), base = (rows.length ? rows[rows.length - 1] : c.loan.rows[0]).rate, from = nextYM(c.asOf.slice(0, 7)) + '-01';
  $('rateTbl').innerHTML = '<table><tr><th>Rate</th><th>EMI</th><th>Closure</th><th>Total Interest</th></tr>' +
    [-1, -0.5, 0, 0.5, 1, 2].map(d => {
      try {
        const x = LoanEngine.build({ ...c.loanInput, rateHistory: [...c.loanInput.rateHistory, { effectiveDate: from, ratePct: base + d }] });
        const fr = x.rows.find(r => r.status === 'projected') || x.rows[x.rows.length - 1];
        return `<tr><td>${(base + d).toFixed(2)}%${d === 0 ? ' (now)' : ''}</td><td>${inr(fr.emi)}</td><td>${x.summary.actual.closure || '—'}</td><td>${inr(x.summary.actual.totalInterest)}</td></tr>`;
      } catch (e) { return `<tr><td colspan="4">${esc(e.message)}</td></tr>`; }
    }).join('') + '</table><p class="muted">Tenure is fixed, so higher rates increase the EMI.</p>';
}

// ---------- 6. SETTINGS ----------
function renderSettings() {
  const raw = Store.state.raw, cfg = raw.config || {}, c = Store.state.computed;
  $('c_sanctioned').value = cfg.sanctionedAmount ?? '';
  $('c_startDate').value = LoanEngine.normDate(cfg.startDate);
  $('c_emiDay').value = cfg.emiDay ?? '';
  $('c_tenure').value = cfg.tenureMonths ?? '';
  $('c_budget').value = cfg.monthlyBudget ?? '';
  $('c_return').value = cfg.assumedReturnPct ?? '';
  $('c_ioUntil').value = cfg.interestOnlyUntil ? String(cfg.interestOnlyUntil).slice(0, 7) : '';
  $('c_origRate').value = cfg.originalRatePct ?? '';

  $('p_date').value = $('p_date').value || Store.today();
  if (c.plan) {
    $('p_prepay').value = c.plan.prepaymentTarget ?? '';
    $('p_sip').value = c.plan.sip ?? '';
    $('p_etf').value = c.plan.etf ?? '';
  }
  $('sr_date').value = $('sr_date').value || LoanEngine.normDate(cfg.startDate) || Store.today();
}

async function saveConfigMap(entries) {
  const existing = await Sheets.readAll('Config');
  for (const [key, val] of entries) {
    const hit = existing.find(r => r.key === key);
    if (hit) await Sheets.setConfig(key, val);
    else await Sheets.add('Config', { key, value: val, note: 'Added from Settings' });
  }
}

$('cfgForm').addEventListener('submit', async e => {
  e.preventDefault();
  const m = $('cfgMsg'); m.className = 'msg'; m.textContent = 'Saving settings…';
  try {
    const n = id => $(id).value === '' ? '' : Number($(id).value);
    await saveConfigMap([
      ['sanctionedAmount', n('c_sanctioned')],
      ['startDate', $('c_startDate').value],
      ['emiDay', n('c_emiDay')],
      ['tenureMonths', n('c_tenure')],
      ['monthlyBudget', n('c_budget')],
      ['assumedReturnPct', n('c_return')],
      ['interestOnlyUntil', $('c_ioUntil').value.trim()],
      ['originalRatePct', n('c_origRate')],
      ['emiRecalcMode', 1]
    ]);
    await Store.refresh();
    m.className = 'msg ok'; m.textContent = 'Settings saved ✓';
  } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
});

$('planForm').addEventListener('submit', async e => {
  e.preventDefault();
  const m = $('planMsg'); m.className = 'msg'; m.textContent = 'Saving plan…';
  try {
    await Sheets.add('PlanSplit', {
      effectiveDate: $('p_date').value,
      loanPayment: '',
      prepaymentTarget: Number($('p_prepay').value) || 0,
      sip: Number($('p_sip').value) || 0,
      etf: Number($('p_etf').value) || 0,
      note: $('p_note').value.trim()
    });
    await Store.refresh();
    m.className = 'msg ok'; m.textContent = 'Monthly plan saved ✓';
  } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
});

$('quickRateForm').addEventListener('submit', async e => {
  e.preventDefault();
  const m = $('srMsg'); m.className = 'msg'; m.textContent = 'Saving rate…';
  try {
    await Sheets.add('RateHistory', { effectiveDate: $('sr_date').value, ratePct: Number($('sr_rate').value), note: 'From Settings' });
    await Store.refresh();
    m.className = 'msg ok'; m.textContent = 'Interest rate saved ✓';
  } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
});

$('setFundForm').addEventListener('submit', async e => {
  e.preventDefault();
  const m = $('sfMsg'); m.className = 'msg'; m.textContent = 'Saving fund…';
  try {
    const name = $('sf_name').value.trim();
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeUid();
    const type = $('sf_type').value;
    await Sheets.add('Funds', {
      id, name, schemeCode: '', type, assetClass: $('sf_cls').value,
      plan: type === 'MF' ? 'Direct' : '', active: true
    });
    const sipAmt = Number($('sf_sip').value) || 0;
    if (sipAmt > 0) {
      await Sheets.add('SIPPlan', { id: makeUid(), fundId: id, amount: sipAmt, day: '', fromDate: Store.today(), toDate: '' });
    }
    $('sf_name').value = ''; $('sf_sip').value = '';
    await Store.refresh();
    m.className = 'msg ok'; m.textContent = 'Fund saved ✓';
  } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
});

// ---------- 7. QUICK ADD (ALL-IN-ONE MONTH + ETF + AUTO-POPULATE) ----------
const activeFunds = () => (Store.state.raw?.funds || []).filter(x => x.active !== false && String(x.active).toUpperCase() !== 'FALSE');
const emiSuggestFor = dateStr => {
  const c = Store.state.computed;
  return c?.loan?.rows?.find(r => r.month === String(dateStr).slice(0, 7)) || null;
};

function defaultFundAmounts(dateStr) {
  const raw = Store.state.raw || {}, m = String(dateStr).slice(0, 7);
  const plan = planFor(raw, m) || {};
  const funds = activeFunds();
  const sipMap = {};
  (raw.sipPlan || []).forEach(p => {
    const from = LoanEngine.normDate(p.fromDate), to = LoanEngine.normDate(p.toDate);
    if ((!from || from <= dateStr) && (!to || to >= dateStr)) sipMap[p.fundId] = Number(p.amount) || 0;
  });

  const mfFunds = funds.filter(f => f.type !== 'ETF');
  const etfFunds = funds.filter(f => f.type === 'ETF');
  const out = {};
  funds.forEach(f => {
    if (f.id in sipMap) out[f.id] = sipMap[f.id];
    else if (f.type !== 'ETF' && Number(plan.sip) > 0 && mfFunds.length) out[f.id] = Math.round(Number(plan.sip) / mfFunds.length);
    else if (f.type === 'ETF' && Number(plan.etf) > 0 && etfFunds.length) out[f.id] = Math.round(Number(plan.etf) / etfFunds.length);
    else out[f.id] = '';
  });
  return out;
}

function updateMonthPreview() {
  if (qaMode !== 'month' || !$('q_sum')) return;
  const raw = Store.state.raw || {}, c = Store.state.computed || {};
  const d = $('q_date').value || Store.today(), m = d.slice(0, 7);
  const emi = Number($('q_emi')?.value) || 0;
  const pre = Number($('q_pre')?.value) || 0;
  let inv = 0;
  activeFunds().forEach((_, i) => { inv += Number($(`qf_a${i}`)?.value) || 0; });
  inv += Number($('q_etfFallbackAmt')?.value) || 0;

  const total = emi + pre + inv;
  const budget = c.budget ?? 100000;
  const diff = budget - total;

  const alreadyEmi = (raw.loanTxns || []).some(x => (x.type === 'EMI' || x.type === 'InterestOnly') && dm(x.date) === m);
  $('q_dupWarn').textContent = alreadyEmi ? `⚠ An EMI is already logged for ${m}. Set EMI to 0 if only adding prepayment/investments.` : '';

  $('q_sum').innerHTML =
    row('Loan (EMI + Prepay)', inr(emi + pre)) +
    row('Investments (MF + ETF)', inr(inv)) +
    row(`<b>Total for ${m}</b>`, `<b>${inr(total)}</b>`) +
    `<div class="muted">${diff >= 0 ? `${inr(diff)} remaining of ${inr(budget)} budget` : `<span class="neg">${inr(-diff)} over ${inr(budget)} budget</span>`}</div>`;
}

function populateMonthDefaults(dateStr) {
  const raw = Store.state.raw || {}, m = String(dateStr).slice(0, 7);
  const r = emiSuggestFor(dateStr);
  const plan = planFor(raw, m);

  if ($('q_emi')) {
    const mode = $('q_ltype')?.value || 'EMI';
    if (r) {
      const sug = mode === 'InterestOnly' ? r.interestA : r.emi;
      $('q_emi').value = Math.round(sug * 100) / 100;
      $('q_ehint').textContent = `Auto-filled from ${r.month} (${r.rate}% ROI): ${inr(sug)}. Edit if needed, or set 0 to skip.`;
    } else {
      $('q_emi').value = '';
      $('q_ehint').textContent = 'No loan schedule yet (set Settings, Rate & Disbursement first).';
    }
  }
  if ($('q_pre')) {
    $('q_pre').value = plan && Number(plan.prepaymentTarget) > 0 ? Number(plan.prepaymentTarget) : '';
  }
  const defs = defaultFundAmounts(dateStr);
  activeFunds().forEach((f, i) => {
    if ($(`qf_a${i}`)) $(`qf_a${i}`).value = defs[f.id] ?? '';
  });
  if ($('q_etfFallbackAmt')) {
    $('q_etfFallbackAmt').value = plan && Number(plan.etf) > 0 ? Number(plan.etf) : '';
  }
  updateMonthPreview();
}

function renderRecentEntries() {
  const raw = Store.state.raw || {};
  const items = [];
  (raw.loanTxns || []).forEach(x => items.push({ tab: 'LoanTxns', id: x.id, date: LoanEngine.normDate(x.date), label: x.type, amt: x.amount }));
  (raw.disbursements || []).forEach(x => items.push({ tab: 'Disbursements', id: x.id, date: LoanEngine.normDate(x.date), label: 'Disbursement', amt: x.amount }));
  (raw.rateHistory || []).forEach(x => items.push({ tab: 'RateHistory', id: x.id, date: LoanEngine.normDate(x.effectiveDate), label: `Rate ${x.ratePct}%`, amt: null }));
  (raw.invTxns || []).forEach(x => items.push({ tab: 'InvTxns', id: x.id, date: LoanEngine.normDate(x.date), label: `${x.type} (${x.fundId})`, amt: x.amount }));
  items.sort((a, b) => b.date.localeCompare(a.date));

  $('recentList').innerHTML = items.length
    ? '<table><tr><th>Date</th><th>Entry</th><th>Amount</th><th></th></tr>' +
      items.slice(0, 15).map(x => `<tr><td>${esc(x.date)}</td><td>${esc(x.label)}</td><td>${x.amt != null ? inr(x.amt) : '—'}</td><td><button type="button" class="btn-del" data-del="${esc(x.tab)}|${esc(x.id)}">Delete</button></td></tr>`).join('') + '</table>'
    : '<p class="muted">No entries recorded yet.</p>';
}

function renderQuickAdd() {
  const raw = Store.state.raw, c = Store.state.computed, t = Store.today();
  const funds = activeFunds();
  const fOpts = funds.map(x => `<option value="${esc(x.id)}">${esc(x.name)} (${esc(x.type)})</option>`).join('');
  const h = $('qaForm');

  if (qaMode === 'month') {
    const px = Object.fromEntries(((c.inv?.funds) || []).map(f => [f.id, f.price]));
    const hasEtfFund = funds.some(f => f.type === 'ETF');
    h.innerHTML = `
      <label>Transaction Date for this Month (past dates allowed)<input id="q_date" type="date" value="${t}" required></label>

      <div class="qa-box">
        <h3>Loan Repayment</h3>
        <div class="two-sm">
          <label>Loan Payment Type
            <select id="q_ltype"><option value="EMI">Regular EMI</option><option value="InterestOnly">Interest-Only (Pre-EMI)</option></select>
          </label>
          <label>EMI / Interest Paid (₹)
            <input id="q_emi" type="number" step="0.01" placeholder="Auto-filled when schedule exists">
          </label>
        </div>
        <p class="muted" id="q_ehint"></p>
        <p class="qa-warn" id="q_dupWarn"></p>
        <label>Principal Prepayment (₹, optional — auto-filled from Plan)<input id="q_pre" type="number" step="0.01" placeholder="0 to skip"></label>
      </div>

      <div class="qa-box">
        <h3>Mutual Funds &amp; ETFs <small class="muted">(auto-filled from Settings; set 0 or clear to skip)</small></h3>
        ${funds.map((f, i) => `
          <div class="fund-row">
            <div class="fund-row-top"><b>${esc(f.name)}</b><span class="tag">${esc(f.type)}</span></div>
            <div class="two-sm">
              <label>Amount (₹)<input id="qf_a${i}" type="number" step="0.01" placeholder="0 to skip"></label>
              <label>NAV / Price<input id="qf_n${i}" type="number" step="any" value="${px[f.id] || ''}" placeholder="Required if amt > 0"></label>
            </div>
          </div>`).join('')}

        ${!hasEtfFund ? `
          <div class="fund-row">
            <div class="fund-row-top"><b>ETF Investment</b><span class="tag info">ETF</span></div>
            <label>ETF Name<input id="q_etfFallbackName" type="text" value="Nifty 50 ETF" placeholder="e.g. Nifty 50 ETF"></label>
            <div class="two-sm">
              <label>Amount (₹)<input id="q_etfFallbackAmt" type="number" step="0.01" placeholder="0 to skip"></label>
              <label>ETF Price / Unit (₹)<input id="q_etfFallbackNav" type="number" step="any" placeholder="Required if amt > 0"></label>
            </div>
          </div>` : ''}

        ${!funds.length ? '<p class="muted">Tip: Add your Mutual Funds in Settings (or "New Fund / ETF" above) so each SIP auto-populates here.</p>' : ''}
      </div>

      <div class="qa-summary" id="q_sum"></div>
      <label>Note (optional)<input id="q_note" type="text" placeholder="e.g. Monthly allocation"></label>
      <button type="submit" id="q_saveBtn" class="btn-primary">Save All Transactions for This Month</button>`;
    populateMonthDefaults(t);
  } else if (qaMode === 'disb') {
    h.innerHTML = `
      <label>Disbursement Date<input id="q_date" type="date" value="${t}" required></label>
      <label>Amount Disbursed (₹)<input id="q_amt" type="number" step="1" required></label>
      <label>Note (optional)<input id="q_note" type="text" placeholder="e.g. Tranche 1"></label>
      <button type="submit" class="btn-primary">Save Disbursement</button>`;
  } else if (qaMode === 'rate') {
    h.innerHTML = `
      <label>Effective Date (applies to that month)<input id="q_date" type="date" value="${t}" required></label>
      <label>New Rate (% p.a.)<input id="q_rate" type="number" step="0.01" required></label>
      <p class="muted" id="q_hint"></p>
      <label>Note (optional)<input id="q_note" type="text"></label>
      <button type="submit" class="btn-primary">Save Rate Change</button>`;
  } else if (qaMode === 'price') {
    h.innerHTML = `
      <label>Date<input id="q_date" type="date" value="${t}" required></label>
      <label>Fund / ETF<select id="q_fid" required>${fOpts || '<option value="">Add a fund first</option>'}</select></label>
      <label>Latest NAV / Price<input id="q_amt" type="number" step="any" required></label>
      <button type="submit" class="btn-primary">Update Price</button>`;
  } else if (qaMode === 'fund') {
    h.innerHTML = `
      <label>Fund / ETF Name<input id="q_name" type="text" required placeholder="e.g. Parag Parikh Flexi Cap"></label>
      <div class="two-sm">
        <label>Type<select id="q_ftype"><option value="MF">Mutual Fund</option><option value="ETF">ETF</option></select></label>
        <label>Asset Class<select id="q_cls"><option value="Equity">Equity</option><option value="Debt">Debt</option><option value="Gold">Gold</option><option value="Other">Other</option></select></label>
      </div>
      <label>Default Monthly SIP / Buy (₹, optional)<input id="q_fsip" type="number" step="100" placeholder="Auto-populates Quick Add"></label>
      <button type="submit" class="btn-primary">Add Fund / ETF</button>`;
  } else if (qaMode === 'single') {
    h.innerHTML = `
      <label>Date<input id="q_date" type="date" value="${t}" required></label>
      <label>Transaction Type
        <select id="q_stype">
          <option value="EMI">Loan: EMI</option>
          <option value="Prepayment">Loan: Principal Prepayment</option>
          <option value="InterestOnly">Loan: Interest-Only</option>
          <option value="SIP">Inv: MF SIP</option>
          <option value="Lumpsum">Inv: MF Lumpsum</option>
          <option value="Buy">Inv: ETF Buy</option>
          <option value="Sell">Inv: Sell / Redeem</option>
        </select>
      </label>
      <label id="q_fidWrap" hidden>Fund / ETF<select id="q_fid">${fOpts}</select></label>
      <label>Amount (₹)<input id="q_amt" type="number" step="0.01" required></label>
      <label id="q_navWrap" hidden>NAV / Price<input id="q_nav" type="number" step="any"></label>
      <label>Note (optional)<input id="q_note" type="text"></label>
      <button type="submit" class="btn-primary">Save Transaction</button>`;
  }

  renderRecentEntries();
}

$('qaPills').addEventListener('click', e => {
  if (!e.target.dataset.qa) return;
  qaMode = e.target.dataset.qa;
  document.querySelectorAll('#qaPills button').forEach(b => b.classList.toggle('on', b.dataset.qa === qaMode));
  $('qaMsg').textContent = '';
  renderQuickAdd();
});

$('qaForm').addEventListener('change', e => {
  if (qaMode === 'month' && (e.target.id === 'q_date' || e.target.id === 'q_ltype')) {
    populateMonthDefaults($('q_date').value || Store.today());
  }
  if (qaMode === 'single' && e.target.id === 'q_stype') {
    const isInv = ['SIP', 'Lumpsum', 'Buy', 'Sell'].includes(e.target.value);
    $('q_fidWrap').hidden = !isInv;
    $('q_navWrap').hidden = !isInv;
  }
});

$('qaForm').addEventListener('input', e => {
  if (qaMode === 'month') updateMonthPreview();
  if (qaMode === 'rate' && (e.target.id === 'q_date' || e.target.id === 'q_rate')) {
    const d = $('q_date').value, rt = Number($('q_rate').value);
    if (d && rt && lastC?.loan?.status === 'OK') {
      try {
        const res = LoanEngine.build({ ...lastC.loanInput, rateHistory: [...lastC.loanInput.rateHistory, { effectiveDate: d, ratePct: rt }] });
        const rowHit = res.rows.find(x => x.month === d.slice(0, 7)) || res.rows.find(x => x.month > d.slice(0, 7));
        $('q_hint').textContent = rowHit ? `Estimated new EMI from ${rowHit.month}: ${inr(rowHit.emi)}` : '';
      } catch (err) { $('q_hint').textContent = err.message; }
    }
  }
});

$('qaForm').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('qaMsg'); msg.className = 'msg'; msg.textContent = 'Saving…';
  const btn = $('qaForm').querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  const savedLabels = [];
  try {
    if (qaMode === 'month') {
      const dt = $('q_date').value, note = $('q_note').value.trim();
      const ltype = $('q_ltype').value;
      const emi = $('q_emi').value === '' ? 0 : Number($('q_emi').value);
      const pre = $('q_pre').value === '' ? 0 : Number($('q_pre').value);
      const jobs = [];
      if (emi > 0) jobs.push(['LoanTxns', { date: dt, type: ltype, amount: emi, note }, `${ltype} ${inr(emi)}`]);
      if (pre > 0) jobs.push(['LoanTxns', { date: dt, type: 'Prepayment', amount: pre, note }, `Prepay ${inr(pre)}`]);

      activeFunds().forEach((f, i) => {
        const a = Number($(`qf_a${i}`)?.value) || 0, nav = Number($(`qf_n${i}`)?.value) || 0;
        if (a <= 0) return;
        if (nav <= 0) throw new Error(`Enter NAV / Price for ${f.name}.`);
        jobs.push(['InvTxns', { date: dt, fundId: f.id, type: f.type === 'ETF' ? 'Buy' : 'SIP', amount: a, nav, units: '', note }, `${f.name} ${inr(a)}`]);
        jobs.push(['Prices', { date: dt, fundId: f.id, price: nav, source: 'manual' }, null]);
      });

      const fbAmt = Number($('q_etfFallbackAmt')?.value) || 0;
      if (fbAmt > 0) {
        const fbName = ($('q_etfFallbackName')?.value || 'ETF Holding').trim();
        const fbNav = Number($('q_etfFallbackNav')?.value) || 0;
        if (fbNav <= 0) throw new Error(`Enter ETF Price / Unit for ${fbName}.`);
        const fbId = fbName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeUid();
        if (!activeFunds().some(f => f.id === fbId)) {
          jobs.push(['Funds', { id: fbId, name: fbName, schemeCode: '', type: 'ETF', assetClass: 'Equity', plan: '', active: true }, null]);
        }
        jobs.push(['InvTxns', { date: dt, fundId: fbId, type: 'Buy', amount: fbAmt, nav: fbNav, units: '', note }, `${fbName} ${inr(fbAmt)}`]);
        jobs.push(['Prices', { date: dt, fundId: fbId, price: fbNav, source: 'manual' }, null]);
      }

      if (!jobs.length) throw new Error('Enter at least one amount > 0 to save.');
      for (const [tab, rec, lbl] of jobs) {
        await Sheets.add(tab, rec);
        if (lbl) savedLabels.push(lbl);
      }
    } else if (qaMode === 'disb') {
      await Sheets.add('Disbursements', { date: $('q_date').value, amount: Number($('q_amt').value), note: $('q_note').value.trim() });
    } else if (qaMode === 'rate') {
      await Sheets.add('RateHistory', { effectiveDate: $('q_date').value, ratePct: Number($('q_rate').value), note: $('q_note').value.trim() });
    } else if (qaMode === 'price') {
      if (!$('q_fid').value) throw new Error('Add a fund first.');
      await Sheets.add('Prices', { date: $('q_date').value, fundId: $('q_fid').value, price: Number($('q_amt').value), source: 'manual' });
    } else if (qaMode === 'fund') {
      const name = $('q_name').value.trim();
      const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeUid();
      const type = $('q_ftype').value;
      await Sheets.add('Funds', { id, name, schemeCode: '', type, assetClass: $('q_cls').value, plan: type === 'MF' ? 'Direct' : '', active: true });
      const fsip = Number($('q_fsip').value) || 0;
      if (fsip > 0) await Sheets.add('SIPPlan', { id: makeUid(), fundId: id, amount: fsip, day: '', fromDate: Store.today(), toDate: '' });
    } else if (qaMode === 'single') {
      const st = $('q_stype').value, dt = $('q_date').value, amt = Number($('q_amt').value), note = $('q_note').value.trim();
      if (['EMI', 'Prepayment', 'InterestOnly'].includes(st)) {
        await Sheets.add('LoanTxns', { date: dt, type: st, amount: amt, note });
      } else {
        const fid = $('q_fid').value, nav = Number($('q_nav').value);
        if (!fid) throw new Error('Add a fund first.');
        if (nav <= 0) throw new Error('Enter NAV / Price.');
        await Sheets.add('InvTxns', { date: dt, fundId: fid, type: st, amount: amt, nav, units: '', note });
        await Sheets.add('Prices', { date: dt, fundId: fid, price: nav, source: 'manual' });
      }
    }
    await Store.refresh();
    msg.className = 'msg ok';
    msg.textContent = savedLabels.length ? `Saved ✓ ${savedLabels.join(' · ')}` : 'Saved ✓ Dashboard updated.';
  } catch (err) {
    msg.className = 'msg err';
    msg.textContent = savedLabels.length
      ? `Partial save before error (${err.message}). Already saved: ${savedLabels.join(', ')}. Check Recent Entries before retrying.`
      : 'Error: ' + err.message;
  } finally {
    if (btn) btn.disabled = false;
  }
});

$('recentList').addEventListener('click', async e => {
  const d = e.target.dataset.del; if (!d) return;
  const [tab, id] = d.split('|');
  e.target.textContent = '…'; e.target.disabled = true;
  try { await Sheets.remove(tab, id); await Store.refresh(); }
  catch (err) { alert('Delete failed: ' + err.message); e.target.disabled = false; e.target.textContent = 'Delete'; }
});

// ---------- WIRING ----------
function showTab(t) {
  activeTab = t;
  document.querySelectorAll('.page').forEach(p => p.hidden = p.id !== 'p-' + t);
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  Object.values(charts).forEach(ch => ch && ch.resize());
}

function render(state) {
  $('refresh').hidden = !signedIn; $('signout').hidden = !signedIn;
  if (state.loadedAt) $('updated').textContent = 'Updated ' + state.loadedAt.toLocaleTimeString();
  if (!state.loaded) return banners(null, state);
  const c = state.computed; lastC = c;
  $('setup').hidden = true; $('tabs').hidden = false;
  if (document.querySelectorAll('.page:not([hidden])').length === 0) showTab('overview');
  banners(c, state);

  const tasks = [renderOverview, renderLoan, renderInv, renderMonth, renderScen];
  if (!(isBgRefresh && activeTab === 'settings')) tasks.push(renderSettings);
  if (isBgRefresh && activeTab === 'add') tasks.push(renderRecentEntries);
  else tasks.push(renderQuickAdd);

  tasks.forEach(fn => { try { fn(c); } catch (e) { console.error(fn.name, e); } });
}

async function connect(interactive = true) {
  $('err').textContent = 'Connecting…';
  try {
    const id = $('sid').value.trim(); if (id) Sheets.setId(id);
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

Store.onChange(render);
$('connectForm').addEventListener('submit', e => { e.preventDefault(); void connect(true); });
$('refresh').onclick = () => Store.refresh();
$('signout').onclick = () => { Auth.signOut(); Store.stopAuto(); location.reload(); };
$('tabs').onclick = e => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); };
document.addEventListener('click', e => { if (e.target.dataset.jump) showTab(e.target.dataset.jump); });
$('wi').oninput = e => { wiValue = Number(e.target.value); if (lastC) renderScen(lastC); };

$('addSimDisb').onclick = () => {
  const d = $('simDisbDate').value, a = Number($('simDisbAmt').value);
  if (!d || a <= 0) return;
  simDisbs.push({ date: d, amount: a });
  if (lastC) renderLoan(lastC);
};
$('clearSimDisb').onclick = () => { simDisbs = []; if (lastC) renderLoan(lastC); };

$('sid').value = Sheets.getId() || '';
const th = localStorage.getItem('theme') || 'light';
document.documentElement.dataset.theme = th; $('theme').textContent = th === 'dark' ? 'Light' : 'Dark';
$('theme').onclick = () => {
  const n = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = n; localStorage.setItem('theme', n);
  $('theme').textContent = n === 'dark' ? 'Light' : 'Dark';
};

if (Sheets.getId() && Auth.isSignedIn()) void connect(false);