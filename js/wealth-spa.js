(() => {
'use strict';
const $=id=>document.getElementById(id), W=WealthLoan;
const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const INR=new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:0});
const rs=n=>Number.isFinite(n)?INR.format(n):'—';
const pc=n=>Number.isFinite(n)?`${n.toFixed(2)}%`:'—';
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata'}).format(new Date());
const tabs={dashboard:'HL Dashboard',analytics:'Loan Analytics',investments:'Investments',settings:'Settings',comparator:'Loan Comparator',quick:'Quick Add'};
const names=['Config','Disbursements','RateHistory','PlanSplit','LoanTxns','Funds','InvTxns','Prices'];
let raw=null, session=false, busy=false, uncertain=false, view='dashboard', scenario=null;
const say=(text,bad=false)=>{ $('status').textContent=text;$('status').classList.toggle('error',bad); };
const numeric=(v,d=0)=>v===''||v==null||!Number.isFinite(+v)?d:+v;
const colNum=(name,v='',attrs='')=>`<input name="${name}" type="number" step="any" value="${esc(v)}" ${attrs}>`;
const field=(label,input)=>`<label>${label}${input}</label>`;
const nfield=(label,name,v='',attrs='')=>field(label,colNum(name,v,attrs));
const date=(name,v='',attrs='')=>`<input name="${name}" type="date" value="${esc(v)}" ${attrs}>`;
const df=(label,name,v='',attrs='')=>field(label,date(name,v,attrs));
const text=(name,v='',attrs='')=>`<input name="${name}" value="${esc(v)}" ${attrs}>`;
const select=(name,items)=>`<select name="${name}">${items.map(([k,v])=>`<option value="${esc(k)}">${esc(v)}</option>`).join('')}</select>`;
const submit=label=>`<button type="submit">${label}</button>`;
const section=(title,body)=>`<section class="card"><h2>${title}</h2>${body}</section>`;
const head=(title,sub)=>`<h1>${title}</h1><p class="muted">${sub}</p>`;
const form=(id,html,label)=>`<form data-action="${id}">${html}${submit(label)}</form>`;
const table=(headers, rows)=>`<div class="scroll"><table><thead><tr>${headers.map(x=>`<th scope="col">${x}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const dateKeys={Config:[],Disbursements:['date'],RateHistory:['effectiveDate'],PlanSplit:['effectiveDate'],LoanTxns:['date'],InvTxns:['date'],Prices:['date']};

async function load(){
  const q=names.map(n=>'ranges='+encodeURIComponent(n)).join('&');
  const data=await Sheets.api('/values:batchGet?'+q+'&valueRenderOption=UNFORMATTED_VALUE');
  const next={headers:{}};
  names.forEach((n,i)=>{
    const [heads,...rows]=data.valueRanges?.[i]?.values||[];
    if(!heads?.length) throw Error(`The ${n} tab needs its header row.`);
    next.headers[n]=heads;
    next[n]=rows.map((r,j)=>{
      const o=Object.fromEntries(heads.map((h,k)=>[h,r[k]??'']));
      for(const k of dateKeys[n]||[]) o[k]=LoanEngine.normDate(o[k]);
      return {...o,_row:j+1};
    }).filter(r=>heads.some(h=>r[h]!==''));
  });
  next.config=Object.fromEntries(next.Config.map(r=>[r.key,r.value]));
  for(const k of ['startDate','originalFirstEmiDate','interestOnlyUntil']) next.config[k]=LoanEngine.normDate(next.config[k]);
  raw=next; session=true; uncertain=false;
}
function layout(){
  $('connection').hidden=session;
  for(const id of ['application','quick','refresh','logout']) $(id).hidden=!session;
}
async function reconnect(interactive) {
  if(busy)return;busy=true;
  say('Loading your private Sheet…');
  const b=$('connect').querySelector('button');b.disabled=true;
  try {
    const id=$('sid').value.trim();
    if(!/^[\w-]+$/.test(id))throw Error('Enter the Sheet ID only, not the full link.');
    Sheets.setId(id);
    await Auth.getToken(interactive); await load();layout();render();say('');
  } catch(e){say(e.message,true);}
  finally{b.disabled=false;busy=false;}
}
async function batch(jobs) {
  const meta=await Sheets.api('?fields=sheets(properties(sheetId,title))');
  const ids=new Map(meta.sheets.map(s=>[s.properties.title,s.properties.sheetId]));
  const cells=v=>typeof v==='number'?{userEnteredValue:{numberValue:v}}:typeof v==='boolean'?{userEnteredValue:{boolValue:v}}:{userEnteredValue:{stringValue:String(v??'')}};
  const append=new Map(), requests=[];
  for(const job of jobs){
    const {tab,rec,row}=job, sheetId=ids.get(tab);
    if(sheetId==null)throw Error(`Missing Sheet tab: ${tab}.`);
    if(row!=null){
      const column=raw.headers[tab].indexOf('value');
      if(column<0)throw Error('Config value column is missing.');
      requests.push({updateCells:{start:{sheetId,rowIndex:row,columnIndex:column},rows:[{values:[cells(rec.value)]}],fields:'userEnteredValue'}});
    }else{
      const values=raw.headers[tab].map(h=>cells(rec[h]??(h==='id'?crypto.randomUUID():'')));
      if(!append.has(sheetId))append.set(sheetId,[]);
      append.get(sheetId).push({values});
    }
  }
  for(const [sheetId,rows] of append)requests.push({appendCells:{sheetId,rows,fields:'userEnteredValue'}});
  await Sheets.api(':batchUpdate',{method:'POST',body:JSON.stringify({requests})});
}
const add=(tab,rec)=>({tab,rec});
const cfg=(key,value)=>{
  const old=raw.Config.find(r=>r.key===key);
  return {tab:'Config',rec:{key,value},row:old?._row};
};
const needDate=(v,label,actual=false)=>{
  if(!W.valid(v))throw Error(`Pick a valid ${label}.`);
  if(actual&&v>today())throw Error(`${label} cannot be in the future.`);
  return v;
};
function number(v,label,min=0,max=Infinity,required=true){
  if((v===''||v==null)&&!required)return 0;
  if(v===''||v==null||!Number.isFinite(+v)||+v<min||+v>max)throw Error(`Check ${label}.`);
  return +v;
}
function activePlan(){return raw.PlanSplit.filter(x=>W.valid(x.effectiveDate)&&x.effectiveDate<=today()).sort((a,b)=>a.effectiveDate.localeCompare(b.effectiveDate)).at(-1)||{};}
function models(prepay=numeric(activePlan().prepaymentTarget)){
  return {o:W.original(raw.config),a:W.build(raw,today(),{prepay}),b:W.build(raw,today())};
}
const difference=(a,b)=>a.closure&&b.closure?W.round(b.interest-a.interest):null;
const savedMonths=(a,b)=>a.closure&&b.closure?W.index(W.month(b.closure))-W.index(W.month(a.closure)):null;
function dashboard(){
  const {a,b}=models(), c=raw.config, p=activePlan(), pre=numeric(p.prepaymentTarget);
  const card=(l,v,n)=>section(l,`<strong class="metric">${v}</strong><span class="forecast">${n}</span>`);
  const note=a.drawn>0&&(!numeric(c.sanctionedAmount)||a.drawn<numeric(c.sanctionedAmount))?'Payoff of the amount drawn so far. No future tranches assumed.':'Based on recorded disbursements only.';
  return head('Home loan dashboard', 'Actual payments and forecasts, side by side.')+
    `<div class="grid">${card('Outstanding principal',rs(a.outstanding),`Projected payoff: ${esc(a.closure||'—')}${savedMonths(a,b)>0?' · '+savedMonths(a,b)+' months earlier':''}`)}
    ${card('Interest paid to date',rs(a.interestPaid),`Estimated remaining: ${rs(a.closure?a.interest:null)}`)}
    ${card('Scheduled payment',rs(a.currentPayment??a.monthly),`Next planned payment with extra: ${rs(a.monthly==null?null:a.monthly+pre)}`)}</div>`+
    section('Your monthly allocation',`<p>EMI / interest-only: <b>${rs(a.currentPayment??a.monthly)}</b> · Optional extra principal: <b>${rs(pre)}</b></p><p>Optional MF: <b>${rs(numeric(p.sip))}</b> · Optional ETF: <b>${rs(numeric(p.etf))}</b> · Reference budget: <b>${rs(numeric(c.monthlyBudget,null))}</b></p>`)+
    section('Forecast notes',`<p>${esc(a.status||note)}</p><p>Continuing prepayments could save <b>${rs(difference(a,b))}</b> in remaining interest versus scheduled payments only from now.</p>${a.estimatedSplit?'<p class="muted">Payment splits without lender figures are estimated using monthly interest.</p>':''}${a.warnings?.length?`<details><summary>Review ${a.warnings.length} payment gaps</summary>${a.warnings.map(x=>`<p>${esc(x)}</p>`).join('')}</details>`:''}`);
}
const colors=['#a4b4cc','#79b4ff','#73ebbf','#fbd38d'];
function graph(series){
  const all=series.flatMap(s=>s.points).filter(p=>Number.isFinite(p.balance));
  if(!all.length)return '<p class="muted">Save the original terms or add a disbursement to begin.</p>';
  const xs=all.map(p=>W.index(p.m)),lo=Math.min(...xs),hi=Math.max(...xs),max=Math.max(1,...all.map(p=>p.balance));
  const x=m=>76+(W.index(m)-lo)/Math.max(1,hi-lo)*644, y=v=>245-v/max*210;
  const year=i=>Math.floor(i/12);
  return `<svg viewBox="0 0 760 280" role="img" aria-label="Outstanding principal in lakh rupees over time">
  ${[0,.25,.5,.75,1].map(t=>`<line x1="76" x2="720" y1="${y(max*t)}" y2="${y(max*t)}" stroke="#30415a"/><text x="65" y="${y(max*t)+4}" fill="#afbdd2" text-anchor="end" font-size="12">${(max*t/100000).toFixed(1)} L</text>`).join('')}
  ${[0,.25,.5,.75,1].map(t=>`<text x="${76+644*t}" y="267" fill="#afbdd2" font-size="12" text-anchor="middle">${year(lo+(hi-lo)*t)}</text>`).join('')}
  ${series.map((s,i)=>{
    const segments=[[]];for(const point of s.points){if(point.gap)segments.push([]);else segments.at(-1).push(point);}
    const lines=segments.map(a=>a.length===1?`<circle cx="${x(a[0].m)}" cy="${y(a[0].balance)}" r="4" fill="${colors[i]}"/>`:a.length?`<polyline points="${a.map(p=>`${x(p.m)},${y(p.balance)}`).join(' ')}" fill="none" stroke="${colors[i]}" stroke-width="3" ${i>=2?'stroke-dasharray="7 5"':''}/>`:'').join('');
    const last=s.points.at(-1);return lines+(s.date&&last?.balance===0?`<circle cx="${x(last.m)}" cy="${y(0)}" r="5" fill="${colors[i]}"><title>${s.name}: ${esc(s.date)}</title></circle>`:'');
  }).join('')}</svg><div class="legend">${series.map((s,i)=>`<span style="--color:${colors[i]}">${s.name}${s.date?' · '+esc(s.date):''}</span>`).join('')}</div>`;
}
function analytics(){
  const {o,a,b}=models(), anchor=a.history?.at(-1);
  const forecast=x=>!x.rows?.length?[]:[...(anchor?[anchor]:[]),...x.rows];
  const biggest=Math.max(1,b.interest||0,a.interest||0);
  const bar=(l,x)=>`<p>${l}: <b>${rs(x.closure?x.interest:null)}</b></p><div class="bar"><span style="width:${x.closure?(x.interest/biggest)*100:0}%"></span></div>`;
  const rows=[...(a.history||[]).map(r=>({...r,kind:r.gap?'Missing or short':'Recorded / modeled split'})),...(a.rows||[]).map(r=>({...r,kind:'Forecast'}))];
  const grouped=Object.values(rows.reduce((out,r)=>{
    const year=r.m.slice(0,4), kind=r.kind==='Forecast'?'Forecast':r.gap?'Incomplete':'Recorded';
    const g=out[`${year}${kind}`]??={year,kind,values:[0,0,0]};[r.interest,r.principal,r.extra].forEach((v,i)=>g.values[i]+=v||0);return out;
  },{}));
  const peak=Math.max(1,...grouped.map(g=>g.values.reduce((s,v)=>s+v,0)));
  return head('Loan analytics','Original sanction terms, recorded activity and projected repayment.')+
    section('Outstanding balance',graph([{name:'Original sanction plan',points:o?.rows||[],date:o?.closure},{name:'Recorded balance',points:a.history||[]},{name:'Continue prepaying',points:forecast(a),date:a.closure},{name:'Scheduled payments only',points:forecast(b),date:b.closure}])+`<p class="muted">${esc(a.status||'Forecast assumes the latest entered rate continues and no more tranches are drawn.')}</p>`)+
    `<div class="grid">${section('Original sanction terms',o?`<p>Standard EMI: <b>${rs(o.emi)}</b></p><p>Lifetime interest: <b>${rs(o.interest)}</b></p><p class="muted">Illustration: full amount drawn up front, original rate held constant.</p>`:'<p>Enter these in Settings.</p>')}${section('Remaining interest',bar('Scheduled payments only',b)+bar('Continue prepaying',a)+`<p>Estimated savings: <b>${rs(difference(a,b))}</b></p>`)}</div>`+
    section('Payment breakdown',`<div class="legend"><span style="--color:#fbd38d">Interest</span><span style="--color:#79b4ff">Principal in EMI</span><span style="--color:#73ebbf">Extra principal</span></div>${grouped.map(g=>`<div>${g.year} · ${g.kind} · ${rs(g.values.reduce((s,v)=>s+v,0))}<div class="bar" style="display:flex">${g.values.map((v,i)=>`<span title="${rs(v)}" style="background:${[colors[3],colors[1],colors[2]][i]};width:${100*v/peak}%"></span>`).join('')}</div></div>`).join('')||'<p>No payments to show yet.</p>'}<details><summary>Monthly detail</summary>${table(['Month','Status','Disbursed','Interest','EMI principal','Extra principal','Balance'],rows.map(r=>[r.m,r.kind,rs(r.draw),rs(r.interest),rs(r.principal),rs(r.extra),rs(r.balance)]))}</details>`);
}
function compare(){
  const p=numeric(activePlan().prepaymentTarget), v=scenario||{pre:p,rate:'',draw:''};
  const baseline=W.build(raw,today()), result=W.build(raw,today(),{prepay:+v.pre,rate:v.rate===''?null:+v.rate,draw:+v.draw});
  const best=(x,extra)=>[rs(x.monthly==null?null:x.monthly+extra),esc(x.closure||'—'),rs(x.closure?x.interest:null),esc(x.status||'Estimate')];
  const a=best(baseline,0),b=best(result,+v.pre),s=difference(result,baseline);
  const months=baseline.closure&&result.closure?W.index(W.month(baseline.closure))-W.index(W.month(result.closure)):null;
  return head('Loan comparator','Test your existing home loan. Nothing in this tab is saved.')+
    section('Change the strategy',form('compare',`<div class="fields">${nfield('Monthly extra principal (₹)','pre',v.pre,'min="0" required')}${nfield('What-if annual rate from next month (%)','rate',v.rate,'min="0" max="100"')}${nfield('What-if additional tranche next month (₹)','draw',v.draw,'min="0"')}</div><label>Extra principal slider (₹)<input id="pre-slider" type="range" min="0" max="${Math.max(150000,+v.pre,p)}" step="1" value="${+v.pre}"></label><div class="actions"><button type="button" data-scenario="zero">₹0 extra</button><button type="button" data-scenario="reset">Reset to saved plan</button></div>`,'Compare'))+
    `<div id="comparison">${comparisonResult(a,b,s,months,v)}</div>`;
}
function comparisonResult(a,b,s,months,v){
  return section('Comparison results',table(['Metric','Scheduled payments only','Your scenario'],['First projected monthly outflow','Estimated payoff','Remaining interest','Status'].map((l,i)=>[l,a[i],b[i]]))+
    `<p>${months==null?'':`Payoff is ${Math.abs(months)} month(s) ${months<0?'later':'earlier'}. `}Remaining-interest difference: <b>${rs(s)}</b> (scheduled payments only minus scenario).</p><p class="muted">${v.rate!==''||+v.draw>0?'This comparison includes changed assumptions, so the difference is not solely due to prepayments.':'Both forecasts use the same current balance and rate assumptions.'}</p>`);
}
function investment(){
  const {a}=models(),p=activePlan(),v=InvestEngine.analyze({funds:raw.Funds,txns:raw.InvTxns,prices:raw.Prices,asOf:today()});
  const t=v.totals, n=a.closure?Math.max(0,W.index(W.month(a.closure))-W.index(W.month(today()))):null;
  const rate=numeric(raw.config.assumedReturnPct,null), monthly=numeric(p.sip)+numeric(p.etf);
  const unpriced=v.funds.some(f=>f.units>0&&f.price==null);
  const f=n!=null&&rate!=null&&!unpriced?InvestEngine.project(t.value,monthly,rate,n):null;
  return head('Investments','Manual MF and ETF entries. Current value is separate from contributions.')+
    `<div class="grid">${section('Net contributions',`<strong class="metric">${rs(t.netInvested)}</strong>`)}${section('Portfolio value',`<strong class="metric">${rs(unpriced?null:t.value)}</strong><span class="forecast">Gain: ${rs(unpriced?null:t.gain)} · XIRR: ${pc(unpriced?null:t.xirrPct)}</span>`)}${section('Corpus at payoff',`<strong class="metric">${rs(f?.futureValue)}</strong><span class="forecast">${rs(monthly)} per month · ${pc(rate)} assumed</span>`)}</div>`+
    section('Holdings',table(['Fund','Type','Net invested','Value','Price date','XIRR'],v.funds.map(f=>[esc(f.name),esc(f.type),rs(f.netInvested),rs(f.units>0&&f.price==null?null:f.value),esc(f.priceDate||'—'),pc(f.units>0&&f.price==null?null:f.xirrPct)]))+`<p class="muted">Projection is an estimate. No SIP step-ups or reallocation of freed-up EMI.${t.shortPeriod&&t.xirrPct!=null?' XIRR covers less than a year.':''}</p>${v.warnings.map(x=>`<p class="muted">${esc(x)}</p>`).join('')}`);
}

function settings(){
  const c=raw.config,p=activePlan();
  const loan=`<div class="fields">${nfield('Sanctioned amount (₹)','sanction',c.sanctionedAmount,'min="1" required')}${df('Loan start date','start',c.startDate,'required')}${nfield('Tenure (months)','term',c.tenureMonths,'min="1" max="600" required')}${nfield('EMI due day','day',c.emiDay,'min="1" max="31" required')}${field('Interest-only through (optional, inclusive)',`<input type="month" name="io" value="${esc(W.month(c.interestOnlyUntil))}">`)}${!raw.RateHistory.length?nfield('Initial annual interest rate (%)','rate','','min="0" max="100" required'):''}</div>`;
  const o=`<div class="fields">${nfield('Original approved amount (₹)','amount',c.originalSanctionedAmount??c.sanctionedAmount,'min="1" required')}${nfield('Original annual interest rate (%)','rate',c.originalRatePct??'','min="0" max="100" required')}${nfield('Original tenure (months)','term',c.originalTenureMonths??c.tenureMonths,'min="1" max="600" required')}${df('First EMI date at sanction','first',c.originalFirstEmiDate,'required')}</div>`;
  const plan=`<div class="fields">${df('Effective from','date',today(),'required')}${nfield('Monthly reference budget (₹)','budget',c.monthlyBudget||100000,'min="1" required')}${nfield('Optional monthly extra principal (₹)','pre',p.prepaymentTarget,'min="0"')}${nfield('Optional monthly MF contribution (₹)','sip',p.sip,'min="0"')}${nfield('Optional monthly ETF purchase (₹)','etf',p.etf,'min="0"')}${nfield('Assumed annual portfolio return (%)','ret',c.assumedReturnPct??10,'min="-99" max="100" required')}</div>`;
  return head('Settings','Set terms and targets here. Record actual payments and loan updates in Quick Add.')+
    section('Live home loan',form('live',loan,'Save live loan setup'))+
    section('Original sanction plan','<p class="muted">A separate reference. Future rate changes and disbursements won’t edit these terms.</p>'+form('original',o,'Save original plan'))+
    section('Monthly plan','<p class="muted">No SIP step-ups. Prepayments and investing are optional; saving a target does not record a payment.</p>'+form('plan',plan,'Save monthly plan'));
}
const funds=()=>raw.Funds.filter(x=>x.id&&String(x.active).toUpperCase()!=='FALSE');
function quick(){
  const d=today();
  const f=funds();
  const loan=`<div class="fields">${df('Actual loan payment date','date',d,`max="${d}" required`)}${field('Scheduled payment type',select('type',[['EMI','EMI'],['InterestOnly','Interest only']]))}${nfield('Scheduled amount actually paid (₹)','paid','','min="0"')}${nfield('Extra principal actually paid (₹)','pre','','min="0"')}</div><p id="estimate" class="muted"></p>
  <details><summary>Optional lender EMI split</summary><div class="fields">${nfield('Interest within EMI (₹)','interest','','min="0"')}${nfield('Principal within EMI (₹)','principal','','min="0"')}</div></details>`;
  const inv=f.length ? `<h3>Investments (optional)</h3><p class="muted">Use the actual transaction NAV or price, not your latest market price. Blank amount skips the fund.</p>${df('Investment date','invDate',d,`max="${d}"`)}${f.map((x,i)=>`<fieldset class="card"><legend>${esc(x.name)} · ${esc(x.type)}</legend><div class="fields">${nfield('Amount paid (₹)',`amount${i}`,'','min="0"')}${nfield('Transaction NAV / price',`nav${i}`,'','min="0"')}${nfield('Actual units (optional)',`units${i}`,'','min="0"')}</div></fieldset>`).join('')}`:'<p class="muted">No funds yet. Add a fund below to record purchases here.</p>';
  const updates=`<details><summary>Add disbursement</summary>${form('draw',`${df('Actual date','date',d,`max="${d}" required`)}${nfield('Amount released (₹)','amount','','min="0" required')}`,'Save disbursement')}</details>
  <details><summary>Update interest rate</summary>${form('rate',`${df('Effective date (applies in that month)','date',d,`max="${d}" required`)}${nfield('New annual rate (%)','rate','','min="0" max="100" required')}<p id="rate-preview" class="muted">Enter the lender’s rate. The app estimates the EMI; no EMI entry is needed here.</p>`,'Save rate')}</details>`;
  const assets=`<details><summary>Add fund or ETF</summary>${form('fund',`${field('Name',text('name','','required maxlength="100"'))}${field('Type',select('type',[['MF','Mutual fund'],['ETF','ETF']]))}${field('Asset class',select('assetClass',[['Equity','Equity'],['Debt','Debt'],['Gold','Gold'],['Other','Other']]))}`,'Save fund')}</details>
  ${f.length?`<details><summary>Update NAV or ETF price</summary>${form('price',`${field('Fund',select('fund',f.map(x=>[x.id,x.name])))}${df('Price date','date',d,`max="${d}" required`)}${nfield('NAV or price (₹)','price','','min="0" required')}`,'Save price')}</details>`:''}`;
  return head('Quick Add','Record actuals for this month or a past date. Leave optional amounts blank.')+
    section('Monthly payments and purchases',form('monthly',loan+inv,'Save entries'))+
    section('Loan updates',updates)+section('Investment updates',assets)+section('Recent payment and purchase entries',table(['Date','Entry','Amount'],[...raw.LoanTxns.map(x=>[x.date,x.type,x.amount]),...raw.InvTxns.map(x=>[x.date,`${x.type} · ${raw.Funds.find(f=>f.id===x.fundId)?.name||x.fundId}`,x.amount])].filter(x=>W.valid(x[0])).sort((a,b)=>b[0].localeCompare(a[0])).slice(0,10).map(x=>[esc(x[0]),esc(x[1]),rs(+x[2])])));
}
function estimate(){
  const el=$('estimate');if(!el)return;
  const form=el.closest('form'), d=form.elements.date.value;
  if(!W.valid(d)||d>today()){el.textContent='Pick a valid payment date.';return;}
  const asOf=W.month(d)===W.month(today())?today():new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),0)).toISOString().slice(0,10);
  const e=W.build(raw,asOf), row=e.history?.at(-1);
  const month=W.month(d);
  const existing=raw.LoanTxns.some(x=>W.month(x.date)===month&&['EMI','InterestOnly'].includes(x.type));
  el.textContent=(row?.expected!=null?`Estimated ${row.io?'interest-only payment':'EMI'} for ${month} at ${pc(row.rate)}: ${rs(row.expected)}.`:'No scheduled estimate for this date yet.')+(existing?' A scheduled payment is already recorded for this month.':'');
}
function ratePreview(form){
  const d=form.elements.date.value,r=form.elements.rate.value;
  if(!W.valid(d)||d>today()||r===''||+r<0||+r>100)return;
  const at=today().slice(0,7)===d.slice(0,7)?today():new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),0)).toISOString().slice(0,10);
  const next={...raw,RateHistory:[...raw.RateHistory.filter(x=>x.effectiveDate!==d),{effectiveDate:d,ratePct:+r}]};
  const row=W.build(next,at).history?.at(-1);
  $('rate-preview').textContent=row?.expected!=null?`Estimated scheduled payment for ${row.m}: ${rs(row.expected)} at ${pc(row.rate)}${row.rate!==+r?' (a later rate in the same month takes precedence)':''}.`:'Add the disbursement and live loan setup to see the estimated payment.';
}
const screens={dashboard,analytics,investments,settings,comparator:compare,quick};
function render(){
  $('nav').innerHTML=Object.entries(tabs).map(([k,v])=>`<button type="button" data-tab="${k}" ${k===view?'aria-current="page"':''}>${v}</button>`).join('');
  $('view').innerHTML=screens[view]();
  estimate();
}
function selectTab(tab){
  if(!session||busy||!Object.hasOwn(screens,tab))return;
  view=tab;history.replaceState(null,'','#'+tab); render();window.scrollTo(0,0);
}
const tm=()=>['EMI','InterestOnly'];
function entries(action,v){
  const term=()=>{const n=number(v.term,'tenure in months',1,600);if(!Number.isInteger(n))throw Error('Tenure must be a whole number of months.');return n;};
  const same=(tab,predicate)=>raw[tab].some(predicate);
  switch(action){
    case 'live': {
      const start=needDate(v.start,'loan start date'), day=number(v.day,'EMI day',1,31);
      if(!Number.isInteger(day))throw Error('EMI day must be a whole number.');
      const jobs=[cfg('sanctionedAmount',number(v.sanction,'sanctioned amount',1)),cfg('startDate',start),cfg('tenureMonths',term()),cfg('emiDay',day),cfg('interestOnlyUntil',v.io||''),cfg('emiRecalcMode',1)];
      if(!raw.RateHistory.length)jobs.push(add('RateHistory',{effectiveDate:start,ratePct:number(v.rate,'initial rate',0,100)}));
      return jobs;
    }
    case 'original':return [cfg('originalSanctionedAmount',number(v.amount,'original amount',1)),cfg('originalRatePct',number(v.rate,'original rate',0,100)),cfg('originalTenureMonths',term()),cfg('originalFirstEmiDate',needDate(v.first,'first EMI date'))];
    case 'plan':return [cfg('monthlyBudget',number(v.budget,'monthly reference budget',1)),cfg('assumedReturnPct',number(v.ret,'assumed return',-99,100)),add('PlanSplit',{effectiveDate:needDate(v.date,'effective date'),prepaymentTarget:number(v.pre,'planned prepayment',0,Infinity,false),sip:number(v.sip,'MF target',0,Infinity,false),etf:number(v.etf,'ETF target',0,Infinity,false)})];
    case 'draw': {
      const d=needDate(v.date,'disbursement date',true), amount=number(v.amount,'disbursement amount',.01);
      if(!W.valid(raw.config.startDate))throw Error('Save your live loan setup in Settings first.');
      if(d<raw.config.startDate)throw Error('Disbursement is before the saved loan start.');
      if(same('Disbursements',x=>x.date===d&&+x.amount===amount))throw Error('This disbursement appears to be recorded already.');
      return [add('Disbursements',{date:d,amount})];
    }
    case 'rate': {
      const d=needDate(v.date,'effective date',true), ratePct=number(v.rate,'annual rate',0,100);
      if(same('RateHistory',x=>x.effectiveDate===d&&+x.ratePct===ratePct))throw Error('That rate is already recorded on this date.');
      return [add('RateHistory',{effectiveDate:d,ratePct})];
    }
    case 'fund': {
      const name=v.name.trim();if(!name)throw Error('Enter the fund name.');
      if(same('Funds',x=>String(x.name).trim().toLowerCase()===name.toLowerCase()&&x.type===v.type))throw Error('That fund is already listed.');
      return [add('Funds',{name,type:v.type,assetClass:v.assetClass,active:true})];
    }
    case 'price':return [add('Prices',{date:needDate(v.date,'price date',true),fundId:v.fund,price:number(v.price,'price',.00000001),source:'manual'})];
    case 'monthly': {
      const jobs=[],amount=number(v.paid,'scheduled amount paid',0,Infinity,false),pre=number(v.pre,'extra principal',0,Infinity,false);
      if(amount||pre){
        const d=needDate(v.date,'payment date',true);
        if(!raw.Disbursements.some(x=>W.valid(x.date)&&x.date<=d&&+x.amount>0))throw Error('Log the disbursement before recording a loan payment.');
        if(amount){
          if(same('LoanTxns',x=>W.month(x.date)===W.month(d)&&tm().includes(x.type)))
            throw Error('A scheduled payment is already logged for this month. Leave the scheduled amount blank to add only investments or a prepayment.');
          let split={};
          if(v.interest!==''||v.principal!==''){
            if(v.type==='InterestOnly')throw Error('For interest only, leave the optional EMI split blank.');
            const interest=number(v.interest,'interest within EMI'), principal=number(v.principal,'principal within EMI');
            if(Math.abs(interest+principal-amount)>.010001)throw Error('Interest plus principal must equal the amount paid.');
            split={interest,principal};
          }
          jobs.push(add('LoanTxns',{date:d,type:v.type,amount,...split}));
        }
        if(pre){
          if(same('LoanTxns',x=>x.date===d&&x.type==='Prepayment'&&+x.amount===pre))throw Error('This prepayment appears to be recorded already.');
          jobs.push(add('LoanTxns',{date:d,type:'Prepayment',amount:pre,principal:pre}));
        }
      }
      funds().forEach((f,i)=>{
        const a=number(v[`amount${i}`],`amount for ${f.name}`,0,Infinity,false);
        if(!a)return;
        const d=needDate(v.invDate,'investment date',true), nav=number(v[`nav${i}`],`transaction price for ${f.name}`,.00000001);
        const units=v[`units${i}`]===''?'':number(v[`units${i}`],`units for ${f.name}`,.00000001);
        if(same('InvTxns',x=>x.date===d&&x.fundId===f.id&&+x.amount===a&&+x.nav===nav))throw Error(`A matching purchase for ${f.name} is already recorded.`);
        jobs.push(add('InvTxns',{date:d,fundId:f.id,type:f.type==='ETF'?'Buy':'SIP',amount:a,nav,units}));
      });
      if(!jobs.length)throw Error('Enter at least one actual payment or purchase.');
      return jobs;
    }
    default:throw Error('Unknown form.');
  }
}
function showComparison(v){
  const b=W.build(raw,today()),a=W.build(raw,today(),{prepay:+v.pre,rate:v.rate===''?null:+v.rate,draw:+v.draw});
  const row=(x,extra)=>[rs(x.monthly==null?null:x.monthly+extra),esc(x.closure||'—'),rs(x.closure?x.interest:null),esc(x.status||'Estimate')];
  const months=a.closure&&b.closure?W.index(W.month(b.closure))-W.index(W.month(a.closure)):null;
  $('comparison').innerHTML=comparisonResult(row(b,0),row(a,+v.pre),difference(a,b),months,v);
}
function scenarioValues(f){
  const v=Object.fromEntries(new FormData(f));
  return {pre:number(v.pre,'extra principal'),rate:v.rate===''?'':number(v.rate,'rate',0,100),draw:v.draw===''?'':number(v.draw,'tranche')};
}
$('view').addEventListener('invalid',e=>{say(e.target.validationMessage||'Check the highlighted field.',true);},true);
$('view').addEventListener('submit',async e=>{
  e.preventDefault();
  if(busy)return;
  const f=e.target, action=f.dataset.action, button=f.querySelector('[type=submit]');
  if(action==='compare'){
    try{scenario=scenarioValues(f);showComparison(scenario);say('');}catch(err){say(err.message,true);}
    return;
  }
  if(!Auth.isSignedIn()){session=false;layout();say('Session expired. Sign in again. No changes were submitted.',true);return;}
  if(uncertain){say('Refresh and check your entries before trying another save.',true);return;}
  let jobs;
  try{jobs=entries(action,Object.fromEntries(new FormData(f)));}catch(err){say(err.message,true);return;}
  busy=true;button.disabled=true;say('Saving…');
  try{
    try{await batch(jobs);}catch(err){
      if(err instanceof TypeError){uncertain=true;say('Save could not be verified. Refresh and check the Sheet before you retry.',true);}
      else say(`Save failed: ${err.message} Check recent entries before retrying if the connection dropped.`,true);
      return;
    }
    try{await load();render();say('Saved. Dashboard data is up to date.');}
    catch(err){uncertain=true;f.reset();say(`Saved, but the dashboard could not reload: ${err.message} Use Refresh; don’t submit again.`,true);}
  }finally{busy=false;button.disabled=false;}
});
$('view').addEventListener('input',e=>{
  const f=e.target.closest('form');if(!f)return;
  if(f.dataset.action==='monthly'&&e.target.name==='date')estimate();
  if(f.dataset.action==='rate')ratePreview(f);
  if(e.target.id==='pre-slider'){
    f.elements.pre.value=e.target.value;
    try{scenario=scenarioValues(f);showComparison(scenario);}catch(err){say(err.message,true);}
  }
});
$('view').addEventListener('click',e=>{
  const a=e.target.dataset.scenario;if(!a||busy)return;
  scenario=a==='zero'?{pre:0,rate:'',draw:''}:null;render();
});
$('nav').addEventListener('click',e=>selectTab(e.target.dataset.tab));
$('quick').onclick=()=>selectTab('quick');
$('connect').onsubmit=e=>{e.preventDefault();reconnect(true);};
$('refresh').onclick=async()=>{
  if(busy)return;
  if(!Auth.isSignedIn()){session=false;layout();say('Session expired. Sign in again; your Sheet ID is still saved.',true);return;}
  await reconnect(false);
};
$('logout').onclick=()=>{if(busy)return;Auth.signOut();raw=null;session=false;scenario=null;$('view').replaceChildren();layout();say('Signed out.');};
$('sid').value=Sheets.getId()||'';
const initial=location.hash.slice(1);
if(Object.hasOwn(screens,initial))view=initial;
layout();
if(Sheets.getId()&&Auth.isSignedIn())reconnect(false);
})();
