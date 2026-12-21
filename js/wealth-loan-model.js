const WealthLoan = (() => {
  const month = d => String(d || '').slice(0,7);
  const index = m => +m.slice(0,4)*12 + +m.slice(5,7)-1;
  const ym = i => `${Math.floor(i/12)}-${String(i%12+1).padStart(2,'0')}`;
  const valid = d => /^\d{4}-\d\d-\d\d$/.test(d || '') && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;
  const round = n => Math.round(n*100)/100;
  function due(m, day) {
    const last = new Date(Date.UTC(+m.slice(0,4),+m.slice(5,7),0)).getUTCDate();
    return `${m}-${String(Math.min(day,last)).padStart(2,'0')}`;
  }
  function pmt(p, rate, n) {
    const r = rate/1200;
    return n < 1 ? null : r === 0 ? p/n : p*r/(-Math.expm1(-n*Math.log1p(r)));
  }
  function original(c) {
    const n=+c.originalTenureMonths, p=+c.originalSanctionedAmount, r=+c.originalRatePct, d=c.originalFirstEmiDate;
    if (!(p>0 && n>0 && n<=600 && Number.isInteger(n) && c.originalRatePct!=='' && c.originalRatePct!=null && r>=0 && valid(d))) return null;
    const emi=pmt(p,r,n), start=index(month(d));
    let balance=p, interest=0;
    const rows=[{m:ym(start-1),balance}];
    for(let i=0;i<n;i++){
      const charge=balance*r/1200;
      interest+=charge; balance=i===n-1?0:Math.max(0,balance+charge-emi);
      rows.push({m:ym(start+i),balance});
    }
    return {rows,emi,interest,closure:due(ym(start+n-1),+d.slice(8))};
  }
  function build(raw, asOf, opts={}) {
    const c=raw.config, start=c.startDate, n=+c.tenureMonths, day=+c.emiDay;
    const pre=opts.prepay??0, current=index(month(asOf));
    const disb=raw.Disbursements.filter(x=>valid(x.date)&&x.date<=asOf&&+x.amount>0);
    const tx=raw.LoanTxns.filter(x=>valid(x.date)&&x.date<=asOf&&+x.amount>0);
    const rates=raw.RateHistory.filter(x=>valid(x.effectiveDate)&&x.effectiveDate<=asOf&&x.ratePct!==''&&Number(x.ratePct)>=0)
      .slice().sort((a,b)=>a.effectiveDate.localeCompare(b.effectiveDate));
    const planDraw=opts.draw>0?opts.draw:0, next=ym(current+1);
    const drawn=disb.reduce((s,x)=>s+ +x.amount,0);
    if(!drawn && !planDraw) return {drawn,status:'No disbursement yet.'};
    if(!valid(start)||!Number.isInteger(n)||n<1||n>600||!Number.isInteger(day)||day<1||day>31)
      return {drawn,status:'Complete the live loan terms in Settings.'};
    const startIndex=index(month(start)), end=startIndex+n-1;
    if(disb.some(x=>x.date<start)) return {drawn,status:'A disbursement is dated before the loan start. Check Settings.'};
    const rateAt=m=>rates.filter(x=>month(x.effectiveDate)<=m).at(-1)?.ratePct;
    let balance=0, contractual=0, emi=0, lastRate=null, lastIO=false, history=[], warnings=[], interestPaid=0, estimatedSplit=false;
    function step(i, projected, draw, reset) {
      const m=ym(i), date=due(m,day), terms=rateAt(m), liveRate=i>current && reset!=null?reset:terms;
      const startedAfterDue=!projected && balance<=0 && contractual<=0 && draw>0 &&
        !disb.some(x=>month(x.date)===m && x.date<=date);
      balance+=draw; contractual+=draw;
      if(balance<=0 && contractual<=0) return {m,date,balance:0, principal:0, extra:0, interest:0};
      if(liveRate==null) throw new Error(`Add an interest rate effective by ${m}.`);
      const r=+liveRate, io=Boolean(c.interestOnlyUntil && m<=month(c.interestOnlyUntil));
      if(!io && (draw>0 || r!==lastRate || lastIO || !emi) && i<=end) emi=pmt(contractual,r,end-i+1);
      lastRate=r; lastIO=io;
      const interest=round(balance*r/1200), expected=startedAfterDue||date<start?0:io?interest:emi;
      const cc=contractual*r/1200, interestOnlyContractual=io||date<start||startedAfterDue;
      const elapsedPayment=projected||date<=asOf;
      const scheduledRecorded=tx.some(x=>month(x.date)===m&&['EMI','InterestOnly'].includes(x.type));
      if((elapsedPayment||scheduledRecorded) && !interestOnlyContractual) contractual=Math.max(0,contractual-Math.max(0,emi-cc));
      let principal=0, extra=0, paidInterest=0, gap=false;
      if(projected) {
        if(!io && expected<=interest && balance>0 && !pre) throw new Error(`Payment does not cover principal in ${m}. Check the loan terms.`);
        if(!io) principal=Math.min(balance,Math.max(0,expected-interest));
        const alreadyExtra=i===current?tx.filter(x=>month(x.date)===m&&x.type==='Prepayment').reduce((s,x)=>s+ +x.amount,0):0;
        extra=Math.min(balance-principal,Math.max(0,pre-alreadyExtra));
        if(!io && balance+interest-expected<=.01)principal=balance,extra=0;
        paidInterest=interest;
      } else {
        const logged=tx.filter(x=>month(x.date)===m), payments=logged.filter(x=>x.type==='EMI'||x.type==='InterestOnly');
        const paid=payments.reduce((s,x)=>s+ +x.amount,0);
        gap=elapsedPayment&&balance>0&&date>=start&&expected>0&&paid<round(Math.min(expected,balance+interest))-1;
        if(gap) warnings.push(`${m}: scheduled payment is missing or short.`);
        payments.forEach(x=>{
          if(x.type==='InterestOnly') paidInterest+=+x.amount;
          else if(x.principal!==''&&x.principal!=null&&x.interest!==''&&x.interest!=null&&+x.interest>=0&&+x.principal>=0&&Math.abs(+x.principal+ +x.interest- +x.amount)<.02) { principal+=+x.principal; paidInterest+=+x.interest; }
        });
        const unspecified=payments.filter(x=>x.type==='EMI'&&!(x.principal!==''&&x.principal!=null&&x.interest!==''&&x.interest!=null&&+x.interest>=0&&+x.principal>=0&&Math.abs(+x.principal+ +x.interest- +x.amount)<.02))
          .reduce((s,x)=>s+ +x.amount,0);
        if(unspecified){estimatedSplit=true;const part=Math.min(unspecified,Math.max(0,interest-paidInterest));paidInterest+=part;principal+=unspecified-part;}
        extra=logged.filter(x=>x.type==='Prepayment').reduce((s,x)=>s+ +x.amount,0);
        interestPaid+=paidInterest;
      }
      principal=Math.min(balance,principal);extra=Math.min(balance-principal,extra);
      balance=round(balance-principal-extra);
      return {m,date,balance,principal,extra,interest:paidInterest,expected,rate:r,io,gap,draw};
    }
    const origin=Math.max(startIndex,drawn?Math.min(...disb.map(x=>index(month(x.date)))):current+1);
    try {
      for(let i=origin;i<=current;i++){
        const m=ym(i);
        history.push(step(i,false,disb.filter(x=>month(x.date)===m).reduce((s,x)=>s+ +x.amount,0),null));
      }
    }catch(e){return {drawn,status:e.message};}
    const outstanding=balance, recordedMonth=history.at(-1);
    const result={drawn,outstanding,history,interestPaid,estimatedSplit,warnings,currentPayment:recordedMonth?.expected};
    if(warnings.length) return {...result,status:'Forecast paused until missing or short payments are reconciled.'};
    if(!outstanding&&!planDraw) return {...result,status:'No drawn principal remains.'};
    let rows=[], interest=0, closure=null;
    // Reuse this month's scheduled payment if it is still due and not recorded;
    // do not add a second full EMI to a month already recorded.
    const pending=recordedMonth?.date>asOf && (recordedMonth?.expected??0)>0 && !tx.some(x=>month(x.date)===month(asOf)&&['EMI','InterestOnly'].includes(x.type));
    try{
      for(let i=Math.max(startIndex,pending?current:current+1);i<=Math.max(end,current)+600;i++){
        const d=i===current+1 && ym(i)===next?planDraw:0;
        const row=step(i,true,d,opts.rate);
        rows.push(row);interest+=row.interest;
        if(row.balance<=.005 && (!planDraw||i>=current+1)){closure=row.date;break;}
      }
    }catch(e){return {...result,status:e.message};}
    return {...result,rows,interest,closure,monthly:rows.find(x=>x.expected!=null)?.expected??null,prepay:pre,
      status:closure?null:'No payoff within the modeled horizon.'};
  }
  return {build,original,month,index,valid,round};
})();
