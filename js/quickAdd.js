const QuickAdd = (() => {
  const { $, esc, inr, row, dm, makeUid, planFor } = UI;
  let qaMode = 'month', eventsBound = false, lastC = null;
  let panelOpen = true;
  let prefillData = null; // set by Transactions.prefillQuickAdd

  const activeFunds = () =>
    (Store.state.raw?.funds || []).filter(x =>
      x.active !== false && String(x.active).toUpperCase() !== 'FALSE');

  const emiSuggestFor = dateStr =>
    Store.state.computed?.loan?.rows?.find(
      r => r.month === String(dateStr).slice(0, 7)) || null;

  // ── default fund amounts ──────────────────────────────────────────────
  function defaultFundAmounts(dateStr) {
    const raw = Store.state.raw || {}, m = String(dateStr).slice(0, 7);
    const plan = planFor(raw, m) || {}, funds = activeFunds(), sipMap = {};
    (raw.sipPlan || []).forEach(p => {
      const from = LoanEngine.normDate(p.fromDate), to = LoanEngine.normDate(p.toDate);
      if ((!from || from <= dateStr) && (!to || to >= dateStr))
        sipMap[p.fundId] = Number(p.amount) || 0;
    });
    const mfFunds  = funds.filter(f => f.type !== 'ETF');
    const etfFunds = funds.filter(f => f.type === 'ETF');
    const out = {};
    funds.forEach(f => {
      if (f.id in sipMap) out[f.id] = sipMap[f.id];
      else if (f.type !== 'ETF' && Number(plan.sip) > 0 && mfFunds.length)
        out[f.id] = Math.round(Number(plan.sip) / mfFunds.length);
      else if (f.type === 'ETF' && Number(plan.etf) > 0 && etfFunds.length)
        out[f.id] = Math.round(Number(plan.etf) / etfFunds.length);
      else out[f.id] = '';
    });
    return out;
  }

  // ── live budget preview ───────────────────────────────────────────────
  function updateMonthPreview() {
    if (qaMode !== 'month' || !$('q_sum')) return;
    const raw = Store.state.raw || {}, c = Store.state.computed || {};
    const d = $('q_date')?.value || Store.today(), m = d.slice(0, 7);
    const emi = Number($('q_emi')?.value) || 0;
    const pre = Number($('q_pre')?.value) || 0;
    let inv = 0;
    activeFunds().forEach((_, i) => { inv += Number($(`qf_a${i}`)?.value) || 0; });
    inv += Number($('q_etfFallbackAmt')?.value) || 0;
    const total  = emi + pre + inv;
    const budget = c.budget ?? 100000;
    const diff   = budget - total;
    const alreadyEmi = (raw.loanTxns || []).some(
      x => (x.type === 'EMI' || x.type === 'InterestOnly') && dm(x.date) === m);
    if ($('q_dupWarn'))
      $('q_dupWarn').textContent = alreadyEmi
        ? `⚠ An EMI is already logged for ${m}. Set EMI to 0 if only adding prepayment/investments.`
        : '';
    if ($('q_sum'))
      $('q_sum').innerHTML =
        row('Loan (EMI + Prepay)', inr(emi + pre)) +
        row('Investments (MF + ETF)', inr(inv)) +
        row(`<b>Total for ${m}</b>`, `<b>${inr(total)}</b>`) +
        `<div class="muted">${diff >= 0
          ? `${inr(diff)} remaining of ${inr(budget)} budget`
          : `<span class="neg">${inr(-diff)} over ${inr(budget)} budget</span>`
        }</div>`;
  }

  // ── auto-populate defaults ────────────────────────────────────────────
  function populateMonthDefaults(dateStr) {
    const raw = Store.state.raw || {}, m = String(dateStr).slice(0, 7);
    const r = emiSuggestFor(dateStr), plan = planFor(raw, m);
    const emiEl = $('q_emi'), hintEl = $('q_ehint'), ltypeEl = $('q_ltype');
    if (emiEl) {
      const mode = ltypeEl?.value || 'EMI';
      if (r) {
        const sug = mode === 'InterestOnly' ? r.interestA : r.emi;
        emiEl.value = Math.round(sug * 100) / 100;
        if (hintEl)
          hintEl.textContent =
            `Auto-filled: ${inr(sug)} (${r.month}, ${r.rate}% ROI). Edit if your bank's figure differs.`;
      } else {
        emiEl.value = '';
        if (hintEl)
          hintEl.textContent =
            'No schedule yet — set Loan Start Date, Rate & Disbursement in Settings.';
      }
    }
    const preEl = $('q_pre');
    if (preEl)
      preEl.value = plan && Number(plan.prepaymentTarget) > 0
        ? Number(plan.prepaymentTarget) : '';
    const defs = defaultFundAmounts(dateStr);
    activeFunds().forEach((f, i) => {
      const el = $(`qf_a${i}`); if (el) el.value = defs[f.id] ?? '';
    });
    const fbEl = $('q_etfFallbackAmt');
    if (fbEl)
      fbEl.value = plan && Number(plan.etf) > 0 ? Number(plan.etf) : '';
    updateMonthPreview();
  }

  // ── rate preview ──────────────────────────────────────────────────────
  function updateRatePreview(dateId, rateId, hintId) {
    const d  = $(dateId)?.value, rt = Number($(rateId)?.value);
    const el = $(hintId); if (!el) return;
    if (!d || !rt) { el.textContent = ''; return; }
    if (lastC?.loan?.status === 'OK') {
      try {
        const res = LoanEngine.build({
          ...lastC.loanInput,
          rateHistory: [...lastC.loanInput.rateHistory, { effectiveDate: d, ratePct: rt }]
        });
        const hit = res.rows.find(x => x.month === d.slice(0, 7))
          || res.rows.find(x => x.month > d.slice(0, 7));
        el.textContent = hit ? `Estimated new EMI from ${hit.month}: ${inr(hit.emi)}` : '';
      } catch (e) { el.textContent = e.message; }
    }
  }

  // ── Recent entries ────────────────────────────────────────────────────
  function renderRecent() {
    const raw = Store.state.raw || {}, items = [];
    (raw.loanTxns    || []).forEach(x => items.push({ tab: 'LoanTxns',    id: x.id, date: LoanEngine.normDate(x.date),            label: x.type,            amt: x.amount }));
    (raw.disbursements||[]).forEach(x => items.push({ tab: 'Disbursements',id: x.id, date: LoanEngine.normDate(x.date),            label: 'Disbursement',    amt: x.amount }));
    (raw.rateHistory  || []).forEach(x => items.push({ tab: 'RateHistory', id: x.id, date: LoanEngine.normDate(x.effectiveDate),   label: `Rate ${x.ratePct}%`, amt: null }));
    (raw.invTxns      || []).forEach(x => items.push({ tab: 'InvTxns',     id: x.id, date: LoanEngine.normDate(x.date),            label: `${x.type} (${x.fundId})`, amt: x.amount }));
    items.sort((a, b) => b.date.localeCompare(a.date));
    $('recentList').innerHTML = items.length
      ? '<table><tr><th>Date</th><th>Entry</th><th>Amount</th><th></th></tr>' +
        items.slice(0, 15).map(x =>
          `<tr>
            <td>${esc(x.date)}</td>
            <td>${esc(x.label)}</td>
            <td>${x.amt != null ? inr(x.amt) : '—'}</td>
            <td><button type="button" class="btn-del" data-del="${esc(x.tab)}|${esc(x.id)}">Del</button></td>
          </tr>`).join('') + '</table>'
      : '<p class="muted">No entries yet.</p>';
  }

  // ── Build form HTML ───────────────────────────────────────────────────
  function buildForm(c) {
    const t     = Store.today();
    const funds = activeFunds();
    const fOpts = funds.map(x =>
      `<option value="${esc(x.id)}">${esc(x.name)} (${esc(x.type)})</option>`).join('');
    const h = $('qaForm');

    if (qaMode === 'month') {
      const px = Object.fromEntries(((c.inv?.funds) || []).map(f => [f.id, f.price]));
      const hasEtfFund = funds.some(f => f.type === 'ETF');
      h.innerHTML = `
        <label>Transaction Date
          <input id="q_date" type="date" value="${t}" required>
        </label>
        <div class="qa-box">
          <h3>Loan Repayment</h3>
          <div class="two-sm">
            <label>Payment Type
              <select id="q_ltype">
                <option value="EMI">Regular EMI</option>
                <option value="InterestOnly">Interest-Only (Pre-EMI)</option>
              </select>
            </label>
            <label>EMI / Interest Paid (₹)
              <input id="q_emi" type="number" step="0.01"
                placeholder="Auto-filled from schedule">
            </label>
          </div>
          <p class="muted" id="q_ehint" style="margin-top:.2rem"></p>
          <p class="qa-warn" id="q_dupWarn"></p>
          <label>Principal Prepayment (₹, optional)
            <input id="q_pre" type="number" step="0.01" placeholder="0 to skip">
          </label>
        </div>
        <div class="qa-box">
          <h3>Mutual Funds &amp; ETFs
            <small class="muted">(auto-filled; set 0 to skip)</small>
          </h3>
          ${funds.map((f, i) => `
            <div class="fund-row">
              <div class="fund-row-top">
                <b>${esc(f.name)}</b>
                <span class="tag">${esc(f.type)}</span>
              </div>
              <div class="two-sm">
                <label>Amount (₹)
                  <input id="qf_a${i}" type="number" step="0.01" placeholder="0 to skip">
                </label>
                <label>NAV / Price
                  <input id="qf_n${i}" type="number" step="any"
                    value="${px[f.id] || ''}" placeholder="Required if amt > 0">
                </label>
              </div>
            </div>`).join('')}
          ${!hasEtfFund ? `
            <div class="fund-row">
              <div class="fund-row-top">
                <b>ETF Investment</b>
                <span class="tag info">ETF</span>
              </div>
              <label>ETF Name
                <input id="q_etfFallbackName" type="text" value="Nifty 50 ETF">
              </label>
              <div class="two-sm">
                <label>Amount (₹)
                  <input id="q_etfFallbackAmt" type="number" step="0.01"
                    placeholder="0 to skip">
                </label>
                <label>ETF Price / Unit (₹)
                  <input id="q_etfFallbackNav" type="number" step="any"
                    placeholder="Required if amt > 0">
                </label>
              </div>
            </div>` : ''}
        </div>
        <details class="qa-rate-toggle" id="q_rateSec">
          <summary>Also update interest rate this month (optional)</summary>
          <div class="qa-rate-box">
            <label>Rate Effective Date
              <input id="q_rateDate" type="date" value="${t}">
            </label>
            <label>New Rate (% p.a.)
              <input id="q_rateVal" type="number" step="0.01" placeholder="e.g. 8.75">
            </label>
            <p class="qa-rate-hint" id="q_rateHint"></p>
            <label>Rate Note (optional)
              <input id="q_rateNote" type="text"
                placeholder="e.g. RBI repo rate revision">
            </label>
          </div>
        </details>
        <div class="qa-summary" id="q_sum"></div>
        <label>Note (optional)
          <input id="q_note" type="text" placeholder="e.g. Monthly allocation">
        </label>
        <button type="submit" class="btn-primary">
          Save All Transactions for ${t.slice(0, 7)}
        </button>`;
      populateMonthDefaults(t);

    } else if (qaMode === 'disb') {
      h.innerHTML = `
        <label>Disbursement Date
          <input id="q_date" type="date" value="${t}" required>
        </label>
        <label>Amount Disbursed (₹)
          <input id="q_amt" type="number" step="1" required>
        </label>
        <label>Note (optional)
          <input id="q_note" type="text" placeholder="e.g. Tranche 1">
        </label>
        <button type="submit" class="btn-primary">Save Disbursement</button>`;

    } else if (qaMode === 'rate') {
      h.innerHTML = `
        <label>Effective Date
          <input id="q_date" type="date" value="${t}" required>
        </label>
        <label>New Rate (% p.a.)
          <input id="q_rate" type="number" step="0.01" required>
        </label>
        <p class="muted" id="q_hint"></p>
        <label>Note (optional)
          <input id="q_note" type="text">
        </label>
        <button type="submit" class="btn-primary">Save Rate Change</button>`;

    } else if (qaMode === 'price') {
      h.innerHTML = `
        <label>Date
          <input id="q_date" type="date" value="${t}" required>
        </label>
        <label>Fund / ETF
          <select id="q_fid" required>
            ${fOpts || '<option value="">Add a fund first</option>'}
          </select>
        </label>
        <label>Latest NAV / Price
          <input id="q_amt" type="number" step="any" required>
        </label>
        <button type="submit" class="btn-primary">Update Price</button>`;

    } else if (qaMode === 'fund') {
      h.innerHTML = `
        <label>Fund / ETF Name
          <input id="q_name" type="text" required
            placeholder="e.g. Parag Parikh Flexi Cap">
        </label>
        <div class="two-sm">
          <label>Type
            <select id="q_ftype">
              <option value="MF">Mutual Fund</option>
              <option value="ETF">ETF</option>
            </select>
          </label>
          <label>Asset Class
            <select id="q_cls">
              <option value="Equity">Equity</option>
              <option value="Debt">Debt</option>
              <option value="Gold">Gold</option>
              <option value="Other">Other</option>
            </select>
          </label>
        </div>
        <label>AMFI Scheme Code (MF, e.g. 118955)
          <input id="q_scheme" type="text" placeholder="Leave blank for ETF">
        </label>
        <label>NSE Ticker (ETF, e.g. NIFTYBEES)
          <input id="q_ticker" type="text" placeholder="Leave blank for MF">
        </label>
        <label>Default Monthly SIP / Buy (₹, optional)
          <input id="q_fsip" type="number" step="100">
        </label>
        <button type="submit" class="btn-primary">Add Fund / ETF</button>`;

    } else if (qaMode === 'single') {
      h.innerHTML = `
        <label>Date
          <input id="q_date" type="date" value="${t}" required>
        </label>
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
        <label id="q_fidWrap" hidden>Fund / ETF
          <select id="q_fid">${fOpts}</select>
        </label>
        <label>Amount (₹)
          <input id="q_amt" type="number" step="0.01" required>
        </label>
        <label id="q_navWrap" hidden>NAV / Price
          <input id="q_nav" type="number" step="any">
        </label>
        <label>Note (optional)
          <input id="q_note" type="text">
        </label>
        <button type="submit" class="btn-primary">Save Transaction</button>`;
    }

    // Apply any pending prefill data
    if (prefillData) {
      applyPrefill(prefillData);
      prefillData = null;
    }

    renderRecent();
  }

  // ── Apply pre-fill from Transactions edit ─────────────────────────────
  function applyPrefill(d) {
    setTimeout(() => {
      if (d.mode === 'disb') {
        if ($('q_date')) $('q_date').value = d.date || '';
        if ($('q_amt'))  $('q_amt').value  = d.amount || '';
        if ($('q_note')) $('q_note').value = d.note || '';
      } else if (d.mode === 'rate') {
        if ($('q_date')) $('q_date').value = d.date || '';
        if ($('q_rate')) $('q_rate').value = d.amount || '';
        if ($('q_note')) $('q_note').value = d.note || '';
        updateRatePreview('q_date', 'q_rate', 'q_hint');
      } else {
        // single mode
        const st = $('q_stype');
        if (st) { st.value = d.type || 'EMI'; st.dispatchEvent(new Event('change')); }
        setTimeout(() => {
          if ($('q_date')) $('q_date').value = d.date   || '';
          if ($('q_amt'))  $('q_amt').value  = d.amount || '';
          if ($('q_note')) $('q_note').value = d.note   || '';
          if (d.fundId) {
            const fid = $('q_fid'); if (fid) fid.value = d.fundId;
          }
          if (d.nav) {
            const nav = $('q_nav'); if (nav) nav.value = d.nav;
          }
        }, 60);
      }
    }, 60);
  }

  // ── Public: set prefill (called by Transactions) ──────────────────────
  function setPrefill(d) {
    prefillData = d;
    // Switch to correct mode
    const mode = d.mode || 'single';
    const pill = document.querySelector(`#qaPills [data-qa="${mode}"]`);
    if (pill && pill.dataset.qa !== qaMode) {
      pill.click(); // triggers buildForm which will call applyPrefill
    } else {
      applyPrefill(d); // same mode, apply directly
    }
    setPanelOpen(true);
  }

  // ── Panel collapse / expand ───────────────────────────────────────────
  function setPanelOpen(open) {
    panelOpen = open;
    const panel  = $('qaPanel');
    const toggle = $('qaToggleBtn');
    const btn    = $('qaCollapseBtn');
    if (!panel) return;
    panel.hidden = false;
    const isMobile = window.innerWidth <= 860;
    if (isMobile) {
      panel.classList.toggle('open', open);
      if (toggle) toggle.hidden = open;
    } else {
      panel.style.display = open ? '' : 'none';
      if (toggle) toggle.hidden = open;
    }
    if (btn) btn.textContent = open ? '‹' : '›';
  }

  // ── Event binding ─────────────────────────────────────────────────────
  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    $('qaCollapseBtn')?.addEventListener('click', () => setPanelOpen(false));
    $('qaToggleBtn')?.addEventListener('click',   () => setPanelOpen(true));

    $('qaPills').addEventListener('click', e => {
      if (!e.target.dataset.qa) return;
      qaMode = e.target.dataset.qa;
      document.querySelectorAll('#qaPills button')
        .forEach(b => b.classList.toggle('on', b.dataset.qa === qaMode));
      $('qaMsg').textContent = '';
      if (lastC) buildForm(lastC);
    });

    $('qaForm').addEventListener('change', e => {
      if (qaMode === 'month' &&
          (e.target.id === 'q_date' || e.target.id === 'q_ltype'))
        populateMonthDefaults($('q_date')?.value || Store.today());
      if (qaMode === 'single' && e.target.id === 'q_stype') {
        const isInv = ['SIP','Lumpsum','Buy','Sell'].includes(e.target.value);
        if ($('q_fidWrap')) $('q_fidWrap').hidden = !isInv;
        if ($('q_navWrap')) $('q_navWrap').hidden = !isInv;
      }
    });

    $('qaForm').addEventListener('input', e => {
      if (qaMode === 'month') updateMonthPreview();
      if (qaMode === 'rate' && (e.target.id === 'q_date' || e.target.id === 'q_rate'))
        updateRatePreview('q_date', 'q_rate', 'q_hint');
      if (qaMode === 'month' && (e.target.id === 'q_rateDate' || e.target.id === 'q_rateVal'))
        updateRatePreview('q_rateDate', 'q_rateVal', 'q_rateHint');
    });

    $('qaForm').addEventListener('submit', async e => {
      e.preventDefault();
      const msg = $('qaMsg'); msg.className = 'msg'; msg.textContent = 'Saving…';
      const btn = $('qaForm').querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      const savedLabels = [];
      try {
        if (qaMode === 'month') {
          const dt    = $('q_date').value;
          const note  = $('q_note').value.trim();
          const ltype = $('q_ltype').value;
          const emi   = $('q_emi').value === '' ? 0 : Number($('q_emi').value);
          const pre   = $('q_pre').value === '' ? 0 : Number($('q_pre').value);
          const jobs  = [];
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
            const fbNav  = Number($('q_etfFallbackNav')?.value) || 0;
            if (fbNav <= 0) throw new Error(`Enter ETF Price / Unit for ${fbName}.`);
            const fbId = fbName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeUid();
            if (!activeFunds().some(f => f.id === fbId))
              jobs.push(['Funds', { id: fbId, name: fbName, schemeCode: '', type: 'ETF', assetClass: 'Equity', plan: '', active: true }, null]);
            jobs.push(['InvTxns', { date: dt, fundId: fbId, type: 'Buy', amount: fbAmt, nav: fbNav, units: '', note }, `${fbName} ${inr(fbAmt)}`]);
            jobs.push(['Prices', { date: dt, fundId: fbId, price: fbNav, source: 'manual' }, null]);
          }
          // Optional rate update
          const rateSec = $('q_rateSec');
          const rateVal = Number($('q_rateVal')?.value) || 0;
          if (rateSec?.open && rateVal > 0) {
            const rateDate = $('q_rateDate')?.value || dt;
            const rateNote = $('q_rateNote')?.value?.trim() || 'Rate updated with monthly transaction';
            jobs.push(['RateHistory', { effectiveDate: rateDate, ratePct: rateVal, note: rateNote }, `Rate ${rateVal}%`]);
          }
          if (!jobs.length) throw new Error('Enter at least one amount > 0 to save.');
          for (const [tab, rec, lbl] of jobs) { await Sheets.add(tab, rec); if (lbl) savedLabels.push(lbl); }

        } else if (qaMode === 'disb') {
          await Sheets.add('Disbursements', { date: $('q_date').value, amount: Number($('q_amt').value), note: $('q_note').value.trim() });
          savedLabels.push(`Disbursement ${inr($('q_amt').value)}`);

        } else if (qaMode === 'rate') {
          await Sheets.add('RateHistory', { effectiveDate: $('q_date').value, ratePct: Number($('q_rate').value), note: $('q_note').value.trim() });
          savedLabels.push(`Rate ${$('q_rate').value}%`);

        } else if (qaMode === 'price') {
          if (!$('q_fid').value) throw new Error('Add a fund first.');
          await Sheets.add('Prices', { date: $('q_date').value, fundId: $('q_fid').value, price: Number($('q_amt').value), source: 'manual' });
          savedLabels.push('Price updated');

        } else if (qaMode === 'fund') {
          const name   = $('q_name').value.trim();
          const id     = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeUid();
          const type   = $('q_ftype').value;
          const scheme = $('q_scheme')?.value.trim() || '';
          const ticker = $('q_ticker')?.value.trim() || '';
          await Sheets.add('Funds', { id, name, schemeCode: scheme, ticker, type, assetClass: $('q_cls').value, plan: type === 'MF' ? 'Direct' : '', active: true });
          const fsip = Number($('q_fsip').value) || 0;
          if (fsip > 0) await Sheets.add('SIPPlan', { id: makeUid(), fundId: id, amount: fsip, day: '', fromDate: Store.today(), toDate: '' });
          savedLabels.push(`Fund: ${name}`);

        } else if (qaMode === 'single') {
          const st   = $('q_stype').value, dt = $('q_date').value;
          const amt  = Number($('q_amt').value), note = $('q_note').value.trim();
          if (['EMI','Prepayment','InterestOnly'].includes(st)) {
            await Sheets.add('LoanTxns', { date: dt, type: st, amount: amt, note });
          } else {
            const fid = $('q_fid').value, nav = Number($('q_nav').value);
            if (!fid) throw new Error('Add a fund first.');
            if (nav <= 0) throw new Error('Enter NAV / Price.');
            await Sheets.add('InvTxns', { date: dt, fundId: fid, type: st, amount: amt, nav, units: '', note });
            await Sheets.add('Prices', { date: dt, fundId: fid, price: nav, source: 'manual' });
          }
          savedLabels.push(`${st} ${inr(amt)}`);
        }

        await Store.refresh();
        msg.className   = 'msg ok';
        msg.textContent = savedLabels.length
          ? `Saved ✓  ${savedLabels.join(' · ')}`
          : 'Saved ✓  Dashboard updated.';

      } catch (err) {
        msg.className   = 'msg err';
        msg.textContent = savedLabels.length
          ? `Partial save (${err.message}). Saved: ${savedLabels.join(', ')}.`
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
      catch (err) {
        alert('Delete failed: ' + err.message);
        e.target.disabled = false; e.target.textContent = 'Del';
      }
    });
  }

  // ── Public render ─────────────────────────────────────────────────────
  function render(c) {
    lastC = c;
    bindEvents();
    buildForm(c);
  }

  return { render, renderRecent, setPanelOpen, setPrefill };
})();