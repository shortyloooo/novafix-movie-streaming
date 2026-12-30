import { readFile, stat, mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { sourceRequest, catalogueMovie, catalogueSeries, filterCatalogueRows } from './sources.mjs';
import { contentAllowed } from './policy.mjs';

const SOURCE_PAGE_SIZE=48, SOURCE_PAGE_LIMIT=500;
export const BROWSE_PAGE_SIZE=24;
const GENRES={Animation:16,Action:28,Drama:18,Horror:27,'Sci-fi':878,Fantasy:14,Comedy:35,Crime:80,Documentary:99,Romance:10749,Thriller:53};
export function catalogueOptions(input={}){
 const year=value=>{if(value===''||value===undefined||value===null)return null;if(!/^\d{4}$/.test(String(value))||Number(value)<2001)throw new Error('Choose a year from 2001 onward.');return Number(value);};
 const from=year(input.from)||2001,to=year(input.to)||9999;
 if(from>to)throw new Error('The first year must be earlier than the last year.');
 const page=Number(input.page??1);if(!Number.isSafeInteger(page)||page<1||page>1000000)throw new Error('Enter a valid catalogue page.');
 if(input.genre&&input.genre!=='all'&&!GENRES[input.genre])throw new Error('Unknown genre.');
 return {page,query:(input.type==='tv'&&/^(b99|brooklyn\s*99)$/i.test(String(input.query||'').trim())?'Brooklyn Nine-Nine':String(input.query||'').trim()).slice(0,200),type:input.type==='tv'?'tv':'movie',sort:['latest','hot'].includes(input.sort)?input.sort:'oldest',genre:input.genre&&input.genre!=='all'?input.genre:'',from,to};
}
const aborted=()=>new DOMException('Catalogue request cancelled.','AbortError');

export function createCatalogueBrowser({fetcher=fetch,requestGap=400,sourcePageLimit=SOURCE_PAGE_LIMIT,sourcePageSize=SOURCE_PAGE_SIZE,browsePageSize=BROWSE_PAGE_SIZE,mapMovie=catalogueMovie,mapSeries=catalogueSeries,provider='bingebang',now=Date.now,cachePath=null,requestTimeout=10000,pageTimeout=12000,freshFor=15*60*1000,staleFor=30*24*60*60*1000}={}){
 const pages=new Map(),plans=new Map(),views=new Map(),loading=new Map(),partialItems=new WeakSet(),pending=[];
 let active=0,lastRequest=-Infinity,dispatchTimer,saveTimer,dirty=false,generation=0,writes=Promise.resolve();
 const remember=(map,key,value,limit)=>{map.delete(key);map.set(key,value);while(map.size>limit)map.delete(map.keys().next().value);};
 // Pace request starts, while allowing two independent responses at once. A slow
 // abandoned filter must not hold every subsequent selection behind it.
 function dispatch(){
  if(active>=2||!pending.length)return;
  const wait=Math.max(0,lastRequest+requestGap-now());
  if(wait){if(!dispatchTimer)dispatchTimer=setTimeout(()=>{dispatchTimer=null;dispatch();},wait);return;}
  const task=pending.shift();task.signal?.removeEventListener('abort',task.cancel);
  if(task.signal?.aborted){task.reject(task.signal.reason||aborted());dispatch();return;}
  active++;lastRequest=now();
  Promise.resolve().then(task.action).then(task.resolve,task.reject).finally(()=>{active--;dispatch();});dispatch();
 }
 function schedule(action,signal){
  return new Promise((resolve,reject)=>{
   if(signal?.aborted){reject(signal.reason||aborted());return;}
   const task={action,signal,resolve,reject};
   task.cancel=()=>{const index=pending.indexOf(task);if(index>=0){pending.splice(index,1);reject(signal.reason||aborted());dispatch();}};
   signal?.addEventListener('abort',task.cancel,{once:true});pending.push(task);dispatch();
  });
 }
 // Cache shared work, but cancel it only when its last consumer has gone away.
 function consume(entry,signal){
  if(signal?.aborted){if(!entry.consumers&&!entry.settled)entry.controller.abort(aborted());return Promise.reject(signal.reason||aborted());}
  entry.consumers++;
  return new Promise((resolve,reject)=>{
   let done=false;
   const finish=(fn,value)=>{if(done)return;done=true;signal?.removeEventListener('abort',cancel);entry.consumers--;if(!entry.consumers&&!entry.settled)entry.controller.abort(aborted());fn(value);};
   const cancel=()=>finish(reject,signal.reason||aborted());
   signal?.addEventListener('abort',cancel,{once:true});entry.promise.then(value=>finish(resolve,value),error=>finish(reject,error));
  });
 }
 function task(map,key,action,limit,ttl){
  const entry={controller:new AbortController(),consumers:0,settled:false,expires:now()+ttl};
  entry.promise=Promise.resolve().then(()=>action(entry.controller.signal)).then(value=>{entry.settled=true;entry.expires=now()+ttl;return value;},error=>{entry.settled=true;if(map.get(key)===entry)map.delete(key);throw error;});
  remember(map,key,entry,limit);return entry;
 }
 const diskReady=(async()=>{
  if(!cachePath)return;const epoch=generation;
  try{
   if((await stat(cachePath)).size>8*1024*1024)return;
   const saved=JSON.parse(await readFile(cachePath,'utf8'));if(epoch!==generation)return;if(saved.version!==1||!Array.isArray(saved.entries))return;
   for(const [key,value]of saved.entries.slice(-64)){
    if(typeof key!=='string'||!Number.isFinite(value?.updated)||now()-value.updated>staleFor||!Array.isArray(value.result?.items)||value.result.items.length>browsePageSize)continue;
    if(!value.result.items.every(item=>item.provider===provider&&contentAllowed(item)))continue;
    views.set(key,value);
   }
  }catch(error){if(error.code!=='ENOENT')console.warn('Catalogue cache could not be read; using the source instead.');}
 })();
 async function flush(){
  await diskReady;clearTimeout(saveTimer);saveTimer=null;
  if(!cachePath||!dirty)return writes;
  dirty=false;const json=JSON.stringify({version:1,entries:[...views].slice(-64)});
  writes=writes.catch(()=>{}).then(async()=>{await mkdir(path.dirname(cachePath),{recursive:true});await writeFile(cachePath+'.tmp',json);await rename(cachePath+'.tmp',cachePath);});return writes;
 }
 function saveSoon(){if(!cachePath)return;dirty=true;if(!saveTimer){saveTimer=setTimeout(()=>{saveTimer=null;flush().catch(()=>console.warn('Catalogue cache could not be saved.'));},100);saveTimer.unref();}}
 async function raw({page=1,sort='latest',genre='',from=null,to=null,query='',type='movie'},signal){
  signal?.throwIfAborted();
  const params=new URLSearchParams({page:String(page)});let endpoint='/api/discover/'+type;
  if(query){endpoint='/api/search/'+type;params.set('query',query);}
  else{
   params.set('sort',sort==='hot'?'popularity.desc':sort==='oldest'?'date.asc':'date.desc');
   if(genre)params.set('genres',String(type==='tv'&&['Action','Sci-fi','Fantasy'].includes(genre)?genre==='Action'?10759:10765:GENRES[genre]));
   if(from)params.set('year_gte',String(from));if(to)params.set('year_lte',String(to));
  }
  const url=endpoint+'?'+params;let entry=pages.get(url);
  if(!entry||entry.expires<=now()||entry.controller.signal.aborted)entry=task(pages,url,sig=>schedule(async()=>{
   const data=await sourceRequest(url,{fetcher,signal:sig,timeoutMs:requestTimeout});
   if(!Array.isArray(data.results))throw new Error('The source did not return movie results.');
   const actualPage=Number(data.page||page);if(actualPage!==page)throw new Error('The source cannot serve this page. Narrow the year range or search for a title.');
   return {rows:data.results,total:Math.max(0,Number(data.total_results)||0),page:actualPage};
  },sig),256,freshFor);
  return consume(entry,signal);
 }
 async function makePlan(options,signal){
  const key=JSON.stringify([options.type,options.genre,options.from,options.to,options.sort==='hot']);let entry=plans.get(key);
  if(!entry||entry.expires<=now()||entry.controller.signal.aborted)entry=task(plans,key,async sig=>{
   const base={genre:options.genre,type:options.type},capacity=sourcePageSize*sourcePageLimit;
   const root=await raw({...base,from:options.from,to:options.to},sig);
   if(root.total<=capacity)return {total:root.total,buckets:[{from:options.from,to:options.to,count:root.total}]};
   if(options.sort==='hot')throw new Error('Choose a smaller year range to browse more shows by popularity.');
   const split=async(from,to)=>{
    sig.throwIfAborted();const data=await raw({...base,from,to},sig);
    if(!data.total)return [];
    if(data.total<=capacity)return [{from,to,count:data.total}];
    if(from===to)throw new Error('This year has too many results. Select a genre to narrow it down.');
    const mid=Math.floor((from+to)/2);return [...await split(from,mid),...await split(mid+1,to)];
   };
   const currentYear=Number(new Intl.DateTimeFormat('en',{timeZone:'Asia/Kuala_Lumpur',year:'numeric'}).format(new Date(now()))),buckets=[];
   if(options.from<=currentYear)buckets.push(...await split(options.from,Math.min(options.to,currentYear)));
   if(options.to>currentYear)buckets.push(...await split(Math.max(options.from,currentYear+1),options.to));
   return {total:buckets.reduce((n,b)=>n+b.count,0),buckets};
  },24,60*60*1000);
  return consume(entry,signal);
 }
 async function mapItems(rows,type,signal){
  let incomplete=false;const allowed=await filterCatalogueRows(rows,type,fetcher,{signal,timeoutMs:6000,onIncomplete:()=>{incomplete=true;},requestDetail:(url,options)=>schedule(()=>sourceRequest(url,{...options,fetcher}),signal)});
  signal?.throwIfAborted();const items=allowed.flatMap(row=>{try{return [type==='tv'?mapSeries(row):mapMovie(row)];}catch{return [];}});if(incomplete)partialItems.add(items);return items;
 }
 async function compute(options,signal){
  const offset=(options.page-1)*browsePageSize,sourcePage=Math.floor(offset/sourcePageSize)+1;
  if(options.query){
   if(sourcePage>sourcePageLimit)throw new Error('Please use a more specific title to narrow this search.');
   const data=await raw({query:options.query,page:sourcePage,type:options.type},signal);
   const small=data.total<=sourcePageSize?await mapItems(data.rows,options.type,signal):null;
   const total=small?small.length:data.total,totalPages=Math.ceil(total/browsePageSize);
   if(options.page>Math.max(1,totalPages))throw new Error('That page is outside the search results.');
   const items=small?small.slice(offset,offset+browsePageSize):await mapItems(data.rows.slice(offset%sourcePageSize,offset%sourcePageSize+browsePageSize),options.type,signal);if(small&&partialItems.has(small))partialItems.add(items);
   return {items,total,page:options.page,totalPages,pageSize:browsePageSize,query:options.query};
  }
  // The source already returns correctly sorted early pages. Counting and
  // partitioning every year is only needed for a jump beyond its page cap.
  if(sourcePage<=sourcePageLimit){
   const data=await raw({...options,page:sourcePage},signal),totalPages=Math.ceil(data.total/browsePageSize);
   if(options.page>Math.max(1,totalPages))throw new Error('That page is outside this catalogue selection.');
   const start=offset%sourcePageSize,rows=data.rows.slice(start,start+browsePageSize);
   if(rows.length!==Math.min(browsePageSize,Math.max(0,data.total-offset)))throw new Error('The source catalogue changed while paging. Refresh this selection and try again.');
   return {items:await mapItems(rows,options.type,signal),total:data.total,page:options.page,totalPages,pageSize:browsePageSize,query:'',sort:options.sort};
  }
  if(options.sort==='hot')throw new Error('Choose a smaller year range to browse more shows by popularity.');
  const plan=await makePlan(options,signal),totalPages=Math.ceil(plan.total/browsePageSize);
  if(options.page>Math.max(1,totalPages))throw new Error('That page is outside this catalogue selection.');
  const ordered=[...plan.buckets].sort((a,b)=>a.from-b.from);if(options.sort==='latest')ordered.reverse();
  let skip=offset,remaining=browsePageSize;const rows=[];
  for(const bucket of ordered){
   if(skip>=bucket.count){skip-=bucket.count;continue;}
   let position=skip;skip=0;
   while(remaining&&position<bucket.count){
    const data=await raw({type:options.type,genre:options.genre,from:bucket.from,to:bucket.to,sort:options.sort,page:Math.floor(position/sourcePageSize)+1},signal);
    const start=position%sourcePageSize,take=Math.min(remaining,bucket.count-position,sourcePageSize-start),part=data.rows.slice(start,start+take);
    if(part.length!==take)throw new Error('The source catalogue changed while paging. Refresh this selection and try again.');
    rows.push(...part);position+=take;remaining-=take;
   }
   if(!remaining)break;
  }
  return {items:await mapItems(rows,options.type,signal),total:plan.total,page:options.page,totalPages,pageSize:browsePageSize,query:'',sort:options.sort};
 }
 function load(options,key){
  let entry=loading.get(key);if(entry&&!entry.controller.signal.aborted)return entry;
  const epoch=generation;
  entry=task(loading,key,async signal=>{
   try{
    const result=await compute(options,AbortSignal.any([signal,AbortSignal.timeout(pageTimeout)]));signal.throwIfAborted();if(partialItems.has(result.items))result.partial=true;
    if(epoch===generation){remember(views,key,{updated:now(),result},64);saveSoon();}
    return result;
   }catch(error){const old=views.get(key);if(old&&error.name!=='AbortError'){old.retryAfter=now()+60000;old.warning='Showing cached results. The source refresh failed: '+error.message;}throw error;}
   finally{if(loading.get(key)===entry)loading.delete(key);}
  },128,freshFor);return entry;
 }
 return {
  async page(input={}, {signal}={}){
   const options=catalogueOptions(input),key=JSON.stringify(options);await diskReady;signal?.throwIfAborted();
   const cached=views.get(key);
   if(cached&&now()-cached.updated<staleFor){
    const stale=now()-cached.updated>=(cached.result.partial?30000:freshFor);
    if(stale&&!(cached.retryAfter>now())){const entry=load(options,key);if(!entry.background){entry.background=true;consume(entry).catch(()=>{});}}
    return {...cached.result,cached:true,refreshing:stale&&loading.has(key),...(cached.warning?{warning:cached.warning}:{})};
   }
   return consume(load(options,key),signal);
  },
  clear(){generation++;for(const map of [pages,plans,loading]){for(const entry of map.values())if(!entry.settled)entry.controller.abort(aborted());map.clear();}views.clear();saveSoon();},
  async cachedItems(){await diskReady;return [...views.values()].flatMap(value=>value.result.items);},
  flush,
 };
}
