/* Load after store.js and the working app.js. No Sheet writes. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const money = n => n == null ? '—' : n.toLocaleString('en-IN', {style:'currency',currency:'INR',maximumFractionDigits:2});
  const number = x => x == null || String(x).trim() === '' || !Number.isFinite(Number(x)) ? null : Number(x);
  const date = x => LoanEngine.normDate(x);
  const sum = a => a.reduce((t,x) => t+x, 0);
  const fmtAxis = n => `${(n / 100000).toLocaleString('en-IN',{maximumFractionDigits:2})}L`;
  let snapshot, boundSheet, charts = {}, future = [];

  function insert() {
    const overview = $('p-overview') || $('kpis')?.parentElement || document.querySelector('main');
    const loan = $('p-loan') || overview;
    if (!overview || !loan) return false;
    // Reuse the old loan-balance chart's space, if present.
    $('cLoan')?.closest('.card')?.setAttribute('hidden','');
    const budget = document.createElement('section');
    budget.className = 'card';
    budget.innerHTML = `<h2>Monthly allocation · plan vs actual</h2>
      <p id="wa-budget-note"></p><div style="max-height:280px"><canvas id="wa-budget"></canvas></div>
      <div id="wa-split" class="scroll"></div><p id="wa-budget-foot" class="muted"></p>`;
    const kpis = $('kpis');
    if (kpis && kpis !== overview && kpis.parentElement === overview) kpis.after(budget);
    else overview.append(budget);
    const panel = document.createElement('section');
    panel.className = 'page';
    panel.innerHTML = `<section class="card"><h2>Loan balance · planned vs recorded</h2>
      <p id="wa-loan-note" class="muted"></p><div style="max-height:320px"><canvas id="wa-loan"></canvas></div></section>
      <section class="card"><h2>Disbursements · recorded and projected</h2>
      <p id="wa-draw-note"></p><div style="max-height:300px"><canvas id="wa-draw"></canvas></div>
      <form id="wa-draw-form">
        <label>Expected draw date <input id="wa-date" type="date" required></label>
        <label>Expected draw amount (₹) <input id="wa-amount" type="number" min="0.01" step="0.01" required></label>
        <button type="submit">Add what-if tranche</button>
        <button id="wa-clear" type="button">Clear what-ifs</button>
      </form>
      <p id="wa-draw-msg" role="status"></p><ul id="wa-draw-list"></ul>
      <p class="muted">What-if draws stay on this page only. They do not change the live EMI or payoff forecast.</p></section>`;
    loan.prepend(panel);
    $('wa-draw-form').addEventListener('submit', e => {
      e.preventDefault();
      if (!snapshot) return;
      const d = $('wa-date').value, a = number($('wa-amount').value);
      if (!(d > snapshot.computed.asOf && a > 0)) {
        $('wa-draw-msg').textContent = 'Enter a date after the reporting date and a positive amount.';
        return;
      }
      future.push({date:d, amount:a});
      future.sort((a,b) => a.date.localeCompare(b.date));
      e.currentTarget.reset();
      draws();
    });
    $('wa-clear').onclick = () => { future = []; draws(); };
    return true;
  }

  function draw(key, cfg) {
    charts[key]?.destroy();
    delete charts[key];
    if (cfg && typeof Chart !== 'undefined') charts[key] = new Chart($('wa-' + key), cfg);
  }
  const options = {
    scales:{y:{beginAtZero:true,ticks:{callback:fmtAxis}},x:{ticks:{maxTicksLimit:9}}},
    plugins:{tooltip:{callbacks:{label:c => `${c.dataset.label}: ${money(c.parsed.y)}`}}}
  };
  const line = (label,data,borderColor,dashed=false) => ({
    label,data,borderColor,borderDash:dashed?[7,5]:[],spanGaps:false,
    pointRadius:data.length>50?0:3
  });

  function budget() {
    const {computed:c,raw} = snapshot;
    const month = c.asOf.slice(0,7);
    const inMonth = t => date(t.date).slice(0,7) === month && date(t.date) <= c.asOf;
    const account = {scheduled:0,prepayment:0,mf:0,etf:0,other:0};
    for (const t of raw.loanTxns || []) {
      if (!inMonth(t)) continue;
      if (['EMI','InterestOnly'].includes(t.type)) account.scheduled += number(t.amount) ?? 0;
      if (t.type === 'Prepayment') account.prepayment += number(t.amount) ?? 0;
    }
    const funds = new Map((raw.funds || []).map(f => [String(f.id), f.type]));
    for (const t of raw.invTxns || []) {
      if (!inMonth(t) || !['SIP','Lumpsum','Buy'].includes(t.type)) continue;
      const type = funds.get(String(t.fundId));
      account[type === 'MF' ? 'mf' : type === 'ETF' ? 'etf' : 'other'] += number(t.amount) ?? 0;
    }
    const due = c.loan?.rows?.find(r => r.month === month);
    const noPaymentDue = c.loan?.status === 'NO_DISBURSEMENT' ||
      (due?.status === 'closed' && due.balanceA === 0 && due.disbursed === 0);
    const planned = [noPaymentDue ? 0 : (due?.emi ?? null),
      c.plan ? c.plannedPrepayment : null,
      c.plan || (raw.sipPlan || []).length ? c.plannedSip : null,
      c.plan ? c.plannedEtf : null];
    const labels = ['EMI / interest only','Extra principal','Mutual funds','ETFs'];
    const used = [account.scheduled,account.prepayment,account.mf,account.etf];
    if (account.other !== 0) { labels.push('Unclassified purchases'); planned.push(null); used.push(account.other); }
    const reference = number(c.budget) ?? 100000;
    const total = sum(used), left = reference-total;
    $('wa-budget-note').textContent = `${month} · ${money(total)} recorded of ${money(reference)} ${c.budget == null ? 'default reference' : 'reference budget'} · ${money(Math.abs(left))} ${left < 0 ? 'over budget' : 'unused'}`;
    const complete = planned.slice(0,4).every(v => v != null);
    const planTotal = complete ? sum(planned.slice(0,4)) : null;
    $('wa-budget-foot').textContent = (planTotal == null ? 'Planned total unavailable until the plan and scheduled payment are known.' :
      `Planned total ${money(planTotal)} · ${money(Math.abs(reference-planTotal))} ${planTotal>reference?'above reference':'not allocated'}.`) +
      ` Actuals include entries dated through ${c.asOf}. Optional allocations can be skipped. Sales are not deducted.`;
    const table = document.createElement('table');
    for (const [idx, values] of [['Category','Planned','Recorded'], ...labels.map((l,i) => [l,money(planned[i]),money(used[i])])].entries()) {
      const tr = table.insertRow();
      for (const val of values) {
        const cell = document.createElement(idx === 0 ? 'th' : 'td');
        cell.textContent = val; tr.append(cell);
      }
    }
    $('wa-split').replaceChildren(table);
    draw('budget',{type:'bar',data:{labels,datasets:[
      {label:'Planned',data:planned,backgroundColor:'#64748b'},
      {label:'Recorded',data:used,backgroundColor:'#2563eb'}
    ]},options});
  }

  function balance() {
    const {computed:c,raw} = snapshot;
    const dates = [];
    const rows = c.loan?.rows || [];
    const current = new Map(), baseline = new Map(), projection = new Map(), original = new Map();
    // Optional immutable reference. Do not substitute today's terms for missing sanction terms.
    const x = raw.config;
    const principal = number(x.originalSanctionedAmount), rate = number(x.originalRatePct);
    const tenure = number(x.originalTenureMonths), first = date(x.originalFirstEmiDate);
    const originalReady = principal > 0 && rate != null && rate >= 0 &&
      Number.isInteger(tenure) && tenure > 0 && tenure <= 600 && /^\d{4}-\d{2}-\d{2}$/.test(first);
    if (originalReady) {
      let bal = principal;
      const [y,m] = first.split('-').map(Number);
      const emi = LoanEngine.pmt(principal,rate,tenure);
      for (let i=0; i<tenure; i++) {
        const k = y*12 + m-1+i;
        const month = `${Math.floor(k/12)}-${String(k%12+1).padStart(2,'0')}`;
        bal = Math.max(0,bal*(1+rate/1200)-emi);
        original.set(month,i===tenure-1?0:bal);
      }
    }
    const incomplete = rows.some(r => r.status === 'unrecorded');
    for (const r of rows) {
      baseline.set(r.month,r.balanceC);
      if (r.due <= c.asOf && r.status === 'actual') current.set(r.month,r.balanceA);
      if (r.due > c.asOf && r.status === 'projected') projection.set(r.month,r.balanceA);
    }
    if (projection.size) {
      const prev = rows.filter(r=>r.due<=c.asOf).at(-1);
      if (prev?.status === 'actual') projection.set(prev.month,prev.balanceA);
    }
    dates.push(...new Set([...original.keys(),...baseline.keys(),...current.keys(),...projection.keys()]));
    dates.sort();
    const vals = map => dates.map(d => map.get(d) ?? null);
    $('wa-loan-note').textContent = (!dates.length ? 'Add a disbursement and live loan terms to see the balance trend. ' : '') +
      (originalReady ? 'Sanction illustration assumes a full initial draw at a fixed original rate. ' :
      'Original sanction terms are not set for this chart. The EMI-only line is a model using entered loan data, not the original sanction schedule. ') +
      (incomplete ? 'Unrecorded months are gaps. Later balances and the forecast may change when you fill them in. ' : '') +
      (rows.length ? 'Recorded balances are model estimates from logged payments, not lender statement balances. No hypothetical draws are included.' : '');
    draw('loan',dates.length ? {type:'line',data:{labels:dates,datasets:[
      ...(originalReady ? [line('Original sanction illustration',vals(original),'#94a3b8')] : []),
      line('EMI-only model (entered draws/rates)',vals(baseline),'#d97706',true),
      line('Recorded payments · modeled balance',vals(current),'#2563eb'),
      line('With planned prepayments · forecast',vals(projection),'#059669',true)
    ]},options} : null);
  }

  function draws() {
    const {computed:c,raw} = snapshot;
    const entries = (raw.disbursements || []).map(d=>({date:date(d.date),amount:number(d.amount)}))
      .filter(d=>d.date && d.date<=c.asOf && d.amount>0);
    const drawn = sum(entries.map(d=>d.amount)), extra = sum(future.map(d=>d.amount));
    const cap = number(raw.config.sanctionedAmount);
    $('wa-draw-note').textContent = `Recorded ${money(drawn)} · ${cap == null ? 'sanctioned limit not set' :
      `${money(cap)} sanctioned · ${money(Math.max(0,cap-drawn))} not yet drawn`} · ${money(extra)} in this scenario`;
    $('wa-draw-msg').textContent = cap != null && drawn+extra>cap ? 'Warning: recorded plus what-if draws exceed the sanctioned amount.' : '';
    $('wa-date').min = c.asOf;
    $('wa-draw-list').replaceChildren(...future.map(d => {
      const li = document.createElement('li');
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = 'Remove';
      remove.onclick = () => { future = future.filter(x=>x!==d); draws(); };
      li.append(`${d.date}: ${money(d.amount)} `, remove); return li;
    }));
    const days = [...new Set([...entries.map(d=>d.date),c.asOf,...future.map(d=>d.date)])].sort();
    const real = days.map(d => d<=c.asOf ? sum(entries.filter(x=>x.date<=d).map(x=>x.amount)) : null);
    const forecast = days.map(d => d>=c.asOf ? drawn+sum(future.filter(x=>x.date<=d).map(x=>x.amount)) : null);
    draw('draw',{type:'line',data:{labels:days,datasets:[
      {...line('Recorded cumulative draws',real,'#2563eb'),stepped:'before'},
      ...(future.length?[{...line('What-if cumulative draws',forecast,'#059669',true),stepped:'before'}]:[]),
      ...(cap!=null?[line('Sanctioned limit',days.map(()=>cap),'#94a3b8',true)]:[])
    ]},options:{...options,plugins:{...options.plugins,subtitle:{display:days.length>1,text:'Event dates are evenly spaced; gaps are not to scale.'}}}});
  }

  function render(s) {
    if (!s.loaded || s.error) return;
    if (!$('wa-budget') && !insert()) return;
    const id = Sheets.getId();
    if (id !== boundSheet) { future = []; boundSheet = id; }
    snapshot = s;
    budget(); balance(); draws();
  }
  Store.onChange(render);
  render(Store.state);
})();
