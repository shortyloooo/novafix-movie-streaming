import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createCatalogueBrowser} from '../catalogue.mjs';
import {filterCatalogueRows} from '../sources.mjs';
const row=(id=1)=>({id,title:'Film '+id,year:2025,release_date:'2025-01-01',genre_ids:[18],url:'/movie/watch/test-'+id});
const response=(start=1,total=50000)=>Response.json({page:1,total_results:total,results:Array.from({length:48},(_,i)=>row(start+i))});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

test('a broad cold first page needs one source request; page two reuses the same source response',async()=>{
 const calls=[];const client=createCatalogueBrowser({requestGap:0,fetcher:async url=>{calls.push(new URL(url));return response();}});
 const first=await client.page({from:2020,to:2026,sort:'latest'});assert.equal(calls.length,1);assert.equal(first.items.length,24);assert.equal(first.total,50000);
 assert.equal(calls[0].searchParams.get('sort'),'date.desc');assert.equal(calls[0].searchParams.get('year_gte'),'2020');assert.equal(calls[0].searchParams.get('year_lte'),'2026');
 const second=await client.page({from:2020,to:2026,sort:'latest',page:2});assert.equal(calls.length,1);assert.equal(second.items[0].remoteId,'25');
 await client.page({from:2020,to:2026,sort:'latest'});assert.equal(calls.length,1);
});

test('an unrelated slow request cannot block a new filter; abandoned work is cancelled',async()=>{
 const started=deferred();let upstreamCancelled=false,active=0,peak=0;
 const fetcher=async(url,{signal})=>{
  active++;peak=Math.max(peak,active);
  if(new URL(url).searchParams.get('query')==='slow'){
   started.resolve();await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>{upstreamCancelled=true;active--;reject(signal.reason);},{once:true});});
  }
  active--;return response(1,48);
 };
 const client=createCatalogueBrowser({fetcher,requestGap:0}),abort=new AbortController();
 const slow=client.page({query:'slow'},{signal:abort.signal}),cancelled=assert.rejects(slow,{name:'AbortError'});await started.promise;
 const fast=await client.page({query:'fast'});assert.equal(fast.items.length,24);assert.equal(peak,2);
 abort.abort();await cancelled;await delay(0);assert.equal(upstreamCancelled,true);
});

test('cancelling one viewer preserves a coalesced request still needed by another viewer',async()=>{
 const started=deferred(),release=deferred();let calls=0,signal;
 const client=createCatalogueBrowser({requestGap:0,fetcher:async(url,options)=>{calls++;signal=options.signal;started.resolve();await release.promise;return response(1,48);}});
 const abort=new AbortController(),first=client.page({query:'same'},{signal:abort.signal}),cancelled=assert.rejects(first,{name:'AbortError'});
 await started.promise;const second=client.page({query:'same'});await delay(0);abort.abort();await cancelled;
 assert.equal(signal.aborted,false);release.resolve();assert.equal((await second).items.length,24);assert.equal(calls,1);
});

test('queued obsolete requests never reach the source',async()=>{
 const starts=[deferred(),deferred()];let started=0;const paths=[];
 const fetcher=async(url,{signal})=>{paths.push(new URL(url).searchParams.get('query'));starts[started++]?.resolve();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));};
 const client=createCatalogueBrowser({requestGap:0,fetcher});const controllers=[new AbortController(),new AbortController(),new AbortController()];
 const requests=controllers.map((controller,i)=>client.page({query:'query'+i},{signal:controller.signal}));const checks=requests.map(p=>assert.rejects(p,{name:'AbortError'}));
 await Promise.all(starts.map(s=>s.promise));controllers[2].abort();controllers[0].abort();controllers[1].abort();await Promise.all(checks);await delay(0);
 assert.deepEqual(paths,['query0','query1']);
});

test('disk cache survives a restart, serves stale results immediately, and replaces them after refresh',async t=>{
 const directory=await mkdtemp(path.join(tmpdir(),'novafix-catalogue-cache-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const cachePath=path.join(directory,'cache.json');let clock=Date.now(),calls=0;
 const first=createCatalogueBrowser({cachePath,requestGap:0,now:()=>clock,freshFor:1000,fetcher:async()=>{calls++;return response(1,48);}});
 await first.page({sort:'latest'});await first.flush();assert.equal(calls,1);
 const gate=deferred(),started=deferred();let refreshCalls=0;
 const restarted=createCatalogueBrowser({cachePath,requestGap:0,now:()=>clock,freshFor:1000,fetcher:async()=>{refreshCalls++;started.resolve();await gate.promise;return response(101,48);}});
 const fresh=await restarted.page({sort:'latest'});assert.equal(fresh.cached,true);assert.equal(refreshCalls,0);
 clock+=2000;const stale=await restarted.page({sort:'latest'});assert.equal(stale.refreshing,true);assert.equal(stale.items[0].remoteId,'1');await started.promise;
 gate.resolve();let updated;
 for(let i=0;i<100;i++){await delay(5);updated=await restarted.page({sort:'latest'});if(updated.items[0].remoteId==='101')break;}
 assert.equal(updated.items[0].remoteId,'101');assert.equal(refreshCalls,1);
 await restarted.flush();restarted.clear();await restarted.flush();assert.deepEqual(JSON.parse(await readFile(cachePath)).entries,[]);
});

test('parallel anime metadata checks are bounded, preserve order, and reuse classification',async()=>{
 let active=0,peak=0,calls=0;
 const fetcher=async url=>{active++;calls++;peak=Math.max(peak,active);await delay(5);active--;const id=Number(new URL(url).pathname.split('/').pop());return Response.json({id,original_language:id%2?'en':'ja',genre_ids:[16]});};
 const rows=Array.from({length:9},(_,i)=>({...row(i+1),genre_ids:[16]}));
 const allowed=await filterCatalogueRows(rows,'movie',fetcher);assert.equal(peak,3);assert.deepEqual(allowed.map(r=>r.id),[1,3,5,7,9]);
 await filterCatalogueRows(rows,'movie',fetcher);assert.equal(calls,9);
});
