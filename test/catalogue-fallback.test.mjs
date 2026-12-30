import test from 'node:test';
import assert from 'node:assert/strict';
import {localCataloguePage} from '../public/catalogue-fallback.js';
import {createCatalogueBrowser} from '../catalogue.mjs';
const movie=(id,year=2025,extra={})=>({id,title:'Film '+id,type:'movie',year:String(year),releaseDate:year+'-01-01',genre:'Action',...extra});
test('offline browse respects type, cutoff, anime, genre, search, sort and pagination',()=>{
 const items=Array.from({length:30},(_,i)=>movie(String(i),2001+i));
 items.push(movie('old',2000),movie('anime',2025,{anime:true}),movie('series',2020,{type:'series',title:'Brooklyn Nine-Nine'}));
 const first=localCataloguePage(items,{sort:'latest'});assert.equal(first.total,30);assert.equal(first.items.length,24);assert.equal(first.items[0].year,'2030');assert.equal(first.localFallback,true);
 assert.equal(localCataloguePage(items,{page:2}).items.length,6);
 assert.equal(localCataloguePage(items,{from:2020,to:2022}).total,3);
 assert.equal(localCataloguePage(items,{genre:'Horror'}).total,0);
 assert.equal(localCataloguePage(items,{type:'tv',query:'B99'}).items[0].id,'series');
 assert.equal(localCataloguePage(items,{query:'Film 29'}).total,1);
});
test('an entire catalogue page has a deadline even when source work hangs',async()=>{
 const client=createCatalogueBrowser({pageTimeout:25,fetcher:async(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))});
 const keepAlive=setTimeout(()=>{},500);
 try{await assert.rejects(client.page(),{name:'TimeoutError'});}finally{clearTimeout(keepAlive);}
});
