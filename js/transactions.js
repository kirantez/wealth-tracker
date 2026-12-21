const Transactions = (() => {
  const { $, esc, inr, short, dm, makeUid } = UI;

  let activeType   = 'all';
  let eventsBound  = false;
  let editingId    = null; // id of row currently being inline-edited
  let lastC        = null;

  const TYPE_TABS = ['all','EMI','Prepayment','InterestOnly','Disbursement','RateChange','SIP','Buy','Sell','Lumpsum'];

  // ── Build unified ledger from raw Sheet data ──────────────────────────
  function buildLedger(raw) {
    const rows = [];
    const fundMap = Object.fromEntries((raw.funds || []).map(f => [f.id, f.name]));

    // Loan transactions
    (raw.loanTxns || []).forEach(x => rows.push({
      id: x.id, tab: 'LoanTxns',
      date: LoanEngine.normDate(x.date),
      type: x.type,            // EMI | Prepayment | InterestOnly
      amount: Number(x.amount) || 0,
      fundId: null, fundName: null,
      nav: null, units: null,
      note: x.note || '',
      editable: true
    }));

    // Disbursements
    (raw.disbursements || []).forEach(x => rows.push({
      id: x.id, tab: 'Disbursements',
      date: LoanEngine.normDate(x.date),
      type: 'Disbursement',
      amount: Number(x.amount) || 0,
      fundId: null, fundName: null,
      nav: null, units: null,
      note: x.note || '',
      editable: true
    }));

    // Rate changes
    (raw.rateHistory || []).forEach(x => rows.push({
      id: x.id, tab: 'RateHistory',
      date: LoanEngine.normDate(x.effectiveDate),
      type: 'RateChange',
      amount: Number(x.ratePct) || 0,  // amount holds rate% for display
      fundId: null, fundName: null,
      nav: null, units: null,
      note: x.note || '',
      editable: true
    }));

    // Investment transactions
    (raw.invTxns || []).forEach(x => rows.push({
      id: x.id, tab: 'InvTxns',
      date: LoanEngine.normDate(x.date),
      type: x.type,            // SIP | Lumpsum | Buy | Sell
      amount: Number(x.amount) || 0,
      fundId: x.fundId,
      fundName: fundMap[x.fundId] || x.fundId || '—',
      nav: Number(x.nav) || null,
      units: Number(x.units) || null,
      note: x.note || '',
      editable: true
    }));

    return rows.sort((a, b) => b.date.localeCompare(a.date));
  }

  // ── Apply all active filters ──────────────────────────────────────────
  function applyFilters(rows) {
    const search  = ($('txnSearch')?.value  || '').trim().toLowerCase();
    const from    = $('txnFrom')?.value     || '';
    const to      = $('txnTo')?.value       || '';
    const fundSel = $('txnFund')?.value     || '';

    return rows.filter(r => {
      if (activeType !== 'all' && r.type !== activeType) return false;
      if (from && r.date < from) return false;
      if (to   && r.date > to)   return false;
      if (fundSel && r.fundId !== fundSel) return false;
      if (search) {
        const hay = `${r.date} ${r.type} ${r.fundName || ''} ${r.note}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
  }

  // ── Summary bar above the table ───────────────────────────────────────
  function renderSummary(filtered) {
    const loanRows = filtered.filter(r => ['EMI','InterestOnly','Prepayment','Disbursement'].includes(r.type));
    const invRows  = filtered.filter(r => ['SIP','Lumpsum','Buy','Sell'].includes(r.type));
    const rateRows = filtered.filter(r => r.type === 'RateChange');

    const loanAmt = loanRows.reduce((s, r) => s + r.amount, 0);
    const invAmt  = invRows.reduce((s, r) => s + (r.type === 'Sell' ? -r.amount : r.amount), 0);

    $('txnSummaryBar').innerHTML =
      `<span>${filtered.length} transaction${filtered.length !== 1 ? 's' : ''}</span>` +
      (loanRows.length  ? `<span>Loan outflow: <b>${short(loanAmt)}</b></span>` : '') +
      (invRows.length   ? `<span>Net invested: <b>${short(invAmt)}</b></span>` : '') +
      (rateRows.length  ? `<span>Rate changes: <b>${rateRows.length}</b></span>` : '');
  }

  // ── Populate fund dropdown ────────────────────────────────────────────
  function populateFundDropdown(raw) {
    const sel = $('txnFund'); if (!sel) return;
    const funds = (raw.funds || []).filter(f => f.active !== false && String(f.active).toUpperCase() !== 'FALSE');
    const cur = sel.value;
    sel.innerHTML = '<option value="">All Funds</option>' +
      funds.map(f => `<option value="${esc(f.id)}" ${f.id === cur ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
  }

  // ── Type label & colour ───────────────────────────────────────────────
  function typeTag(type) {
    const map = {
      EMI:          ['info', 'EMI'],
      Prepayment:   ['good', 'Prepayment'],
      InterestOnly: ['info', 'Pre-EMI'],
      Disbursement: ['', 'Disbursement'],
      RateChange:   ['', 'Rate Change'],
      SIP:          ['good', 'MF SIP'],
      Lumpsum:      ['good', 'Lumpsum'],
      Buy:          ['good', 'ETF Buy'],
      Sell:         ['bad',  'Sell']
    };
    const [cl, label] = map[type] || ['', type];
    return `<span class="tag ${cl}">${label}</span>`;
  }

  function amountDisplay(r) {
    if (r.type === 'RateChange') return `${r.amount}%`;
    const cl = r.type === 'Sell' ? 'neg' : '';
    return `<span class="${cl}">${inr(r.amount)}</span>`;
  }

  // ── Render the table ──────────────────────────────────────────────────
  function renderTable(filtered) {
    if (!filtered.length) {
      $('txnList').innerHTML = '<p class="muted" style="padding:.5rem 0">No transactions match the current filters.</p>';
      return;
    }

    $('txnList').innerHTML = `
      <table>
        <tr>
          <th>Date</th>
          <th style="text-align:left">Type</th>
          <th style="text-align:left">Fund / Note</th>
          <th>Amount</th>
          <th>NAV</th>
          <th>Units</th>
          <th></th>
        </tr>
        ${filtered.map(r => renderRow(r)).join('')}
      </table>`;
  }

  function renderRow(r) {
    if (r.id === editingId) return renderEditRow(r);
    const fundNote = r.fundName
      ? `<span style="font-weight:600">${esc(r.fundName)}</span>${r.note ? ` <span class="muted">· ${esc(r.note)}</span>` : ''}`
      : (r.note ? `<span class="muted">${esc(r.note)}</span>` : '—');

    return `<tr data-id="${esc(r.id)}">
      <td>${esc(r.date)}</td>
      <td style="text-align:left">${typeTag(r.type)}</td>
      <td style="text-align:left">${fundNote}</td>
      <td>${amountDisplay(r)}</td>
      <td>${r.nav != null ? inr(r.nav) : '—'}</td>
      <td>${r.units != null ? Number(r.units).toFixed(3) : '—'}</td>
      <td>
        <div style="display:flex;gap:.25rem;justify-content:flex-end">
          <button type="button" class="btn-edit" data-edit="${esc(r.id)}">Edit</button>
          <button type="button" class="btn-del"  data-del="${esc(r.id)}|${esc(r.tab)}">Del</button>
        </div>
      </td>
    </tr>`;
  }

  function renderEditRow(r) {
    const raw      = Store.state.raw || {};
    const funds    = (raw.funds || []).filter(f => f.active !== false);
    const isInv    = ['SIP','Lumpsum','Buy','Sell'].includes(r.type);
    const isRate   = r.type === 'RateChange';
    const fOpts    = funds.map(f =>
      `<option value="${esc(f.id)}" ${f.id === r.fundId ? 'selected' : ''}>${esc(f.name)}</option>`
    ).join('');

    return `<tr class="txn-edit-row" data-id="${esc(r.id)}">
      <td><input type="date" id="ed_date"   value="${esc(r.date)}"></td>
      <td style="text-align:left">${typeTag(r.type)}</td>
      <td style="text-align:left">
        ${isInv
          ? `<select id="ed_fund">${fOpts}</select>`
          : `<input type="text" id="ed_note" value="${esc(r.note)}" placeholder="Note">`}
      </td>
      <td>
        <input type="number" id="ed_amt" step="any"
          value="${isRate ? r.amount : r.amount}"
          placeholder="${isRate ? 'Rate %' : '₹'}">
      </td>
      <td>
        ${isInv
          ? `<input type="number" id="ed_nav"   step="any" value="${r.nav   ?? ''}" placeholder="NAV">`
          : '—'}
      </td>
      <td>
        ${isInv
          ? `<input type="number" id="ed_units" step="any" value="${r.units ?? ''}" placeholder="Units">`
          : '—'}
      </td>
      <td>
        <div class="txn-edit-actions">
          <button type="button" class="btn-sm"  data-save="${esc(r.id)}|${esc(r.tab)}">Save</button>
          <button type="button" class="btn-del" data-cancelEdit>Cancel</button>
        </div>
      </td>
    </tr>`;
  }

  // ── Save inline edit ──────────────────────────────────────────────────
  async function saveEdit(id, tab, row) {
    const date  = $('ed_date')?.value  || row.date;
    const amt   = Number($('ed_amt')?.value)   || row.amount;
    const note  = $('ed_note')?.value  ?? row.note;
    const nav   = Number($('ed_nav')?.value)   || null;
    const units = Number($('ed_units')?.value) || null;
    const fundId = $('ed_fund')?.value || row.fundId;

    const isInv  = ['SIP','Lumpsum','Buy','Sell'].includes(row.type);
    const isRate = row.type === 'RateChange';
    const isDisb = row.type === 'Disbursement';

    try {
      if (isRate) {
        await Sheets.update(tab, id, { effectiveDate: date, ratePct: amt, note });
      } else if (isDisb) {
        await Sheets.update(tab, id, { date, amount: amt, note });
      } else if (isInv) {
        await Sheets.update(tab, id, { date, fundId, amount: amt, nav: nav ?? '', units: units ?? '', note });
        // Also update price record if NAV changed
        if (nav) {
          await Sheets.add('Prices', { date, fundId, price: nav, source: 'manual' });
        }
      } else {
        await Sheets.update(tab, id, { date, amount: amt, note });
      }
      editingId = null;
      await Store.refresh();
    } catch (e) {
      alert('Save failed: ' + e.message);
    }
  }

  // ── Pre-fill Quick Add with existing transaction ──────────────────────
  function prefillQuickAdd(r) {
    const isInv  = ['SIP','Lumpsum','Buy','Sell'].includes(r.type);
    const isRate = r.type === 'RateChange';
    const isDisb = r.type === 'Disbursement';
    const isLoan = ['EMI','Prepayment','InterestOnly'].includes(r.type);

    // Switch Quick Add to correct mode
    let mode = 'single';
    if (isDisb) mode = 'disb';
    else if (isRate) mode = 'rate';

    // Click the right pill in Quick Add
    const pill = document.querySelector(`#qaPills [data-qa="${mode}"]`);
    if (pill) { pill.click(); }

    // Wait one tick for the form to be re-rendered, then fill values
    setTimeout(() => {
      if (mode === 'disb') {
        const d = $('q_date'); if (d) d.value = r.date;
        const a = $('q_amt');  if (a) a.value = r.amount;
        const n = $('q_note'); if (n) n.value = r.note;
      } else if (mode === 'rate') {
        const d = $('q_date'); if (d) d.value = r.date;
        const v = $('q_rate'); if (v) v.value = r.amount;
        const n = $('q_note'); if (n) n.value = r.note;
      } else {
        // single mode
        const st = $('q_stype');
        if (st) {
          st.value = r.type;
          st.dispatchEvent(new Event('change'));
        }
        setTimeout(() => {
          const d = $('q_date'); if (d) d.value = r.date;
          const a = $('q_amt');  if (a) a.value = r.amount;
          const n = $('q_note'); if (n) n.value = r.note;
          if (isInv) {
            const f = $('q_fid'); if (f) f.value = r.fundId || '';
            const nv = $('q_nav'); if (nv) nv.value = r.nav || '';
          }
        }, 50);
      }
    }, 50);

    // Scroll Quick Add panel into view on mobile
    const panel = $('qaPanel');
    if (panel) {
      panel.classList.add('open');
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // ── Full render ───────────────────────────────────────────────────────
  function render(c) {
    lastC = c;
    bindEvents();
    const raw = Store.state.raw || {};
    populateFundDropdown(raw);
    const all      = buildLedger(raw);
    const filtered = applyFilters(all);
    renderSummary(filtered);
    renderTable(filtered);
  }

  // ── Event binding ─────────────────────────────────────────────────────
  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    // Type filter pills
    $('txnTypePills').addEventListener('click', e => {
      if (!e.target.dataset.tt) return;
      activeType = e.target.dataset.tt;
      document.querySelectorAll('#txnTypePills button')
        .forEach(b => b.classList.toggle('on', b.dataset.tt === activeType));
      editingId = null;
      if (lastC) render(lastC);
    });

    // Date range, fund select, search
    ['txnFrom','txnTo','txnFund','txnSearch'].forEach(id => {
      $(id)?.addEventListener('change', () => { editingId = null; if (lastC) render(lastC); });
      $(id)?.addEventListener('input',  () => { editingId = null; if (lastC) render(lastC); });
    });

    // Clear filters
    $('txnClearFilter')?.addEventListener('click', () => {
      if ($('txnSearch')) $('txnSearch').value = '';
      if ($('txnFrom'))   $('txnFrom').value   = '';
      if ($('txnTo'))     $('txnTo').value     = '';
      if ($('txnFund'))   $('txnFund').value   = '';
      activeType = 'all';
      document.querySelectorAll('#txnTypePills button')
        .forEach(b => b.classList.toggle('on', b.dataset.tt === 'all'));
      editingId = null;
      if (lastC) render(lastC);
    });

    // Table actions: Edit / Delete / Save / Cancel / prefill
    $('txnList').addEventListener('click', async e => {
      // Edit button → pre-fill Quick Add side panel
      if (e.target.dataset.edit) {
        const raw  = Store.state.raw || {};
        const all  = buildLedger(raw);
        const row  = all.find(r => r.id === e.target.dataset.edit);
        if (!row) return;
        prefillQuickAdd(row);
        return;
      }

      // Delete button
      if (e.target.dataset.del) {
        const [id, tab] = e.target.dataset.del.split('|');
        if (!confirm('Delete this transaction?')) return;
        e.target.textContent = '…'; e.target.disabled = true;
        try {
          await Sheets.remove(tab, id);
          await Store.refresh();
        } catch (err) {
          alert('Delete failed: ' + err.message);
          e.target.disabled = false; e.target.textContent = 'Del';
        }
        return;
      }

      // Save inline edit
      if (e.target.dataset.save) {
        const [id, tab] = e.target.dataset.save.split('|');
        const raw = Store.state.raw || {};
        const all = buildLedger(raw);
        const row = all.find(r => r.id === id);
        if (!row) return;
        e.target.textContent = '…'; e.target.disabled = true;
        await saveEdit(id, tab, row);
        return;
      }

      // Cancel edit
      if (e.target.dataset.cancelEdit != null) {
        editingId = null;
        if (lastC) render(lastC);
        return;
      }
    });
  }

  return { render };
})();