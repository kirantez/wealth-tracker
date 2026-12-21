const Store = (() => {
  const TABS = {
    config: 'Config', disbursements: 'Disbursements', rateHistory: 'RateHistory',
    emiHistory: 'EMIHistory', planSplit: 'PlanSplit', loanTxns: 'LoanTxns',
    funds: 'Funds', sipPlan: 'SIPPlan', invTxns: 'InvTxns', prices: 'Prices'
  };
  const listeners = [];
  let timer = null;
  const state = { loaded: false, loadedAt: null, error: null };

  const pad = n => String(n).padStart(2, '0');
  const today = () => { const t = new Date(); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
  const num = v => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));

  async function fetchAll() {
    const names = Object.values(TABS);
    const q = names.map(n => 'ranges=' + encodeURIComponent(n)).join('&');
    const data = await Sheets.api(`/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE`);
    const out = {};
    Object.keys(TABS).forEach((key, i) => {
      const [head = [], ...rows] = data.valueRanges[i].values || [];
      out[key] = rows
        .map((r, ri) => {
          const o = { _row: ri + 2 };
          head.forEach((h, c) => (o[h] = r[c] === undefined ? '' : r[c]));
          return o;
        })
        .filter(o => head.some(h => o[h] !== ''));   // drop blank rows
    });
    out.config = Object.fromEntries(out.config.map(r => [r.key, r.value]));
    return out;
  }

  // Latest PlanSplit row effective on or before asOf
  function currentPlan(planSplit, asOf) {
    let hit = null;
    (planSplit || []).forEach(p => {
      const d = LoanEngine.normDate(p.effectiveDate);
      if (d && d <= asOf && (!hit || d >= hit.date)) hit = { ...p, date: d };
    });
    return hit;
  }

  function compute(raw) {
    const asOf = today();
    const plan = currentPlan(raw.planSplit, asOf);
    const plannedPrepayment = plan ? num(plan.prepaymentTarget) || 0 : 0;
    const plannedSip = plan && num(plan.sip) != null ? num(plan.sip) : InvestEngine.activeSip(raw.sipPlan, asOf);
    const plannedEtf = plan ? num(plan.etf) || 0 : 0;
    const returnPct = num(raw.config.assumedReturnPct);

    const missing = [];
    ['sanctionedAmount', 'startDate', 'emiDay', 'tenureMonths'].forEach(k => {
      if (raw.config[k] === '' || raw.config[k] == null) missing.push(k);
    });
    if (returnPct == null) missing.push('assumedReturnPct');
    if (!plan) missing.push('PlanSplit (no row effective today)');

    // Loan
    const loanInput = LoanEngine.fromSheets({
      config: raw.config, disbursements: raw.disbursements, rateHistory: raw.rateHistory,
      emiHistory: raw.emiHistory, loanTxns: raw.loanTxns, plannedPrepayment
    });
    let loan = null, loanError = null;
    try { loan = LoanEngine.build(loanInput); } catch (e) { loanError = e.message; }

    // Investments
    let inv = null, invError = null;
    try { inv = InvestEngine.analyze({ ...InvestEngine.fromSheets({ funds: raw.funds, invTxns: raw.invTxns, prices: raw.prices }), asOf }); }
    catch (e) { invError = e.message; }

    // Corpus projection
    let corpus = null;
    if (inv && returnPct != null) {
      const v = inv.totals.value;
      const toClose = loan && loan.status === 'OK' ? InvestEngine.monthsUntil(loan.summary.actual.closure, asOf) : null;
      const toContract = loan && loan.status === 'OK' ? InvestEngine.monthsUntil(loan.summary.contractual.closure, asOf) : null;
      corpus = {
        returnPct, plannedSip,
        atClosure: toClose != null ? { ...InvestEngine.project(v, plannedSip, returnPct, toClose), date: loan.summary.actual.closure } : null,
        atContractualEnd: toContract != null ? { ...InvestEngine.project(v, plannedSip, returnPct, toContract), date: loan.summary.contractual.closure } : null
      };
    }

    // Monthly commitment and budget check
    const emi = loan && loan.status === 'OK' ? loan.summary.currentEmi : null;
    const budget = num(raw.config.monthlyBudget);
    const planTotal = (emi || 0) + plannedPrepayment + plannedSip + plannedEtf;
    const warnings = [];
    if (budget != null && planTotal > budget)
      warnings.push(`Planned monthly total ₹${Math.round(planTotal).toLocaleString('en-IN')} exceeds the reference budget ₹${budget.toLocaleString('en-IN')}.`);
    if (loan) warnings.push(...loan.warnings);
    if (inv) warnings.push(...inv.warnings);

    const outstanding = loan && loan.status === 'OK' ? loan.summary.outstandingNow : 0;
    const netPosition = inv ? Math.round((inv.totals.value - outstanding) * 100) / 100 : null;

    return {
      asOf, plan, plannedPrepayment, plannedSip, plannedEtf, emi, planTotal, budget,
      loan, loanError, inv, invError, corpus, missing, warnings, loanInput,
      netPosition, returnPct,
      commitment: emi != null ? emi + plannedSip + plannedEtf : null   // mandatory EMI plus planned investing
    };
  }

  async function refresh() {
    try {
      const raw = await fetchAll();
      state.raw = raw;
      state.computed = compute(raw);
      state.loaded = true; state.loadedAt = new Date(); state.error = null;
    } catch (e) {
      state.error = e.message;
    }
    listeners.forEach(fn => { try { fn(state); } catch (e) { console.error(e); } });
    return state;
  }

  function onChange(fn) { listeners.push(fn); }
  function autoRefresh(ms) { stopAuto(); if (ms > 0) timer = setInterval(refresh, ms); }
  function stopAuto() { if (timer) clearInterval(timer); timer = null; }

  // Recalculate the loan with a different monthly prepayment. Nothing is saved.
  function whatIf(prepayment) {
    if (!state.loaded) throw new Error('Not loaded yet');
    return LoanEngine.build({ ...state.computed.loanInput, plannedPrepayment: Number(prepayment) || 0 });
  }
  function sensitivity(amounts) {
    if (!state.loaded) throw new Error('Not loaded yet');
    return LoanEngine.sensitivity(state.computed.loanInput, amounts);
  }

  return { state, refresh, onChange, autoRefresh, stopAuto, whatIf, sensitivity, today };
})();