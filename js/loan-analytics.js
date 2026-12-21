(() => {
  'use strict';
  const M = LoanAnalyticsModel, $ = id => document.getElementById(id);
  const tabs = { config:'Config', disbursements:'Disbursements', rateHistory:'RateHistory',
    emiHistory:'EMIHistory', loanTxns:'LoanTxns', planSplit:'PlanSplit' };
  const money = v => v == null ? '—' : new Intl.NumberFormat('en-IN', { style:'currency',currency:'INR',maximumFractionDigits:0 }).format(v);
  const precise = v => v == null ? '—' : new Intl.NumberFormat('en-IN', { style:'currency',currency:'INR',minimumFractionDigits:2,maximumFractionDigits:2 }).format(v);
  const activeDate = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };
  const toX = d => Date.parse(d+'T00:00:00Z');
  const fromX = x => new Date(x).toISOString().slice(0,10);
  const monthLabel = d => d ? new Intl.DateTimeFormat('en-IN',{month:'short',year:'numeric',timeZone:'UTC'}).format(toX(d)) : '—';
  const monthsSaved = (a,b) => a && b ? M.index(a)-M.index(b) : null;
  const write = (id,t) => { $(id).textContent = t; };
  const setStatus = (id,t,error=false) => { write(id,t); $(id).dataset.error = error; };
  const chartColors = { original:'#a5afbd', history:'#76a9ff', smart:'#66e0ae', base:'#ffc772' };
  const originalInputs = ['original-amount', 'original-rate', 'original-tenure', 'original-date'];
  let original, live, baseline, extra, savedOriginal, busy=false, chartObjects={}, chartFrame;
  let liveError='';

  async function read() {
    const query = new URLSearchParams({valueRenderOption:'UNFORMATTED_VALUE'});
    for (const name of Object.values(tabs)) query.append('ranges',name);
    const response = await Sheets.api(`/values:batchGet?${query}`);
    const raw = {};
    Object.keys(tabs).forEach((key,i) => {
      const [head,...rows] = response.valueRanges?.[i]?.values ?? [];
      if (!head) throw new Error(`The ${tabs[key]} tab has no header row.`);
      raw[key] = rows.filter(r => r.some(x => x !== '' && x != null))
        .map(r => Object.fromEntries(head.map((h,i) => [h,r[i] ?? ''])));
    });
    raw.config = Object.fromEntries(raw.config.filter(r => r.key).map(r => [r.key,r.value]));
    return raw;
  }
  function setup(raw) {
    savedOriginal = M.keys.some(k => Object.hasOwn(raw.config,k));
    original = null; live = null; baseline = null; liveError = '';
    if (savedOriginal) {
      try { original = M.original(raw.config); }
      catch (e) { liveError = `Original plan: ${e.message} Check the original plan keys in Config.`; }
    }
    $('original-form').hidden = savedOriginal;
    if (original) write('original-info','Saved reference · full sanctioned amount drawn at the start · original rate constant · no prepayments.');
    if (!savedOriginal && !$('original-amount').value) $('original-amount').value = raw.config.sanctionedAmount || '';
    try {
      live = M.prepare(raw,activeDate());
      if (live.hasLoan) baseline = M.forecast(live,0);
    } catch (e) { liveError = [liveError,e.message].filter(Boolean).join(' '); }
    extra = live?.planned ?? 0;
    updateControls();
    render();
  }
  async function load({interactive=false}={}) {
    if (busy) return;
    if (!Sheets.getId()) {
      $('connection').hidden=false;
      setStatus('status','Enter your existing Sheet ID once for this browser.'); return;
    }
    if (!interactive && !Auth.isSignedIn()) {
      $('connection').hidden = false;
      setStatus('status','Sign in with the Google account that owns the Sheet.'); return;
    }
    busy = true; $('refresh').disabled=true; $('connection').querySelector('button').disabled=true;
    setStatus('status','Loading loan analytics…');
    try {
      await Auth.getToken(interactive);
      const raw = await read();
      $('connection').hidden = true; $('refresh').hidden = false; $('analytics').hidden = false;
      setup(raw);
      setStatus('status',`Sheet loaded at ${new Date().toLocaleTimeString('en-IN')}.`);
    } catch (e) {
      $('connection').hidden = false;
      setStatus('status',`Could not load: ${e.message}`,true);
    } finally {
      busy = false; $('refresh').disabled=false; $('connection').querySelector('button').disabled=false;
    }
  }

  function updateControls() {
    $('slider').max = String(Math.max(100000,live?.planned ?? 0,extra));
    $('slider').value = String(extra);
    $('extra').value = String(extra);
  }
  function render() {
    const active = !!live?.hasLoan, simulate = active && live.balance > 0;
    const smart = active ? M.forecast(live,extra) : null;
    const delta = monthsSaved(baseline?.payoff,smart?.payoff);
    const savings = baseline?.remainingInterest != null && smart?.remainingInterest != null
      ? baseline.remainingInterest-smart.remainingInterest : null;
    write('balance',active ? money(live.balance) : (live ? money(0) : '—'));
    write('balance-note',active ? 'From disbursements and payments recorded to date' : live ? 'No disbursement recorded yet' : 'Live loan setup needed');
    write('payoff',monthLabel(smart?.payoff));
    write('months',delta == null ? 'No comparable payoff date' : `${delta} month${delta === 1 ? '' : 's'} earlier than EMI only`);
    write('saved',money(savings));
    write('original-summary',original
      ? `${monthLabel(original.payoff)} · ${precise(original.emi)} / month · ${money(original.interest)} lifetime interest`
      : 'Not set');
    const summary = f => f?.payoff ? `${monthLabel(f.payoff)} · ${money(f.remainingInterest)} remaining interest` : 'No payoff calculated';
    write('baseline-summary',active ? summary(baseline) : '—');
    write('smart-summary',active ? summary(smart) : '—');
    write('path-note',active
      ? (live.partial !== false ? 'Forecast covers the amount drawn so far only.' : 'Forecast covers recorded disbursements only.') +
        ' Monthly interest estimate; latest recorded rate carried forward. Grey is the original illustration.'
      : live ? 'Add a disbursement in Quick Add to unlock the live projections.' : 'Check loan setup to see live projections.');
    $('scenario').hidden = !simulate; $('details').hidden = !active;
    write('outflow',smart?.nextPayment != null
      ? `Next modeled payment: ${precise(smart.nextPayment)} scheduled + ${precise(smart.firstExtra)} extra = ${precise(smart.nextPayment+smart.firstExtra)}.`
      : 'No next scheduled payment calculated.');
    write('interest-note',savings == null ? 'Comparison unavailable until both paths reach payoff.' : `${money(savings)} estimated interest saved.`);
    $('interest-wrap').hidden = savings == null;
    const notes = [liveError,...(live?.warnings ?? [])].filter(Boolean);
    if (simulate && (!smart.payoff || !baseline.payoff)) notes.push('A path does not reach payoff within the 60-year forecast window. Check the scheduled EMI and rate.');
    if (!window.Chart) notes.push('Charts could not load. Check access to the Chart.js CDN; the metrics still work.');
    $('notes').replaceChildren();
    if (notes.length) {
      const list=document.createElement('ul');
      for(const n of notes) { const li=document.createElement('li'); li.textContent=n; list.append(li); }
      $('notes').append(list);
    }
    $('notes').hidden = !notes.length;
    $('chart-wrap').hidden = !window.Chart || (!original && !active);
    if (window.Chart) {
      renderPaths(smart);
      renderBreakdown(smart);
      graph('interest',{type:'bar',data:{labels:['EMI only','Continue prepaying'],datasets:[{
        label:'Remaining interest',data:[baseline?.remainingInterest,smart?.remainingInterest],
        backgroundColor:[chartColors.base,chartColors.smart],borderRadius:5
      }]},options:{indexAxis:'y',scales:{x:rupeeAxis,y:categoryAxis},plugins:{
        legend:{display:false},tooltip:{callbacks:{label:c=>money(c.raw)}}
      }}},savings != null);
    }
  }

  const commonTicks = {color:'#b1bfd5'}, grid = {color:'#2c3b52'};
  const rupeeAxis = {beginAtZero:true,grid,ticks:{...commonTicks,callback:v=>money(v)}};
  const categoryAxis = {grid:{display:false},ticks:commonTicks};
  const legend={labels:{color:'#d7e4f8',usePointStyle:true,boxWidth:8}};
  function graph(id,cfg,shown=true) {
    if (!shown) { chartObjects[id]?.destroy(); delete chartObjects[id]; return; }
    const options = {responsive:true,maintainAspectRatio:false,animation:false,...cfg.options};
    if (chartObjects[id]) {
      chartObjects[id].data=cfg.data;
      chartObjects[id].options=options;
      chartObjects[id].update('none');
    } else chartObjects[id]=new Chart($(id),{...cfg,options});
  }
  const payoffLabels = {
    id:'payoffLabels',
    afterDatasetsDraw(chart) {
      const {ctx,chartArea:a} = chart;
      const annotations = [];
      chart.data.datasets.forEach((ds,i)=>{
        if(ds.payoff && chart.isDatasetVisible(i)) {
          const pt=chart.getDatasetMeta(i).data[ds.data.length-1];
          if(pt) annotations.push({x:pt.x,y:pt.y,text:monthLabel(ds.payoff),color:ds.borderColor});
        }
      });
      ctx.save(); ctx.font='11px system-ui,sans-serif'; ctx.textBaseline='middle';
      const placed=[];
      for (const item of annotations) {
        const w=ctx.measureText(item.text).width+12;
        const x=Math.max(a.left,Math.min(item.x-w/2,a.right-w));
        let y=item.y-16;
        while(placed.some(p=>Math.abs(y-p.y)<17 && p.x < x+w && p.x+p.w > x)) y-=18;
        ctx.fillStyle='#101827';ctx.fillRect(x,y-8,w,16);
        ctx.fillStyle=item.color;ctx.fillText(item.text,x+6,y);placed.push({x,y,w});
      }
      ctx.restore();
    }
  };
  function series(label,points,color,payoff,dashed=false) {
    return {label,data:points.map(p=>({x:toX(p.date),y:p.balance})),borderColor:color,backgroundColor:color,
      pointRadius:c=>payoff && c.dataIndex === points.length-1 ? 4 : 0,pointHoverRadius:5,
      borderDash:dashed ? [7,5] : [],borderWidth:2,spanGaps:false,payoff};
  }
  function renderPaths(smart) {
    const datasets=[];
    if (original) datasets.push(series('Original plan (illustrative)',original.points,chartColors.original,original.payoff));
    if (live?.hasLoan) {
      datasets.push(series('Recorded history',live.history,chartColors.history,null));
      if (baseline?.points.length>1) datasets.push(series('EMI only from now',baseline.points,chartColors.base,baseline.payoff,true));
      if (smart?.points.length>1) datasets.push(series('Continue prepaying',smart.points,chartColors.smart,smart.payoff,true));
      const e = live.events;
      if (e.length) datasets.push({label:'Loan events',data:e.map(x=>({x:toX(x.date),y:0,event:x})),
        showLine:false,pointRadius:4,pointHoverRadius:7,pointStyle:'triangle',backgroundColor:'#cfb7ff'});
    }
    graph('paths',{type:'line',data:{datasets},plugins:[payoffLabels],options:{
      interaction:{mode:'nearest',intersect:false,axis:'xy'},
      scales:{x:{type:'linear',grid,ticks:{...commonTicks,maxTicksLimit:7,callback:x=>fromX(x).slice(0,4)}},
        y:{...rupeeAxis,ticks:{...commonTicks,callback:y=>`₹${(y/100000).toLocaleString('en-IN',{maximumFractionDigits:2})}L`}}},
      plugins:{legend,tooltip:{callbacks:{
        title:items=>items[0] ? fromX(items[0].parsed.x) : '',
        label:c=>{
          const e=c.raw.event;
          return e ? `${e.label}: ${e.rate != null ? e.rate+'% p.a.' : money(e.amount)}` : `${c.dataset.label}: ${money(c.parsed.y)}`;
        }
      }}}
    }},datasets.length>0);
  }
  function renderBreakdown(smart) {
    if (!live?.hasLoan) { graph('payments',null,false); return; }
    const grain=$('grain').value, sums=new Map();
    for (const p of [...live.breakdown,...(smart?.breakdown ?? [])]) {
      const period=grain==='year' ? p.month.slice(0,4) : p.month;
      if (!sums.has(period)) sums.set(period,{});
      const phases=sums.get(period), v=phases[p.phase] ??= {interest:0,principal:0,prepaid:0};
      for(const k of Object.keys(v)) v[k]+=p[k];
    }
    const labels=[...sums.keys()].sort();
    const datasets=['Recorded','Projected'].flatMap(phase=>[
      ['interest','Interest','#ffc772'],['principal','EMI principal','#76a9ff'],['prepaid','Extra principal','#66e0ae']
    ].map(([key,label,color])=>({label:`${label} · ${phase.toLowerCase()}`,stack:phase,
      backgroundColor:color+(phase==='Projected'?'85':''),data:labels.map(m=>sums.get(m)[phase]?.[key] ?? null)})));
    graph('payments',{type:'bar',data:{labels,datasets},options:{scales:{
      x:{...categoryAxis,stacked:true,ticks:{...commonTicks,maxTicksLimit:12}},y:{...rupeeAxis,stacked:true}},
      plugins:{legend,tooltip:{callbacks:{label:c=>`${c.dataset.label}: ${money(c.raw)}`}}}}});
  }

  function queueRender() { cancelAnimationFrame(chartFrame); chartFrame=requestAnimationFrame(render); }
  $('slider').addEventListener('input',e=>{extra=+e.target.value;$('extra').value=String(extra);queueRender();});
  $('extra').addEventListener('input',e=>{
    if (e.target.value === '' || !e.target.validity.valid) return;
    extra=+e.target.value; $('slider').max=String(Math.max(100000,live?.planned ?? 0,extra));$('slider').value=String(extra);queueRender();
  });
  $('extra').addEventListener('blur',updateControls);
  $('zero').onclick=()=>{extra=0; updateControls();render();};
  $('reset').onclick=()=>{extra=live?.planned ?? 0;updateControls();render();};
  $('grain').onchange=()=>render();
  $('refresh').onclick=()=>void load();
  $('connection').addEventListener('submit',e=>{
    e.preventDefault();
    const id=$('sheet-id').value.trim();
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return setStatus('status','Enter the Sheet ID, not the full URL.',true);
    Sheets.setId(id);
    void load({interactive:true});
  });
  $('original-form').addEventListener('submit',async e=>{
    e.preventDefault();
    if (savedOriginal || busy) return;
    const values = originalInputs.map(id=>$(id).value);
    const rows=M.keys.map((key,i)=>[key,i===3 ? values[i] : Number(values[i]),'Original sanction reference']);
    const button=e.target.querySelector('button');button.disabled=true;
    setStatus('original-status','Saving…');
    let sent=false;
    try {
      if (values.some(v=>!v)) throw new Error('Complete all original plan fields.');
      M.original(Object.fromEntries(rows.map(([k,v])=>[k,v])));
      const current=await read();
      if (M.keys.some(k=>Object.hasOwn(current.config,k))) {
        setup(current); setStatus('original-status','An original plan was already saved.'); return;
      }
      sent=true;
      await Sheets.api('/values/Config!A1:C1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
        {method:'POST',body:JSON.stringify({values:rows})});
      setStatus('original-status','Original plan saved.');
      await load();
    } catch(err) {
      setStatus('original-status',sent ? `${err.message} Refresh before retrying to check whether the plan was saved.` : err.message,true);
      if (!Auth.isSignedIn()) $('connection').hidden=false;
    } finally {button.disabled=false;}
  });
  $('sheet-id').value=Sheets.getId() ?? '';
  void load();
})();
