/* Loan Analytics estimates. No network, storage or DOM dependencies. */
const LoanAnalyticsModel = (() => {
  const month = d => d.slice(0, 7);
  const pad = n => String(n).padStart(2, '0');
  const index = d => +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1;
  const cents = n => Math.round(n * 100) / 100;
  const date = v => {
    const s = typeof v === 'number'
      ? new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10)
      : String(v ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const t = new Date(s + 'T00:00:00Z');
    return Number.isFinite(+t) && t.toISOString().slice(0, 10) === s ? s : '';
  };
  const num = v => v === '' || v == null || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v);
  function due(i, day) {
    const y = Math.floor(i / 12), m = i % 12;
    return `${y}-${pad(m + 1)}-${pad(Math.min(day, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()))}`;
  }
  function pmt(p, rate, n) {
    const r = rate / 1200;
    return r ? p * r / -Math.expm1(-n * Math.log1p(r)) : p / n;
  }

  const keys = ['originalSanctionedAmount', 'originalRatePct', 'originalTenureMonths', 'originalFirstEmiDate'];
  function original(c) {
    const amount = num(c[keys[0]]), rate = num(c[keys[1]]), term = num(c[keys[2]]), first = date(c[keys[3]]);
    if (!(amount > 0) || rate == null || rate < 0 || rate > 100 || !Number.isInteger(term) || term < 1 || term > 600 || !first)
      throw new Error('Enter a positive amount, a rate from 0–100%, a tenure of 1–600 months, and the first EMI date.');
    const emi = pmt(amount, rate, term), points = [{ date: due(index(first)-1, +first.slice(8)), balance: amount }];
    let balance = amount, interest = 0;
    for (let n = 0; n < term; n++) {
      const charge = balance * rate / 1200;
      interest += charge;
      balance = n === term - 1 ? 0 : Math.max(0, balance + charge - emi);
      points.push({ date: due(index(first)+n, +first.slice(8)), balance });
    }
    return { emi: cents(emi), interest: cents(interest), payoff: points.at(-1).date, points };
  }

  function prepare(raw, asOf) {
    const c = raw.config;
    const warnings = new Set();
    function parse(rows, field, value, check, label) {
      return (rows || []).map(x => ({ ...x, date: date(x[field]), value: num(x[value]) }))
        .filter(x => {
          if (!x.date || x.value == null || !check(x.value)) { warnings.add(`Invalid ${label} row ignored; check your Sheet.`); return false; }
          return x.date <= asOf;
        }).sort((a, b) => a.date.localeCompare(b.date));
    }
    const draws = parse(raw.disbursements, 'date', 'amount', n => n > 0, 'disbursement');
    const plan = (raw.planSplit || []).map(x => ({ ...x, date: date(x.effectiveDate) }))
      .filter(x => x.date && x.date <= asOf).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    const extra = num(plan?.prepaymentTarget) ?? 0;
    const planned = Math.max(0, extra);
    if (!draws.length) return { planned, warnings: [...warnings], hasLoan: false };
    const start = date(c.startDate), term = num(c.tenureMonths), day = num(c.emiDay);
    if (!start || !Number.isInteger(term) || term < 1 || term > 600 || !Number.isInteger(day) || day < 1 || day > 31)
      throw new Error('Set your live loan start date, tenure (1–600 months) and EMI due day (1–31) in Settings.');
    if (draws[0].date < start) throw new Error('The first recorded disbursement is before the configured loan start date.');
    const rates = parse(raw.rateHistory, 'effectiveDate', 'ratePct', n => n >= 0 && n <= 100, 'interest rate');
    const overrides = parse((raw.emiHistory || []).filter(r => r.source === 'manual'), 'effectiveDate', 'emi', n => n > 0, 'manual EMI');
    const payments = parse(raw.loanTxns, 'date', 'amount', n => n > 0, 'payment')
      .filter(x => {
        if (!['EMI', 'InterestOnly', 'Prepayment'].includes(x.type)) { warnings.add('An unrecognized loan payment type was ignored.'); return false; }
        return true;
      });
    const rateAt = d => rates.filter(r => month(r.date) <= month(d)).at(-1)?.value;
    const ioUntil = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(c.interestOnlyUntil)) ? c.interestOnlyUntil : month(date(c.interestOnlyUntil));
    const isIO = d => Boolean(ioUntil && month(d) <= ioUntil);
    const sum = arr => arr.reduce((s, x) => s + x.value, 0);
    const sanctioned = num(c.sanctionedAmount);
    const partial = sanctioned == null ? null : sum(draws) < sanctioned - .005;
    const first = index(start) + (due(index(start), day) < start ? 1 : 0);
    const current = index(asOf);
    if (current-Math.min(first,index(payments[0]?.date ?? asOf)) > 1200) throw new Error('Loan start date is outside the supported history range.');

    // Reference EMI follows the counterfactual contractual balance (never reduced by a prepayment).
    let contract = 0, regular = 0, lastRate, lastIO = false, di = 0, oi = 0;
    const checkRate = d => {
      const r = rateAt(d);
      if (r == null) throw new Error(`Add a rate effective by ${month(d)} to calculate the live loan.`);
      return r;
    };
    function scheduled(i) {
      const d = due(i, day), before = di;
      while (di < draws.length && draws[di].date <= d) contract += draws[di++].value;
      const io = isIO(d);
      if (!contract && !di) return { date: d, rate: rateAt(d), emi: 0, regular: 0, io };
      const rate = checkRate(d), n = first + term - i;
      if (!io && contract > 0 && n > 0 && (di !== before || rate !== lastRate || lastIO || !regular))
        regular = cents(pmt(contract, rate, n));
      while (oi < overrides.length && overrides[oi].date <= d) regular = overrides[oi++].value;
      const charge = contract * rate / 1200;
      const emi = io ? cents(charge) : regular;
      contract = Math.max(0, contract + charge - (io ? charge : regular));
      lastRate = rate; lastIO = io;
      return { date: d, rate, emi, regular, io, finalScheduled: n === 1 };
    }

    let balance = 0, missing = 0, estimated = false, paidInterest = 0, knownFirstPayoff = null;
    const history = [], breakdown = [];
    const versions = new Map();
    const events = [
      ...draws.map(x => ({ date: x.date, label: 'Disbursement', amount: x.value })),
      ...rates.filter(x => x.date >= start).map(x => ({ date: x.date, label: 'Rate update', rate: x.value })),
      ...payments.filter(x => x.type === 'Prepayment').map(x => ({ date: x.date, label: 'Prepayment', amount: x.value }))
    ];
    const endHistory = Math.max(current, index(draws[0].date));
    for (let i = Math.min(first, index(draws[0].date), index(payments[0]?.date ?? asOf)); i <= endHistory; i++) {
      const d = due(i, day), m = month(d);
      const sch = i >= first && d <= asOf ? scheduled(i) : null;
      if (sch) versions.set(i, sch);
      const items = [
        ...draws.filter(x => month(x.date) === m).map(x => ({ ...x, draw: true })),
        ...payments.filter(x => month(x.date) === m)
      ].sort((a,b) => a.date.localeCompare(b.date));
      let interest = 0, principal = 0, prepaid = 0, paid = 0, used = 0, modelCharge = null;
      const beforeDue = balance + sum(items.filter(x => x.draw && x.date <= d));
      for (const x of items) {
        if (x.draw) { balance += x.value; knownFirstPayoff = null; continue; }
        if (x.type === 'Prepayment') {
          const applied = Math.min(balance, x.value);
          if (x.value - applied > .02) warnings.add('A principal prepayment exceeds the modeled balance; check your entries.');
          balance -= applied; prepaid += applied;
        } else {
          paid += x.value;
          let ip = num(x.interest), pp = num(x.principal);
          if (ip != null && pp == null) pp = x.value-ip;
          if (pp != null && ip == null) ip = x.value-pp;
          if (ip != null && pp != null && (ip < 0 || pp < 0 || Math.abs(ip+pp-x.value) > .02 ||
              (x.type === 'InterestOnly' && pp > .02))) {
            warnings.add('An invalid recorded principal/interest split was replaced by an estimate.');
            ip = pp = null;
          }
          if (ip == null) {
            estimated = true;
            if (x.type === 'InterestOnly') { ip = x.value; pp = 0; }
            else {
              modelCharge ??= balance * checkRate(x.date) / 1200;
              ip = Math.min(x.value, Math.max(0, modelCharge-used)); pp=x.value-ip;
            }
          }
          used += ip;
          const applied = Math.min(balance, pp);
          if (pp - applied > .02) warnings.add('Recorded EMI principal exceeds the modeled balance; check your entries.');
          balance -= applied; principal += applied; interest += ip;
        }
        if (balance <= .005 && !x.draw) knownFirstPayoff = x.date;
      }
      const actualDue = sch?.io ? (beforeDue * sch.rate / 1200) : Math.min(sch?.emi ?? 0, beforeDue * (1 + (sch?.rate ?? 0) / 1200));
      const gap = sch && beforeDue > .005 && (actualDue > paid + 1 || (actualDue === 0 && !sch.io));
      if (gap) missing++;
      if (items.length || (beforeDue > .005 && d <= asOf)) history.push({
        date: i === current ? asOf : new Date(Date.parse(due(i + 1, 1)) - 864e5).toISOString().slice(0,10),
        balance: gap ? null : cents(balance)
      });
      if (paid || prepaid) breakdown.push({ month: m, phase: 'Recorded', interest, principal, prepaid });
      paidInterest += interest;
      if (i === current) {
        // A payment recorded before the due date is not applied again in the forecast.
        if (d > asOf && paid > 0) {
          const s = scheduled(i); versions.set(i, s);
          if (!s.io && paid + 1 < Math.min(s.emi, beforeDue * (1+(s.rate ?? 0)/1200))) {
            warnings.add('A partial payment is recorded before the next due date. No further scheduled payment is assumed for that month.');
          }
        }
      }
    }
    if (estimated) warnings.add('Some payment splits are estimated. Reconcile principal and interest with the lender statement.');
    if (missing) warnings.add(`${missing} due month(s) have missing or short payments. Forecast is provisional; unpaid interest, fees and arrears are not added.`);
    const startFuture = Math.max(first, current + (due(current, day) <= asOf || versions.has(current) ? 1 : 0));
    if (balance > .005) for (let i = startFuture; i < startFuture + 720; i++) versions.set(i, scheduled(i));
    return { hasLoan: true, asOf, balance: cents(balance), partial, planned, startFuture, versions, history,
      breakdown, events, paidInterest, warnings: [...warnings], knownPayoff: balance <= .005 ? knownFirstPayoff : null,
      next: versions.get(startFuture) };
  }

  function forecast(ctx, amount) {
    const extra = num(amount);
    if (extra == null || extra < 0) throw new Error('Enter a nonnegative monthly prepayment.');
    let balance = ctx.balance, interest = 0, payoff = ctx.knownPayoff;
    const points = [{ date: ctx.asOf, balance }], breakdown = [];
    let firstExtra = 0;
    for (let i = ctx.startFuture, k = 0; balance > .005 && k < 720; i++, k++) {
      const s = ctx.versions.get(i);
      if (!s || s.rate == null || (!s.io && !s.regular)) break;
      const charge = cents(balance * s.rate / 1200);
      // At contractual maturity, absorb rounding residue only; never force a balloon.
      const paid = s.io ? charge : (s.finalScheduled && balance + charge <= s.regular + 1
        ? balance + charge : Math.min(s.regular, balance + charge));
      const principal = cents(paid-charge);
      const prepaid = cents(Math.min(extra, Math.max(0, balance-principal)));
      if (k === 0) firstExtra = prepaid;
      balance = cents(Math.max(0, balance-principal-prepaid));
      interest += charge;
      points.push({ date: s.date, balance });
      breakdown.push({ month: month(s.date), phase: 'Projected', interest: charge, principal, prepaid });
      if (balance <= .005) payoff = s.date;
    }
    const nextPayment = breakdown[0] ? cents(breakdown[0].interest + breakdown[0].principal) : null;
    return { payoff, remainingInterest: payoff ? cents(interest) : null, points, breakdown, nextPayment, firstExtra };
  }

  return { original, prepare, forecast, date, index, keys };
})();
