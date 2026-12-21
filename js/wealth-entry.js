(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const INR = new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR' });
  let busy = false;
  const field = (f,k) => f.elements.namedItem(k);
  const text = (f,k) => field(f,k).value.trim();
  const today = () => Store.today();
  const month = d => LoanEngine.normDate(d).slice(0,7);
  const freshId = () => crypto.randomUUID();
  const live = (el,s,kind='') => { el.className = `feedback ${kind}`; el.textContent = s; };
  const status = (f,s,k) => live(f.querySelector('[role=status]'),s,k);
  const activeFunds = () => (Store.state.raw?.funds || []).filter(f => f.id && String(f.active).toUpperCase() !== 'FALSE');
  const allRates = () => (Store.state.raw?.rateHistory || []).filter(r => r.effectiveDate && r.ratePct !== '' && r.ratePct != null);
  function number(value,label,{min=0,max=Infinity,whole=false,optional=false,positive=false}={}) {
    if (!value && optional) return null;
    const n = Number(value);
    if (!/^-?\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(n) || n<min || n>max || (positive && n<=0) || (whole && !Number.isInteger(n))) {
      throw new Error(`Enter a valid ${label}.`);
    }
    return n;
  }
  function date(value,label,pastOnly=false) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`Choose ${label}.`);
    if (pastOnly && value>today()) throw new Error(`${label} cannot be in the future.`);
    return value;
  }
  function rateExists(d) {
    return allRates().some(r => LoanEngine.normDate(r.effectiveDate) === d);
  }
  function loadMessage() {
    if (Store.state.error) throw new Error(Store.state.error);
  }

  // A single Sheets batch writes all rows/keys for one submission or rejects them together.
  async function batch(config, groups) {
    const meta = await Sheets.api('?fields=sheets.properties(sheetId,title)');
    const gids = new Map(meta.sheets.map(({properties:p}) => [p.title,p.sheetId]));
    function gid(tab) {
      if (!gids.has(tab)) throw new Error(`Missing Sheet tab: ${tab}.`);
      return gids.get(tab);
    }
    function cell(v) {
      if (v === '' || v == null) return {};
      return {userEnteredValue: typeof v === 'number' ? {numberValue:v}
        : typeof v === 'boolean' ? {boolValue:v} : {stringValue:String(v)}};
    }
    const cells = v => ({values:v.map(cell)});
    const requests = [];
    if (Object.keys(config).length) {
      const rows = await Sheets.readAll('Config');
      const newRows = [];
      for (const [key,value] of Object.entries(config)) {
        const matches = rows.filter(r => r.key === key);
        if (matches.length>1) throw new Error(`Duplicate Config key: ${key}.`);
        if (!matches.length) { newRows.push(cells([key,value])); continue; }
        requests.push({updateCells:{start:{sheetId:gid('Config'),rowIndex:matches[0]._row-1,columnIndex:1},
          rows:[cells([value])],fields:'userEnteredValue'}});
      }
      if (newRows.length) requests.push({appendCells:{sheetId:gid('Config'),rows:newRows,fields:'userEnteredValue'}});
    }
    for (const [tab,records] of Object.entries(groups)) {
      if (!records.length) continue;
      const headers = await Sheets.api(`/values/${encodeURIComponent(tab)}!1:1`);
      const head = headers.values?.[0] || [];
      const expected = new Set(records.flatMap(Object.keys));
      for (const key of expected) if (!head.includes(key)) throw new Error(`Missing column ${tab}.${key}.`);
      requests.push({appendCells:{sheetId:gid(tab),rows:records.map(r => cells(head.map(h => r[h]))),fields:'userEnteredValue'}});
    }
    try {
      await Sheets.api(':batchUpdate',{method:'POST',body:JSON.stringify({requests})});
    } catch (e) {
      throw new Error(`${e.message} If the connection dropped, check for an existing entry before retrying.`);
    }
  }

  function populateFundSelect(select) {
    const selected = select.value;
    select.replaceChildren(new Option('Choose a fund or ETF',''));
    for (const f of activeFunds()) select.add(new Option(`${f.name} · ${f.type}`,String(f.id)));
    select.value = selected;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
  }
  function addPurchase() {
    const el = document.createElement('div');
    el.className = 'purchase';
    el.innerHTML = `<div class="field-grid"><label>Fund<select data-fund></select></label><label>Amount paid (₹)<input data-amount inputmode="decimal"></label><label>Transaction NAV / price (₹)<input data-nav inputmode="decimal"></label></div><button class="secondary" type="button">Remove purchase</button>`;
    populateFundSelect(el.querySelector('select'));
    el.querySelector('button').onclick = () => el.remove();
    $('purchases').append(el);
  }
  function estimate() {
    const f = $('monthly');
    const d = text(f,'date');
    const r = Store.state.computed?.loan?.rows.find(r => r.month === month(d));
    if (!r) {
      $('estimate').textContent = 'No payment estimate for this month yet. If you already paid, use the amount from your statement.';
      return;
    }
    const only = text(f,'kind') === 'InterestOnly';
    $('estimate').textContent = `Estimate for ${r.month} at ${r.rate}% p.a.: ${INR.format(only ? r.interestA : r.emi)}${!only && r.interestOnly ? ' (scheduled interest-only amount)' : ''}. Enter what you actually paid.`;
  }
  function ratePreview() {
    const f = $('rate'), c = Store.state.computed;
    const d = text(f,'date'), v = text(f,'rate');
    const el = $('rate-preview');
    el.textContent = '';
    if (!d || !v) return;
    try {
      const n = number(v,'annual rate');
      const base = c.loanInput;
      const r = LoanEngine.build({...base,rateHistory:[...base.rateHistory,{effectiveDate:d,ratePct:n}]}).rows.find(r => r.month === month(d));
      el.textContent = rateExists(d) ? 'A rate is already recorded for this exact date.'
        : r ? `Estimated scheduled payment: ${INR.format(r.emi)} for ${r.month}.` : 'No payment estimate yet. The rate can be saved before disbursement.';
    } catch (_) {
      el.textContent = 'Set up the loan and log a disbursement to see the estimate.';
    }
  }
  const set = (f,k,v) => { field(f,k).value = v ?? ''; };
  function settings(fill) {
    const f = $('loan'), p = $('plan'), c = Store.state.raw.config;
    const rates = allRates().sort((a,b) => LoanEngine.normDate(a.effectiveDate).localeCompare(LoanEngine.normDate(b.effectiveDate)));
    const latest = rates.at(-1);
    $('initial-rate').hidden = !!latest;
    $('existing-rate').replaceChildren();
    if (latest) {
      const a = document.createElement('a');
      a.href='entry.html#rate';
      a.textContent='Update interest rate';
      $('existing-rate').append(`Latest entered rate: ${latest.ratePct}% p.a., effective ${LoanEngine.normDate(latest.effectiveDate)}. `,a);
    }
    if (fill) {
      for (const k of ['sanctionedAmount','tenureMonths','emiDay']) set(f,k,c[k]);
      set(f,'startDate',LoanEngine.normDate(c.startDate));
      set(f,'interestOnlyUntil',LoanEngine.normDate(c.interestOnlyUntil).slice(0,7));
      set(f,'mode',c.interestOnlyUntil ? 'interest' : 'principal');
      set(f,'rateDate',LoanEngine.normDate(c.startDate) || today());
      for (const k of ['monthlyBudget','assumedReturnPct']) set(p,k,c[k]);
      const plan = Store.state.computed?.plan;
      for (const k of ['prepaymentTarget','sip','etf']) set(p,k,plan?.[k]);
      set(p,'date',today());
    }
    $('until').hidden = text(f,'mode') !== 'interest';
  }
  function selectView(id) {
    const tabs = [...$('entry-tabs').querySelectorAll('button')];
    const view = tabs.some(b => b.dataset.view === id) ? id : 'monthly';
    for (const b of tabs) {
      $(b.dataset.view).hidden = b.dataset.view !== view;
      b.setAttribute('aria-pressed',String(b.dataset.view === view));
    }
  }
  function setupEntry(first) {
    if (first) {
      for (const f of $('workspace').querySelectorAll('form')) if (field(f,'date')) set(f,'date',today());
      selectView(location.hash.slice(1));
    }
    populateFundSelect($('price-fund'));
    $('add-purchase').disabled = !activeFunds().length;
    for (const select of $('purchases').querySelectorAll('select')) populateFundSelect(select);
    estimate();
    ratePreview();
  }
  function dataFor(f) {
    const v = k => text(f,k);
    const num = (k,label,opts) => number(v(k),label,opts);
    const groups = {}, config = {};
    const add = (tab,rec) => (groups[tab] ||= []).push({id:freshId(),...rec});
    switch (f.id) {
      case 'loan': {
        for (const [k, label, opts] of [
          ['sanctionedAmount','sanctioned amount',{positive:true}],
          ['tenureMonths','tenure in whole months',{min:1,whole:true,max:1200}],
          ['emiDay','EMI day from 1 to 31',{min:1,max:31,whole:true}]
        ]) config[k] = num(k,label,opts);
        config.startDate = date(v('startDate'),'the loan start date');
        config.interestOnlyUntil = v('mode') === 'interest' ? v('interestOnlyUntil') : '';
        if (v('mode') === 'interest' && (!/^\d{4}-\d{2}$/.test(config.interestOnlyUntil) || config.interestOnlyUntil < month(config.startDate)))
          throw new Error('Choose an interest-only end month on or after the loan start month.');
        config.emiRecalcMode = 1;
        if (!allRates().length) {
          add('RateHistory',{effectiveDate:date(v('rateDate'),'the initial rate date'),ratePct:num('rate','annual rate')});
        }
        break;
      }
      case 'plan': {
        config.monthlyBudget = num('monthlyBudget','reference budget',{optional:true}) ?? '';
        config.assumedReturnPct = num('assumedReturnPct','assumed return rate',{min:-99.99});
        const effectiveDate = date(v('date'),'the plan effective date');
        add('PlanSplit',{effectiveDate,prepaymentTarget:num('prepaymentTarget','prepayment target',{optional:true}) ?? 0,
          sip:num('sip','SIP target',{optional:true}) ?? 0,etf:num('etf','ETF target',{optional:true}) ?? 0});
        break;
      }
      case 'disbursement':
        add('Disbursements',{date:date(v('date'),'the release date',true),amount:num('amount','released amount',{positive:true})});
        break;
      case 'rate': {
        const d = date(v('date'),'the effective date');
        if (rateExists(d)) throw new Error('A rate is already recorded for this exact date. Nothing was added.');
        add('RateHistory',{effectiveDate:d,ratePct:num('rate','annual rate')});
        break;
      }
      case 'fund':
        if (!v('name')) throw new Error('Enter a fund name.');
        add('Funds',{name:v('name'),type:v('type'),assetClass:v('asset'),plan:v('type')==='MF'?v('plan'):'',active:true});
        break;
      case 'price':
        if (!activeFunds().some(x => String(x.id) === v('fund'))) throw new Error('Choose an active fund or ETF.');
        add('Prices',{date:date(v('date'),'the price date',true),fundId:v('fund'),price:num('price','positive price',{positive:true}),source:'manual'});
        break;
      case 'monthly': {
        const d = date(v('date'),'the transaction date',true);
        const payment = num('payment','actual scheduled payment',{optional:true}) ?? 0;
        const prepay = num('prepay','prepayment',{optional:true}) ?? 0;
        if (payment>0) add('LoanTxns',{date:d,type:v('kind'),amount:payment});
        if (prepay>0) add('LoanTxns',{date:d,type:'Prepayment',amount:prepay});
        for (const el of $('purchases').children) {
          const q = k => el.querySelector(`[data-${k}]`).value.trim();
          if (!q('fund') && !q('amount') && !q('nav')) continue;
          const fund = activeFunds().find(x => String(x.id) === q('fund'));
          if (!fund) throw new Error('Choose a fund for each purchase.');
          add('InvTxns',{date:d,fundId:fund.id,type:fund.type==='ETF'?'Buy':'SIP',
            amount:number(q('amount'),'purchase amount',{positive:true}),
            nav:number(q('nav'),'transaction NAV or price',{positive:true})});
        }
        if (!Object.keys(groups).length) throw new Error('Enter a payment, prepayment or purchase before saving.');
        const exists = Store.state.raw.loanTxns.some(r => month(r.date) === month(d) && ['EMI','InterestOnly'].includes(r.type));
        if (payment>0 && exists && !confirm(`A scheduled payment is already recorded for ${month(d)}. Add another actual payment?`)) return null;
        break;
      }
    }
    return {config,groups};
  }
  async function signIn() {
    let timeout;
    try {
      return await Promise.race([Auth.getToken(),new Promise((_,reject) => {
        timeout = setTimeout(() => reject(new Error('Google sign-in did not finish. Reload this page and try again.')),45000);
      })]);
    } finally { clearTimeout(timeout); }
  }
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    const f = e.currentTarget, btn = f.querySelector('[type=submit]');
    busy = true;
    btn.disabled = true;
    status(f,'Checking entries…');
    try {
      const data = dataFor(f);
      if (!data) { status(f,'Cancelled. Nothing saved.'); return; }
      status(f,'Saving to your private Sheet…');
      await signIn();
      await batch(data.config,data.groups);
      status(f,'Saved. Refreshing…','success');
      if (f.id === 'monthly') {
        set(f,'payment',''); set(f,'prepay',''); $('purchases').replaceChildren();
      } else if (['disbursement','rate','fund','price'].includes(f.id)) {
        for (const k of ['amount','rate','name','price']) if (field(f,k)) set(f,k,'');
      }
      try {
        await Store.refresh();
        loadMessage();
        if ($('loan')) settings(false); else setupEntry(false);
        status(f,'Saved to your private Sheet.','success');
      } catch (_) {
        status(f,'Saved, but the page could not reload the Sheet. Reload the page before entering more data.','error');
      }
    } catch (err) { status(f,err.message || 'Save failed.','error'); }
    finally { busy = false; btn.disabled = false; }
  }

  for (const f of $('workspace').querySelectorAll('form')) {
    const el = document.createElement('p');
    el.setAttribute('role','status');
    el.setAttribute('aria-live','polite');
    f.append(el);
    f.addEventListener('submit',save);
  }
  if ($('loan')) {
    field($('loan'),'mode').onchange = () => { $('until').hidden = text($('loan'),'mode') !== 'interest'; };
  } else {
    $('entry-tabs').onclick = e => { const id = e.target.dataset.view; if (id && !busy) selectView(id); };
    $('monthly').oninput = estimate;
    $('rate').oninput = ratePreview;
    $('add-purchase').onclick = addPurchase;
  }
  $('sid').value = Sheets.getId() || '';
  $('connect').onclick = async () => {
    const btn = $('connect'), message = $('connection');
    const id = $('sid').value.trim();
    if (!/^[A-Za-z0-9_-]+$/.test(id)) { live(message,'Enter the Sheet ID, not the full Google Sheets URL.','error'); return; }
    btn.disabled = true;
    live(message,'Waiting for Google sign-in…');
    try {
      Sheets.setId(id);
      await signIn();
      live(message,'Reading your private Sheet…');
      await Store.refresh();
      loadMessage();
      if ($('loan')) settings(true); else setupEntry(true);
      $('workspace').hidden = false;
      $('connect-panel').hidden = true;
    } catch (err) { live(message,err.message || 'Could not connect.','error'); }
    finally { btn.disabled = false; }
  };
  const googleScript = document.createElement('script');
  googleScript.src = 'https://accounts.google.com/gsi/client';
  googleScript.onload = () => {
    try { Auth.init(); $('connect').disabled = false; live($('connection'),'Ready to sign in.'); }
    catch (e) { live($('connection'),`Google sign-in setup failed: ${e.message}`,'error'); }
  };
  googleScript.onerror = () => live($('connection'),'Could not load Google sign-in. Check your connection or browser blocker.','error');
  document.head.append(googleScript);
})();
