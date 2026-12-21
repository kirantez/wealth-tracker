(() => {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const money = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2,minimumFractionDigits:0});
const rs = x => Number.isFinite(x) ? money.format(x) : '—';
const compact = x => !Number.isFinite(x) ? '—' : Math.abs(x)>=1e7 ? `${x<0?'−':''}₹${(Math.abs(x)/1e7).toFixed(2)} Cr` : Math.abs(x)>=1e5 ? `${x<0?'−':''}₹${(Math.abs(x)/1e5).toFixed(2)} L` : rs(x);
const pct = x => Number.isFinite(x) ? `${x.toFixed(2)}%` : '—';
const date = v => LoanEngine.normDate(v);
const mo = v => date(v).slice(0,7);
const value = x => Number(x)||0;
const pages = {
 overview:['Overview','Your home loan and investments, in one view.'],
 loan:['Loan analytics','Compare your EMI-only baseline with your prepayment plan.'],
 invest:['Investment analytics','Track what you contributed, what you hold, and what it’s worth.'],
 monthly:['Monthly review','Compare logged payments and investments with your monthly plan.'],
 scenarios:['Scenarios','Explore how optional prepayments change your forecast. Nothing is saved.']
};
let page='overview', c, raw, demo=false, ready=false, busy=false, saving=false, pending=null, funds=[], whatIf=null;
const status = text => $('status').textContent=text;
function line(a,b){return `<div class="line"><span>${esc(a)}</span><strong>${esc(b)}</strong></div>`;}
function empty(t){return `<p class="empty">${esc(t)}</p>`;}
function panel(title,body,note=''){return `<article class="panel"><div class="section-head"><h2>${esc(title)}</h2></div>${body}${note?`<p><small>${esc(note)}</small></p>`:''}</article>`;}
function table(head, rows, msg='No entries yet.'){
 return rows.length ? `<div class="scroll" tabindex="0" aria-label="${esc(head[0])} table"><table><thead><tr>${head.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map((x,i)=>i?`<td>${esc(x)}</td>`:`<th scope="row">${esc(x)}</th>`).join('')}</tr>`).join('')}</tbody></table></div>` : empty(msg);
}
const loan = () => c.loan?.status==='OK' ? c.loan : null;
const holding = () => c.inv?.totals ?? null;
const monthlyInvest = () => value(c.plannedSip)+value(c.plannedEtf);
const portfolioIncomplete = () => c.inv?.funds?.some(f=>f.units<0 || f.units>0 && f.price==null) || c.inv?.warnings?.some(w=>w.includes('Units not counted')||w.includes('is not in Funds'));
function project(end,rate=c.returnPct){
 if(!end || !holding() || portfolioIncomplete() || !Number.isFinite(rate))return null;
 const months=InvestEngine.monthsUntil(end,c.asOf);
 return InvestEngine.project(holding().value,monthlyInvest(),rate,months);
}
function chart(series,labels,description){
 if(!labels.length || !series.some(s=>s.data.some(Number.isFinite)))return empty('No data to chart yet.');
 const W=550,H=190,l=72,r=15,t=15,b=33;
 const nums=series.flatMap(s=>s.data).filter(Number.isFinite);
 const max=Math.max(1,...nums),min=Math.min(0,...nums);
 const X=i=>l+i*(W-l-r)/Math.max(1,labels.length-1);
 const Y=n=>t+(max-n)/(max-min)*(H-t-b);
 const grid=[0,.25,.5,.75,1].map(f=>{const n=min+f*(max-min),y=Y(n);return `<line x1="${l}" x2="${W-r}" y1="${y}" y2="${y}" stroke="#304159"/><text x="${l-7}" y="${y+4}" text-anchor="end">${esc(compact(n))}</text>`;}).join('');
 const ends=[...new Set([0,Math.floor((labels.length-1)/2),labels.length-1])].map(i=>`<text x="${X(i)}" y="${H-7}" text-anchor="${i===0?'start':i===labels.length-1?'end':'middle'}">${esc(labels[i])}</text>`).join('');
 const plots=series.map(s=>{
   let path='',run=false;
   const dots=[];
   s.data.forEach((n,i)=>{if(!Number.isFinite(n)){run=false;return;}
     const x=X(i).toFixed(1),y=Y(n).toFixed(1);
     if(!run)dots.push(`<circle cx="${x}" cy="${y}" r="2.5" fill="${s.color}"/>`);
     path+=`${run?'L':'M'}${x},${y}`;run=true;});
   return `<path d="${path}" fill="none" stroke="${s.color}" stroke-width="2.5" ${s.dash?'stroke-dasharray="6 5"':''}/>${dots.join('')}`;
 }).join('');
 return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(description)}"><g fill="#b4c4d9" font-size="12">${grid}${ends}</g>${plots}</svg><div class="legend">${series.map(s=>`<span><b style="color:${s.color}">${s.dash?'┄':'━'}</b>${esc(s.name)}</span>`).join('')}</div>`;
}
function overview(){
 const L=loan(),S=L?.summary,T=holding(),end=S?.actual?.closure,F=project(end),base=project(S?.contractual?.closure);
 const outstanding=S?.outstandingNow ?? (c.loan?.status==='NO_DISBURSEMENT'||(!raw.disbursements.some(x=>date(x.date)&&date(x.date)<=c.asOf&&value(x.amount)>0))?0:null);
 const net=T&&outstanding!=null&&!portfolioIncomplete()?T.value-outstanding:null;
 const metric=(heading,amount,sub,style='')=>`<article class="metric"><div class="eyebrow">${esc(heading)}</div><strong class="${style}">${esc(amount)}</strong><div class="sub">${esc(sub)}</div></article>`;
 const rows=L?.rows??[], split=rows.findIndex(r=>r.status==='projected');
 const graph=chart([
  {name:'EMI-only baseline',data:rows.map(r=>r.balanceC),color:'#a5b5cc',dash:true},
  {name:'Recorded balance',data:rows.map(r=>r.due<=c.asOf&&r.status==='actual'?r.balanceA:null),color:'#8cebd3'},
  {name:'Planned balance',data:rows.map((r,i)=>split>=0&&i>=split-1?r.balanceA:null),color:'#8cebd3',dash:true}
 ],rows.map(r=>r.month),'Loan balance by month');
 const n=base?.months??F?.months;
 const growth=n!=null?chart([
  {name:'Projected value',data:InvestEngine.series(T.value,monthlyInvest(),c.returnPct,n),color:'#c5b7ff',dash:true},
  {name:'Starting value + future contributions',data:Array.from({length:n+1},(_,i)=>T.value+i*monthlyInvest()),color:'#a5b5cc',dash:true}
 ],Array.from({length:n+1},(_,i)=>`${i} mo`),'Estimated investment growth from the valuation date'):empty('Add a loan schedule and investment assumptions to see a forecast.');
 return `<div class="stack"><div class="metrics">${metric('Loan outstanding',compact(outstanding),end?`Projected closure · ${end}`:'Projected closure · not available','mint')}${metric('Investment portfolio',portfolioIncomplete()?'Incomplete':compact(T?.value),F?`Estimated corpus at closure · ${compact(F.futureValue)}`:'Corpus at closure · not available','violet')}${metric('Net position',compact(net),'Current investment value minus outstanding loan')}</div><div class="columns">${panel('Loan runway',graph+line('EMI-only baseline ends',S?.contractual?.closure??'—')+line('Projected interest saved',rs(S?.interestSaved)),'Uses recorded draws only. Loan estimates use monthly interest.')}${panel('Corpus outlook',growth+line('Planned MF + ETF / month',rs(monthlyInvest()))+line('Assumed annual rate',pct(c.returnPct))+line('At EMI-only end date',compact(base?.futureValue)),'One return assumption for MF and ETF. No step-ups or reinvested EMI. Estimates are not guaranteed.')}</div></div>`;
}
function loanPage(){
 const L=loan(); if(!L)return panel('Loan schedule',empty(c.loanError||'No disbursement yet.'));
 return panel('Monthly amortisation',table(['Month','Rate','Scheduled due','Interest model','EMI principal','Extra principal','Balance','Status'],L.rows.map(r=>[r.month,pct(r.rate),rs(r.emi),rs(r.interestA),rs(r.emiPrincipalA),rs(r.prepaymentA),rs(r.balanceA),r.status==='actual'?'Logged · split estimated':r.status])),'The lender statement is the source of truth. Modelled interest is not a statement posting.');
}
function investPage(){
 const F=c.inv?.funds??[],T=holding();
 return `<div class="stack">${panel('Portfolio performance',line('Gross contributions',rs(T?.bought))+line('Sale proceeds',rs(T?.sold))+line('Gain / loss',portfolioIncomplete()?'—':rs(T?.gain))+line('Portfolio XIRR',portfolioIncomplete()?'—':pct(T?.xirrPct)),T?.shortPeriod&&T.xirrPct!=null?'Under one year: annualised returns can be misleading.':'Values use the available dated manual prices or the transaction-price fallback.')}${panel('Holdings',table(['Fund / ETF','Units','Value','Price date','XIRR'],F.map(f=>[f.name,f.units,f.units>0&&f.price==null?'Unpriced':rs(f.value),f.priceDate||(f.priceSource==='lastTxnNav'?'Transaction price':'—'),f.units>0&&f.price==null?'—':pct(f.xirrPct)])))}${panel('Asset allocation',table(['Asset class','Value','Weight'],Object.entries(c.inv?.allocation??{}).map(([k,v])=>[k,rs(v.value),pct(v.pct)])),portfolioIncomplete()?'Partial allocation; some holdings could not be valued.':'Based on current marks.')}</div>`;
}
function planAt(d){return raw.planSplit.map(x=>({...x,d:date(x.effectiveDate)})).filter(x=>x.d&&x.d<=d).sort((a,b)=>a.d.localeCompare(b.d)).pop();}
function monthly(){
 const cur=mo(c.asOf), dates=x=>date(x.date)&&date(x.date)<=c.asOf;
 const lt=raw.loanTxns.filter(dates), it=raw.invTxns.filter(dates);
 const lr=(loan()?.rows??[]).filter(x=>x.month<=cur);
 const months=[...new Set([cur,...lr.map(x=>x.month),...lt.map(x=>mo(x.date)),...it.map(x=>mo(x.date))])].sort().reverse();
 return panel('Monthly allocation',table(['Month','Scheduled due','Loan payment logged','Extra principal','MF / ETF buys','Total logged','Planned total','EMI status'],months.map(m=>{
  const r=lr.find(x=>x.month===m), due=r&&r.status!=='closed'?r.emi:null;
  const p=planAt(m===cur?c.asOf:`${m}-31`);
  const sum=(list,types)=>list.filter(x=>mo(x.date)===m&&types.includes(x.type)).reduce((s,x)=>s+value(x.amount),0);
  const paid=sum(lt,['EMI','InterestOnly']), extra=sum(lt,['Prepayment']), inv=sum(it,['SIP','Lumpsum','Buy']);
  const planned=p ? (due??0)+value(p.prepaymentTarget)+value(p.sip)+value(p.etf) : null;
  const label=due==null||due<=0?'No scheduled payment shown':paid>=due-.01?'Logged at target':paid>0?'Logged below estimate':r.due>c.asOf?'Pending':'Not logged';
  return [m,rs(due),rs(paid),rs(extra),rs(inv),rs(paid+extra+inv),rs(planned),label];
 })),`Reference budget: ${rs(c.budget)}. Prepayments and investments are optional. “Not logged” does not mean the lender missed a payment.`);
}
function scenarios(){
 const L=loan(); if(!L)return panel('Prepayment what-if',empty('Add a disbursement and a rate to model prepayments.'));
 const result = x => LoanEngine.build({...c.loanInput,asOf:c.asOf,plannedPrepayment:x}).summary;
 const selected=whatIf??value(c.plannedPrepayment);
 const amounts=[...new Set([0,value(c.plannedPrepayment),selected])].sort((a,b)=>a-b);
 const rows=amounts.map(x=>{const s=result(x);return [rs(x),s.actual?.closure??'—',rs(s.actual?.totalInterest),compact(project(s.actual?.closure)?.futureValue)];});
 return panel('Prepayment what-if',`<form id="scenarioForm"><label for="scenarioAmount">Simulated monthly prepayment (₹)</label><div class="actions"><input style="max-width:15rem" id="scenarioAmount" type="number" required min="0" step="0.01" value="${selected}"><button type="submit">Compare</button></div></form>`+table(['Extra / month','Closure','Total interest','Corpus at closure'],rows)+`<p><small>Saved plan: ${esc(rs(c.plannedPrepayment))} extra / month. Corpus at different closure dates uses different investment horizons.</small></p>`,'The zero-extra scenario keeps past logged prepayments. It is not the historical EMI-only baseline.');
}
function paint(){
 $('title').textContent=pages[page][0];$('subtitle').textContent=pages[page][1];
 document.querySelectorAll('[data-page]').forEach(b=>{if(b.dataset.page===page)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
 if(!c){$('content').replaceChildren();return;}
 try{
  let html=({overview,loan:loanPage,invest:investPage,monthly,scenarios})[page]();
  const notices=[c.loanError,c.invError,...(c.warnings??[]),...((c.missing??[]).length?[`Missing setup: ${c.missing.join(', ')}`]:[])].filter(Boolean);
  if(c.loan?.rows?.some(r=>r.status==='unrecorded'))html=`<p class="panel warn">Some past loan payments are not logged. Record them before relying on the closure and interest estimates.</p>`+html;
  if(notices.length)html+=`<details class="panel"><summary>Data notes (${notices.length})</summary><ul>${notices.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></details>`;
  $('content').innerHTML=html;
 }catch(e){$('content').innerHTML=panel('Analytics unavailable',empty(e.message));}
}
function controls(){
 $('connect').disabled=!ready||busy;
 $('refresh').hidden=!c||demo;$('refresh').disabled=busy;
 $('logout').hidden=!c||demo;$('logout').disabled=busy;
 $('add').disabled=!c||demo||busy;
}
async function sync(authorize=false){
 if(busy)return;
 busy=true;controls();status('Loading private Sheet…');
 try{
  if(authorize) await Auth.getToken();
  const s=await Store.refresh();
  if(s.error||!s.loaded)throw new Error(s.error||'No data returned');
  c=s.computed;raw=s.raw;demo=false;$('connectPanel').hidden=true;
  status(`Private Sheet · Updated ${s.loadedAt.toLocaleTimeString()} · As of ${c.asOf}`);paint();
 }catch(e){status(`Could not load data: ${e.message}. ${c&&!demo?'Showing the last successful view.':'Check the Sheet ID and use the owner account.'}`);}
 finally{busy=false;controls();}
}
function sample(){
 if(busy || (c&&!demo))return;
 const asOf='2030-01-31';
 raw={disbursements:[{date:'2030-01-01',amount:4000000}],rateHistory:[{effectiveDate:'2030-01-01',ratePct:7.3}],emiHistory:[],loanTxns:[{date:'2030-01-05',type:'EMI',amount:31736.33},{date:'2030-01-12',type:'Prepayment',amount:15000}],planSplit:[{effectiveDate:'2030-01-01',prepaymentTarget:15000,sip:25000,etf:5000}],funds:[{id:'demo-mf',name:'Sample index fund',type:'MF',assetClass:'Equity'}],invTxns:[{date:'2030-01-12',fundId:'demo-mf',amount:25000,nav:100,type:'SIP'}],prices:[{date:asOf,fundId:'demo-mf',price:102}]};
 const loanInput=LoanEngine.fromSheets({...raw,config:{startDate:'2030-01-01',emiDay:5,tenureMonths:240,sanctionedAmount:8000000},plannedPrepayment:15000});
 c={loan:LoanEngine.build({...loanInput,asOf}),loanInput,inv:InvestEngine.analyze({...InvestEngine.fromSheets(raw),asOf}),asOf,plannedPrepayment:15000,plannedSip:25000,plannedEtf:5000,returnPct:10,budget:100000};
 demo=true;status('Preview mode · Fictional data · Nothing is written to Google Sheets');controls();paint();
}

const formNumber=(id,label,step)=>`<label for="${id}">${label}</label><input id="${id}" type="number" min="0" step="${step}" inputmode="decimal" placeholder="Leave blank to skip">`;
function openQuick(){
 if(!c||demo||busy||saving)return;
 if(pending){
  $('quick').showModal();return;
 }
 funds=raw.funds.filter(f=>f.id&&String(f.active).toLowerCase()!=='false'&&(f.type==='MF'||f.type==='ETF'));
 $('fields').innerHTML=`<label for="when">Transaction date</label><input id="when" type="date" required value="${esc(c.asOf)}" max="${esc(c.asOf)}"><p>Use the actual date. If transactions happened on different dates, save them separately.</p>
 <fieldset><legend>Home loan</legend><p id="suggest">Select a date to see the estimate.</p>${formNumber('scheduled','Scheduled payment actually paid (₹)','0.01')}${formNumber('extra','Extra principal paid (₹)','0.01')}</fieldset>
 <fieldset><legend>Mutual funds &amp; ETFs</legend>${funds.length?funds.map((f,i)=>`<fieldset><legend>${esc(f.name)} · ${esc(f.type)}</legend>${formNumber('amount'+i,'Amount actually invested (₹)','0.01')}${formNumber('price'+i,'Execution NAV / price per unit','any')}</fieldset>`).join(''):'<p>No active funds. Use Other entries &amp; settings to add one.</p>'}<p>Enter the execution price, not the latest quote. It will not overwrite your manual valuation prices.</p></fieldset>`;
 $('saveMsg').textContent='';$('save').disabled=false;
 $('quick').showModal();suggest();
}
function suggest(){
 const d=$('when')?.value;
 const r=loan()?.rows?.find(r=>r.month===mo(d));
 const logged=raw.loanTxns.some(t=>mo(t.date)===mo(d)&&['EMI','InterestOnly'].includes(t.type));
 $('suggest').textContent=logged?'A scheduled payment is already logged this month. Use Other entries for a separate payment.':r&&r.status!=='closed'?`Estimated ${r.interestOnly?'interest-only payment':'EMI'}: ${rs(r.interestOnly?r.interestA:r.emi)} at ${pct(r.rate)}. Enter only what you actually paid.`:'No scheduled amount available for this month.';
}
const layouts={
 LoanTxns:['id','date','type','amount','interest','principal','balanceAfter','note'],
 InvTxns:['id','date','fundId','type','amount','nav','units','note']
};
const cell=x=>x==null?{}:{userEnteredValue:typeof x==='number'?{numberValue:x}:{stringValue:String(x)}};
const sourceRow=r=>({values:r.map(cell)});
function jobs(){
 const d=$('when').value, m=mo(d), n=id=>$(id).value===''?0:Number($(id).value);
 if(!d||d>c.asOf)throw new Error('Choose today or a past date.');
 const emi=n('scheduled'),extra=n('extra'), L=loan();
 const r=L?.rows?.find(r=>r.month===m);
 const groups={LoanTxns:[],InvTxns:[]};
 if((emi||extra)&&!raw.disbursements.some(x=>date(x.date)&&date(x.date)<=d&&value(x.amount)>0))throw new Error('Record a disbursement dated on or before the payment first.');
 if(emi&&(!r||r.status==='closed'))throw new Error('No schedule for that date. Check settings, or log the payment type explicitly in Other entries.');
 if(emi)groups.LoanTxns.push([crypto.randomUUID(),d,r.interestOnly?'InterestOnly':'EMI',emi,null,null,null,'Monthly Quick Add']);
 if(extra)groups.LoanTxns.push([crypto.randomUUID(),d,'Prepayment',extra,null,extra,null,'Monthly Quick Add']);
 for(const [i,f] of funds.entries()){
  const amt=n('amount'+i), price=n('price'+i);
  if(!amt){if(price)throw new Error(`Enter an amount for ${f.name}, or clear its price.`);continue;}
  if(!(price>0))throw new Error(`Enter the execution NAV / price for ${f.name}.`);
  groups.InvTxns.push([crypto.randomUUID(),d,f.id,f.type==='ETF'?'Buy':'SIP',amt,price,null,'Monthly Quick Add']);
 }
 return Object.entries(groups).filter(([,rows])=>rows.length);
}
async function readLedger(tabs){
 const query=tabs.map(name=>'ranges='+encodeURIComponent(name)).join('&');
 const d=await Sheets.api(`/values:batchGet?${query}&valueRenderOption=UNFORMATTED_VALUE`);
 return Object.fromEntries(tabs.map((t,i)=>[t,d.valueRanges[i].values??[]]));
}
function requireLayout(tab,rows){
 if(!layouts[tab].every((name,i)=>rows[0]?.[i]===name))throw new Error(`Unexpected ${tab} columns. Check its header before saving.`);
}
function checkDuplicates(groups, ledger){
 for(const [tab,rows] of groups){
  requireLayout(tab,ledger[tab]);
  const prior=ledger[tab].slice(1);
  for(const r of rows){
   const dupe=tab==='LoanTxns'?
    prior.some(x=>r[2]==='Prepayment'?date(x[1])===r[1]&&x[2]===r[2]&&value(x[3])===r[3]:mo(x[1])===mo(r[1])&&['EMI','InterestOnly'].includes(x[2])):
    prior.some(x=>date(x[1])===r[1]&&x[2]===r[2]&&value(x[4])===r[4]&&value(x[5])===r[5]);
   if(dupe)throw new Error(`A matching ${tab==='LoanTxns'?r[2]:'investment'} is already logged. Review the Sheet before adding another.`);
  }
 }
}
function saveControls(){
 $('save').disabled=saving||!!pending;
 $('checkSave').hidden=!pending;$('checkSave').disabled=saving;
 $('close').disabled=saving;
}
async function save(e){
 e.preventDefault();if(saving||pending||demo)return;
 saving=true;saveControls();$('saveMsg').textContent='Checking the ledger…';
 try{
  const groups=jobs();
  if(!groups.length)throw new Error('Enter at least one amount you actually paid or invested.');
  const tabs=groups.map(([t])=>t);
  await Auth.getToken();
  const [meta,ledger]=await Promise.all([Sheets.api('?fields=sheets.properties(sheetId,title)'),readLedger(tabs)]);
  checkDuplicates(groups,ledger);
  const requests=groups.map(([tab,rows])=>{
   const sheetId=meta.sheets.find(s=>s.properties.title===tab)?.properties.sheetId;
   if(sheetId==null)throw new Error(`Missing tab: ${tab}`);
   return {appendCells:{sheetId,rows:rows.map(sourceRow),fields:'userEnteredValue'}};
  });
  pending=groups;saveControls();$('saveMsg').textContent='Saving all entries…';
  await Sheets.api(':batchUpdate',{method:'POST',body:JSON.stringify({requests})});
  pending=null;
  $('saveMsg').textContent='Saved. Refreshing dashboard…';
  await sync();$('saveMsg').textContent='Saved. Close this form to review your dashboard.';
  $('fields').querySelectorAll('input[type=number]').forEach(x=>x.value='');
 }catch(err){
  $('saveMsg').textContent=pending?`The save was not confirmed (${err.message}). Check save status before retrying.`:err.message;
 }finally{saving=false;saveControls();}
}
async function verify(){
 if(!pending||saving)return;
 saving=true;saveControls();
 try{
  await Auth.getToken();
  const data=await readLedger(pending.map(([t])=>t));
  const found=pending.flatMap(([t,rows])=>rows.map(r=>data[t].slice(1).some(x=>x[0]===r[0])));
  if(found.every(Boolean)){
   pending=null;$('fields').querySelectorAll('input[type=number]').forEach(x=>x.value='');
   await sync();$('saveMsg').textContent='Save confirmed in the Sheet.';
  }else{
   $('saveMsg').textContent='Could not confirm all entries. Refresh the ledger and inspect the Sheet before entering these again. This form will not retry automatically.';
  }
 }catch(e){$('saveMsg').textContent=`Could not check save status: ${e.message}`;}
 finally{saving=false;saveControls();}
}
$('nav').addEventListener('click',e=>{const key=e.target.closest('[data-page]')?.dataset.page;if(pages[key]){page=key;paint();}});
$('content').addEventListener('submit',e=>{
 if(e.target.id!=='scenarioForm')return;e.preventDefault();whatIf=$('scenarioAmount').valueAsNumber;paint();$('scenarioAmount')?.focus();
});
$('connectForm').addEventListener('submit',e=>{
 e.preventDefault();const id=$('sheet').value.trim();
 if(!/^[\w-]+$/.test(id)){status('Paste only the Sheet ID, not the full URL.');return;}
 Sheets.setId(id);sync(true);
});
$('refresh').onclick=()=>sync(true);
$('preview').onclick=sample;
$('logout').onclick=()=>{Auth.signOut();location.reload();};
$('add').onclick=openQuick;$('close').onclick=()=>$('quick').close();
$('quick').addEventListener('cancel',e=>{if(saving)e.preventDefault();});
$('fields').addEventListener('input',e=>{if(e.target.id==='when')suggest();});
$('quickForm').addEventListener('submit',save);$('checkSave').onclick=verify;
$('sheet').value=Sheets.getId()||'';
paint();controls();
const gis=document.createElement('script');
gis.src='https://accounts.google.com/gsi/client';gis.async=true;
gis.onload=()=>{try{Auth.init();ready=true;controls();}catch(e){status(`Google sign-in could not start: ${e.message}`);}};
gis.onerror=()=>status('Google sign-in script could not load. Preview is still available.');
document.head.append(gis);
})();
