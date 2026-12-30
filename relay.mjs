import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { randomBytes, createHash, createDecipheriv } from 'node:crypto';
import { toVtt } from './lib.mjs';
import { parseCues, dualCues, vttSegment, subtitlePlaylist, captionMaster, transportTimestamp, fragmentedTimestamp } from './captions.mjs';
const sessions=new Map();
const dnsCache=new Map();
const timeoutFailure=()=>Object.assign(new DOMException('The upstream media server stopped responding. Reopen the title to retry.','TimeoutError'),{status:504});

// A fetch timeout must bound header/next-chunk waits, not a whole movie's duration.
// Keep the body as a web stream so cancellation cannot emit an unhandled error
// on a Readable.fromWeb adapter after the downstream connection has closed.
export async function fetchMedia(value,options={}, {timeoutMs=45000,fetcher=fetch}={}){
 const controller=new AbortController();let timer;
 const clear=()=>{clearTimeout(timer);timer=undefined;};
 const arm=()=>{clear();timer=setTimeout(()=>controller.abort(timeoutFailure()),timeoutMs);timer.unref();};
 const signal=options.signal?AbortSignal.any([controller.signal,options.signal]):controller.signal;
 arm();let response;
 try{response=await fetcher(value,{...options,signal});}catch(error){clear();throw error;}clear();
 if(!response.body)return response;
 const reader=response.body.getReader();let released=false;
 const release=()=>{clear();if(!released){reader.releaseLock();released=true;}};
 const body=new ReadableStream({
  async pull(stream){
   arm();
   try{const {done,value}=await reader.read();clear();if(done){release();stream.close();}else stream.enqueue(value);}
   catch(error){release();stream.error(error);}
  },
  async cancel(reason){
   clear();controller.abort(reason);
   try{await reader.cancel(reason);}catch{}finally{release();}
  },
 },{highWaterMark:0});
 return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
}

async function relayBody(response,res,status,headers){
 if(!response.body){res.writeHead(status,headers);res.end();return;}
 const reader=response.body.getReader();let disconnected=res.destroyed,outputError;
 const cancel=()=>{reader.cancel().catch(()=>{});};
 const closed=()=>{disconnected=true;cancel();};
 const failed=error=>{outputError=error;cancel();};
 res.on('close',closed);res.on('error',failed);
 try{
  while(!disconnected){
   const {done,value}=await reader.read();
   if(disconnected)break;
   if(outputError)throw outputError;
   if(!res.headersSent)res.writeHead(status,headers);
   if(done){res.end();break;}
   if(!res.write(value))await new Promise((resolve,reject)=>{
    const clean=()=>{res.off('drain',drained);res.off('close',stopped);res.off('error',errored);};
    const drained=()=>{clean();resolve();},stopped=()=>{clean();resolve();},errored=error=>{clean();reject(error);};
    res.once('drain',drained);res.once('close',stopped);res.once('error',errored);
    if(res.destroyed)stopped();
   });
  }
 }catch(error){
  if(!disconnected)throw error;
 }finally{
  await reader.cancel().catch(()=>{});reader.releaseLock();
  res.off('close',closed);res.off('error',failed);
 }
}
export function publicAddress(value){
 let address=value.toLowerCase();
 if(address.includes(':')){try{address=new URL('http://['+address+']/').hostname.slice(1,-1);}catch{return false;}}
 if(address.includes(':')) return !(/^(::|fc|fd|fe8|fe9|fea|feb|ff)/.test(address) || address.startsWith('2001:db8:'));
 const p=address.split('.').map(Number);
 return p.length===4 && p.every(n=>Number.isInteger(n)&&n>=0&&n<=255) && ![0,10,127].includes(p[0]) && !(p[0]===169&&p[1]===254) && !(p[0]===172&&p[1]>=16&&p[1]<=31) && !(p[0]===192&&(p[1]===168 || p[1]===0)) && !(p[0]===100&&p[1]>=64&&p[1]<=127) && p[0]<224;
}
async function safeUrl(value){
 const url=new URL(value);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port && !['80','443'].includes(url.port))throw new Error('Unsupported media URL.');
 const host=url.hostname.replace(/^\[|\]$/g,'');
 let records=dnsCache.get(host);
 if(!records || records.until<Date.now()){
  const addresses=isIP(host)?[{address:host}]:await lookup(host,{all:true});
  if(!addresses.length || addresses.some(r=>!publicAddress(r.address)))throw new Error('Private network media destinations are blocked.');
  records={until:Date.now()+60000};dnsCache.set(host,records);
 }
 return url;
}
async function upstream(value,options={}){
 let url=await safeUrl(value);
 for(let i=0;i<6;i++){
  const response=await fetchMedia(url,{...options,redirect:'manual',headers:{'Accept-Encoding':'identity',Referer:'https://bingebang.st/',...options.headers}});
  if([301,302,303,307,308].includes(response.status)){
   const location=response.headers.get('location');await response.body?.cancel();
   if(!location)throw new Error('Media redirect has no destination.');url=await safeUrl(new URL(location,url).href);continue;
  }
  return {response,url:url.href};
 }
 throw new Error('Too many media redirects.');
}
export function registerResource(session,url,kind='media'){
 const id=createHash('sha256').update(kind+':'+url).digest('hex').slice(0,24);
 if(!session.resources.has(id)){
  if(session.resources.size>=20000)throw new Error('Media playlist is too large.');
  session.resources.set(id,{url,kind});
 }
 return `/stream/${session.id}/${id}`;
}
export function rewritePlaylist(text,base,session){
 if(!text.trimStart().startsWith('#EXTM3U'))throw new Error('The source did not return an HLS playlist.');
 if(/KEYFORMAT="(?:com\.apple|urn:uuid:)/i.test(text))throw new Error('This stream requires DRM playback.');
 const replace=value=>{
  const url=new URL(value,base);if(!['http:','https:'].includes(url.protocol))throw new Error('Unsupported playlist URI.');
  return registerResource(session,url.href,/\.m3u8(?:[?#]|$)/i.test(url.pathname)?'playlist':'media');
 };
 return text.split(/\r?\n/).map(line=>line.startsWith('#')?line.replace(/URI="([^"]+)"/g,(_,value)=>`URI="${replace(value)}"`):line.trim()?replace(line.trim()):line).join('\n');
}
export function createSession(playback,item){
 for(const [id,s]of sessions)if(s.expires<Date.now())sessions.delete(id);
 if(sessions.size>=32)sessions.delete(sessions.keys().next().value);
 const session={id:randomBytes(24).toString('hex'),expires:Date.now()+12*60*60*1000,resources:new Map(),playback,item};
 session.subtitleDefinitions=new Map();
 sessions.set(session.id,session);
 const url=registerResource(session,playback.url,playback.url.startsWith('/media/')?'local':playback.type==='hls'?'playlist':'media');
 const subtitles=(playback.subtitles||[]).map(s=>({...s,url:s.url.startsWith('/')?s.url:registerResource(session,s.url,'subtitle')}));
 for(const subtitle of subtitles)session.subtitleDefinitions.set(subtitle.lang,subtitle);
 return {session:session.id,url,type:playback.type,server:playback.server,subtitles};
}
export function getSession(id){const s=sessions.get(id);if(!s||s.expires<Date.now())throw new Error('Playback session expired. Reopen the title to refresh its source.');s.expires=Date.now()+12*60*60*1000;return s;}
export function addSubtitle(id,subtitle){const session=getSession(id);const key=randomBytes(12).toString('hex');session.resources.set(key,{content:toVtt(subtitle.content),kind:'subtitle'});const track={lang:subtitle.lang,label:subtitle.label,url:`/stream/${session.id}/${key}`};session.subtitleDefinitions.set(track.lang,track);return track;}
export async function serveStream(req,res,pathname,{request=upstream}={}){
 const [, ,id,key]=pathname.split('/');const session=getSession(id);const resource=session.resources.get(key);
 if(!resource)throw new Error('Unknown media resource.');
 if(resource.kind==='caption-segment'){const content=vttSegment(resource.cues,resource.start,resource.end,resource.timestamp);res.writeHead(200,{'Content-Type':'text/vtt; charset=utf-8','Cache-Control':'private, max-age=3600','Content-Length':Buffer.byteLength(content)});res.end(req.method==='HEAD'?undefined:content);return;}
 if(resource.content!==undefined){const content=resource.content;res.writeHead(200,{'Content-Type':resource.kind==='playlist'?'application/vnd.apple.mpegurl':'text/vtt; charset=utf-8','Cache-Control':'private, max-age=3600','Content-Length':Buffer.byteLength(content)});res.end(req.method==='HEAD'?undefined:content);return;}
 const headers={Referer:session.playback.provider==='bingr'?'https://bingr.st/':'https://bingebang.st/'};if(req.headers.range)headers.Range=req.headers.range;
 const controller=new AbortController();
 const disconnected=()=>controller.abort(new DOMException('Playback client disconnected.','AbortError'));
 res.once('close',disconnected);
 try{
 const {response,url}=await request(resource.url,{method:req.method==='HEAD' && resource.kind!=='playlist'?'HEAD':'GET',headers,signal:controller.signal});
 if(!response.ok){await response.body?.cancel();res.writeHead(response.status,{'Content-Type':'text/plain'});res.end('The upstream media server is unavailable. Reopen this title to refresh its link.');return;}
 const contentType=response.headers.get('content-type')||'';
 if(resource.kind==='playlist'||/mpegurl/i.test(contentType)){
  if(Number(response.headers.get('content-length'))>8*1024*1024){await response.body.cancel();throw new Error('Playlist exceeds 8 MB.');}
  let size=0;const parts=[];for await(const chunk of response.body){size+=chunk.length;if(size>8*1024*1024)throw new Error('Playlist exceeds 8 MB.');parts.push(Buffer.from(chunk));}
  const rewritten=rewritePlaylist(Buffer.concat(parts).toString('utf8'),url,session);
  res.writeHead(200,{'Content-Type':'application/vnd.apple.mpegurl','Cache-Control':'private, max-age=30','Content-Length':Buffer.byteLength(rewritten)});res.end(req.method==='HEAD'?undefined:rewritten);return;
 }
 if(resource.kind==='subtitle'){
  const text=await response.text();if(text.length>5*1024*1024)throw new Error('Subtitle exceeds 5 MB.');
  res.writeHead(200,{'Content-Type':'text/vtt; charset=utf-8','Cache-Control':'private, max-age=3600'});res.end(req.method==='HEAD'?undefined:toVtt(text));return;
 }
 const outgoing={'Content-Type':/text\/html/i.test(contentType)?'application/octet-stream':contentType||'application/octet-stream','Cache-Control':'private, max-age=120','Accept-Ranges':'bytes'};
 for(const header of ['content-length','content-range'])if(response.headers.has(header))outgoing[header]=response.headers.get(header);
 if(req.method==='HEAD'){await response.body?.cancel();res.writeHead(response.status,outgoing);res.end();return;}
 await relayBody(response,res,response.status,outgoing);
 }catch(error){
  if(res.destroyed || controller.signal.aborted)return;
  if(error.name==='TimeoutError')throw Object.assign(new Error('The upstream media server timed out. Reopen the title to retry.'),{status:504});
  throw Object.assign(new Error('The upstream media stream failed. Reopen the title to retry.'),{status:502,cause:error});
 }finally{res.off('close',disconnected);}
}

async function readBytes(response,limit,{partial=false}={}) {
 if(!response.ok){await response.body?.cancel();throw new Error('The source could not supply the subtitle or timing data.');}
 const reader=response.body.getReader(),parts=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){if(!partial)throw new Error('Media metadata exceeds its size limit.');parts.push(Buffer.from(value.subarray(0,limit-(size-value.length))));break;}parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(parts);
}
const attributes=line=>Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(m=>[m[1],m[2].replace(/^"|"$/g,'')]));
async function streamTimeline(session,request) {
 let target=session.playback.url,root,rootUrl;
 for(let depth=0;depth<6;depth++){
  const result=await request(target);const text=(await readBytes(result.response,8*1024*1024)).toString('utf8');
  if(!text.startsWith('#EXTM3U'))throw new Error('The source did not return an HLS playlist.');
  root??=text;rootUrl??=result.url;
  const lines=text.split(/\r?\n/),variant=lines.findIndex(l=>l.startsWith('#EXT-X-STREAM-INF:'));
  if(variant>=0){const uri=lines.slice(variant+1).find(l=>l.trim()&&!l.startsWith('#'));if(!uri)throw new Error('The video playlist is empty.');target=new URL(uri,result.url).href;continue;}
  if(!lines.includes('#EXT-X-ENDLIST'))throw new Error('TV subtitles currently require an on-demand HLS stream.');
  if(lines.some((line,index)=>line==='#EXT-X-DISCONTINUITY' && lines.slice(0,index).some(l=>l.startsWith('#EXTINF:'))))throw new Error('This source changes video clocks mid-stream. Use a TV-safe copy to keep captions synchronized.');
  const durations=lines.filter(l=>l.startsWith('#EXTINF:')).map(l=>Number(l.slice(8).split(',')[0]));
  const duration=durations.reduce((a,b)=>a+b,0);if(!duration||duration>86400)throw new Error('The video duration is unavailable.');
  const first=lines.findIndex(l=>l.trim()&&!l.startsWith('#'));if(first<0)throw new Error('The video playlist has no segments.');
  const before=lines.slice(0,first),range=before.findLast(l=>l.startsWith('#EXT-X-BYTERANGE:'))?.slice(17),key=attributes(before.findLast(l=>l.startsWith('#EXT-X-KEY:'))||'');
  const map=attributes(before.findLast(l=>l.startsWith('#EXT-X-MAP:'))||'');
  function rangeHeader(spec){if(!spec)return {};const [length,offset='0']=spec.split('@').map(Number);return {Range:`bytes=${offset}-${offset+length-1}`};}
  const segment=await request(new URL(lines[first],result.url).href,{headers:rangeHeader(range)});
  let bytes=await readBytes(segment.response,key.METHOD==='AES-128'?16*1024*1024:512*1024,{partial:key.METHOD!=='AES-128'});
  if(key.METHOD && key.METHOD!=='NONE'){
   if(key.METHOD!=='AES-128'||!key.URI||key.KEYFORMAT&&key.KEYFORMAT!=='identity')throw new Error('The source encryption does not support subtitle timing inspection.');
   const keyResult=await request(new URL(key.URI,result.url).href),secret=await readBytes(keyResult.response,32);
   const sequence=Number(before.find(l=>l.startsWith('#EXT-X-MEDIA-SEQUENCE:'))?.slice(22)||0);
   const iv=key.IV?Buffer.from(key.IV.replace(/^0x/i,'').padStart(32,'0'),'hex'):Buffer.alloc(16);
   if(!key.IV)iv.writeBigUInt64BE(BigInt(sequence),8);
   const decipher=createDecipheriv('aes-128-cbc',secret,iv);bytes=Buffer.concat([decipher.update(bytes),decipher.final()]);
  }
  let timestamp=transportTimestamp(bytes);
  if(timestamp===undefined&&map.URI){const init=await request(new URL(map.URI,result.url).href,{headers:rangeHeader(map.BYTERANGE)});timestamp=fragmentedTimestamp(bytes,await readBytes(init.response,4*1024*1024));}
  if(timestamp===undefined)throw new Error('Cannot read this source’s video clock for TV subtitles. Try another source or Screen Mirroring.');
  return {root,rootUrl,duration,timestamp};
 }
 throw new Error('Too many nested video playlists.');
}
export async function packageCaptions(id,selection,{subtitles=[],readLocal,request=upstream}={}) {
 const session=getSession(id);
 const send=request;request=(url,options={})=>send(url,{...options,headers:{Referer:session.playback.provider==='bingr'?'https://bingr.st/':'https://bingebang.st/',...options.headers}});
 if(session.playback.type!=='hls')throw new Error('TV subtitle packaging requires an HLS stream.');
 if(!['en','zh','zh-Hans','zh-Hant','dual','off'].includes(selection))throw new Error('Choose English, Chinese, dual captions, or off.');
 for(const subtitle of subtitles)session.subtitleDefinitions.set(subtitle.lang,subtitle);
 const definitions=[...session.subtitleDefinitions.values()].filter(s=>['en','zh','zh-Hans','zh-Hant'].includes(s.lang));
 const fingerprint=JSON.stringify(definitions);
 if(!session.captionBuild||session.captionFingerprint!==fingerprint){
  session.captionFingerprint=fingerprint;
  session.captionBuild=(async()=>{
   const timeline=await streamTimeline(session,request);
   const loaded=await readSubtitleTracks(id,{subtitles,readLocal,request});
   const tracks=loaded.tracks.map(t=>({...t,id:t.lang,cues:parseCues(t.content)})),failures=loaded.failures;
   const english=tracks.find(t=>t.lang==='en'),chinese=tracks.find(t=>t.lang.startsWith('zh'));
   if(english&&chinese)tracks.push({id:'dual',lang:'mul',label:'English + 中文',cues:dualCues(english.cues,chinese.cues)});
   for(const track of tracks){
    const prefix=randomBytes(12).toString('hex');
    const playlist=subtitlePlaylist(timeline.duration,(index,start,end)=>{const key=`${prefix}-${index}.vtt`;session.resources.set(key,{kind:'caption-segment',cues:track.cues,start,end,timestamp:timeline.timestamp});return `/stream/${id}/${key}`;});
    const key=prefix+'.m3u8';session.resources.set(key,{kind:'playlist',content:playlist});track.url=`/stream/${id}/${key}`;
   }
   if(session.resources.size>20000)throw new Error('Playback session has too many resources. Reopen the title.');
   return {...timeline,tracks,failures,masters:new Map()};
  })();
  session.captionBuild.catch(()=>{if(session.captionFingerprint===fingerprint)session.captionBuild=null;});
 }
 const built=await session.captionBuild;
 const chosen=built.tracks.find(t=>t.id===selection)|| (selection==='zh'?built.tracks.find(t=>t.lang.startsWith('zh')):undefined);
 if(selection!=='off'&&!chosen)throw new Error(built.failures.join(' ')||'The selected subtitle language is unavailable.');
 const selected=chosen?.id||'off';
 if(built.masters.has(selected))return built.masters.get(selected);
 const rewritten=rewritePlaylist(built.root,built.rootUrl,session),videoUrl=registerResource(session,session.playback.url,'playlist');
 const key=randomBytes(12).toString('hex')+'.m3u8';
 session.resources.set(key,{kind:'playlist',content:captionMaster(rewritten,videoUrl,built.tracks,chosen?.id||'off')});
 const result={url:`/stream/${id}/${key}`,selection:selected,tracks:built.tracks.map(({id,lang,label})=>({id,lang,label})),duration:built.duration};
 built.masters.set(selected,result);return result;
}

export async function readSubtitleTracks(id,{subtitles=[],readLocal,request=upstream}={}) {
 const session=getSession(id);
 for(const subtitle of subtitles)session.subtitleDefinitions.set(subtitle.lang,subtitle);
 const tracks=[],failures=[];
 for(const definition of session.subtitleDefinitions.values()){
  if(!['en','zh','zh-Hans','zh-Hant'].includes(definition.lang))continue;
  try{
   let content;const local=/^\/stream\/([a-f0-9]+)\/([^/]+)$/.exec(definition.url);
   if(local){
    if(local[1]!==id)throw new Error('Subtitle belongs to another session.');
    const resource=session.resources.get(local[2]);if(!resource||resource.kind!=='subtitle')throw new Error('Subtitle resource is missing.');
    content=resource.content;if(content===undefined)content=(await readBytes((await request(resource.url)).response,5*1024*1024)).toString('utf8');
   }else if(definition.url.startsWith('/'))content=await readLocal(definition.url);
   else content=(await readBytes((await request(definition.url)).response,5*1024*1024)).toString('utf8');
   content=toVtt(content);parseCues(content);tracks.push({lang:definition.lang,label:definition.label,content});
  }catch(error){failures.push(`${definition.label}: ${error.message}`);}
 }
 return {tracks,failures};
}
