const UI = (() => {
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
  const okLoan = c => Boolean(c && c.loan && c.loan.status === 'OK');
  const dm = d => LoanEngine.normDate(d).slice(0, 7);
  const makeUid = () => (Sheets.uid ? Sheets.uid() : Date.now().toString(36) + Math.random().toString(36).slice(2, 6));

  const charts = {};
  function drawChart(key, id, cfg) {
    if (charts[key]) charts[key].destroy();
    const el = $(id);
    if (el) charts[key] = new Chart(el, cfg);
  }
  function killChart(key) {
    if (charts[key]) { charts[key].destroy(); delete charts[key]; }
  }
  function resizeCharts() {
    Object.values(charts).forEach(ch => ch && ch.resize());
  }

  const moneyAxis = { y: { ticks: { callback: v => short(v) } } };
  const moneyTip = { tooltip: { callbacks: { label: i => `${i.dataset.label || i.label}: ${inr(i.raw)}` } } };

  function monthTotals(raw, m) {
    const t = { emi: 0, io: 0, prepay: 0, mf: 0, etf: 0 };
    const fMap = Object.fromEntries((raw.funds || []).map(f => [f.id, f.type]));
    (raw.loanTxns || []).forEach(x => {
      if (dm(x.date) !== m) return;
      const a = +x.amount || 0;
      if (x.type === 'EMI') t.emi += a;
      else if (x.type === 'InterestOnly') t.io += a;
      else if (x.type === 'Prepayment') t.prepay += a;
    });
    (raw.invTxns || []).forEach(x => {
      if (dm(x.date) !== m) return;
      if (['SIP', 'Lumpsum', 'Buy'].includes(x.type)) {
        const a = +x.amount || 0;
        if (fMap[x.fundId] === 'ETF' || x.type === 'Buy') t.etf += a;
        else t.mf += a;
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

  async function saveConfigMap(entries) {
    const existing = await Sheets.readAll('Config');
    for (const [key, val] of entries) {
      const hit = existing.find(r => r.key === key);
      if (hit) await Sheets.setConfig(key, val);
      else await Sheets.add('Config', { key, value: val, note: 'App setting' });
    }
  }

  return {
    $, esc, inr, short, pct, cls, row, okLoan, dm, makeUid,
    drawChart, killChart, resizeCharts, moneyAxis, moneyTip,
    monthTotals, planFor, saveConfigMap
  };
})();