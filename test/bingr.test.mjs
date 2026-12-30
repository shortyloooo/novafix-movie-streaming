import test from 'node:test';
import assert from 'node:assert/strict';
import {createBingr,createFailover} from '../bingr.mjs';
import {normalizeItem} from '../lib.mjs';
const fake=()=>({clear(){},flush:async()=>{},cachedItems:async()=>[]});
test('source failover skips an unavailable primary, retries after cooldown, and respects cancellation',async()=>{
 let clock=1,calls=0,up=false;const p={...fake(),page:async()=>{calls++;if(!up)throw Error('offline');return {items:[]};}},b={...fake(),page:async()=>({items:[]})};
 const f=createFailover(p,b,{now:()=>clock,cooldown:50});assert.equal((await f.page({})).activeSource,'BingeBang');await f.page({});assert.equal(calls,1);clock+=51;up=true;assert.equal((await f.page({})).activeSource,'Bingr');assert.equal(calls,2);
 const c=new AbortController();c.abort();p.page=async()=>{throw c.signal.reason;};await assert.rejects(f.page({},{signal:c.signal}),{name:'AbortError'});
});
test('Bingr catalogue hides anime/ambiguous animation, maps episodes and reads a plain HLS link',async()=>{
 const fetcher=async url=>{
  const u=new URL(url);
  if(u.pathname.includes('/discover/'))return Response.json({page:1,total_pages:1,results:[{id:1},{id:2}]});
  if(u.pathname.includes('/details/'))return Response.json({id:Number(u.pathname.split('/').pop()),title:'Test',year:'2026',release_date:'2026-01-01',genres:u.pathname.endsWith('/2')?['Animation']:['Drama'],seasons:[{season:1,episodes:2,air_date:'2026-01-01'}]});
  if(u.pathname.includes('/episodes/'))return Response.json({episodes:[{episode:1,title:'Pilot',air_date:'2026-01-01'},{episode:2,air_date:'2099-01-01'}]});
  if(u.pathname.startsWith('/watch/'))return new Response('<link href="https://cdn.example/master.m3u8"/>');
  return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nv.m3u8\n');
 };
 const b=createBingr({fetcher});const r=await b.page({sort:'hot'});assert.equal(r.items.length,1);assert.equal(normalizeItem(r.items[0],'scrape:bingr').provider,'bingr');
 const tv={...r.items[0],type:'series'};assert.equal((await b.series(tv)).seasons[0].number,1);assert.equal((await b.episodes(tv,1)).length,1);
 assert.equal((await b.resolve(r.items[0])).type,'hls');assert.throws(()=>normalizeItem({...r.items[0],sourcePage:'http://localhost/movie/1'},'scrape:bingr'));
});
test('new catalogue keeps date filters and per-provider IDs separate',async()=>{
 const seen=[];const b=createBingr({fetcher:async url=>{const u=new URL(url);seen.push(u);if(u.pathname.includes('/discover/'))return Response.json({page:1,total_pages:1,results:[{id:1}]});return Response.json({id:1,title:'Future',year:'2099',release_date:'2099-01-01',genres:['Drama']});}});
 const r=await b.page({from:2020,to:2022,sort:'latest'});assert.equal(r.items.length,0);assert.equal(seen[0].searchParams.get('from'),'2020-01-01');assert.equal(seen[0].searchParams.get('to'),'2022-12-31');assert.equal(seen[0].searchParams.get('released'),'true');
 const entry={title:'Test',provider:'bingr',sourcePage:'https://bingr.st/movie/1',externalId:'movie:1'};
 assert.notEqual(normalizeItem(entry,'scrape:bingr').id,normalizeItem({...entry,provider:'bingebang',sourcePage:'https://bingebang.st/movie/watch/test'},'scrape:bingebang').id);
});
test('relayed Bingr playlists use the correct provider referrer',async()=>{
 const {Writable}=await import('node:stream');const {createSession,serveStream}=await import('../relay.mjs');
 const session=createSession({url:'https://cdn.example/master.m3u8',type:'hls',provider:'bingr'},{title:'Test'});
 let observed,body='';const res=new Writable({write(chunk,encoding,callback){body+=chunk.toString();callback();}});res.writeHead=()=>res;
 await serveStream({method:'GET',headers:{}},res,session.url,{request:async(url,options)=>{observed=options.headers.Referer;return {url,response:new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nchild.m3u8\n')};}});
 assert.equal(observed,'https://bingr.st/');assert.match(body,/\/stream\//);
});
