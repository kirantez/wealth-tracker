const LoanEngine = (() => {
  const pad = n => String(n).padStart(2, '0');
  const ym = d => String(d).slice(0, 7);
  const r2 = x => Math.round(x * 100) / 100;
  const EPS = 0.005;

  function todayStr() {
    const t = new Date();
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  }

  // Accepts 'YYYY-MM-DD' text or a Google Sheets date serial number.
  function normDate(v) {
    if (v === '' || v == null) return '';
    if (typeof v === 'number') {
      const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }
    return String(v).slice(0, 10);
  }

  function dueDate(startYM, m, emiDay) {
    const [y0, m0] = startYM.split('-').map(Number);
    const idx = y0 * 12 + (m0 - 1) + m;
    const y = Math.floor(idx / 12), mo = (idx % 12) + 1;
    const dim = new Date(y, mo, 0).getDate();
    return `${y}-${pad(mo)}-${pad(Math.min(emiDay, dim))}`;
  }

  function pmt(P, annualPct, n) {
    if (n <= 0) return P;
    const r = annualPct / 1200;
    if (r === 0) return P / n;
    const f = Math.pow(1 + r, n);
    return (P * r * f) / (f - 1);
  }

  const fmtMonths = m => (m == null ? '-' : `${Math.floor(m / 12)}y ${m % 12}m`);

  /*
   inp = {
     config: { startDate, emiDay, tenureMonths, sanctionedAmount?, interestOnlyUntil? },
     disbursements: [{date, amount}],
     rateHistory:   [{effectiveDate, ratePct}],
     emiHistory:    [{effectiveDate, emi, source}],   // only source==='manual' is used
     loanTxns:      [{date, type: 'EMI'|'Prepayment'|'InterestOnly', amount}],
     plannedPrepayment: number (per month, future months only),
     asOf: 'YYYY-MM-DD' (default today)
   }
  */
  function build(inp) {
    const c = inp.config || {};
    const missing = ['startDate', 'emiDay', 'tenureMonths'].filter(k => !c[k]);
    if (missing.length) throw new Error('Missing config: ' + missing.join(', '));

    const N = Number(c.tenureMonths), emiDay = Number(c.emiDay);
    const startYM = ym(c.startDate);
    const asOf = inp.asOf || todayStr();
    const planned = Number(inp.plannedPrepayment) || 0;
    const ioUntil = c.interestOnlyUntil ? ym(c.interestOnlyUntil) : '';
    const warnings = [];

    const disbs = (inp.disbursements || [])
      .filter(d => d.date && Number(d.amount) > 0)
      .map(d => ({ date: String(d.date), amount: Number(d.amount) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const rates = (inp.rateHistory || [])
      .filter(r => r.effectiveDate && r.ratePct !== '' && r.ratePct != null)
      .map(r => ({ date: String(r.effectiveDate), pct: Number(r.ratePct) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const manual = (inp.emiHistory || [])
      .filter(e => e.source === 'manual' && e.effectiveDate && Number(e.emi) > 0)
      .map(e => ({ date: String(e.effectiveDate), emi: Number(e.emi) }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const byM = {};
    (inp.loanTxns || []).forEach(t => {
      const k = ym(t.date);
      const o = byM[k] || (byM[k] = { emi: 0, io: 0, prepay: 0 });
      const a = Number(t.amount) || 0;
      if (t.type === 'EMI') o.emi += a;
      else if (t.type === 'InterestOnly') o.io += a;
      else if (t.type === 'Prepayment') o.prepay += a;
    });

    const empty = (status) => ({
      status, rows: [], warnings,
      summary: { status, asOf, disbursedToDate: 0, outstandingNow: 0 }
    });
    if (!disbs.length) { warnings.push('No disbursement entered yet.'); return empty('NO_DISBURSEMENT'); }

    const rateAt = (date) => {
      let hit = null;
      for (const r of rates) if (ym(r.date) <= ym(date)) hit = r.pct;
      return hit;
    };

    let Bc = 0, Ba = 0, emi = 0, lastRate = null, wasIO = false, mi = 0, started = false;
    let intC = 0, intA = 0, intPaidToDate = 0, prepaidToDate = 0;
    let closedC = null, closedA = null;
    let lastPastBa = 0, lastPastDue = '';
    const rows = [];

    for (let m = 0; m < N; m++) {
      const due = dueDate(startYM, m, emiDay);
      const prev = m === 0 ? '' : dueDate(startYM, m - 1, emiDay);
      const d = disbs
        .filter(x => (m === 0 || x.date > prev) && x.date <= due)
        .reduce((s, x) => s + x.amount, 0);
      if (d > 0) { Bc += d; Ba += d; started = true; }
      if (!started) continue;
      if (Bc <= EPS && Ba <= EPS) break;

      const rate = rateAt(due);
      if (rate === null) throw new Error('No interest rate effective on or before ' + due + '. Add one in RateHistory.');
      const io = !!ioUntil && ym(due) <= ioUntil;

      // EMI recalculation triggers (option 1: contractual balance, contractual remaining months)
      const recalc = d > 0 || rate !== lastRate || (wasIO && !io) || emi === 0;
      if (recalc && !io && Bc > EPS) emi = pmt(Bc, rate, N - m);
      while (mi < manual.length && ym(manual[mi].date) <= ym(due)) { emi = manual[mi].emi; mi++; }
      lastRate = rate; wasIO = io;

      // Contractual schedule: EMI only
      let Ic = 0, Pc = 0;
      if (Bc > EPS) {
        Ic = (Bc * rate) / 1200;
        let payC = io ? Ic : Math.min(emi, Bc + Ic);
        if (m === N - 1) {
          payC = Bc + Ic;
          if (!io && payC > emi * 1.01) warnings.push('Final contractual payment is larger than the EMI (balloon). Check manual EMI entries.');
        }
        Pc = payC - Ic;
        if (Pc < 0) warnings.push(`EMI is below monthly interest in ${ym(due)}: the balance is growing.`);
        Bc -= Pc;
        if (Bc < EPS) { Bc = 0; closedC = closedC || { m, due }; }
      }
      intC += Ic;

      // Actual + projected schedule
      let Ia = 0, pe = 0, pp = 0, status = 'closed', counted = 0;
      if (Ba > EPS) {
        Ia = (Ba * rate) / 1200;
        if (due <= asOf) {
          const t = byM[ym(due)] || { emi: 0, io: 0, prepay: 0 };
          const paid = t.emi + t.io;
          if (paid === 0 && t.prepay === 0) {
            status = 'unrecorded';
            warnings.push(`No payment recorded for ${ym(due)}. Not assumed paid.`);
          } else {
            status = 'actual';
            if (paid === 0) warnings.push(`Prepayment recorded without an EMI for ${ym(due)}.`);
          }
          pe = t.emi > 0 ? Math.max(0, t.emi - Ia) : 0;
          pp = t.prepay;
          counted = paid > 0 ? Ia : 0;
        } else {
          status = 'projected';
          const pay = io ? Ia : Math.min(emi, Ba + Ia);
          pe = pay - Ia;
          pp = Math.max(0, Math.min(planned, Ba - pe));
          if (m === N - 1) { pe = Ba; pp = 0; }
          counted = Ia;
        }
        pe = Math.min(pe, Ba);
        pp = Math.min(pp, Ba - pe);
        Ba -= pe + pp;
        if (Ba < EPS) { Ba = 0; closedA = closedA || { m, due }; }
      }
      intA += counted;
      if (due <= asOf) {
        intPaidToDate += counted; prepaidToDate += pp;
        lastPastBa = Ba; lastPastDue = due;
      }

      rows.push({
        m, month: ym(due), due, rate, interestOnly: io, disbursed: d,
        emi: r2(io ? Ic : emi),
        interestC: r2(Ic), principalC: r2(Pc), balanceC: r2(Bc),
        status, interestA: r2(Ia), emiPrincipalA: r2(pe), prepaymentA: r2(pp), balanceA: r2(Ba)
      });
    }

    const disbursedToDate = disbs.filter(x => x.date <= asOf).reduce((s, x) => s + x.amount, 0);
    const newSincePast = disbs.filter(x => x.date > lastPastDue && x.date <= asOf).reduce((s, x) => s + x.amount, 0);
    const outstandingNow = lastPastBa + newSincePast;
    const totalDisbursed = disbs.reduce((s, x) => s + x.amount, 0);
    if (c.sanctionedAmount && totalDisbursed > Number(c.sanctionedAmount))
      warnings.push('Total disbursed exceeds the sanctioned amount.');

    const firstProj = rows.find(r => r.status === 'projected');
    const cm = closedC ? closedC.m + 1 : null, am = closedA ? closedA.m + 1 : null;

    return {
      status: 'OK', rows, warnings,
      summary: {
        status: 'OK', asOf,
        disbursedToDate: r2(disbursedToDate),
        outstandingNow: r2(outstandingNow),
        principalRepaid: r2(disbursedToDate - outstandingNow),
        principalRepaidPct: disbursedToDate > 0 ? r2(((disbursedToDate - outstandingNow) / disbursedToDate) * 100) : 0,
        interestPaidToDate: r2(intPaidToDate),
        prepaidToDate: r2(prepaidToDate),
        currentEmi: r2((firstProj || rows[rows.length - 1] || {}).emi || 0),
        contractual: { closure: closedC ? closedC.due : null, months: cm, label: fmtMonths(cm), totalInterest: r2(intC) },
        actual: { closure: closedA ? closedA.due : null, months: am, label: fmtMonths(am), totalInterest: r2(intA) },
        monthsSaved: cm != null && am != null ? cm - am : null,
        interestSaved: r2(intC - intA),
        plannedPrepayment: planned
      }
    };
  }

  // Compare several monthly prepayment amounts (future months only).
  function sensitivity(inp, amounts) {
    return amounts.map(a => {
      const s = build({ ...inp, plannedPrepayment: a }).summary;
      return { prepayment: a, closure: s.actual?.closure, months: s.actual?.months,
        label: s.actual?.label, totalInterest: s.actual?.totalInterest,
        interestSaved: s.interestSaved, monthsSaved: s.monthsSaved };
    });
  }

  // Convert raw Sheet rows (from Sheets.readAll / getConfig) to engine input.
  function fromSheets(d) {
    const cfg = { ...d.config };
    cfg.startDate = normDate(cfg.startDate);
    return {
      config: cfg,
      disbursements: (d.disbursements || []).map(r => ({ date: normDate(r.date), amount: r.amount })),
      rateHistory: (d.rateHistory || []).map(r => ({ effectiveDate: normDate(r.effectiveDate), ratePct: r.ratePct })),
      emiHistory: (d.emiHistory || []).map(r => ({ effectiveDate: normDate(r.effectiveDate), emi: r.emi, source: r.source })),
      loanTxns: (d.loanTxns || []).map(r => ({ date: normDate(r.date), type: r.type, amount: r.amount })),
      plannedPrepayment: d.plannedPrepayment || 0
    };
  }

  return { build, sensitivity, fromSheets, pmt, normDate, fmtMonths };
})();