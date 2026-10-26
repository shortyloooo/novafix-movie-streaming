import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { randomBytes, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { toVtt } from './lib.mjs';
const sessions=new Map();
const dnsCache=new Map();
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
  const response=await fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(45000),headers:{'Accept-Encoding':'identity',Referer:'https://bingebang.st/',...options.headers}});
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
 sessions.set(session.id,session);
 const url=registerResource(session,playback.url,playback.type==='hls'?'playlist':'media');
 const subtitles=(playback.subtitles||[]).map(s=>({...s,url:registerResource(session,s.url,'subtitle')}));
 return {session:session.id,url,type:playback.type,server:playback.server,subtitles};
}
export function getSession(id){const s=sessions.get(id);if(!s||s.expires<Date.now())throw new Error('Playback session expired. Reopen the title to refresh its source.');s.expires=Date.now()+12*60*60*1000;return s;}
export function addSubtitle(id,subtitle){const session=getSession(id);const key=randomBytes(12).toString('hex');session.resources.set(key,{content:toVtt(subtitle.content),kind:'subtitle'});return {lang:subtitle.lang,label:subtitle.label,url:`/stream/${session.id}/${key}`};}
export async function serveStream(req,res,pathname){
 const [, ,id,key]=pathname.split('/');const session=getSession(id);const resource=session.resources.get(key);
 if(!resource)throw new Error('Unknown media resource.');
 if(resource.content!==undefined){res.writeHead(200,{'Content-Type':'text/vtt; charset=utf-8','Cache-Control':'private, max-age=3600'});res.end(req.method==='HEAD'?undefined:resource.content);return;}
 const headers={};if(req.headers.range)headers.Range=req.headers.range;
 const {response,url}=await upstream(resource.url,{method:req.method==='HEAD' && resource.kind!=='playlist'?'HEAD':'GET',headers});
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
 res.writeHead(response.status,outgoing);
 if(req.method==='HEAD'){await response.body?.cancel();res.end();return;}
 try{await pipeline(Readable.fromWeb(response.body),res);}catch(error){if(!res.destroyed)throw error;}
}
