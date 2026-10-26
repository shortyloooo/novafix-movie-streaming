import test from 'node:test';
import assert from 'node:assert/strict';
import {createCatalogueBrowser,catalogueOptions,BROWSE_PAGE_SIZE} from '../catalogue.mjs';

const rows=[];
for(const year of [2001,2005,2010,2015,2020,2030])for(let n=1;n<=50;n++)rows.push({id:year*100+n,title:`Film ${year} ${String(n).padStart(2,'0')}`,year,release_date:`${year}-01-${String(n%28+1).padStart(2,'0')}`,url:`/movie/watch/film-${year}-${n}`,genre_ids:[n%2?28:18]});
for(let n=1;n<=7;n++)rows.push({id:900000+n,title:`Undated ${n}`,year:null,release_date:null,url:`/movie/watch/undated-${n}`,genre_ids:[28]});
function fakeSource(){
 const calls=[];
 const fetcher=async value=>{
  const url=new URL(value);calls.push(url);
  let selected=[...rows];
  if(url.pathname.endsWith('/search/movie'))selected=selected.filter(r=>r.title.toLowerCase().includes(url.searchParams.get('query').toLowerCase()));
  else{
   if(url.searchParams.has('year_gte'))selected=selected.filter(r=>r.year!==null&&r.year>=Number(url.searchParams.get('year_gte')));
   if(url.searchParams.has('year_lte'))selected=selected.filter(r=>r.year!==null&&r.year<=Number(url.searchParams.get('year_lte')));
   if(url.searchParams.has('genres'))selected=selected.filter(r=>r.genre_ids.includes(Number(url.searchParams.get('genres'))));
   selected.sort((a,b)=>(a.release_date || '').localeCompare(b.release_date || '')||a.id-b.id);
   if(url.searchParams.get('sort')==='date.desc')selected.reverse();
  }
  const page=Math.min(2,Number(url.searchParams.get('page')||1));
  return Response.json({page,total_results:selected.length,total_pages:Math.ceil(selected.length/48),results:selected.slice((page-1)*48,page*48)});
 };
 return {calls,client:createCatalogueBrowser({fetcher,requestGap:0,sourcePageLimit:2,now:()=>Date.parse('2026-10-26T04:00:00Z')})};
}

test('all catalogue entries stay reachable beyond a provider page cap, without duplicates or gaps',async()=>{
 const {client,calls}=fakeSource();const ids=[];const first=await client.page({sort:'oldest'});
 assert.equal(first.total,rows.length-7);
 for(let page=1;page<=first.totalPages;page++){const result=await client.page({page,sort:'oldest'});ids.push(...result.items.map(i=>i.externalId));}
 const expected=[...rows].filter(r=>r.year!==null).sort((a,b)=>a.release_date.localeCompare(b.release_date)||a.id-b.id).map(r=>'movie:'+r.id);
 assert.deepEqual(ids,expected);
 assert.equal(new Set(ids).size,rows.length-7);
 assert.ok(calls.every(url=>Number(url.searchParams.get('page'))<=2));
 assert.equal(first.items[0].year,'2001');
});
test('newest first, cross-range page boundaries, and the final partial page are correct',async()=>{
 const {client}=fakeSource();const first=await client.page({sort:'latest'});
 assert.equal(first.items[0].year,'2030');
 const expected=rows.filter(r=>r.year!==null).sort((a,b)=>b.release_date.localeCompare(a.release_date)||b.id-a.id);
 const boundary=await client.page({page:3,sort:'latest'});
 assert.deepEqual(boundary.items.map(i=>i.externalId),expected.slice(48,72).map(r=>'movie:'+r.id));
 const last=await client.page({page:first.totalPages,sort:'latest'});
 assert.equal(last.items.length,(rows.length-7)%BROWSE_PAGE_SIZE);
 assert.equal(last.items.at(-1).year,'2001');
});
test('year ranges and genre filters search the full catalogue and cached pages are reused',async()=>{
 const {client,calls}=fakeSource();
 const page=await client.page({from:2005,to:2015,genre:'Action'});assert.equal(page.total,75);assert.ok(page.items.every(i=>Number(i.year)>=2005&&Number(i.year)<=2015&&i.genre==='Action'));
 const count=calls.length;await client.page({from:2005,to:2015,genre:'Action'});assert.equal(calls.length,count);
 const empty=await client.page({from:2002,to:2003});assert.equal(empty.total,0);assert.deepEqual(empty.items,[]);
});
test('title search includes older films outside the recent cache, with safe query encoding',async()=>{
 const {client,calls}=fakeSource();const result=await client.page({query:'Film 2010',page:2});
 assert.equal(result.total,50);assert.equal(result.items.length,24);assert.ok(result.items.every(i=>i.year==='2010'));
 assert.equal(calls.at(-1).pathname,'/api/search/movie');assert.equal(calls.at(-1).searchParams.get('query'),'Film 2010');
 await assert.rejects(()=>client.page({query:'Film',page:5}),/more specific/);
});
test('invalid ranges and out-of-range catalogue pages fail clearly',async()=>{
 assert.throws(()=>catalogueOptions({from:2020,to:2010}),/first year/);
 assert.throws(()=>catalogueOptions({from:'javascript:alert(1)'}),/year/);
 assert.throws(()=>catalogueOptions({page:-1}),/page/);
 const {client}=fakeSource();await assert.rejects(()=>client.page({from:2002,to:2002,page:2}),/outside/);
});
