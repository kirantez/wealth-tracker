const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inr = n => '₹' + Math.round(n).toLocaleString('en-IN');
const today = () => Store.today();

const f = (id, label, type = 'text', extra = '') =>
  `<label for="${id}">${label}</label><input id="${id}" type="${type}" ${extra}>`;
const sel = (id, label, opts) =>
  `<label for="${id}">${label}</label><select id="${id}">${opts.map(o => `<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('')}</select>`;
const note = f('note', 'Note (optional)');
const dateF = f('date', 'Date (past dates allowed)', 'date', `value="${today()}"`);
const btn = '<button class="primary" type="submit">Save</button>';
const hint = '<p class="hint" id="hint"></p>';

const loanRows = () => (Store.state.computed && Store.state.computed.loan && Store.state.computed.loan.rows) || [];
const rowFor = d => loanRows().find(r => r.month === String(d).slice(0, 7));
const fundOpts = () => (Store.state.raw ? Store.state.raw.funds : []).map(x => [x.id, `${x.name} (${x.type})`]);

const FORMS = {
  emi: { tab: 'LoanTxns', html: () => dateF + f('amount', 'Amount paid (₹)', 'number', 'step="0.01" inputmode="decimal"') + hint + note + btn,
    suggest: () => { const r = rowFor($('date').value); return r ? { amount: r.emi, text: `Calculated EMI for ${r.month} at ${r.rate}%: ${inr(r.emi)}. Edit it if your lender's figure differs.` } : null; },
    rec: v => ({ date: v.date, type: 'EMI', amount: +v.amount, note: v.note }) },
  prepay: { tab: 'LoanTxns', html: () => dateF + f('amount', 'Prepayment amount (₹)', 'number', 'step="0.01" inputmode="decimal"') + note + btn,
    rec: v => ({ date: v.date, type: 'Prepayment', amount: +v.amount, note: v.note }) },
  io: { tab: 'LoanTxns', html: () => dateF + f('amount', 'Interest paid (₹)', 'number', 'step="0.01" inputmode="decimal"') + hint + note + btn,
    suggest: () => { const r = rowFor($('date').value); return r ? { amount: r.interestA, text: `Interest for ${r.month}: ${inr(r.interestA)}.` } : null; },
    rec: v => ({ date: v.date, type: 'InterestOnly', amount: +v.amount, note: v.note }) },
  disb: { tab: 'Disbursements', html: () => dateF + f('amount', 'Amount disbursed (₹)', 'number', 'inputmode="decimal"') + note + btn,
    rec: v => ({ date: v.date, amount: +v.amount, note: v.note }) },
  rate: { tab: 'RateHistory', html: () => f('date', 'Effective date (applies from that month)', 'date', `value="${today()}"`) + f('ratePct', 'New interest rate (% p.a.)', 'number', 'step="0.01" inputmode="decimal"') + hint + note + btn,
    preview: v => {
      const c = Store.state.computed; if (!c || !c.loan || c.loan.status !== 'OK' || !v.ratePct || !v.date) return null;
      const inp = { ...c.loanInput, rateHistory: [...c.loanInput.rateHistory, { effectiveDate: v.date, ratePct: +v.ratePct }] };
      try {
        const rows = LoanEngine.build(inp).rows, m = String(v.date).slice(0, 7);
        const r = rows.find(x => x.month === m) || rows.find(x => x.month > m);
        if (!r) return null;
        const old = (c.loan.rows.find(x => x.month === r.month) || {}).emi;
        return `EMI from ${r.month} would be ${inr(r.emi)}` + (old ? ` (currently ${inr(old)})` : '') + '. Calculated automatically; tenure unchanged.';
      } catch (e) { return e.message; }
    },
    rec: v => ({ effectiveDate: v.date, ratePct: +v.ratePct, note: v.note }) },
  inv: { tab: 'InvTxns', html: () => dateF + sel('fundId', 'Fund', fundOpts()) +
      sel('type', 'Type', [['SIP', 'SIP'], ['Lumpsum', 'Lumpsum'], ['Buy', 'ETF buy'], ['Sell', 'Sell'], ['Redeem', 'Redeem']]) +
      f('amount', 'Amount (₹)', 'number', 'step="0.01" inputmode="decimal"') + f('nav', 'NAV / price per unit', 'number', 'step="0.0001" inputmode="decimal"') +
      f('units', 'Units (leave blank to calculate amount ÷ NAV)', 'number', 'step="0.0001" inputmode="decimal"') + note + btn,
    rec: v => ({ date: v.date, fundId: v.fundId, type: v.type, amount: +v.amount, nav: v.nav === '' ? '' : +v.nav, units: v.units === '' ? '' : +v.units, note: v.note }) },
  price: { tab: 'Prices', html: () => dateF + sel('fundId', 'Fund', fundOpts()) + f('price', 'NAV / price', 'number', 'step="0.0001" inputmode="decimal"') + btn,
    rec: v => ({ date: v.date, fundId: v.fundId, price: +v.price, source: 'manual' }) },
  fund: { tab: 'Funds', html: () => f('name', 'Name') + f('schemeCode', 'Scheme code (optional)') +
      sel('type', 'Type', [['MF', 'Mutual fund'], ['ETF', 'ETF']]) + sel('assetClass', 'Asset class', [['Equity', 'Equity'], ['Debt', 'Debt'], ['Gold', 'Gold'], ['Other', 'Other']]) +
      sel('plan', 'Plan', [['Direct', 'Direct'], ['Regular', 'Regular'], ['', 'n/a (ETF)']]) + btn,
    rec: v => ({ id: v.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Sheets.uid(), name: v.name.trim(), schemeCode: v.schemeCode, type: v.type, assetClass: v.assetClass, plan: v.plan, active: true }) },
  plan: { tab: 'PlanSplit', html: () => f('date', 'Effective from', 'date', `value="${today()}"`) + f('loanPayment', 'Planned total loan payment (₹, optional)', 'number', 'inputmode="decimal"') +
      f('prepaymentTarget', 'Monthly prepayment (₹)', 'number', 'inputmode="decimal"') + f('sip', 'Monthly SIP (₹)', 'number', 'inputmode="decimal"') + f('etf', 'Monthly ETF (₹)', 'number', 'inputmode="decimal"') + note + btn,
    rec: v => ({ effectiveDate: v.date, loanPayment: v.loanPayment === '' ? '' : +v.loanPayment, prepaymentTarget: v.prepaymentTarget === '' ? 0 : +v.prepaymentTarget, sip: v.sip === '' ? 0 : +v.sip, etf: v.etf === '' ? 0 : +v.etf, note: v.note }) },
  cfg: { custom: true, html: () => sel('key', 'Setting', [['sanctionedAmount', 'Sanctioned amount (₹)'], ['startDate', 'Loan start date (YYYY-MM-DD)'], ['emiDay', 'EMI day of month'],
      ['tenureMonths', 'Tenure (months)'], ['assumedReturnPct', 'Assumed return (%)'], ['monthlyBudget', 'Monthly budget (₹)'], ['interestOnlyUntil', 'Interest-only until (YYYY-MM, blank = none)'], ['emiRecalcMode', 'EMI recalc mode (1)']]) +
      f('value', 'Value') + '<p class="hint">Saved as plain text/number in the Config tab.</p>' + btn }
};

let current = 'emi';
const val = () => Object.fromEntries([...$('form').elements].filter(e => e.id).map(e => [e.id, e.value]));

function renderForm() {
  current = $('kind').value;
  $('form').innerHTML = FORMS[current].html();
  $('msg').textContent = '';
  refreshHint();
}

function refreshHint() {
  const F = FORMS[current], h = $('hint');
  if (!h) return;
  if (F.suggest) {
    const s = F.suggest();
    h.textContent = s ? s.text : 'No schedule available for this month (add a disbursement, rate and config first).';
    const a = $('amount'); if (s && a && !a.dataset.touched) a.value = Math.round(s.amount * 100) / 100;
  }
  if (F.preview) h.textContent = F.preview(val()) || 'Enter a date and rate to preview the new EMI.';
}

async function save(e) {
  e.preventDefault();
  const msg = $('msg'), v = val(), F = FORMS[current];
  msg.className = ''; msg.textContent = 'Saving…';
  try {
    if (F.custom) {
      const rows = await Sheets.readAll('Config');
      const hit = rows.find(r => r.key === v.key);
      const x = v.value === '' ? '' : (/^\d+(\.\d+)?$/.test(v.value) && v.key !== 'startDate' && v.key !== 'interestOnlyUntil' ? Number(v.value) : v.value);
      if (hit) await Sheets.setConfig(v.key, x); else await Sheets.add('Config', { key: v.key, value: x });
    } else {
      const need = ['amount', 'ratePct', 'price', 'name'].find(k => k in v && v[k] === '');
      if (need) throw new Error('Please fill in ' + need + '.');
      if (v.date === undefined || v.date !== '' || F.tab === 'Funds') {} else throw new Error('Please pick a date.');
      if (current === 'inv' && !v.fundId) throw new Error('Add a fund first (choose "New fund / ETF").');
      if (current === 'inv' && v.nav === '' && v.units === '') throw new Error('Enter NAV or units, otherwise units cannot be worked out.');
      await Sheets.add(F.tab, F.rec(v));
    }
    msg.className = 'ok'; msg.textContent = 'Saved ✓';
    await Store.refresh();
    if (current === 'fund' || current === 'cfg' || current === 'plan') renderForm(); else { const a = $('amount'); if (a) { a.value = ''; delete a.dataset.touched; } refreshHint(); }
  } catch (err) { msg.className = 'err'; msg.textContent = 'Error: ' + err.message; }
}

async function connect() {
  $('err').textContent = '';
  try {
    const id = $('sid').value.trim(); if (id) Sheets.setId(id);
    if (!Sheets.getId()) throw new Error('Enter your Sheet ID.');
    await Auth.getToken();
    await Store.refresh();
    if (Store.state.error) throw new Error(Store.state.error);
    $('setup').hidden = true; $('app').hidden = false; renderForm();
  } catch (e) { $('err').textContent = e.message; }
}

$('sid').value = Sheets.getId() || '';
$('connect').onclick = connect;
$('kind').onchange = renderForm;
$('form').addEventListener('submit', save);
$('form').addEventListener('input', e => { if (e.target.id === 'amount') e.target.dataset.touched = 1; refreshHint(); });
document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light';

if (Sheets.getId() && Auth.isSignedIn()) {
  void connect();
}