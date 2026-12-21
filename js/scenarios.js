const Scenarios = (() => {
  const SCEN_KEY = 'wealthTracker.scenarios.v3';
  const { $, esc, inr, short, cls, row, drawChart, moneyAxis, moneyTip, saveConfigMap } = UI;

  let state = null, built = false, eventsBound = false, lastComputed = null;
  let dirty = false, saveTimer = null, syncLabel = 'Synced ✓', onSwitchCb = null;

  function addMonthsStr(dateStr, addM) {
    const [y, m, d] = String(dateStr || Store.today()).slice(0, 10).split('-').map(Number);
    const idx = y * 12 + (m - 1) + addM;
    const ny = Math.floor(idx / 12), nm = (idx % 12) + 1;
    const dim = new Date(ny, nm, 0).getDate();
    return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d || 1, dim)).padStart(2, '0')}`;
  }

  function monthDiff(startDate, targetDate) {
    const [y1, m1] = String(startDate).slice(0, 7).split('-').map(Number);
    const [y2, m2] = String(targetDate).slice(0, 7).split('-').map(Number);
    return (y2 - y1) * 12 + (m2 - m1);
  }

  function defaultBase(c) {
    const raw = Store.state.raw || {}, cfg = raw.config || {};
    const rates = (raw.rateHistory || []).slice().sort((a, b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)));
    const latestRate = rates.length ? Number(rates[rates.length - 1].ratePct) : null;
    return {
      amount: Number(cfg.sanctionedAmount) || 8000000,
      rate: Number(cfg.originalRatePct) || latestRate || 7.3,
      tenure: Number(cfg.tenureMonths) || 240,
      budget: Number(cfg.monthlyBudget) || 100000,
      startDate: LoanEngine.normDate(cfg.startDate) || Store.today()
    };
  }

  function defaultPhases(base) {
    const actual = (Store.state.raw?.disbursements || [])
      .map(d => ({ date: LoanEngine.normDate(d.date), amount: Number(d.amount) || 0, prepay: 15000, sip: 25000 }))
      .filter(d => d.date && d.amount > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (actual.length) return actual;
    const q = Math.round(base.amount * 0.25);
    return [
      { date: base.startDate, amount: q, prepay: 25000, sip: 45000 },
      { date: addMonthsStr(base.startDate, 6), amount: q, prepay: 20000, sip: 35000 },
      { date: addMonthsStr(base.startDate, 12), amount: base.amount - q * 2, prepay: 15000, sip: 25000 }
    ];
  }

  function defaultState(c) {
    const base = defaultBase(c);
    const ret = c?.returnPct ?? 10;
    return {
      activePlan: 0,
      updatedAt: 0,
      base,
      plans: [
        { name: 'Smart Plan 1 (Full · Balanced)', hasPhases: false, prepayType: 'monthly', prepayAmt: 15000, prepayMonth: 12, sip: 25000, returnPct: ret },
        { name: 'Smart Plan 2 (Full · Prepay Focus)', hasPhases: false, prepayType: 'monthly', prepayAmt: 30000, prepayMonth: 12, sip: 15000, returnPct: ret },
        { name: 'Smart Plan 3 (Phased · Pre-EMI)', hasPhases: true, phaseMode: 'io', phases: defaultPhases(base), returnPct: ret },
        { name: 'Smart Plan 4 (Phased · Full EMI Day 1)', hasPhases: true, phaseMode: 'emi', phases: defaultPhases(base), returnPct: ret }
      ]
    };
  }

  function setSyncLabel(txt) {
    syncLabel = txt;
    if ($('scenSyncStatus')) $('scenSyncStatus').textContent = txt;
    if ($('ldSyncBadge')) $('ldSyncBadge').textContent = txt;
  }

  function syncFromSheet(c) {
    const rawCfg = Store.state.raw?.config || {};
    if (rawCfg.scenariosConfig && !dirty) {
      try {
        const remote = JSON.parse(rawCfg.scenariosConfig);
        if (remote?.base && Array.isArray(remote.plans) && remote.plans.length === 4) {
          const localTime = state?.updatedAt || 0;
          if (!state || (remote.updatedAt || 0) >= localTime) {
            state = { activePlan: 0, updatedAt: 0, ...remote };
            try { localStorage.setItem(SCEN_KEY, JSON.stringify(state)); } catch {}
            built = false;
            setSyncLabel('Synced to Sheet ✓');
            return state;
          }
        }
      } catch {}
    }
    if (!state) {
      try {
        const saved = JSON.parse(localStorage.getItem(SCEN_KEY));
        if (saved?.base && Array.isArray(saved.plans) && saved.plans.length === 4) {
          state = { activePlan: 0, updatedAt: 0, ...saved };
          return state;
        }
      } catch {}
      state = defaultState(c);
    }
    return state;
  }

  function persist(immediateCloud = false) {
    if (!state) return;
    state.updatedAt = Date.now();
    dirty = true;
    try { localStorage.setItem(SCEN_KEY, JSON.stringify(state)); } catch {}
    setSyncLabel('Saving to Sheet…');

    clearTimeout(saveTimer);
    const runSave = async () => {
      try {
        await saveConfigMap([['scenariosConfig', JSON.stringify(state)]]);
        dirty = false;
        setSyncLabel('Synced to Sheet ✓');
      } catch {
        setSyncLabel('Saved locally (sign in to sync)');
      }
    };
    if (immediateCloud) void runSave();
    else saveTimer = setTimeout(runSave, 1500);
  }

  function simulatePlan(base, plan) {
    const P = Math.max(1000, Number(base.amount) || 0);
    const rate = Math.max(0.01, Number(base.rate) || 0);
    const N = Math.max(1, Math.round(Number(base.tenure) || 1));
    const r = rate / 1200;
    const budget = Number(base.budget) || 0;
    const baseEmi = LoanEngine.pmt(P, rate, N);
    const ret = Number(plan.returnPct) || 0;
    const startD = base.startDate || Store.today();

    if (!plan.hasPhases) {
      const sip = Math.max(0, Number(plan.sip) || 0);
      let bal = P, totalInterest = 0, corpus = 0, invested = 0;
      const mi = ret / 1200, balances = [Math.round(P)], schedule = [];

      for (let m = 1; m <= N; m++) {
        if (bal <= 0.01) break;
        const interest = bal * r;
        const emiPrin = Math.min(bal, Math.max(0, baseEmi - interest));
        let prepay = 0;
        if (plan.prepayType === 'monthly') prepay = Math.max(0, Number(plan.prepayAmt) || 0);
        else if (plan.prepayType === 'once' && m === Math.max(1, Math.round(Number(plan.prepayMonth) || 1))) prepay = Math.max(0, Number(plan.prepayAmt) || 0);
        prepay = Math.min(prepay, Math.max(0, bal - emiPrin));
        const loanPay = Math.min(bal + interest, baseEmi);
        bal = Math.max(0, bal - emiPrin - prepay);
        totalInterest += interest;
        corpus = corpus * (1 + mi) + sip;
        invested += sip;
        balances.push(Math.round(bal));
        schedule.push({
          m, month: addMonthsStr(startD, m - 1).slice(0, 7),
          disbursed: m === 1 ? P : 0, rate, loanPay, interest, principal: emiPrin,
          prepay, sip, totalOutflow: loanPay + prepay + sip, balance: bal, corpus, isIO: false
        });
      }
      const months = balances.length - 1, profit = corpus - invested;
      const monthlyOutflow = baseEmi + (plan.prepayType === 'monthly' ? (Number(plan.prepayAmt) || 0) : 0) + sip;
      return {
        emi: baseEmi, peakEmi: baseEmi, firstLoanPay: baseEmi,
        firstOutflow: monthlyOutflow, peakOutflow: monthlyOutflow,
        months, label: LoanEngine.fmtMonths(months),
        totalInterest, balances, schedule, invested, corpus, profit,
        beatDiff: profit - totalInterest, monthlyOutflow, overBudget: monthlyOutflow - budget,
        totalDrawn: P, phaseWarn: '', phaseStats: []
      };
    }

    const indexed = (plan.phases || []).map((ph, pi) => ({
      pi, date: ph.date,
      amount: Math.max(0, Number(ph.amount) || 0),
      prepay: Math.max(0, Number(ph.prepay) || 0),
      sip: Math.max(0, Number(ph.sip) || 0),
      m: ph.date ? Math.max(1, monthDiff(startD, ph.date) + 1) : 1
    }));

    const valid = indexed.filter(x => x.date && x.amount > 0).sort((a, b) => a.m - b.m || a.pi - b.pi);
    const totalDrawn = valid.reduce((s, x) => s + x.amount, 0);
    let phaseWarn = '';
    if (!valid.length) phaseWarn = 'Add at least one disbursement phase.';
    else if (totalDrawn > P + 1) phaseWarn = `Entered ${short(totalDrawn)} exceeds sanctioned ${short(P)}.`;
    else if (valid.some(x => x.m > N)) phaseWarn = 'One or more phase dates fall after the loan tenure.';
    else if (totalDrawn < P - 1) phaseWarn = `Undrawn balance: ${short(P - totalDrawn)} (not assumed drawn).`;

    if (!valid.length) {
      return {
        emi: 0, peakEmi: 0, firstLoanPay: 0, firstOutflow: 0, peakOutflow: 0,
        months: 0, label: '0y 0m', totalInterest: 0, balances: [0], schedule: [],
        invested: 0, corpus: 0, profit: 0, beatDiff: 0, monthlyOutflow: 0,
        overBudget: -budget, totalDrawn: 0, phaseWarn, phaseStats: []
      };
    }

    const byMonth = {};
    valid.forEach(x => { if (x.m <= N) (byMonth[x.m] || (byMonth[x.m] = [])).push(x); });
    const lastPhaseMonth = Math.min(N, Math.max(...valid.map(x => x.m)));

    let bal = 0, balC = 0, emi = 0, wasIO = false, started = false;
    let activePrepay = 0, activeSip = 0;
    let totalInterest = 0, peakEmi = 0, firstLoanPay = 0;
    let firstOutflow = 0, peakOutflow = 0, worstOverBudget = -Infinity;
    let corpus = 0, invested = 0;
    const mi = ret / 1200, balances = [0], schedule = [], phaseStats = {};

    for (let m = 1; m <= N; m++) {
      const entries = byMonth[m] || [];
      let d = 0;
      entries.forEach(x => { d += x.amount; activePrepay = x.prepay; activeSip = x.sip; });
      if (d > 0) { bal += d; balC += d; started = true; }

      const isIO = (plan.phaseMode === 'io') && (m < lastPhaseMonth);
      const recalc = d > 0 || (wasIO && !isIO) || (started && emi === 0);
      if (recalc && !isIO && balC > 0.01) emi = LoanEngine.pmt(balC, rate, N - (m - 1));
      wasIO = isIO;

      if (balC > 0.01) {
        const ic = balC * r, pc = isIO ? 0 : Math.min(balC, Math.max(0, emi - ic));
        balC = Math.max(0, balC - pc);
      }

      let schedPay = 0, interest = 0, emiPrin = 0, prepay = 0;
      if (bal > 0.01) {
        interest = bal * r;
        emiPrin = isIO ? 0 : Math.min(bal, Math.max(0, emi - interest));
        schedPay = isIO ? interest : Math.min(bal + interest, emi);
        prepay = Math.min(activePrepay, Math.max(0, bal - emiPrin));
        bal = Math.max(0, bal - emiPrin - prepay);
        totalInterest += interest;
      }

      entries.forEach(x => {
        const out = schedPay + x.prepay + x.sip;
        phaseStats[x.pi] = { loanPay: schedPay, outflow: out, over: out - budget, isIO };
      });

      const monthOutflow = schedPay + (started ? activePrepay + activeSip : 0);
      if (started) {
        peakEmi = Math.max(peakEmi, schedPay);
        peakOutflow = Math.max(peakOutflow, monthOutflow);
        worstOverBudget = Math.max(worstOverBudget, monthOutflow - budget);
        if (firstLoanPay === 0 && schedPay > 0) firstLoanPay = schedPay;
        if (firstOutflow === 0 && monthOutflow > 0) firstOutflow = monthOutflow;
        corpus = corpus * (1 + mi) + activeSip;
        invested += activeSip;
      }

      balances.push(Math.round(bal));
      schedule.push({
        m, month: addMonthsStr(startD, m - 1).slice(0, 7),
        disbursed: d, rate, loanPay: schedPay, interest, principal: emiPrin,
        prepay, sip: started ? activeSip : 0, totalOutflow: monthOutflow, balance: bal, corpus, isIO
      });

      if (m >= lastPhaseMonth && bal <= 0.01) break;
    }

    const months = balances.length - 1, profit = corpus - invested;
    return {
      emi: peakEmi, peakEmi, firstLoanPay, firstOutflow, peakOutflow,
      months, label: LoanEngine.fmtMonths(months),
      totalInterest, balances, schedule, invested, corpus, profit,
      beatDiff: profit - totalInterest, monthlyOutflow: peakOutflow,
      overBudget: worstOverBudget === -Infinity ? -budget : worstOverBudget,
      totalDrawn, phaseWarn, phaseStats
    };
  }

  function renderPhaseRows(i) {
    const p = state.plans[i], listEl = $('sp_plist_' + i);
    if (!listEl) return;
    listEl.innerHTML = (p.phases || []).map((ph, pi) => `
      <div class="phase-item">
        <div class="phase-top">
          <span class="phase-num">P${pi + 1}</span>
          <input type="date" data-pdate="${i}-${pi}" value="${esc(ph.date)}">
          <input type="number" step="50000" min="0" data-pamt="${i}-${pi}" value="${ph.amount}" placeholder="Disbursed ₹">
          <button type="button" class="btn-del" data-pdel="${i}-${pi}">×</button>
        </div>
        <div class="phase-sub">
          <label>Prepay / mo (₹)<input type="number" step="1000" min="0" data-ppre="${i}-${pi}" value="${ph.prepay ?? 0}"></label>
          <label>SIP / mo (₹)<input type="number" step="1000" min="0" data-psip="${i}-${pi}" value="${ph.sip ?? 0}"></label>
        </div>
        <div class="phase-meta" id="sp_phmeta_${i}_${pi}"></div>
      </div>`).join('');
  }

  function buildShells() {
    $('smartPlansGrid').innerHTML = state.plans.map((p, i) => `
      <div class="smart-card sp-${i}" data-idx="${i}">
        <div class="smart-head">
          <h3>${esc(p.name)}</h3>
          <span class="badge-budget" id="sp_bdg_${i}"></span>
        </div>
        <div class="smart-emi-lock">
          <span>${p.hasPhases ? 'Loan Pay (Phase 1 → Peak EMI)' : 'Base Scheduled EMI (locked)'}</span>
          <b id="sp_emi_${i}">—</b>
        </div>

        ${p.hasPhases ? `
          <div class="phase-box">
            <div class="phase-head">
              <span>Disbursement Phases</span>
              <select id="sp_pmode_${i}">
                <option value="io" ${p.phaseMode === 'io' ? 'selected' : ''}>Interest-only until final phase (Pre-EMI)</option>
                <option value="emi" ${p.phaseMode === 'emi' ? 'selected' : ''}>Principal + Interest from Phase 1 (Full EMI)</option>
              </select>
            </div>
            <div class="phase-list" id="sp_plist_${i}"></div>
            <div class="phase-actions">
              <button type="button" class="btn-xs" data-padd="${i}">+ Add phase</button>
              <button type="button" class="btn-xs" data-pfill="${i}">Fill remaining</button>
            </div>
            <div class="phase-status" id="sp_pstat_${i}"></div>
          </div>
          <div class="smart-controls">
            <div class="smart-ctrl">
              <div class="smart-ctrl-top">
                <span>Assumed Return (% p.a., est.)</span>
                <input id="sp_ret_${i}" type="number" step="0.5" min="0" max="30" value="${p.returnPct}">
              </div>
            </div>
          </div>` : `
          <div class="smart-controls">
            <div class="smart-ctrl">
              <div class="smart-ctrl-top">
                <span>Prepayment</span>
                <select id="sp_ptype_${i}">
                  <option value="monthly" ${p.prepayType === 'monthly' ? 'selected' : ''}>Monthly</option>
                  <option value="once" ${p.prepayType === 'once' ? 'selected' : ''}>One-time</option>
                </select>
                <input id="sp_pamt_${i}" type="number" step="1000" min="0" value="${p.prepayAmt}">
              </div>
              <input id="sp_prange_${i}" type="range" min="0" max="150000" step="1000" value="${Math.min(150000, p.prepayAmt)}">
              <div id="sp_pmwrap_${i}" class="smart-ctrl-top" ${p.prepayType === 'once' ? '' : 'hidden'}>
                <span>Apply in Month #</span>
                <input id="sp_pmon_${i}" type="number" min="1" max="360" value="${p.prepayMonth}">
              </div>
            </div>
            <div class="smart-ctrl">
              <div class="smart-ctrl-top">
                <span>Monthly Investment (SIP/ETF)</span>
                <input id="sp_sip_${i}" type="number" step="1000" min="0" value="${p.sip}">
              </div>
              <input id="sp_srange_${i}" type="range" min="0" max="150000" step="1000" value="${Math.min(150000, p.sip)}">
            </div>
            <div class="smart-ctrl">
              <div class="smart-ctrl-top">
                <span>Assumed Return (% p.a., est.)</span>
                <input id="sp_ret_${i}" type="number" step="0.5" min="0" max="30" value="${p.returnPct}">
              </div>
            </div>
          </div>`}

        <div class="smart-metrics" id="sp_out_${i}"></div>
        <div class="smart-beat" id="sp_beat_${i}"></div>
        <div class="smart-actions">
          <button type="button" class="btn-xs" id="sp_use_${i}" data-use="${i}">Use in Loan Dashboard</button>
          <button type="button" class="btn-sm" data-apply="${i}">Save to Monthly Plan</button>
        </div>
      </div>`).join('');

    state.plans.forEach((p, i) => { if (p.hasPhases) renderPhaseRows(i); });
    built = true;
  }

  function syncBaseInputs() {
    const b = state.base;
    $('sb_amt').value = b.amount; $('sb_amtRange').value = Math.min(20000000, Math.max(500000, b.amount));
    $('sb_rate').value = b.rate; $('sb_rateRange').value = Math.min(14, Math.max(5, b.rate));
    $('sb_ten').value = b.tenure; $('sb_tenRange').value = Math.min(360, Math.max(12, b.tenure));
    $('sb_bud').value = b.budget; $('sb_budRange').value = Math.min(250000, Math.max(25000, b.budget));
    $('sb_startDate').value = b.startDate;
  }

  function updateOutputs() {
    const b = state.base;
    const baseRes = simulatePlan(b, { hasPhases: false, prepayType: 'monthly', prepayAmt: 0, sip: 0, returnPct: 0 });
    const baseOver = baseRes.emi - b.budget;

    $('sb_summary').innerHTML = `
      <div class="base-pill"><div class="l">Base EMI</div><div class="v">${inr(baseRes.emi)} / mo</div></div>
      <div class="base-pill"><div class="l">Base Closure</div><div class="v">${baseRes.label} (${baseRes.months}m)</div></div>
      <div class="base-pill"><div class="l">Base Total HL Interest</div><div class="v neg">${short(baseRes.totalInterest)}</div></div>
      <div class="base-pill"><div class="l">Budget Headroom</div><div class="v ${baseOver > 0 ? 'neg' : 'pos'}">${baseOver > 0 ? `Over by ${inr(baseOver)}` : `${inr(-baseOver)} left`}</div></div>`;

    const results = state.plans.map(p => simulatePlan(b, p));

    results.forEach((res, i) => {
      const p = state.plans[i];
      $('sp_emi_' + i).textContent = p.hasPhases && Math.round(res.firstLoanPay) !== Math.round(res.peakEmi)
        ? `${inr(res.firstLoanPay)} → ${inr(res.peakEmi)}`
        : inr(res.emi);

      const bdg = $('sp_bdg_' + i);
      if (res.overBudget > 0.5) {
        bdg.className = 'badge-budget over';
        bdg.textContent = `Over budget by ${inr(res.overBudget)}`;
      } else {
        bdg.className = 'badge-budget ok';
        bdg.textContent = `Within budget · ${inr(-res.overBudget)} left`;
      }

      if (p.hasPhases) {
        (p.phases || []).forEach((_, pi) => {
          const el = $(`sp_phmeta_${i}_${pi}`);
          if (!el) return;
          const st = res.phaseStats[pi];
          if (!st) { el.innerHTML = '<span>Enter date &amp; amount > 0</span>'; return; }
          const overTxt = st.over > 0.5 ? `<span class="over">Over budget by ${inr(st.over)}</span>` : `<span class="ok">${inr(-st.over)} left</span>`;
          el.innerHTML = `<span>${st.isIO ? 'Pre-EMI' : 'EMI'}: <b>${inr(st.loanPay)}</b> · Total: <b>${inr(st.outflow)}</b></span>${overTxt}`;
        });

        if ($('sp_pstat_' + i)) {
          const stEl = $('sp_pstat_' + i), overCap = res.totalDrawn > b.amount + 1;
          stEl.className = 'phase-status' + (overCap || !res.totalDrawn ? ' warn' : '');
          stEl.textContent = `Drawn: ${short(res.totalDrawn)} / ${short(b.amount)}${res.phaseWarn ? ' · ' + res.phaseWarn : ' (100% drawn)'}`;
        }
      }

      const mSaved = res.months ? baseRes.months - res.months : 0;
      const iSaved = baseRes.totalInterest - res.totalInterest;
      const outLabel = p.hasPhases
        ? (Math.round(res.firstOutflow) !== Math.round(res.peakOutflow) ? `${inr(res.firstOutflow)} → ${inr(res.peakOutflow)}` : inr(res.peakOutflow))
        : inr(res.monthlyOutflow);

      $('sp_out_' + i).innerHTML =
        row(p.hasPhases ? 'Monthly Outflow (P1 → Peak)' : 'Monthly Outflow', `<b>${outLabel}</b>`) +
        row('Loan Closure', `<b>${res.label}</b> (${res.months}m · <span class="pos">${mSaved}m saved</span>)`) +
        row('HL Interest Payable', `${short(res.totalInterest)} (<span class="pos">${short(iSaved)} saved</span>)`) +
        row('SIP Invested (to closure)', short(res.invested)) +
        row('Est. SIP Corpus at Closure', `<b>${short(res.corpus)}</b>`) +
        row('Est. Investment Profit', `<span class="pos">${short(res.profit)}</span>`);

      const beat = $('sp_beat_' + i);
      beat.className = 'smart-beat ' + (res.beatDiff >= 0 ? 'good' : 'bad');
      beat.textContent = res.beatDiff >= 0
        ? `Beats HL interest by ${short(res.beatDiff)} (est. profit − HL interest)`
        : `Trails HL interest by ${short(-res.beatDiff)} (est. profit − HL interest)`;

      const useBtn = $('sp_use_' + i);
      if (useBtn) {
        const isActive = (state.activePlan || 0) === i;
        useBtn.textContent = isActive ? 'Active on Loan Dashboard ✓' : 'Use in Loan Dashboard';
        useBtn.style.opacity = isActive ? '1' : '.8';
      }
    });

    const cols = [{ label: 'Base Plan', r: baseRes, ph: false }, ...results.map((r, i) => ({ label: `SP-${i + 1}`, r, ph: state.plans[i].hasPhases }))];
    $('scenMatrix').innerHTML = '<table><tr><th>Metric</th>' + cols.map(x => `<th>${esc(x.label)}</th>`).join('') + '</tr>' +
      [
        ['Disbursed Total', x => short(x.r.totalDrawn)],
        ['Monthly Outflow', x => x.ph && Math.round(x.r.firstOutflow) !== Math.round(x.r.peakOutflow) ? `${inr(x.r.firstOutflow)} → ${inr(x.r.peakOutflow)}` : inr(x.r.monthlyOutflow)],
        ['Budget Status (Worst Phase)', x => x.r.overBudget > 0.5 ? `<span class="neg">Over by ${inr(x.r.overBudget)}</span>` : `<span class="pos">${inr(-x.r.overBudget)} left</span>`],
        ['Loan Closure', x => `${x.r.label} (${x.r.months}m)`],
        ['Months Saved vs Base', x => `${x.r.months ? baseRes.months - x.r.months : 0}m`],
        ['Total HL Interest', x => inr(x.r.totalInterest)],
        ['Interest Saved vs Base', x => `<span class="pos">${inr(baseRes.totalInterest - x.r.totalInterest)}</span>`],
        ['Est. Corpus at Closure', x => short(x.r.corpus)],
        ['Est. Investment Profit', x => `<span class="pos">${short(x.r.profit)}</span>`],
        ['Beat HL Interest', x => `<span class="${cls(x.r.beatDiff)}">${x.r.beatDiff >= 0 ? '+' : ''}${short(x.r.beatDiff)}</span>`]
      ].map(([title, fn]) => `<tr><td><b>${title}</b></td>${cols.map(x => `<td>${fn(x)}</td>`).join('')}</tr>`).join('') + '</table>';

    const maxM = Math.max(baseRes.months, ...results.map(r => r.months));
    const labels = Array.from({ length: maxM + 1 }, (_, i) => i % 12 === 0 ? `Y${i / 12}` : `M${i}`);
    const colors = ['#94a3b8', '#4f46e5', '#059669', '#d97706', '#0284c7'];
    drawChart('scenLoan', 'cScenLoan', {
      type: 'line',
      data: {
        labels,
        datasets: cols.map((c, idx) => ({
          label: c.label, data: labels.map((_, m) => c.r.balances[m] ?? 0),
          borderColor: colors[idx], borderDash: idx === 0 ? [5, 4] : undefined, pointRadius: 0
        }))
      },
      options: { scales: { ...moneyAxis, x: { ticks: { maxTicksLimit: 12 } } }, plugins: moneyTip }
    });

    drawChart('scenProfit', 'cScenProfit', {
      type: 'bar',
      data: {
        labels: cols.map(c => c.label),
        datasets: [
          { label: 'HL Interest Cost', data: cols.map(c => Math.round(c.r.totalInterest)), backgroundColor: '#e11d48' },
          { label: 'Est. Investment Profit', data: cols.map(c => Math.round(c.r.profit)), backgroundColor: '#059669' },
          { label: 'Est. Total Corpus', data: cols.map(c => Math.round(c.r.corpus)), backgroundColor: '#4f46e5' }
        ]
      },
      options: { scales: moneyAxis, plugins: moneyTip }
    });
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    [
      ['sb_amt', 'sb_amtRange', 'amount'],
      ['sb_rate', 'sb_rateRange', 'rate'],
      ['sb_ten', 'sb_tenRange', 'tenure'],
      ['sb_bud', 'sb_budRange', 'budget']
    ].forEach(([numId, rngId, key]) => {
      $(numId).addEventListener('input', e => {
        syncFromSheet(lastComputed);
        state.base[key] = Number(e.target.value) || 0;
        $(rngId).value = state.base[key];
        persist(false); updateOutputs(); onSwitchCb && onSwitchCb();
      });
      $(rngId).addEventListener('input', e => {
        syncFromSheet(lastComputed);
        state.base[key] = Number(e.target.value) || 0;
        $(numId).value = state.base[key];
        persist(false); updateOutputs(); onSwitchCb && onSwitchCb();
      });
    });

    $('sb_startDate').addEventListener('change', e => {
      syncFromSheet(lastComputed);
      state.base.startDate = e.target.value || Store.today();
      persist(false); updateOutputs(); onSwitchCb && onSwitchCb();
    });

    $('scenResetBase').onclick = () => {
      syncFromSheet(lastComputed);
      state.base = defaultBase(lastComputed);
      syncBaseInputs(); persist(true); updateOutputs(); onSwitchCb && onSwitchCb();
    };

    const grid = $('smartPlansGrid');
    grid.addEventListener('input', e => {
      const card = e.target.closest('.smart-card'); if (!card) return;
      const i = Number(card.dataset.idx), p = state.plans[i], id = e.target.id;

      if (id === `sp_pamt_${i}`) { p.prepayAmt = Math.max(0, Number(e.target.value) || 0); $(`sp_prange_${i}`).value = Math.min(150000, p.prepayAmt); }
      else if (id === `sp_prange_${i}`) { p.prepayAmt = Number(e.target.value) || 0; $(`sp_pamt_${i}`).value = p.prepayAmt; }
      else if (id === `sp_pmon_${i}`) { p.prepayMonth = Math.max(1, Math.round(Number(e.target.value) || 1)); }
      else if (id === `sp_sip_${i}`) { p.sip = Math.max(0, Number(e.target.value) || 0); $(`sp_srange_${i}`).value = Math.min(150000, p.sip); }
      else if (id === `sp_srange_${i}`) { p.sip = Number(e.target.value) || 0; $(`sp_sip_${i}`).value = p.sip; }
      else if (id === `sp_ret_${i}`) { p.returnPct = Math.max(0, Number(e.target.value) || 0); }
      else if (e.target.dataset.pdate) {
        const [, pi] = e.target.dataset.pdate.split('-').map(Number);
        p.phases[pi].date = e.target.value;
      } else if (e.target.dataset.pamt) {
        const [, pi] = e.target.dataset.pamt.split('-').map(Number);
        p.phases[pi].amount = Math.max(0, Number(e.target.value) || 0);
      } else if (e.target.dataset.ppre) {
        const [, pi] = e.target.dataset.ppre.split('-').map(Number);
        p.phases[pi].prepay = Math.max(0, Number(e.target.value) || 0);
      } else if (e.target.dataset.psip) {
        const [, pi] = e.target.dataset.psip.split('-').map(Number);
        p.phases[pi].sip = Math.max(0, Number(e.target.value) || 0);
      }
      persist(false); updateOutputs(); onSwitchCb && onSwitchCb();
    });

    grid.addEventListener('change', e => {
      const card = e.target.closest('.smart-card'); if (!card) return;
      const i = Number(card.dataset.idx), p = state.plans[i];
      if (e.target.id === `sp_ptype_${i}`) {
        p.prepayType = e.target.value;
        $(`sp_pmwrap_${i}`).hidden = p.prepayType !== 'once';
        persist(false); updateOutputs(); onSwitchCb && onSwitchCb();
      } else if (e.target.id === `sp_pmode_${i}`) {
        p.phaseMode = e.target.value;
        persist(false); updateOutputs(); onSwitchCb && onSwitchCb();
      }
    });

    grid.addEventListener('click', async e => {
      if (e.target.dataset.padd != null) {
        const i = Number(e.target.dataset.padd), p = state.plans[i];
        const prev = p.phases[p.phases.length - 1];
        p.phases.push({ date: prev ? addMonthsStr(prev.date, 6) : state.base.startDate, amount: 0, prepay: prev ? (prev.prepay ?? 0) : 15000, sip: prev ? (prev.sip ?? 0) : 25000 });
        renderPhaseRows(i); persist(true); updateOutputs(); onSwitchCb && onSwitchCb();
      } else if (e.target.dataset.pfill != null) {
        const i = Number(e.target.dataset.pfill), p = state.plans[i];
        const drawn = p.phases.reduce((s, x) => s + (Number(x.amount) || 0), 0);
        const rem = Math.max(0, state.base.amount - drawn);
        if (rem <= 0) return;
        const prev = p.phases[p.phases.length - 1];
        p.phases.push({ date: prev ? addMonthsStr(prev.date, 6) : state.base.startDate, amount: rem, prepay: prev ? (prev.prepay ?? 0) : 15000, sip: prev ? (prev.sip ?? 0) : 25000 });
        renderPhaseRows(i); persist(true); updateOutputs(); onSwitchCb && onSwitchCb();
      } else if (e.target.dataset.pdel) {
        const [i, pi] = e.target.dataset.pdel.split('-').map(Number);
        state.plans[i].phases.splice(pi, 1);
        renderPhaseRows(i); persist(true); updateOutputs(); onSwitchCb && onSwitchCb();
      } else if (e.target.dataset.use != null) {
        setActiveIndex(Number(e.target.dataset.use));
      } else if (e.target.dataset.apply != null) {
        const i = Number(e.target.dataset.apply), p = state.plans[i];
        let pre = 0, sip = 0;
        if (p.hasPhases) {
          const sorted = (p.phases || []).filter(x => x.date && Number(x.amount) > 0).sort((a, b) => a.date.localeCompare(b.date));
          const finalPh = sorted[sorted.length - 1];
          if (!finalPh) return alert('Add at least one phase first.');
          pre = Number(finalPh.prepay) || 0; sip = Number(finalPh.sip) || 0;
        } else {
          pre = p.prepayType === 'monthly' ? p.prepayAmt : 0; sip = p.sip;
        }
        if (!confirm(`Save ${p.name}${p.hasPhases ? ' (final phase targets)' : ''} — Monthly Prepayment: ${inr(pre)}, SIP: ${inr(sip)} — to your Sheet's PlanSplit?`)) return;
        e.target.disabled = true; e.target.textContent = 'Saving…';
        try {
          await Sheets.add('PlanSplit', { effectiveDate: Store.today(), loanPayment: '', prepaymentTarget: pre, sip, etf: 0, note: `Applied from ${p.name}` });
          await Store.refresh();
          e.target.textContent = 'Saved ✓';
        } catch (err) { alert('Save failed: ' + err.message); e.target.textContent = 'Save to Monthly Plan'; }
        finally { e.target.disabled = false; }
      }
    });
  }

  function render(c) {
    lastComputed = c;
    syncFromSheet(c);
    bindEvents();
    if (!built) {
      syncBaseInputs();
      buildShells();
    }
    setSyncLabel(syncLabel);
    updateOutputs();
  }

  function getComparison(c) {
    lastComputed = c;
    syncFromSheet(c);
    const baseRes = simulatePlan(state.base, { hasPhases: false, prepayType: 'monthly', prepayAmt: 0, sip: 0, returnPct: 0 });
    const idx = Math.min(3, Math.max(0, Number(state.activePlan) || 0));
    const chosenPlan = state.plans[idx];
    const chosenRes = simulatePlan(state.base, chosenPlan);
    return {
      activeIndex: idx,
      plans: state.plans.map(p => p.name),
      base: state.base,
      baseRes,
      chosenPlan,
      chosenRes,
      syncLabel
    };
  }

  function setActiveIndex(idx) {
    syncFromSheet(lastComputed);
    state.activePlan = Math.min(3, Math.max(0, Number(idx) || 0));
    persist(true);
    if (built) updateOutputs();
    onSwitchCb && onSwitchCb();
  }

  function onChange(fn) { onSwitchCb = fn; }

  return { render, getComparison, setActiveIndex, onChange };
})();