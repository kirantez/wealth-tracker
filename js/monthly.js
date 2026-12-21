const MonthForm = (() => {
  const E = id => document.getElementById(id);
  const inr = n => '₹' + Math.round(n).toLocaleString('en-IN');
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let bound = false, funds = [];

  const emiRow = d => {
    const c = Store.state.computed;
    return c && c.loan && c.loan.rows ? c.loan.rows.find(r => r.month === String(d).slice(0, 7)) : null;
  };

  function render(host) {
    const raw = Store.state.raw, c = Store.state.computed, t = Store.today();
    funds = raw.funds.filter(x => x.active !== false && String(x.active).toUpperCase() !== 'FALSE');
    const sip = Object.fromEntries((raw.sipPlan || []).map(p => [p.fundId, p.amount]));
    const px = Object.fromEntries(((c.inv && c.inv.funds) || []).map(f => [f.id, f.price]));
    const inp = (id, ph, step, val) => `<input id="${id}" type="number" step="${step}" inputmode="decimal" placeholder="${ph}" value="${val ?? ''}">`;
    host.innerHTML =
      `<h3>Loan</h3>
       <label for="m_edate">EMI date</label><input id="m_edate" type="date" value="${t}">
       <label for="m_emi">EMI paid (₹)</label>${inp('m_emi', 'Amount', '0.01', '')}
       <p class="hint" id="m_hint"></p>
       <label for="m_pre">Principal prepayment (₹, optional)</label>${inp('m_pre', 'Leave blank to skip', '0.01', '')}
       <h3>Investments <small class="muted">(leave blank to skip a fund)</small></h3>
       <label for="m_idate">Investment date</label><input id="m_idate" type="date" value="${t}">
       ${funds.length ? funds.map((f, i) => `<div class="card" style="padding:.6rem;margin-top:.6rem">
          <b>${esc(f.name)}</b> <small class="muted">${esc(f.type)}</small>
          <label for="fa${i}">Amount (₹)</label>${inp('fa' + i, 'Amount', '0.01', sip[f.id])}
          <label for="fn${i}">NAV / price per unit</label>${inp('fn' + i, 'Required if amount is entered', '0.0001', px[f.id] || '')}
        </div>`).join('') : '<p class="muted">No funds yet. Add one using "New fund / ETF".</p>'}
       <p class="hint" id="m_warn"></p>
       <button class="primary" type="submit">Save this month</button>`;
    if (!bound) {
      host.addEventListener('input', e => { if (e.target.id === 'm_emi') e.target.dataset.touched = 1; hints(); if (e.target.id === 'm_edate') suggest(true); });
      bound = true;
    }
    suggest(true); hints();
  }

  function suggest(force) {
    const r = emiRow(E('m_edate').value), a = E('m_emi'), h = E('m_hint');
    if (!h) return;
    h.textContent = r ? `Calculated EMI for ${r.month} at ${r.rate}%: ${inr(r.emi)}. Edit if your lender's figure differs.` : 'No schedule for this month yet.';
    if (r && a && (force && !a.dataset.touched)) a.value = Math.round(r.emi * 100) / 100;
  }

  function hints() {
    const raw = Store.state.raw, w = E('m_warn'); if (!w) return;
    const m = E('m_edate').value.slice(0, 7), msgs = [];
    if ((raw.loanTxns || []).some(x => x.type === 'EMI' && LoanEngine.normDate(x.date).slice(0, 7) === m)) msgs.push(`An EMI is already recorded for ${m}. Saving again adds a second one.`);
    w.textContent = msgs.join(' ');
  }

  async function save(msg) {
    const v = id => (E(id) ? E(id).value : ''), n = id => (v(id) === '' ? 0 : Number(v(id)));
    const ed = v('m_edate'), idt = v('m_idate'), emi = n('m_emi'), pre = n('m_pre');
    const jobs = [];
    if (emi < 0 || pre < 0) throw new Error('Amounts cannot be negative.');
    if (emi > 0) { if (!ed) throw new Error('Pick the EMI date.'); jobs.push(['LoanTxns', { date: ed, type: 'EMI', amount: emi }, `EMI ${inr(emi)}`]); }
    if (pre > 0) { if (!ed) throw new Error('Pick the EMI date.'); jobs.push(['LoanTxns', { date: ed, type: 'Prepayment', amount: pre }, `Prepayment ${inr(pre)}`]); }
    funds.forEach((f, i) => {
      const a = n('fa' + i), nav = n('fn' + i);
      if (a <= 0) return;
      if (!idt) throw new Error('Pick the investment date.');
      if (nav <= 0) throw new Error(`Enter the NAV / price for ${f.name}.`);
      jobs.push(['InvTxns', { date: idt, fundId: f.id, type: f.type === 'ETF' ? 'Buy' : 'SIP', amount: a, nav, units: '' }, `${f.name} ${inr(a)}`]);
      jobs.push(['Prices', { date: idt, fundId: f.id, price: nav, source: 'manual' }, null]);
    });
    if (!jobs.length) throw new Error('Nothing to save. Enter at least one amount.');
    const done = [];
    try {
      for (const [tab, rec, label] of jobs) { await Sheets.add(tab, rec); if (label) done.push(label); }
    } catch (e) {
      throw new Error(`${e.message}. Saved before the error: ${done.join(', ') || 'nothing'}. Check the Sheet before retrying.`);
    }
    await Store.refresh();
    msg.className = 'ok'; msg.textContent = 'Saved ✓ ' + done.join(' · ');
    render(E('form'));
  }

  return { render, save };
})();