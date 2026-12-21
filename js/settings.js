const Settings = (() => {
  const { $, inr, makeUid, saveConfigMap } = UI;
  let eventsBound = false;

  // ── Populate all form fields from latest Sheet data ───────────────────
  function populate(c) {
    const raw = Store.state.raw || {}, cfg = raw.config || {};

    // 1. Loan setup
    $('c_sanctioned').value = cfg.sanctionedAmount  ?? '';
    $('c_startDate').value  = LoanEngine.normDate(cfg.startDate);
    $('c_emiDay').value     = cfg.emiDay            ?? '';
    $('c_tenure').value     = cfg.tenureMonths      ?? '';
    $('c_budget').value     = cfg.monthlyBudget     ?? '';
    $('c_return').value     = cfg.assumedReturnPct  ?? '';
    $('c_ioUntil').value    = cfg.interestOnlyUntil
      ? String(cfg.interestOnlyUntil).slice(0, 7) : '';
    $('c_origRate').value   = cfg.originalRatePct   ?? '';

    // 2. Plan split
    if (!$('p_date').value) $('p_date').value = Store.today();
    if (c?.plan) {
      $('p_prepay').value = c.plan.prepaymentTarget ?? '';
      $('p_sip').value    = c.plan.sip              ?? '';
      $('p_etf').value    = c.plan.etf              ?? '';
    }

    // 3. Rate form default date
    if (!$('sr_date').value)
      $('sr_date').value = LoanEngine.normDate(cfg.startDate) || Store.today();
  }

  // ── Event bindings (once only) ────────────────────────────────────────
  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    // ── 1. Loan Settings ─────────────────────────────────────────────────
    $('cfgForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('cfgMsg'); m.className = 'msg'; m.textContent = 'Saving…';
      try {
        const n = id => $(id).value === '' ? '' : Number($(id).value);
        await saveConfigMap([
          ['sanctionedAmount',  n('c_sanctioned')],
          ['startDate',         $('c_startDate').value],
          ['emiDay',            n('c_emiDay')],
          ['tenureMonths',      n('c_tenure')],
          ['monthlyBudget',     n('c_budget')],
          ['assumedReturnPct',  n('c_return')],
          ['interestOnlyUntil', $('c_ioUntil').value.trim()],
          ['originalRatePct',   n('c_origRate')],
          ['emiRecalcMode',     1]
        ]);
        await Store.refresh();
        m.className = 'msg ok'; m.textContent = 'Settings saved ✓';
      } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
    });

    // ── 2. Monthly Plan Split ─────────────────────────────────────────────
    $('planForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('planMsg'); m.className = 'msg'; m.textContent = 'Saving…';
      try {
        await Sheets.add('PlanSplit', {
          effectiveDate:     $('p_date').value,
          loanPayment:       '',
          prepaymentTarget:  Number($('p_prepay').value) || 0,
          sip:               Number($('p_sip').value)    || 0,
          etf:               Number($('p_etf').value)    || 0,
          note:              $('p_note')?.value?.trim()  || ''
        });
        await Store.refresh();
        m.className = 'msg ok'; m.textContent = 'Monthly plan saved ✓';
      } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
    });

    // ── 3. Interest Rate ──────────────────────────────────────────────────
    $('quickRateForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('srMsg'); m.className = 'msg'; m.textContent = 'Saving…';
      try {
        await Sheets.add('RateHistory', {
          effectiveDate: $('sr_date').value,
          ratePct:       Number($('sr_rate').value),
          note:          'From Settings'
        });
        await Store.refresh();
        m.className = 'msg ok'; m.textContent = 'Rate saved ✓';
      } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
    });

    // ── 4. Add Fund / ETF ─────────────────────────────────────────────────
    $('setFundForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('sfMsg'); m.className = 'msg'; m.textContent = 'Saving…';
      try {
        const name   = $('sf_name').value.trim();
        if (!name) throw new Error('Fund name is required.');

        // Derive a stable slug id from the name
        const id = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          || makeUid();

        const type   = $('sf_type').value;
        const cls    = $('sf_cls').value;
        const scheme = $('sf_scheme')?.value?.trim() || '';
        const ticker = $('sf_ticker')?.value?.trim() || '';

        // Validate: MF needs scheme code for live NAV, ETF needs ticker
        const warnings = [];
        if (type === 'MF'  && !scheme) warnings.push('No AMFI scheme code — live NAV fetch will be skipped.');
        if (type === 'ETF' && !ticker) warnings.push('No NSE ticker — live price fetch will use name matching.');

        await Sheets.add('Funds', {
          id,
          name,
          schemeCode: scheme,
          ticker,
          type,
          assetClass: cls,
          plan:   type === 'MF' ? 'Direct' : '',
          active: true
        });

        // Optional default SIP
        const sipAmt = Number($('sf_sip')?.value) || 0;
        if (sipAmt > 0) {
          await Sheets.add('SIPPlan', {
            id:       makeUid(),
            fundId:   id,
            amount:   sipAmt,
            day:      '',
            fromDate: Store.today(),
            toDate:   ''
          });
        }

        // Reset form fields
        $('sf_name').value   = '';
        $('sf_scheme').value = '';
        $('sf_ticker').value = '';
        if ($('sf_sip')) $('sf_sip').value = '';

        await Store.refresh();

        m.className = 'msg ok';
        m.textContent = `Fund "${name}" saved ✓` +
          (warnings.length ? ' · ⚠ ' + warnings.join(' ') : '');

      } catch (err) {
        m.className = 'msg err'; m.textContent = 'Error: ' + err.message;
      }
    });

    // ── Fund type toggle: show/hide scheme vs ticker hint ─────────────────
    $('sf_type')?.addEventListener('change', e => {
      const isMf = e.target.value === 'MF';
      const schemeRow = $('sf_scheme')?.closest('label');
      const tickerRow = $('sf_ticker')?.closest('label');
      if (schemeRow) schemeRow.style.opacity = isMf ? '1' : '.5';
      if (tickerRow) tickerRow.style.opacity = isMf ? '.5' : '1';
    });
  }

  // ── Public render ──────────────────────────────────────────────────────
  function render(c) {
    bindEvents();
    populate(c);
  }

  return { render };
})();