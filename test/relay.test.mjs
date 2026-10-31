import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

// Run the relay in a separate process: an unhandled stream error must fail this
// test as a process crash, rather than be hidden by a test runner's listeners.
const fixture=`
import http from 'node:http';
import {createSession,serveStream,fetchMedia} from ${JSON.stringify(new URL('../relay.mjs',import.meta.url).href)};
const closed={},opened={};
const source=http.createServer((req,res)=>{
 const mode=req.url;opened[mode]=(opened[mode]||0)+1;
 let interval;
 res.on('close',()=>{clearInterval(interval);closed[mode]=(closed[mode]||0)+1;});
 if(mode==='/headers')return;
 res.writeHead(200,{'Content-Type':'video/mp4'});res.flushHeaders();
 if(mode==='/body')return;
 if(mode==='/midway'){res.write('partial');return;}
 if(mode==='/disconnect'){res.write('first');interval=setInterval(()=>res.write('next'),30);return;}
 if(mode==='/slow'){let count=0;interval=setInterval(()=>{res.write('chunk');if(++count===12){clearInterval(interval);res.end();}},30);return;}
 if(mode==='/backpressure'){res.write(Buffer.alloc(256*1024,7));res.end(Buffer.alloc(256*1024,8));return;}
 res.end('complete');
});
await new Promise(r=>source.listen(0,'127.0.0.1',r));
const sourceOrigin='http://127.0.0.1:'+source.address().port;
const request=async(value,options)=>{
 const url=sourceOrigin+new URL(value).pathname;
 return {url:value,response:await fetchMedia(url,options,{timeoutMs:200})};
};
const relay=http.createServer(async(req,res)=>{
 if(req.url==='/health'){res.end('alive');return;}
 if(req.url==='/stats'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({closed,opened}));return;}
 try{
  const session=createSession({url:'https://cdn.example'+req.url,type:'file'},{id:'test',subtitles:[]});
  await serveStream(req,res,session.url,{request});
 }catch(error){if(res.destroyed)return;if(!res.headersSent){res.writeHead(error.status||500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.message}));}else res.destroy();}
});
await new Promise(r=>relay.listen(0,'127.0.0.1',r));
console.log('READY '+relay.address().port);
`;

test('media timeouts and client disconnects cannot crash the relay; active long transfers still finish',async t=>{
 const child=spawn(process.execPath,['--input-type=module','-e',fixture],{stdio:['ignore','pipe','pipe']});
 let logs='',errors='';child.stderr.on('data',d=>errors+=d);
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit');}});
 const port=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Fixture startup timed out: '+errors)),5000);timer.unref();
  child.stdout.on('data',d=>{logs+=d;const match=/READY (\d+)/.exec(logs);if(match){clearTimeout(timer);resolve(match[1]);}});
  child.once('exit',code=>{clearTimeout(timer);reject(new Error('Relay crashed during startup ('+code+'): '+errors));});
 });
 const base='http://127.0.0.1:'+port;
 const get=url=>fetch(base+url,{signal:AbortSignal.timeout(5000)});
 for(const route of ['/headers','/body']){
  const r=await get(route);assert.equal(r.status,504,route);assert.match((await r.json()).error,/timed out/);
  assert.equal(await (await get('/health')).text(),'alive');
 }
 const partial=await get('/midway');assert.equal(partial.status,200);
 await assert.rejects(()=>partial.arrayBuffer());
 assert.equal(await (await get('/health')).text(),'alive');
 // The complete transfer exceeds the idle timeout, but never stalls for it.
 assert.equal(await (await get('/slow')).text(),'chunk'.repeat(12));
 const bytes=new Uint8Array(await (await get('/backpressure')).arrayBuffer());
 assert.equal(bytes.length,512*1024);assert.equal(bytes[0],7);assert.equal(bytes.at(-1),8);
 const abort=new AbortController();
 const response=await fetch(base+'/disconnect',{signal:abort.signal});const reader=response.body.getReader();
 assert.equal(new TextDecoder().decode((await reader.read()).value),'first');
 abort.abort();await reader.cancel().catch(()=>{});reader.releaseLock();
 // Wait beyond the old timeout to catch late error events after cancellation.
 await delay(300);
 const stats=await (await get('/stats')).json();assert.ok(stats.closed['/disconnect']>=1,'upstream fetch is cancelled when the player disconnects');
 assert.equal(await (await get('/health')).text(),'alive');assert.equal(await (await get('/normal')).text(),'complete');
 assert.equal(child.exitCode,null,'server must remain running');assert.doesNotMatch(errors,/Unhandled|uncaughtException|TimeoutError/);
});
