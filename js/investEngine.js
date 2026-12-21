const InvestEngine = (() => {
  const pad = n => String(n).padStart(2, '0');
  const r2 = x => Math.round(x * 100) / 100;
  const BUY = ['SIP', 'Lumpsum', 'Buy'];
  const SELL = ['Sell', 'Redeem'];

  function todayStr() {
    const t = new Date();
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  }
  function normDate(v) {
    if (v === '' || v == null) return '';
    if (typeof v === 'number') {
      const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }
    return String(v).slice(0, 10);
  }
  const ms = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / 86400000);

  // flows: [{date:'YYYY-MM-DD', amount}] negative = money out, positive = money in
  function xirr(flows) {
    const f = flows.filter(x => x.date && isFinite(x.amount) && x.amount !== 0);
    if (!f.some(x => x.amount < 0) || !f.some(x => x.amount > 0)) return null;
    const t0 = f.reduce((m, x) => (x.date < m ? x.date : m), f[0].date);
    const npv = r => f.reduce((s, x) => s + x.amount / Math.pow(1 + r, daysBetween(t0, x.date) / 365), 0);
    let lo = -0.9999, hi = 100;
    if (npv(lo) * npv(hi) > 0) return null;
    for (let i = 0; i < 300; i++) {
      const mid = (lo + hi) / 2;
      (npv(lo) * npv(mid) <= 0) ? (hi = mid) : (lo = mid);
    }
    return (lo + hi) / 2;
  }

  /*
   inp = { funds:[{id,name,type,assetClass,plan,active}],
           txns:[{date,fundId,type,amount,nav,units}],
           prices:[{date,fundId,price}], asOf }
  */
  function analyze(inp) {
    const asOf = inp.asOf || todayStr();
    const warnings = [];
    const funds = {};
    (inp.funds || []).forEach(f => { funds[f.id] = { ...f }; });

    const txns = (inp.txns || [])
      .filter(t => t.date && t.fundId)
      .map(t => ({ ...t, date: String(t.date), amount: Number(t.amount) || 0, nav: Number(t.nav) || 0, units: Number(t.units) || 0 }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const future = txns.filter(t => t.date > asOf);
    if (future.length) warnings.push(`${future.length} transaction(s) dated after ${asOf} were ignored.`);

    const per = {};
    const get = id => per[id] || (per[id] = { id, bought: 0, sold: 0, units: 0, flows: [], lastNav: 0, first: '' });
    txns.filter(t => t.date <= asOf).forEach(t => {
      const isBuy = BUY.includes(t.type), isSell = SELL.includes(t.type);
      if (!isBuy && !isSell) { warnings.push(`Unknown type "${t.type}" on ${t.date}. Skipped.`); return; }
      let u = t.units;
      if (!u && t.nav > 0) u = t.amount / t.nav;
      if (!u) warnings.push(`No units or NAV for ${t.fundId} on ${t.date}. Units not counted.`);
      const p = get(t.fundId);
      if (!p.first) p.first = t.date;
      if (t.nav > 0) p.lastNav = t.nav; else if (u > 0) p.lastNav = t.amount / u;
      if (isBuy) { p.bought += t.amount; p.units += u; p.flows.push({ date: t.date, amount: -t.amount }); }
      else { p.sold += t.amount; p.units -= u; p.flows.push({ date: t.date, amount: t.amount }); }
    });

    const priceFor = id => {
      let hit = null;
      (inp.prices || []).forEach(p => {
        const d = normDate(p.date);
        if (p.fundId === id && d && d <= asOf && Number(p.price) > 0 && (!hit || d >= hit.date))
          hit = { date: d, price: Number(p.price) };
      });
      return hit;
    };

    const rows = [], all = [];
    let tb = 0, ts = 0, tv = 0;
    Object.values(per).forEach(p => {
      const meta = funds[p.id] || (warnings.push(`Fund ${p.id} has transactions but is not in Funds.`), { id: p.id, name: p.id });
      if (Math.abs(p.units) < 1e-6) p.units = 0;
      if (p.units < 0) warnings.push(`${meta.name}: units are negative. Check sells.`);
      let price = null, priceDate = '', src = 'none';
      const pr = priceFor(p.id);
      if (pr) { price = pr.price; priceDate = pr.date; src = 'price'; }
      else if (p.units > 0 && p.lastNav > 0) {
        price = p.lastNav; src = 'lastTxnNav';
        warnings.push(`${meta.name}: no price entered. Using the last transaction NAV, so the value may be stale.`);
      } else if (p.units > 0) warnings.push(`${meta.name}: no price or NAV. Value shown as 0.`);

      const value = p.units > 0 && price ? p.units * price : 0;
      const gain = value + p.sold - p.bought;
      const flows = p.flows.slice();
      if (value > 0) flows.push({ date: asOf, amount: value });
      const x = xirr(flows);
      const held = p.first ? daysBetween(p.first, asOf) : 0;
      all.push(...flows);
      tb += p.bought; ts += p.sold; tv += value;
      rows.push({
        id: p.id, name: meta.name, type: meta.type || '', assetClass: meta.assetClass || 'Other', plan: meta.plan || '',
        bought: r2(p.bought), sold: r2(p.sold), netInvested: r2(p.bought - p.sold),
        units: Math.round(p.units * 1e4) / 1e4, price, priceDate, priceSource: src,
        value: r2(value), gain: r2(gain),
        absReturnPct: p.bought > 0 ? r2((gain / p.bought) * 100) : null,
        xirrPct: x == null ? null : r2(x * 100),
        firstDate: p.first, heldDays: held, shortPeriod: held < 365
      });
    });

    const allocation = {};
    rows.forEach(r => { allocation[r.assetClass] = (allocation[r.assetClass] || 0) + r.value; });
    Object.keys(allocation).forEach(k => {
      allocation[k] = { value: r2(allocation[k]), pct: tv > 0 ? r2((allocation[k] / tv) * 100) : 0 };
    });

    const px = xirr(all);
    const firstAll = rows.map(r => r.firstDate).filter(Boolean).sort()[0] || '';
    const gain = tv + ts - tb;
    return {
      funds: rows, allocation, warnings,
      totals: {
        asOf, bought: r2(tb), sold: r2(ts), netInvested: r2(tb - ts), value: r2(tv), gain: r2(gain),
        absReturnPct: tb > 0 ? r2((gain / tb) * 100) : null,
        xirrPct: px == null ? null : r2(px * 100),
        shortPeriod: firstAll ? daysBetween(firstAll, asOf) < 365 : true
      }
    };
  }

  // Monthly contributions and cumulative net invested (actuals only)
  function monthly(txns, asOf) {
    asOf = asOf || todayStr();
    const m = {};
    (txns || []).forEach(t => {
      const d = String(t.date).slice(0, 10);
      if (!d || d > asOf) return;
      const k = d.slice(0, 7), a = Number(t.amount) || 0;
      const o = m[k] || (m[k] = { month: k, bought: 0, sold: 0 });
      if (BUY.includes(t.type)) o.bought += a; else if (SELL.includes(t.type)) o.sold += a;
    });
    let cum = 0;
    return Object.keys(m).sort().map(k => {
      const o = m[k]; cum += o.bought - o.sold;
      return { month: k, bought: r2(o.bought), sold: r2(o.sold), net: r2(o.bought - o.sold), cumulativeNet: r2(cum) };
    });
  }

  // Future value: monthly compounding, SIP at end of each month. Estimate only.
  function project(currentValue, monthlySip, annualPct, months) {
    const i = annualPct / 1200, n = Math.max(0, Math.round(months));
    const g = Math.pow(1 + i, n);
    const fv = i === 0 ? currentValue + monthlySip * n : currentValue * g + monthlySip * ((g - 1) / i);
    const invested = currentValue + monthlySip * n;
    return { months: n, futureValue: r2(fv), contributions: r2(monthlySip * n), invested: r2(invested), gain: r2(fv - invested) };
  }

  function series(currentValue, monthlySip, annualPct, months) {
    const i = annualPct / 1200;
    let v = currentValue;
    const out = [r2(v)];
    for (let k = 1; k <= months; k++) { v = v * (1 + i) + monthlySip; out.push(r2(v)); }
    return out;
  }

  // Whole months from asOf to a date (null if not set or already passed)
  function monthsUntil(dateStr, asOf) {
    if (!dateStr) return null;
    asOf = asOf || todayStr();
    const [y1, m1] = asOf.split('-').map(Number), [y2, m2] = dateStr.split('-').map(Number);
    return Math.max(0, (y2 - y1) * 12 + (m2 - m1));
  }

  // Active monthly SIP total from the SIPPlan tab
  function activeSip(sipPlan, asOf) {
    asOf = asOf || todayStr();
    return (sipPlan || []).reduce((s, p) => {
      const from = normDate(p.fromDate), to = normDate(p.toDate);
      return s + ((!from || from <= asOf) && (!to || to >= asOf) ? Number(p.amount) || 0 : 0);
    }, 0);
  }

  function fromSheets(d) {
    return {
      funds: (d.funds || []).filter(f => f.active !== false && String(f.active).toUpperCase() !== 'FALSE'),
      txns: (d.invTxns || []).map(t => ({ ...t, date: normDate(t.date) })),
      prices: (d.prices || []).map(p => ({ ...p, date: normDate(p.date) }))
    };
  }

  return { analyze, xirr, monthly, project, series, monthsUntil, activeSip, fromSheets, normDate };
})();