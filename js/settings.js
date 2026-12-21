const Settings = (() => {
  const { $, inr, makeUid, saveConfigMap } = UI;
  let eventsBound = false;

  function populate(c) {
    const raw = Store.state.raw || {}, cfg = raw.config || {};
    $('c_sanctioned').value = cfg.sanctionedAmount ?? '';
    $('c_startDate').value = LoanEngine.normDate(cfg.startDate);
    $('c_emiDay').value = cfg.emiDay ?? '';
    $('c_tenure').value = cfg.tenureMonths ?? '';
    $('c_budget').value = cfg.monthlyBudget ?? '';
    $('c_return').value = cfg.assumedReturnPct ?? '';
    $('c_ioUntil').value = cfg.interestOnlyUntil ? String(cfg.interestOnlyUntil).slice(0, 7) : '';
    $('c_origRate').value = cfg.originalRatePct ?? '';

    if (!$('p_date').value) $('p_date').value = Store.today();
    if (c.plan) {
      $('p_prepay').value = c.plan.prepaymentTarget ?? '';
      $('p_sip').value = c.plan.sip ?? '';
      $('p_etf').value = c.plan.etf ?? '';
    }
    if (!$('sr_date').value) $('sr_date').value = LoanEngine.normDate(cfg.startDate) || Store.today();
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    $('cfgForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('cfgMsg'); m.className = 'msg'; m.textContent = 'Saving settings…';
      try {
        const n = id => $(id).value === '' ? '' : Number($(id).value);
        await saveConfigMap([
          ['sanctionedAmount', n('c_sanctioned')],
          ['startDate', $('c_startDate').value],
          ['emiDay', n('c_emiDay')],
          ['tenureMonths', n('c_tenure')],
          ['monthlyBudget', n('c_budget')],
          ['assumedReturnPct', n('c_return')],
          ['interestOnlyUntil', $('c_ioUntil').value.trim()],
          ['originalRatePct', n('c_origRate')],
          ['emiRecalcMode', 1]
        ]);
        await Store.refresh();
        m.className = 'msg ok'; m.textContent = 'Settings saved ✓';
      } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
    });

    $('planForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('planMsg'); m.className = 'msg'; m.textContent = 'Saving plan…';
      try {
        await Sheets.add('PlanSplit', {
          effectiveDate: $('p_date').value, loanPayment: '',
          prepaymentTarget: Number($('p_prepay').value) || 0,
          sip: Number($('p_sip').value) || 0,
          etf: Number($('p_etf').value) || 0,
          note: $('p_note').value.trim()
        });
        await Store.refresh();
        m.className = 'msg ok'; m.textContent = 'Monthly plan saved ✓';
      } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
    });

    $('quickRateForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('srMsg'); m.className = 'msg'; m.textContent = 'Saving rate…';
      try {
        await Sheets.add('RateHistory', {
          effectiveDate: $('sr_date').value,
          ratePct: Number($('sr_rate').value),
          note: 'From Settings'
        });
        await Store.refresh();
        m.className = 'msg ok'; m.textContent = 'Interest rate saved ✓';
      } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
    });

    $('setFundForm').addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('sfMsg'); m.className = 'msg'; m.textContent = 'Saving fund…';
      try {
        const name = $('sf_name').value.trim();
        const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeUid();
        const type = $('sf_type').value;
        await Sheets.add('Funds', {
          id, name, schemeCode: '', type,
          assetClass: $('sf_cls').value,
          plan: type === 'MF' ? 'Direct' : '',
          active: true
        });
        const sipAmt = Number($('sf_sip').value) || 0;
        if (sipAmt > 0) {
          await Sheets.add('SIPPlan', {
            id: makeUid(), fundId: id, amount: sipAmt,
            day: '', fromDate: Store.today(), toDate: ''
          });
        }
        $('sf_name').value = ''; $('sf_sip').value = '';
        await Store.refresh();
        m.className = 'msg ok'; m.textContent = 'Fund saved ✓';
      } catch (err) { m.className = 'msg err'; m.textContent = 'Error: ' + err.message; }
    });
  }

  function render(c) {
    bindEvents();
    populate(c);
  }

  return { render };
})();