// Sends last month's Family Wallet report to Father by email.
// Runs on GitHub Actions. Reads the same Firebase data the app uses.
const E=process.env, DIV=10;
const inr=n=>"Rs "+(Number(n||0)/DIV).toLocaleString("en-IN",{maximumFractionDigits:2});
const dec=v=>"stringValue"in v?v.stringValue:"integerValue"in v?Number(v.integerValue):"doubleValue"in v?v.doubleValue:"booleanValue"in v?v.booleanValue:"arrayValue"in v?(v.arrayValue.values||[]).map(dec):"mapValue"in v?decMap(v.mapValue.fields||{}):null;
const decMap=f=>Object.fromEntries(Object.entries(f).map(([k,v])=>[k,dec(v)]));
const sum=(a,f)=>a.reduce((s,x)=>s+(f(x)||0),0);
const ym=t=>{const d=new Date(t);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")};

async function main(){
  const r=await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key="+E.FB_API_KEY,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:E.FAMILY_EMAIL,password:E.FAMILY_PASSWORD,returnSecureToken:true})});
  const a=await r.json();
  if(!a.idToken)throw new Error("Firebase login failed. Check FB_API_KEY, FAMILY_EMAIL, FAMILY_PASSWORD. "+JSON.stringify(a.error||a));
  const get=async col=>{const out=[];let tok="";
    do{const u=`https://firestore.googleapis.com/v1/projects/${E.FB_PROJECT_ID}/databases/(default)/documents/${col}?pageSize=300`+(tok?"&pageToken="+tok:"");
      const j=await (await fetch(u,{headers:{Authorization:"Bearer "+a.idToken}})).json();
      if(j.error)throw new Error("Database read failed: "+JSON.stringify(j.error));
      (j.documents||[]).forEach(d=>out.push({id:d.name.split("/").pop(),...decMap(d.fields||{})}));
      tok=j.nextPageToken||"";}while(tok);
    return out};
  const members=await get("members"),events=await get("events");
  const mem=id=>members.find(m=>m.id===id)||{name:"?"};
  const by=t=>events.filter(e=>e.type===t);
  const rets=t=>t.rets||[];
  const hand=t=>t.amount-(t.spent||0)-sum(rets(t).filter(x=>x.s!=="disputed"),x=>x.amt);
  const owed=b=>b.amount-(b.repaid||0);
  const poolOf=ev=>sum(ev.filter(x=>x.type==="topup"&&x.status==="confirmed"),x=>x.amount)-sum(ev.filter(x=>x.type==="take"),t=>t.amount)+sum(ev.filter(x=>x.type==="take"),t=>sum(rets(t).filter(x=>x.s==="confirmed"),x=>x.amt))+sum(ev.filter(x=>x.type==="carry"),x=>x.amount);
  const pool=poolOf(events);

  let rm=E.MONTH;
  if(!rm){const n=new Date();const p=new Date(n.getFullYear(),n.getMonth()-1,1);rm=ym(p)}
  const label=new Date(rm+"-01T00:00:00").toLocaleDateString("en-IN",{month:"long",year:"numeric"});
  const T=by("take").filter(t=>ym(t.ts)===rm),B=by("borrow").filter(b=>ym(b.ts)===rm);
  const added=sum(by("topup").filter(x=>x.status==="confirmed"&&ym(x.ts)===rm),x=>x.amount);
  const ret=sum(by("take"),t=>sum(rets(t).filter(x=>x.s==="confirmed"&&ym(x.ts)===rm),x=>x.amt));
  const cat={},bs={},ow={};
  T.forEach(t=>cat[t.purpose]=(cat[t.purpose]||0)+(t.spent||0));
  B.forEach(b=>bs[b.source]=(bs[b.source]||0)+b.amount);
  by("borrow").forEach(b=>ow[b.source]=(ow[b.source]||0)+owed(b));
  const L=["Family Wallet report: "+label,"",
   "Money added (confirmed): "+inr(added),"Money taken: "+inr(sum(T,t=>t.amount)),"Spent: "+inr(sum(T,t=>t.spent)),"Returned to pool (confirmed): "+inr(ret),"Pool balance now: "+inr(pool),"","Spent by purpose:"];
  Object.entries(cat).forEach(([k,v])=>L.push("- "+k+": "+inr(v)));if(!Object.keys(cat).length)L.push("- none");
  L.push("","By person (taken / spent / in hand):");
  members.forEach(m=>{const x=T.filter(t=>t.member===m.id);if(x.length)L.push("- "+m.name+": "+inr(sum(x,t=>t.amount))+" / "+inr(sum(x,t=>t.spent))+" / "+inr(sum(x,hand)))});
  L.push("","Borrowed this month:");Object.entries(bs).forEach(([k,v])=>L.push("- "+k+": "+inr(v)));if(!Object.keys(bs).length)L.push("- none");
  L.push("","Still to give back (all time):");let any=false;Object.entries(ow).forEach(([k,v])=>{if(v>0){any=true;L.push("- "+k+": "+inr(v))}});if(!any)L.push("- nothing");
  // ---- which entries may be cleared (only finished business, up to the report month)
  const closed=e=>{
    if(e.type==="carry")return true;
    if(ym(e.ts)>rm)return false;
    if(e.type==="topup")return e.status==="confirmed"||e.status==="cancelled";
    if(e.type==="take")return Math.abs(hand(e))<1e-9&&rets(e).every(x=>x.s!=="pending");
    if(e.type==="request")return e.status==="done";
    if(e.type==="borrow")return owed(e)<=1e-9;
    return false;
  };
  const del=E.DELETE_NOW==="yes"?events.filter(closed):[];
  const delta=poolOf(del);
  if(del.length){
    const kept=events.filter(e=>!del.includes(e));
    if(Math.abs(poolOf([...kept,{type:"carry",amount:delta}])-pool)>1e-6)throw new Error("Safety check failed: pool balance would change. Nothing was sent or deleted.");
    L.push("","Cleared from the app after this report: "+del.filter(e=>e.type!=="carry").length+" finished entries (full list attached as a CSV file).","Pool balance is unchanged at "+inr(pool)+". Still-open items (money in hand, unpaid borrowings, pending confirmations) stay in the app.");
  }
  const q=v=>'"'+String(v??"").replace(/"/g,'""')+'"';
  const csv=["Date,Type,Person,Amount,Purpose or source,Spent,Returned,Status or repaid"].concat(del.filter(e=>e.type!=="carry").sort((a,b)=>a.ts-b.ts).map(e=>[new Date(e.ts).toLocaleDateString("en-IN"),e.type,mem(e.member||e.by||e.from).name,e.amount/DIV,e.purpose||e.source||e.reason||e.note||"",e.type==="take"?(e.spent||0)/DIV:"",e.type==="take"?sum(rets(e),x=>x.amt)/DIV:"",e.type==="borrow"?(e.repaid||0)/DIV:(e.status||"")].map(q).join(","))).join("\n");
  const text=L.join("\n"),subject="Family Wallet report: "+label;
  const father=members.find(m=>m.role==="father"&&m.email);
  const to=father?father.email:E.EMAIL_TO;
  if(!to)throw new Error("No email found. In the app, People tab > Set email next to Father.");
  if(E.DRY_RUN){console.log("TO:",to,"\nSUBJECT:",subject,"\n\n"+text,"\n\nCSV:\n"+csv,"\n\nWOULD DELETE:",del.map(e=>e.type+":"+e.id).join(", "),"\nCARRY DELTA:",delta);return}
  const nm=require("nodemailer");
  await nm.createTransport({service:"gmail",auth:{user:E.SMTP_USER,pass:E.SMTP_PASS}}).sendMail({from:E.SMTP_USER,to,subject,text,attachments:del.length?[{filename:"family-wallet-"+rm+"-cleared-entries.csv",content:csv}]:[]});
  console.log("Report for",label,"sent to",to);
  if(!del.length){console.log(E.DELETE_NOW==="yes"?"Nothing to clear.":"Deleting is OFF. Nothing was deleted.");return}
  // ---- delete, only AFTER the email was sent. Each batch is atomic: carry-forward + deletions together.
  const base=`projects/${E.FB_PROJECT_ID}/databases/(default)/documents/events/`;
  for(let i=0;i<del.length;i+=400){
    const part=del.slice(i,i+400),d=poolOf(part),writes=[];
    if(Math.abs(d)>1e-9)writes.push({update:{name:base+"carry-"+Date.now()+"-"+i,fields:{type:{stringValue:"carry"},amount:{doubleValue:d},ts:{integerValue:String(Date.now())},note:{stringValue:"Carried forward after "+label}}}});
    part.forEach(e=>writes.push({delete:base+e.id}));
    const c=await (await fetch(`https://firestore.googleapis.com/v1/projects/${E.FB_PROJECT_ID}/databases/(default)/documents:commit`,{method:"POST",headers:{Authorization:"Bearer "+a.idToken,"Content-Type":"application/json"},body:JSON.stringify({writes})})).json();
    if(c.error)throw new Error("Delete failed (the email WAS sent): "+JSON.stringify(c.error));
  }
  console.log("Cleared",del.length,"entries. Balance carried forward.");
}
main().catch(e=>{console.error(e.message);process.exit(1)});
