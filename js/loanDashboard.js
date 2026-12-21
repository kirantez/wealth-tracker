const LoanDashboard = (() => {
  const { $, esc, inr, short, pct, cls, okLoan, dm, drawChart, killChart, moneyAxis, moneyTip, monthTotals } = UI;
  let schedFilter = 'rec12', simDisbs = [], eventsBound = false, lastC = null;

  function addMonthsYM(ym, addM) {
    const [y, m] = ym.split('-').map(Number);
    const idx = y * 12 + (m - 1) + addM;
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
  }

  function mapByMonth(arr, keyFn = x => x.month) {
    const out = {};
    (arr || []).forEach(x => { out[keyFn(x)] = x; });
    return out;
  }

  function buildAlignedTimeline(c, comp) {
    const raw = Store.state.raw || {}, curYM = c.asOf.slice(0, 7);
    const baseByM = mapByMonth(comp.baseRes.schedule);
    const planByM = mapByMonth(comp.chosenRes.schedule);
    const actRows = okLoan(c) ? c.loan.rows : [];
    const actByM = mapByMonth(actRows);

    const disbByM = {};
    (raw.disbursements || []).forEach(d => {
      const m = dm(d.date);
      if (m) disbByM[m] = (disbByM[m] || 0) + (Number(d.amount) || 0);
    });

    const monthsSet = new Set([
      ...Object.keys(baseByM),
      ...Object.keys(planByM),
      ...Object.keys(actByM),
      ...Object.keys(disbByM)
    ]);
    const months = [...monthsSet].sort();

    let lastBaseBal = comp.base.amount, lastPlanBal = comp.chosenPlan.hasPhases ? 0 : comp.base.amount, lastActBal = 0;
    const rows = months.map(m => {
      const b = baseByM[m], p = planByM[m], a = actByM[m];
      if (b) lastBaseBal = b.balance; else if (Object.keys(baseByM).length && m > Object.keys(baseByM).sort().pop()) lastBaseBal = 0;
      if (p) lastPlanBal = p.balance; else if (Object.keys(planByM).length && m > Object.keys(planByM).sort().pop()) lastPlanBal = 0;
      if (a) lastActBal = a.balanceA; else if (actRows.length && m > actRows[actRows.length - 1].month) lastActBal = 0;

      const t = monthTotals(raw, m);
      const actDisb = disbByM[m] || 0;
      const isPast = m <= curYM;
      const actLoanPay = a ? (isPast ? (t.emi + t.io) : a.emi) : (t.emi + t.io);
      const actPrepay = a ? (isPast ? t.prepay : a.prepaymentA) : t.prepay;
      const actInv = isPast ? (t.mf + t.etf) : (c.plannedSip || 0);
      const actStatus = a ? a.status : (m > curYM ? 'future' : 'no-loan');

      return {
        month: m,
        isPast,
        baseBal: lastBaseBal,
        planDisb: p ? p.disbursed : 0,
        planRate: p ? p.rate : null,
        planLoanPay: p ? p.loanPay : 0,
        planPrepay: p ? p.prepay : 0,
        planSip: p ? p.sip : 0,
        planPrin: p ? p.principal + p.prepay : 0,
        planBal: p ? p.balance : lastPlanBal,
        planIO: p ? p.isIO : false,
        actDisb,
        actRate: a ? a.rate : null,
        actDueEmi: a ? a.emi : 0,
        actLoanPay,
        actPrepay,
        actInv,
        actBal: okLoan(c) ? lastActBal : null,
        actStatus,
        variance: okLoan(c) ? (p ? p.balance : lastPlanBal) - lastActBal : null
      };
    });

    return { months, rows, curYM };
  }

  function renderPlanHeader(comp) {
    const sel = $('ldPlanSelect');
    sel.innerHTML = comp.plans.map((name, i) => `<option value="${i}" ${i === comp.activeIndex ? 'selected' : ''}>${esc(name)}</option>`).join('');
    $('ldSyncBadge').textContent = comp.syncLabel;
    $('ldPlanNote').textContent = `Comparing Base Plan vs. ${comp.chosenPlan.name} vs. Actual Recorded + Live Forecast.`;
  }

  function renderKPIs(c, comp, timeline) {
    const raw = Store.state.raw || {}, ok = okLoan(c), L = ok ? c.loan.summary : null;
    const sanc = Number(raw.config?.sanctionedAmount) || comp.base.amount;
    const curYM = timeline.curYM;

    const planDisbToDate = timeline.rows.filter(r => r.month <= curYM).reduce((s, r) => s + r.planDisb, 0);
    const planPrinToDate = timeline.rows.filter(r => r.month <= curYM).reduce((s, r) => s + r.planPrin, 0);
    const todayRow = timeline.rows.find(r => r.month === curYM) || timeline.rows[timeline.rows.length - 1];
    const planBalToday = todayRow ? todayRow.planBal : 0;
    const actBalToday = L ? L.outstandingNow : 0;
    const balVar = ok ? (planBalToday - actBalToday) : null;

    const pastLoanTxns = timeline.rows.filter(r => r.isPast && (r.actLoanPay > 0 || r.actPrepay > 0));
    const avgActOut = pastLoanTxns.length
      ? pastLoanTxns.reduce((s, r) => s + r.actLoanPay + r.actPrepay, 0) / pastLoanTxns.length
      : 0;
    const planCurOut = todayRow ? (todayRow.planLoanPay + todayRow.planPrepay) : comp.chosenRes.monthlyOutflow;

    const actMonths = L ? L.actual.months : null;
    const planMonths = comp.chosenRes.months;
    const monthsDiff = actMonths != null ? planMonths - actMonths : null;

    const k = (l, v, f, tone = '', cl = '') =>
      `<div class="kpi ${tone}"><div class="l">${l}</div><div class="v ${cl}">${v}</div><div class="f">${f}</div></div>`;

    $('loanMetrics').innerHTML = [
      k('Disbursed Progress', `${short(L ? L.disbursedToDate : 0)} / ${short(sanc)}`,
        `Chosen plan to date: <b>${short(planDisbToDate)}</b> · Undrawn: <b>${short(Math.max(0, sanc - (L ? L.disbursedToDate : 0)))}</b>`, 'c-sky'),
      k('Balance vs. Chosen Plan', ok ? short(actBalToday) : '—',
        ok ? `Plan today: <b>${short(planBalToday)}</b> · <b class="${cls(balVar)}">${balVar >= 0 ? 'Ahead ' + short(balVar) : 'Behind ' + short(-balVar)}</b>` : `Plan today: <b>${short(planBalToday)}</b>`, ''),
      k('Closure Forecast', L ? L.actual.label : comp.chosenRes.label,
        `Plan: <b>${comp.chosenRes.label}</b> · Base: <b>${comp.baseRes.label}</b>${monthsDiff != null ? ` · <b class="${cls(monthsDiff)}">${monthsDiff >= 0 ? monthsDiff + 'm ahead' : (-monthsDiff) + 'm behind'}</b>` : ''}`, 'c-emerald'),
      k('Interest Burden', L ? short(L.actual.totalInterest) : short(comp.chosenRes.totalInterest),
        `Paid: <b>${short(L ? L.interestPaidToDate : 0)}</b> · Plan: <b>${short(comp.chosenRes.totalInterest)}</b> · Base: <b>${short(comp.baseRes.totalInterest)}</b>`, 'c-rose'),
      k('Principal Repaid', L ? `${pct(L.principalRepaidPct)} (${short(L.principalRepaid)})` : '0.00% (₹0)',
        `Chosen plan principal to date: <b>${short(planPrinToDate)}</b>`, 'c-amber'),
      k('Monthly Loan Pace', pastLoanTxns.length ? `${inr(avgActOut)} / mo` : 'No payments yet',
        `Chosen plan current target: <b>${inr(planCurOut)} / mo</b>`)
    ].join('');
  }

  function renderCharts(c, comp, timeline) {
    const raw = Store.state.raw || {}, cfg = raw.config || {}, ok = okLoan(c);
    const sanc = Number(cfg.sanctionedAmount) || comp.base.amount;
    const rs = timeline.rows;

    // 1. 3-line Balance Trend: Base vs Chosen Plan vs Actual/Live Forecast
    const datasets = [
      { label: 'Base Plan (EMI only)', data: rs.map(r => Math.round(r.baseBal)), borderColor: '#94a3b8', borderDash: [4, 4], pointRadius: 0 },
      { label: comp.chosenPlan.name, data: rs.map(r => Math.round(r.planBal)), borderColor: '#059669', borderDash: [6, 3], pointRadius: 0 }
    ];
    if (ok) {
      const dashSeg = ctx => rs[ctx.p1DataIndex] && !rs[ctx.p1DataIndex].isPast ? [5, 4] : undefined;
      datasets.push({
        label: 'Actual / Live Forecast',
        data: rs.map(r => r.actBal != null ? Math.round(r.actBal) : null),
        borderColor: '#4f46e5',
        backgroundColor: 'rgba(79,70,229,.08)',
        fill: true,
        pointRadius: 0,
        segment: { borderDash: dashSeg }
      });
    }
    drawChart('loanPlan', 'cLoanPlan', {
      type: 'line',
      data: { labels: rs.map(r => r.month), datasets },
      options: { scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 12 } } }, plugins: moneyTip }
    });

    // 2. Balance Variance vs Chosen Plan (or Planned Principal Progress if no disbursement yet)
    if (ok) {
      drawChart('loanVar', 'cLoanVar', {
        type: 'bar',
        data: {
          labels: rs.map(r => r.month),
          datasets: [{
            label: 'Ahead / Behind Plan (₹)',
            data: rs.map(r => Math.round(r.variance || 0)),
            backgroundColor: rs.map(r => (r.variance || 0) >= 0 ? 'rgba(5,150,105,.7)' : 'rgba(225,29,72,.7)')
          }]
        },
        options: { scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 12 } } }, plugins: moneyTip }
      });
    } else {
      let cumPrin = 0;
      drawChart('loanVar', 'cLoanVar', {
        type: 'line',
        data: {
          labels: rs.map(r => r.month),
          datasets: [{
            label: 'Chosen Plan Cumulative Principal Repaid',
            data: rs.map(r => { cumPrin += r.planPrin; return Math.round(cumPrin); }),
            borderColor: '#059669', backgroundColor: 'rgba(5,150,105,.1)', fill: true, pointRadius: 0
          }]
        },
        options: { scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 12 } } }, plugins: moneyTip }
      });
    }

    // 3. Disbursement Progress: Chosen Plan vs Actual + Simulated Tranches
    const actualD = (raw.disbursements || []).map(d => ({ date: LoanEngine.normDate(d.date), amount: Number(d.amount) || 0, sim: false })).filter(d => d.date && d.amount > 0);
    const planD = (comp.chosenPlan.hasPhases ? comp.chosenPlan.phases : [{ date: comp.base.startDate, amount: comp.base.amount }])
      .filter(d => d.date && Number(d.amount) > 0)
      .map(d => ({ date: d.date, amount: Number(d.amount) }));
    const allDates = [...new Set([...actualD.map(x => x.date), ...simDisbs.map(x => x.date), ...planD.map(x => x.date)])].sort();
    if (!allDates.length) allDates.push(c.asOf);

    const cumAt = (list, dt) => list.filter(x => x.date <= dt).reduce((s, x) => s + x.amount, 0);
    drawChart('disb', 'cDisb', {
      type: 'line',
      data: {
        labels: allDates,
        datasets: [
          { label: 'Chosen Plan Disbursed', data: allDates.map(d => cumAt(planD, d)), borderColor: '#059669', borderDash: [5, 4], stepped: true, pointRadius: 3 },
          { label: 'Actual Disbursed', data: allDates.map(d => cumAt(actualD, d)), borderColor: '#0284c7', backgroundColor: 'rgba(2,132,199,.12)', fill: true, stepped: true, pointRadius: 4 },
          ...(simDisbs.length ? [{ label: 'Actual + Simulated', data: allDates.map(d => cumAt([...actualD, ...simDisbs], d)), borderColor: '#8b5cf6', borderDash: [3, 3], stepped: true, pointRadius: 4 }] : []),
          ...(sanc > 0 ? [{ label: 'Sanctioned Limit', data: allDates.map(() => sanc), borderColor: '#e11d48', borderDash: [2, 3], pointRadius: 0 }] : [])
        ]
      },
      options: { scales: moneyAxis, plugins: moneyTip }
    });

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

    // 4. Yearly Breakdown (Actual/Forecast if loan exists, else Chosen Plan)
    const srcRows = ok ? c.loan.rows : comp.chosenRes.schedule;
    if (!srcRows.length) { killChart('year'); $('yearTbl').innerHTML = '<p class="muted">No schedule data yet.</p>'; return; }
    const byY = {};
    srcRows.forEach(r => {
      const y = r.month.slice(0, 4), o = byY[y] || (byY[y] = { y, interest: 0, principal: 0, prepay: 0, bal: 0 });
      o.interest += ok ? r.interestA : r.interest;
      o.principal += ok ? r.emiPrincipalA : r.principal;
      o.prepay += ok ? r.prepaymentA : r.prepay;
      o.bal = ok ? r.balanceA : r.balance;
    });
    const ys = Object.values(byY);
    drawChart('year', 'cYear', {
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
  }

  function renderSchedule(c, timeline) {
    const cut12 = addMonthsYM(timeline.curYM, 12);
    let list = timeline.rows;
    if (schedFilter === 'rec12') list = list.filter(r => r.month <= cut12);
    else if (schedFilter === 'dev') list = list.filter(r => r.actStatus === 'unrecorded' || (r.isPast && r.actLoanPay < r.actDueEmi - 1) || (r.variance != null && Math.abs(r.variance) > 100));

    if (!list.length) {
      $('sched').innerHTML = '<p class="muted">No matching months for this filter.</p>';
      return;
    }

    const pair = (planVal, actVal, fmt = inr) =>
      `<div class="cell-pair"><span class="cp-p">Plan: ${planVal != null ? fmt(planVal) : '—'}</span><span class="cp-a">Act: ${actVal != null ? fmt(actVal) : '—'}</span></div>`;

    $('sched').innerHTML = `<table>
      <tr>
        <th>Month</th>
        <th>Disbursed</th>
        <th>Rate</th>
        <th>EMI / Pre-EMI</th>
        <th>Prepayment</th>
        <th>SIP</th>
        <th>Closing Bal</th>
        <th>Variance</th>
        <th>Status</th>
      </tr>` +
      list.map(r => {
        let stTag = '<span class="tag">Plan only</span>';
        if (r.actStatus === 'actual') stTag = '<span class="tag good">Actual</span>';
        else if (r.actStatus === 'unrecorded') stTag = '<span class="tag bad">EMI missing</span>';
        else if (r.actStatus === 'projected') stTag = '<span class="tag info">Forecast</span>';
        else if (r.actStatus === 'closed') stTag = '<span class="tag good">Closed</span>';

        const varHtml = r.variance == null ? '—'
          : Math.abs(r.variance) < 50 ? '<span class="muted">On plan</span>'
          : `<span class="${cls(r.variance)}">${r.variance >= 0 ? 'Ahead ' : 'Behind '}${short(Math.abs(r.variance))}</span>`;

        return `<tr class="${r.isPast ? '' : 'proj'}">
          <td><b>${r.month}</b></td>
          <td>${pair(r.planDisb, r.actDisb, short)}</td>
          <td>${pair(r.planRate, r.actRate, v => v + '%')}</td>
          <td>${pair(r.planLoanPay, r.actLoanPay)}</td>
          <td>${pair(r.planPrepay, r.actPrepay)}</td>
          <td>${pair(r.planSip, r.actInv)}</td>
          <td>${pair(r.planBal, r.actBal, short)}</td>
          <td>${varHtml}</td>
          <td>${stTag}</td>
        </tr>`;
      }).join('') + '</table>';
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    $('ldPlanSelect').addEventListener('change', e => {
      Scenarios.setActiveIndex(Number(e.target.value));
    });

    $('ldSchedPills').addEventListener('click', e => {
      if (!e.target.dataset.sf) return;
      schedFilter = e.target.dataset.sf;
      document.querySelectorAll('#ldSchedPills button').forEach(b => b.classList.toggle('on', b.dataset.sf === schedFilter));
      if (lastC) {
        const comp = Scenarios.getComparison(lastC);
        renderSchedule(lastC, buildAlignedTimeline(lastC, comp));
      }
    });

    $('addSimDisb').onclick = () => {
      const d = $('simDisbDate').value, a = Number($('simDisbAmt').value);
      if (!d || a <= 0) return;
      simDisbs.push({ date: d, amount: a });
      if (lastC) render(lastC);
    };
    $('clearSimDisb').onclick = () => { simDisbs = []; if (lastC) render(lastC); };
  }

  function render(c) {
    lastC = c;
    bindEvents();
    const comp = Scenarios.getComparison(c);
    const timeline = buildAlignedTimeline(c, comp);
    renderPlanHeader(comp);
    renderKPIs(c, comp, timeline);
    renderCharts(c, comp, timeline);
    renderSchedule(c, timeline);
  }

  return { render };
})();