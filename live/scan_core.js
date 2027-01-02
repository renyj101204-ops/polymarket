/* 大单 / 异常单识别。网页和云端（live/run.mjs）共用这一份规则。只读 Polymarket 公开接口。 */
(function(g){
const DATA='https://data-api.polymarket.com/v2',GAMMA='https://gamma-api.polymarket.com';
// 门槛（美元）
const R={BIG:50000,WEIRD:5000,MAXP:0.95,NEW_DAYS:7,SLEEP_DAYS:60,LONG:0.2,CLUSTER_N:5,CLUSTER_CASH:10000,MOVE:0.15,MOVE_VOL:100000,WINDOW:86400};
const BAD=/^(sports|games|esports|soccer|basketball|football|hockey|tennis|cricket|ufc|crypto|crypto-prices|weather|pop-culture|culture|movies|music|up-or-down|mention-markets|tweet-markets|awards|celebrities)$/;
const CORE=/(iran|israel|hormuz|mandeb|houthi|\bfed\b|interest rate|treasury|china|chinese|taiwan|xi jinping|politburo|hong kong|oil|crude|diesel|tariff|nvidia|deepseek|chip|recession|inflation|\bcpi\b|shutdown|invade|strike|military|airspace|ceasefire|blockade|nuclear|war\b|cuba|russia|ukraine|venezuela)/i;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function get(u,tries=3){let err;for(let i=0;i<tries;i++){try{const c=new AbortController(),t=setTimeout(()=>c.abort(),15000);try{const r=await fetch(u,{signal:c.signal});if(r.ok)return await r.json();err=Error(r.status+' '+u.slice(0,90));if(r.status<500&&r.status!==429)break}finally{clearTimeout(t)}}catch(e){err=e}await sleep(600*(i+1))}throw err}
async function pool(items,n,fn){let i=0;await Promise.all(Array.from({length:Math.min(n,items.length)},async()=>{while(i<items.length){const x=items[i++];await fn(x)}}))}
const chunk=(a,n)=>{const o=[];for(let i=0;i<a.length;i+=n)o.push(a.slice(i,i+n));return o};

/* opt: {min 最小单笔美元, pages 最多翻几页, lookups 最多查几个账户, cache 账户缓存, known {slug:{t,ok}}, now} */
async function scan(opt){
  const now=opt.now||Date.now()/1e3,from=now-R.WINDOW,cache=opt.cache||{},known=opt.known||{};
  let trades=[],cur='',full=false;
  for(let i=0;i<opt.pages;i++){const r=await get(`${DATA}/trades?limit=1000&filter_type=CASH&filter_amount=${opt.min}`+(cur?'&cursor='+encodeURIComponent(cur):''));
    if(!Array.isArray(r.data))throw Error('成交接口格式变了');
    trades.push(...r.data);cur=r.pagination&&r.pagination.next_cursor;
    if(!cur||!r.data.length||r.data[r.data.length-1].timestamp<from){full=true;break}}
  if(!trades.length)throw Error('成交接口没有返回数据');
  trades=trades.filter(t=>t.timestamp>=from&&t.timestamp<=now+60&&t.event_slug);
  // 1. 哪些事件属于时政/宏观/大宗（按 Polymarket 标签排除体育、娱乐、币价）
  const unknown=[...new Set(trades.map(t=>t.event_slug))].filter(s=>!known[s]);
  await pool(chunk(unknown,15),6,async c=>{const r=await get(`${GAMMA}/events/keyset?limit=100&`+c.map(s=>'slug='+encodeURIComponent(s)).join('&'));
    for(const e of r.events||[])known[e.slug]={t:e.title,ok:(e.tags||[]).length>0&&!(e.tags||[]).some(x=>BAD.test(x.slug))}});
  trades=trades.filter(t=>known[t.event_slug]&&known[t.event_slug].ok);
  // 2. 同一账户在同一选项上拆开的单子合并
  const G={};
  for(const t of trades){const k=[t.proxy_wallet,t.condition_id,t.outcome,t.side].join('|'),c=t.size*t.price;
    const o=G[k]||(G[k]={k,w:t.proxy_wallet,c:t.condition_id,q:t.title,s:t.event_slug,o:t.outcome,side:t.side,cash:0,size:0,n:0,first:t.timestamp,last:0});
    o.cash+=c;o.size+=t.size;o.n++;o.first=Math.min(o.first,t.timestamp);o.last=Math.max(o.last,t.timestamp)}
  const gs=Object.values(G);for(const x of gs){x.p=x.cash/x.size;x.core=CORE.test(x.q+' '+known[x.s].t)}
  // 3. 查账户注册时间、以前有没有交易
  const look=gs.filter(x=>x.side==='BUY'&&x.p<0.9&&(x.core||x.cash>=R.WEIRD)).sort((a,b)=>b.cash-a.cash);
  const seen=new Set(),todo=[];for(const x of look){if(seen.has(x.w))continue;seen.add(x.w);const c=cache[x.w];if(!c||(x.cash>=R.WEIRD&&c[2]===undefined))todo.push(x);if(todo.length>=opt.lookups)break}
  let failed=0;
  await pool(todo,8,async x=>{try{
    let c=cache[x.w];
    if(!c){const u=(await get(`${DATA}/user-stats?user=${x.w}`)).data;c=cache[x.w]=[u&&u.join_date||0,u?u.trades:0]}
    if(x.cash>=R.WEIRD&&c[0]&&x.first-c[0]>R.SLEEP_DAYS*86400&&c[2]===undefined){
      const f=Math.min(...gs.filter(y=>y.w===x.w).map(y=>y.first));
      const a=(await get(`${DATA}/activity?user=${x.w}&limit=1&type=TRADE&sort_direction=DESC&start=1&end=${f-1}`)).data;c[2]=a&&a[0]?a[0].timestamp:0}
  }catch(e){failed++}});
  const isNew=x=>{const c=cache[x.w];return !!(c&&c[0]&&x.first-c[0]<R.NEW_DAYS*86400)};
  const sleepy=x=>{const c=cache[x.w];return c&&c[2]&&x.first-c[2]>R.SLEEP_DAYS*86400?Math.round((x.first-c[2])/86400):0};
  // 4. 打分
  const out=[];
  for(const x of gs){if(x.p>=R.MAXP)continue;const tags=[];let pts=0;const buy=x.side==='BUY';
    if(x.cash>=R.BIG){tags.push(buy?'大单':'大额卖出');pts+=x.cash>=250000?4:x.cash>=100000?3:2}else if(x.cash>=20000)pts+=1;
    if(buy&&x.cash>=R.WEIRD){
      if(isNew(x)){tags.push('新账户');pts+=2}
      const z=sleepy(x);if(z){tags.push('沉睡账户');pts+=2;x.sleep=z}
      if(x.p<=R.LONG){tags.push('冷门重注');pts+=x.p<=0.1?2:1}}
    const odd=tags.includes('新账户')||tags.includes('沉睡账户');
    if(!tags.length||(x.cash<R.BIG&&!odd&&pts<3))continue;
    if(!x.core&&pts<4&&x.cash<100000)continue;
    // 赔率很低的“几乎确定”盘，多半是存钱吃利息，不算突发
    const calm=buy&&x.p>=0.85&&x.cash<250000&&!isNew(x)&&!x.sleep;
    const c=cache[x.w];
    out.push({k:x.k,type:'bet',lv:calm?1:pts>=4?3:2,pts,tags,cash:Math.round(x.cash),size:Math.round(x.size),p:+x.p.toFixed(4),n:x.n,first:x.first,last:x.last,
      w:x.w,c:x.c,q:x.q,s:x.s,t:known[x.s].t,o:x.o,side:x.side,calm,age:c&&c[0]?Math.max(0,Math.round((x.first-c[0])/86400)):null,sleep:x.sleep||0})}
  // 5. 新账户扎堆押同一边
  const H={};for(const x of gs)if(x.core&&x.side==='BUY'&&x.p<0.9&&(isNew(x))){const k=x.c+'|'+x.o;(H[k]||(H[k]=[])).push(x)}
  for(const[k,a]of Object.entries(H)){const cash=a.reduce((s,x)=>s+x.cash,0),ws=new Set(a.map(x=>x.w)).size;if(ws<R.CLUSTER_N||cash<R.CLUSTER_CASH)continue;const x=a[0],size=a.reduce((s,y)=>s+y.size,0);
    out.push({k:'cluster|'+k,type:'cluster',lv:3,pts:5,tags:['新账户扎堆'],cash:Math.round(cash),size:Math.round(size),p:+(cash/size).toFixed(4),n:ws,first:Math.min(...a.map(y=>y.first)),last:Math.max(...a.map(y=>y.last)),c:x.c,q:x.q,s:x.s,t:known[x.s].t,o:x.o,side:'BUY'})}
  // 6. 补当前价格、是否已结束；顺带找一小时内急涨急跌的盘
  const cash={};for(const x of gs)if(x.core)cash[x.c]=(cash[x.c]||0)+x.cash;
  const ids=[...new Set([...out.map(a=>a.c),...Object.entries(cash).sort((a,b)=>b[1]-a[1]).slice(0,40).map(x=>x[0])])],M={};
  await pool(chunk(ids,20),4,async c=>{for(const closed of['false','true']){const r=await get(`${GAMMA}/markets?limit=100&closed=${closed}&`+c.map(i=>'condition_ids='+i).join('&'));for(const m of r||[])M[m.conditionId]=m}});
  for(const a of out){const m=M[a.c];if(!m)continue;a.g=m.groupItemTitle||'';a.closed=!!m.closed;
    try{const os=JSON.parse(m.outcomes),ps=JSON.parse(m.outcomePrices);a.now=+ps[os.indexOf(a.o)]}catch(e){}
    if(!a.closed&&(a.now>=0.98||a.now<=0.02))a.done=true}
  for(const[id,m]of Object.entries(M)){const d=+m.oneHourPriceChange||0,t=gs.find(x=>x.c===id);if(!t||!t.core||m.closed||Math.abs(d)<R.MOVE||(+m.volume24hr||0)<R.MOVE_VOL)continue;let p=null;try{p=+JSON.parse(m.outcomePrices)[0]}catch(e){}
    out.push({k:'move|'+id,type:'move',lv:3,pts:5,tags:[d>0?'急涨':'急跌'],d:+d.toFixed(4),now:p,v24:Math.round(+m.volume24hr),first:now,last:Math.round(now),c:id,q:m.question,s:t.s,t:known[t.s].t,g:m.groupItemTitle||'',o:JSON.parse(m.outcomes)[0]})}
  const hot={};for(const x of gs)hot[known[x.s].t]=(hot[known[x.s].t]||0)+x.cash;
  return{updated:Math.round(now),alerts:rank(out),hot:Object.entries(hot).sort((a,b)=>b[1]-a[1]).slice(0,60).map(x=>x[0]),scanned:trades.length,total:Math.round(trades.reduce((s,t)=>s+t.size*t.price,0)),full,failed,cache,known}}
const live=a=>!a.closed&&!a.done;
const rank=a=>a.sort((x,y)=>(live(y)-live(x))||(y.lv-x.lv)||(y.pts-x.pts)||(y.cash||0)-(x.cash||0)).slice(0,60);
g.PMScan={scan,rank,rules:R,get,pool,chunk,live,GAMMA};
})(globalThis);
