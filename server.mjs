import http from 'node:http';
import { promises as fs, createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { createDownloads } from './downloads.mjs';
import { createCatalogueBrowser } from './catalogue.mjs';
import {createBingr,createFailover} from './bingr.mjs';
import { contentAllowed } from './policy.mjs';
import { scrapeCatalogue, resolvePlayback, findSubtitle, getSeriesDetails, getSeriesEpisodes, sourceRequest, catalogueMovie, catalogueSeries } from './sources.mjs';
import { createSession, getSession, addSubtitle, serveStream, packageCaptions, registerResource, readSubtitleTracks } from './relay.mjs';
import { httpUrl, normalizeItem, toVtt, byteRange, DEMOS } from './lib.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(process.env.NOVAFIX_DATA_DIR || path.join(ROOT,'data'), 'library.json');
const MEDIA = path.resolve(process.env.NOVAFIX_MEDIA_DIR || path.join(ROOT,'media'));
const DOWNLOAD_DIR = path.resolve(process.env.NOVAFIX_DOWNLOAD_DIR || path.join(path.dirname(DATA),'downloads'));
const downloads = createDownloads({directory:DOWNLOAD_DIR});
const PORT = Number(process.env.PORT || 4188);
const LAN = process.argv.includes('--lan');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.vtt': 'text/vtt; charset=utf-8', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
await fs.mkdir(path.dirname(DATA), { recursive: true });
await fs.mkdir(MEDIA, { recursive: true });
let db;
try { db = JSON.parse(await fs.readFile(DATA, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw new Error('Cannot read data/library.json. Restore or repair the file before starting.'); db = { items: DEMOS, feeds: [] }; }
db.sources ??= [{ id: 'bingebang', name: 'BingeBang', enabled: true, lastSync: null, error: '', count: 0 }];
db.hiddenItems ??= [];
let writes = Promise.resolve();
function save() { const json = JSON.stringify(db, null, 2); writes = writes.then(async () => { await fs.writeFile(DATA + '.tmp', json); await fs.rename(DATA + '.tmp', DATA); }); return writes; }
await save();
function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
function fail(message, status = 400) { return Object.assign(new Error(message), { status }); }
async function body(req, limit = 2 * 1024 * 1024) {
  const parts = []; let size = 0;
  for await (const part of req) { size += part.length; if (size > limit) throw fail('Request is too large.', 413); parts.push(part); }
  try { return JSON.parse(Buffer.concat(parts)); } catch { throw fail('Invalid JSON.'); }
}
const addresses = Object.values(os.networkInterfaces()).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
const publicUrl = process.env.NOVAFIX_PUBLIC_URL ? new URL(process.env.NOVAFIX_PUBLIC_URL) : null;
if (publicUrl && (!['http:','https:'].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash)) throw new Error('NOVAFIX_PUBLIC_URL must be an HTTP(S) origin without a path, e.g. http://192.168.1.50:4188');
const extraHosts = (process.env.NOVAFIX_ALLOWED_HOSTS || '').split(',').map(h=>h.trim()).filter(Boolean);
const hosts = new Set(['localhost', '127.0.0.1', '[::1]', os.hostname(), ...addresses, ...extraHosts, ...(publicUrl ? [publicUrl.hostname] : [])]);
function trusted(req) {
  const host = new URL('http://' + req.headers.host).hostname;
  if (!hosts.has(host)) throw fail('Unrecognized host.', 403);
  if (req.headers.origin && !['http://' + req.headers.host, ...(publicUrl?.host===req.headers.host ? [publicUrl.origin] : [])].includes(req.headers.origin)) throw fail('Cross-origin changes are disabled.', 403);
  if (req.headers['sec-fetch-site'] === 'cross-site') throw fail('Cross-site request blocked.', 403);
}
async function serveFile(req, res, base, relative) {
  base = await fs.realpath(base);
  let file;
  try { file = await fs.realpath(path.resolve(base, relative)); } catch { throw fail('File not found.', 404); }
  if (!file.startsWith(path.resolve(base) + path.sep)) throw fail('File not found.', 404);
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw fail('File not found.', 404);
  const ext = path.extname(file).toLowerCase();
  if (ext === '.srt') { res.writeHead(200, { 'Content-Type': mime['.vtt'] }); res.end(toVtt(await fs.readFile(file, 'utf8'))); return; }
  let range;
  try { range = byteRange(req.headers.range, stat.size); } catch { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); res.end(); return; }
  const headers = { 'Content-Type': mime[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': range ? range.end - range.start + 1 : stat.size, 'Cache-Control': 'no-cache' };
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file, range || undefined), res);
}
async function readLocalSubtitle(value) {
  if (!/^\/(?:media|subtitles)\/[\w.-]+$/.test(value)) throw fail('Subtitle file not found.',404);
  const base = await fs.realpath(value.startsWith('/media/') ? MEDIA : path.join(ROOT,'public/subtitles'));
  const file = await fs.realpath(path.join(base,path.basename(value)));
  if (!file.startsWith(base+path.sep) || (await fs.stat(file)).size > 5*1024*1024) throw fail('Subtitle file is missing or exceeds 5 MB.');
  return toVtt(await fs.readFile(file,'utf8'));
}
let syncing;
async function syncFeeds() {
  if (syncing) return syncing;
  syncing = (async () => {
    const reports = [];
    for (const feed of db.feeds) {
      try {
        const response = await fetch(feed.url, { signal: AbortSignal.timeout(20000), headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}.`);
        const reader = response.body.getReader(); let length = 0; const chunks = [];
        while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > 2 * 1024 * 1024) { await reader.cancel(); throw new Error('Feed exceeds 2 MB.'); } chunks.push(Buffer.from(value)); }
        const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const entries = Array.isArray(raw) ? raw : raw.items;
        if (!Array.isArray(entries)) throw new Error('Feed must contain an items array.');
        if (entries.length > 2000) throw new Error('Feed exceeds 2,000 entries.');
        const items = entries.map(entry => normalizeItem(entry, feed.id));
        if (!db.feeds.some(f => f.id === feed.id)) continue;
        const existing = new Map(db.items.map(i => [i.id, i]));
        for (const item of items) { item.addedAt = existing.get(item.id)?.addedAt || item.addedAt; existing.set(item.id, item); }
        db.items = [...existing.values()];
        feed.lastSync = new Date().toISOString(); feed.error = ''; feed.count = items.length;
        reports.push({ name: feed.name, count: items.length });
      } catch (error) { feed.error = error.message; reports.push({ name: feed.name, error: error.message }); }
    }
    await save(); return reports;
  })();
  try { return await syncing; } finally { syncing = null; }
}
const bingr=createBingr({cachePath:path.join(path.dirname(DATA),'bingr-cache.json')});
const catalogueBrowser=createFailover(bingr,createCatalogueBrowser({cachePath:path.join(path.dirname(DATA),'catalogue-cache.json'),pageTimeout:3500,requestTimeout:3000}));
if(!db.sources.some(s=>s.id==='bingr'))db.sources.push({id:'bingr',name:'Bingr',enabled:true,lastSync:null,error:'',count:0});
const catalogueItems=new Map();
for(const cached of await catalogueBrowser.cachedItems()){
  try{const item=normalizeItem(cached,'scrape:'+cached.provider);if(contentAllowed(item))catalogueItems.set(item.id,item);}catch{}
}
let sourceSync;
async function syncSources() {
  if(process.env.NOVAFIX_DISABLE_SOURCE_SYNC==='1')return [];
  if (sourceSync) return sourceSync;
  sourceSync = (async () => {
    const reports=[];
    for (const source of db.sources.filter(s=>s.enabled).sort((a,b)=>(a.id==='bingr'?-1:0)-(b.id==='bingr'?-1:0))) {
      try {
        const entries=source.id==='bingr'?await bingr.scrape():await scrapeCatalogue(shortFetch);
        const items=entries.map(i=>normalizeItem(i,'scrape:'+source.id)).filter(i=>!db.hiddenItems.includes(i.id));
        const existing=new Map(db.items.map(i=>[i.id,source.id==='bingr'&&i.provider==='bingebang'?{...i,trendingRank:0}:i]));
        for(const item of items){const previous=existing.get(item.id);item.addedAt=previous?.addedAt || item.addedAt;item.subtitles=previous?.subtitles || item.subtitles;existing.set(item.id,item);}
        const freshIds=new Set(items.map(i=>i.id));db.items=[...items,...existing.values()].filter((i,index,all)=>index<items.length || !freshIds.has(i.id));source.lastSync=new Date().toISOString();source.error='';source.count=items.length;reports.push({name:source.name,count:items.length});
      } catch(error){source.error=error.message;reports.push({name:source.name,error:error.message});}
    }
    await save();return reports;
  })();
  try{return await sourceSync;}finally{sourceSync=null;}
}
const shortFetch=(url,options={})=>fetch(url,{...options,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(3000)]):AbortSignal.timeout(3000)});
async function resolveLive(item){
 const direct=()=>item.provider==='bingr'?bingr.resolve(item):resolvePlayback(item,shortFetch);
 try{return await direct();}catch(primaryError){
  // Provider IDs are unrelated. Switch only after matching title, original
  // release year and type; never reuse an ID from a different catalogue.
  const type=item.type==='movie'?'movie':'tv',title=item.type==='episode'?item.series:item.title;
  const parent=item.type==='episode'?db.items.find(i=>i.type==='series'&&i.provider===item.provider&&i.remoteId===item.remoteId):item;
  const year=parent?.year; if(!year)throw primaryError;
  const name=s=>String(s).toLowerCase().replace(/[^a-z0-9]+/g,'');
  try{
   if(item.provider==='bingebang'){
    const result=await bingr.page({type,query:title});
    const found=result.items.find(i=>name(i.title)===name(title)&&i.year===year);
    if(found)return await bingr.resolve({...found,...(item.type==='episode'?{type:'episode',season:item.season,episode:item.episode}:{} )});
   }else{
    const result=await sourceRequest('/api/search/'+type+'?query='+encodeURIComponent(title),{fetcher:shortFetch});
    const row=(result.results||[]).find(r=>name(r.title||r.name)===name(title)&&String(r.year||r.release_date?.slice(0,4)||r.first_air_date?.slice(0,4))===year);
    if(row){const matched=type==='movie'?catalogueMovie(row):catalogueSeries(row);return await resolvePlayback({...matched,...(item.type==='episode'?{type:'episode',season:item.season,episode:item.episode}:{})},shortFetch);}
   }
  }catch{}
  throw new Error('No working source is available for this title. '+primaryError.message);
 }
}
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https: http: data:; media-src 'self' https: http: blob:; connect-src 'self' https: http:; style-src 'self'; script-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  try {
    trusted(req);
    const u = new URL(req.url, 'http://' + req.headers.host);
    const pathname = decodeURIComponent(u.pathname);
    if (req.method==='GET' && pathname==='/api/health') return json(res,200,{ok:true});
    if (req.method==='GET' && pathname==='/api/downloads') return json(res,200,{items:await downloads.list()});
    if (req.method==='GET' && /^\/api\/downloads\/[a-f0-9]{48}$/.test(pathname)) return json(res,200,await downloads.get(pathname.split('/')[3]));
    if (req.method==='DELETE' && /^\/api\/downloads\/[a-f0-9]{48}$/.test(pathname)) return json(res,200,await downloads.cancel(pathname.split('/')[3]));
    if (['GET','HEAD'].includes(req.method) && /^\/downloads\/[a-f0-9]{48}\/[^/]+$/.test(pathname)) {
      const file=await downloads.file(pathname.split('/')[2]);
      res.setHeader('Content-Disposition',(u.searchParams.get('play')==='1'?'inline':'attachment')+"; filename=\"Novafix.mp4\"; filename*=UTF-8''"+encodeURIComponent(file.filename));
      return await serveFile(req,res,path.dirname(file.file),path.basename(file.file));
    }
    if(req.method==='GET' && ['/api/catalogue/movies','/api/catalogue/series'].includes(pathname)){
      if(u.searchParams.get('refresh')==='1')catalogueBrowser.clear();
      const controller=new AbortController(),cancel=()=>controller.abort(new DOMException('Catalogue client disconnected.','AbortError'));
      res.once('close',cancel);
      try{
        const result=await catalogueBrowser.page({...Object.fromEntries(u.searchParams),type:pathname.endsWith('/series')?'tv':'movie'},{signal:controller.signal});
        if(res.destroyed)return;
        const items=result.items.map(i=>normalizeItem(i,'scrape:'+i.provider));
        for(const item of items){catalogueItems.delete(item.id);catalogueItems.set(item.id,item);}
        while(catalogueItems.size>20000)catalogueItems.delete(catalogueItems.keys().next().value);
        return json(res,200,{...result,items});
      }finally{res.off('close',cancel);}
    }
    if(req.method==='GET' && /^\/api\/series\/[^/]+(?:\/season\/\d+)?$/.test(pathname)){
      const parts=pathname.split('/'),item=db.items.find(i=>i.id===parts[3]);
      if(!item || item.type!=='series' || !contentAllowed(item))throw fail('Series not found.',404);
      if(parts[4]==='season'){
        const items=(await (item.provider==='bingr'?bingr.episodes(item,Number(parts[5])):getSeriesEpisodes(item,Number(parts[5])))).map(e=>normalizeItem(e,'scrape:'+e.provider)).filter(contentAllowed);
        for(const episode of items)catalogueItems.set(episode.id,episode);
        return json(res,200,{items});
      }
      return json(res,200,await (item.provider==='bingr'?bingr.series(item):getSeriesDetails(item)));
    }
    if(req.method==='POST' && pathname==='/api/catalogue/save'){
      const {id}=await body(req);const existing=db.items.find(i=>i.id===id);
      const item=existing || catalogueItems.get(id);
      if(item && !contentAllowed(item))throw fail('This title is hidden by your catalogue preferences.',403);
      if(!item)throw fail('This catalogue page expired. Refresh it and try again.',410);
      if(!existing)db.items.push(item);
      db.hiddenItems=db.hiddenItems.filter(hidden=>hidden!==id);
      await save();return json(res,200,item);
    }
    if (['GET','HEAD'].includes(req.method) && pathname.startsWith('/stream/')) {
      const [, ,id,key]=pathname.split('/'),resource=getSession(id).resources.get(key);
      if(resource?.kind==='local') return await serveFile(req,res,MEDIA,resource.url.slice(7));
      return await serveStream(req,res,pathname);
    }
    if (req.method === 'POST' && /^\/api\/items\/[^/]+\/resolve$/.test(pathname)) {
      const item=db.items.find(i=>i.id===pathname.split('/')[3]);if(!item)throw fail('Title not found.',404);
      if(!contentAllowed(item))throw fail('This title is hidden by your catalogue preferences.',403);
      if(item.type==='series')throw fail('Choose an episode from the series first.');
      if(!item.provider)return json(res,200,createSession({url:item.url,type:/\.m3u8(?:[?#]|$)/i.test(item.url)?'hls':'file',subtitles:item.subtitles},item));
      const playback=await resolveLive(item);return json(res,200,createSession(playback,item));
    }
    if (req.method==='POST' && /^\/api\/playback\/[a-f0-9]{48}\/captions$/.test(pathname)) {
      const id=pathname.split('/')[3],session=getSession(id),{selection}=await body(req);
      const item=db.items.find(i=>i.id===session.item.id)||session.item;
      return json(res,200,await packageCaptions(id,selection,{subtitles:item.subtitles,readLocal:readLocalSubtitle}));
    }
    if (req.method==='POST' && /^\/api\/playback\/[a-f0-9]{48}\/download$/.test(pathname)) {
      const session=getSession(pathname.split('/')[3]),options=await body(req);
      const item=db.items.find(i=>i.id===session.item.id)||session.item;
      const inputUrl=registerResource(session,session.playback.url,session.playback.url.startsWith('/media/')?'local':session.playback.type==='hls'?'playlist':'media');
      const loaded=options.subtitles===false&&!options.burn ? {tracks:[],failures:[]} : await readSubtitleTracks(session.id,{subtitles:item.subtitles,readLocal:readLocalSubtitle});
      if(loaded.failures.length)throw fail(loaded.failures.join(' ')+' Fix the subtitle file or choose video and audio only.');
      const subtitleTracks=loaded.tracks;
      return json(res,202,await downloads.start({item,input:'http://127.0.0.1:'+server.address().port+inputUrl,hls:session.playback.type==='hls',duration:Math.min(86400,Math.max(0,Number(options.duration)||0)),subtitleTracks,burn:options.burn||''}));
    }
    if (req.method === 'POST' && /^\/api\/playback\/[a-f0-9]+\/subtitles$/.test(pathname)) {
      const id=pathname.split('/')[3];const session=getSession(id);const {lang}=await body(req);
      if(!['en','zh'].includes(lang))throw fail('Choose English or Chinese.');
      return json(res,200,addSubtitle(id,await findSubtitle(session.playback,session.item,lang)));
    }
    if(req.method==='PATCH' && pathname==='/api/sources/bingebang'){
      const {enabled}=await body(req);if(typeof enabled!=='boolean')throw fail('enabled must be true or false.');
      for(const source of db.sources)source.enabled=enabled;await save();if(enabled)await syncSources();return json(res,200,{ok:true});
    }
    if (req.method === 'GET' && pathname === '/api/library') return json(res, 200, { items:db.items.filter(contentAllowed), feeds:db.feeds, sources:db.sources, sourceSyncing:!!sourceSync,sourceHealth:catalogueBrowser.status(), lan: LAN, addresses, publicUrl:publicUrl?.origin||'', port: server.address().port });
    if (req.method === 'POST' && pathname === '/api/items') { const item = normalizeItem(await body(req)); db.items = [item, ...db.items.filter(i => i.id !== item.id)]; await save(); return json(res, 201, item); }
    if (req.method === 'DELETE' && pathname.startsWith('/api/items/')) { const id=pathname.split('/').pop();if(db.items.find(i=>i.id===id)?.provider)db.hiddenItems.push(id);db.items = db.items.filter(i => i.id !== id); await save(); return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && /^\/api\/items\/[^/]+\/subtitles$/.test(pathname)) {
      const item = db.items.find(i => i.id === pathname.split('/')[3]);
      if (!item) throw fail('Title not found.', 404);
      const input = await body(req);
      const validated = normalizeItem({ ...item, subtitles: [input] }, item.sourceId).subtitles[0];
      if (!validated) throw fail('A valid English or Chinese subtitle track URL is required.');
      item.subtitles = [...item.subtitles.filter(t => t.lang !== validated.lang), validated];
      await save(); return json(res, 200, item);
    }
    if (req.method === 'POST' && pathname === '/api/feeds') {
      const input = await body(req); const url = httpUrl(input.url);
      if (!url) throw fail('Enter a valid HTTP(S) JSON feed URL.');
      if (db.feeds.some(f => f.url === url)) throw fail('This feed is already connected.');
      if (db.feeds.length >= 20) throw fail('Up to 20 feeds are supported.');
      db.feeds.push({ id: randomUUID(), name: String(input.name || 'Catalogue feed').slice(0, 100), url, lastSync: null, error: '' });
      await save(); const reports = await syncFeeds(); return json(res, 201, reports);
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/feeds/')) {
      const id = pathname.split('/').pop(); db.feeds = db.feeds.filter(f => f.id !== id); db.items = db.items.filter(i => i.sourceId !== id); await save(); return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/sync') {catalogueBrowser.clear();return json(res, 200, [...await syncSources(),...await syncFeeds()]);}
    if (req.method === 'POST' && pathname === '/api/upload') {
      const name = path.basename(u.searchParams.get('name') || ''); const ext = path.extname(name).toLowerCase();
      if (!['.mp4', '.m4v', '.mov', '.webm', '.vtt', '.srt'].includes(ext)) throw fail('Use MP4, M4V, MOV, WebM, VTT, or SRT files.');
      const limit = ['.srt', '.vtt'].includes(ext) ? 5 * 1024 * 1024 : 8 * 1024 ** 3;
      if (Number(req.headers['content-length'] || 0) > limit) throw fail('File exceeds the upload limit.', 413);
      const fileName = randomUUID() + ext; const file = path.join(MEDIA, fileName); let size = 0;
      try { await pipeline(req, new Transform({ transform(chunk, enc, cb) { size += chunk.length; cb(size > limit ? fail('File exceeds the upload limit.', 413) : null, chunk); } }), createWriteStream(file, { flags: 'wx' })); }
      catch (error) { await fs.unlink(file).catch(() => {}); throw error; }
      return json(res, 201, { url: '/media/' + fileName, name });
    }
    if (['GET', 'HEAD'].includes(req.method)) {
      if (pathname.startsWith('/api/')) throw fail('Endpoint not found.', 404);
      if (pathname.startsWith('/media/')) return await serveFile(req, res, MEDIA, pathname.slice(7));
      return await serveFile(req, res, path.join(ROOT, 'public'), pathname === '/' ? 'index.html' : pathname.slice(1));
    }
    throw fail('Endpoint not found.', 404);
  } catch (error) {
    if(res.destroyed)return;
    if(!res.headersSent)json(res,error.status || 400,{error:error.name==='TimeoutError'?'The live source did not respond in time. Try again later.':error.message});
    else res.destroy(); // A broken media response must end; later requests still work.
  }
});
server.requestTimeout = 60 * 60 * 1000;
server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`NOVAFIX · http://localhost:${server.address().port}`);
  if (publicUrl) console.log(`Homelab · ${publicUrl.origin}`);
  if (LAN && !publicUrl) for (const address of addresses) console.log(`TV / phone · http://${address}:${server.address().port}`);
  else if(!LAN) console.log('For TV access, use npm run start:lan on a trusted Wi-Fi network.');
});
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try PORT=${PORT + 1} npm start` : error.message); process.exit(1); });
const timer = setInterval(() => Promise.all([syncSources(),syncFeeds(),downloads.cleanup()]).catch(console.error), 15 * 60 * 1000); timer.unref();
downloads.cleanup().catch(console.error);
syncFeeds().catch(console.error);
if(process.env.NOVAFIX_DISABLE_SOURCE_SYNC!=='1')syncSources().catch(console.error);
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { clearInterval(timer); downloads.close(); server.close(() => { catalogueBrowser.flush().catch(console.error).finally(()=>process.exit(0)); }); const forced=setTimeout(()=>process.exit(0),10000); forced.unref(); });
