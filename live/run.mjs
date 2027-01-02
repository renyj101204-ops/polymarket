// 云端/本机定时跑：扫大单 + 刷新价格 + 刷新行情，写出 live.json
// 用法：node run.mjs <index.html> <输出 live.json> [上一份 live.json 的网址或路径]
import fs from 'fs';
import './scan_core.js';
const [,,html,out,prevSrc]=process.argv,{scan,get,pool,chunk,GAMMA}=globalThis.PMScan;
let prev={};
try{prev=!prevSrc?{}:/^https?:/.test(prevSrc)?await get(prevSrc+'?t='+Date.now(),2):JSON.parse(fs.readFileSync(prevSrc))}catch(e){console.log('没有上一份数据，从头开始',e.message)}
const now=Date.now()/1e3,res={updated:Math.round(now)};
const cache=prev.cache&&prev.cacheAt>now-43200?prev.cache:{};
try{
  const r=await scan({min:1000,pages:25,lookups:500,cache,known:{...(prev.known||{})}});
  const ok={};for(const[s,v]of Object.entries(r.known))ok[s]=v.ok?v:{ok:false};
  const used=new Set(r.alerts.map(a=>a.w));
  Object.assign(res,{scanAt:r.updated,alerts:r.alerts,hot:r.hot,scanned:r.scanned,total:r.total,full:r.full,failed:r.failed,known:Object.fromEntries(Object.entries(ok).slice(-900)),cache:r.cache,cacheAt:Object.keys(cache).length&&prev.cacheAt>now-43200?prev.cacheAt:Math.round(now)});
}catch(e){console.log('扫描失败',e.message);Object.assign(res,{scanAt:prev.scanAt||0,alerts:prev.alerts||[],scanned:prev.scanned,total:prev.total,known:prev.known,cache,cacheAt:prev.cacheAt,err:String(e.message).slice(0,120)})}
// 看板里所有盘口的最新价
try{
  const h=fs.readFileSync(html,'utf8'),i=h.indexOf('const D=')+8,e=h.indexOf('\n',i),D=JSON.parse(h.slice(i,e).replace(/;\s*$/,''));
  const px={},vol={};
  await pool(chunk(D.events.map(x=>x.s),15),5,async c=>{const r=await get(`${GAMMA}/events/keyset?limit=100&`+c.map(s=>'slug='+encodeURIComponent(s)).join('&'));
    for(const ev of r.events||[]){vol[ev.slug]=Math.round(+ev.volume||0);for(const m of ev.markets||[]){try{px[m.id]=+(+JSON.parse(m.outcomePrices)[0]).toFixed(4)}catch(e){}}}});
  const need=new Set([...Object.keys(D.cur),...D.events.flatMap(x=>x.m.map(m=>m[3]))]);
  res.px=Object.fromEntries(Object.entries(px).filter(([k])=>need.has(k)));res.vol=vol;res.pxAt=Math.round(now);res.day=D.date;
}catch(e){console.log('价格刷新失败',e.message);res.px=prev.px;res.vol=prev.vol;res.pxAt=prev.pxAt;res.day=prev.day}
res.quotes={...(prev.quotes||{})};
for(const s of['CNY=X','CL=F','BZ=F'])try{
  const r=await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?range=10d&interval=1d`,{headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(15000)});
  const d=(await r.json()).chart.result[0],c=d.indicators.quote[0].close.filter(x=>x);
  res.quotes[s]={price:d.meta.regularMarketPrice,prev:c.at(-2),t:d.meta.regularMarketTime}}catch(e){console.log('行情失败',s,e.message)}
fs.writeFileSync(out,JSON.stringify(res));
const A=res.alerts||[];console.log(new Date().toISOString(),'警示',A.length,'红',A.filter(a=>a.lv===3).length,'扫描',res.scanned,'价格',Object.keys(res.px||{}).length,'字节',fs.statSync(out).size,'查账户失败',res.failed);
