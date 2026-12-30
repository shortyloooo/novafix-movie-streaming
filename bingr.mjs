import {createCatalogueBrowser} from './catalogue.mjs';
import {contentAllowed} from './policy.mjs';
const ORIGIN='https://bingr.st',API='https://api.bingr.st/api';
const genres={Animation:16,Action:28,Drama:18,Horror:27,'Sci-fi':878,Fantasy:14,Comedy:35,Crime:80,Documentary:99,Romance:10749,Thriller:53};
const today=()=>new Date().toISOString().slice(0,10);
export function createBingr({fetcher=fetch,cachePath}={}){
 const cache=new Map();
 async function read(url,{signal,json=true}={}){
  const r=await fetcher(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(6500)]):AbortSignal.timeout(6500),headers:{Accept:json?'application/json':'text/html',Referer:ORIGIN+'/'}});
  if(!r.ok)throw new Error(`Bingr returned HTTP ${r.status}.`);
  const reader=r.body.getReader();let size=0;const parts=[];
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4*1024*1024){await reader.cancel();throw new Error('Bingr response is too large.');}parts.push(value);}
  const text=Buffer.concat(parts).toString('utf8');
  if(/cf-chl-|Just a moment|Verify you are human/i.test(text))throw new Error('Bingr requires browser verification.');
  return json?JSON.parse(text):text;
 }
 async function detail(type,id,signal){
  const key=type+':'+id,old=cache.get(key);if(old&&old.until>Date.now())return old.data;
  const data=await read(`${API}/details/${type}/${id}?v=1`,{signal});cache.set(key,{data,until:Date.now()+15*60*1000});if(cache.size>2000)cache.delete(cache.keys().next().value);return data;
 }
 function item(d,type){
  const animation=(d.genres||[]).includes('Animation'),languages=d.spoken_languages||[];
  // The provider omits original language/country. Ambiguous animation stays
  // hidden instead of treating dubbed anime as Western animation.
  return {provider:'bingr',externalId:type+':'+d.id,remoteId:String(d.id),sourcePage:`${ORIGIN}/${type}/${d.id}`,url:'',title:d.title,type:type==='tv'?'series':'movie',series:type==='tv'?d.title:'',year:String(d.year),releaseDate:d.release_date||d.year+'-01-01',duration:d.runtime?d.runtime+' min':type==='tv'?'TV series':'',genre:(d.genres||[]).join(' · '),description:d.overview||'',poster:d.poster_clean||d.poster||'',backdrop:d.backdrop||'',heat:Number(d.rating)||0,seasonCount:(d.seasons||[]).length,policyChecked:!animation,anime:false,genreIds:animation?[16]:[],originalLanguage:'',originCountries:[],credit:'Catalogue & playback source: Bingr',creditUrl:`${ORIGIN}/${type}/${d.id}`};
 }
 async function adapter(url,{signal}={}){
  const input=new URL(url),parts=input.pathname.split('/').filter(Boolean),query=input.searchParams,type=parts[2]==='tv'?'tv':'movie';
  if(parts[1]==='discover'||parts[1]==='search'){
   const p=new URLSearchParams({page:query.get('page')||'1'});
   if(parts[1]==='search')p.set('query',query.get('query')||'');
   else{
    p.set('sort_by',query.get('sort')==='date.asc'?'primary_release_date.asc':query.get('sort')==='date.desc'?'primary_release_date.desc':'popularity.desc');
    if(type==='tv')p.set('sort_by',p.get('sort_by').replace('primary_release_date','first_air_date'));
    p.set('from',(query.get('year_gte')||'2001')+'-01-01');p.set('to',[(query.get('year_lte')||'9999')+'-12-31',today()].sort()[0]);p.set('released','true');
    if(query.get('genres'))p.set('with_genres',query.get('genres'));
   }
   let data;
   if(parts[1]==='search'){
    const kind=type==='tv'?'series':'movie',found=await read(`https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(query.get('query')||'')}.json`,{signal});
    const candidates=(found.metas||[]).filter(m=>/^tt\d+$/.test(m.id)&&Number(String(m.releaseInfo||m.year).slice(0,4))>=2001).slice(0,100),all=[];let nextMeta=0;
    const mapped=new Array(candidates.length);
    await Promise.all(Array.from({length:3},async()=>{for(;;){const i=nextMeta++;if(i>=candidates.length)return;const m=candidates[i];try{const key='meta:'+m.id;let full=cache.get(key)?.data;if(!full){full=(await read(`https://v3-cinemeta.strem.io/meta/${kind}/${m.id}.json`,{signal})).meta;cache.set(key,{data:full,until:Date.now()+86400000});}if(full?.moviedb_id)mapped[i]={...m,moviedb_id:full.moviedb_id,year:String(m.releaseInfo||m.year).slice(0,4)};}catch(error){if(signal?.aborted)throw error;}}}));
    all.push(...mapped.filter(Boolean));const page=Number(p.get('page'));
    data={page,total_pages:Math.max(1,Math.ceil(all.length/20)),total_results:all.length,results:all.slice((page-1)*20,page*20).map(m=>({id:m.moviedb_id,year:m.year}))};
   }else data=await read(`${API}/${parts[1]}/${type}?${p}`,{signal});
   if(!Array.isArray(data.results))throw new Error('Bingr catalogue format changed.');
   const rows=new Array(data.results.length);let next=0;
   await Promise.all(Array.from({length:3},async()=>{for(;;){const i=next++;if(i>=rows.length)return;const raw=data.results[i];let d;try{d=await detail(type,raw.id,signal);}catch(error){if(signal?.aborted)throw error;rows[i]={id:raw.id,year:raw.year,genre_ids:[16]};continue;}
    const entry=item(d,type);
    if(entry.genreIds.includes(16)&&/^tt\d+$/.test(d.imdb_id||''))try{
     const kind=type==='tv'?'series':'movie',key='meta:'+d.imdb_id;let meta=cache.get(key)?.data;
     if(!meta){meta=(await read(`https://v3-cinemeta.strem.io/meta/${kind}/${d.imdb_id}.json`,{signal})).meta;cache.set(key,{data:meta,until:Date.now()+86400000});}
     if(meta?.country){entry.originCountries=String(meta.country).split(/,\s*/).map(c=>({Japan:'JP',China:'CN','South Korea':'KR'})[c]||c);entry.anime=entry.originCountries.some(c=>['JP','CN','KR'].includes(c));entry.policyChecked=true;}
    }catch(error){if(signal?.aborted)throw error;}
    const within=Number(d.year)>=Number(query.get('year_gte')||2001)&&Number(d.year)<=Number(query.get('year_lte')||9999)&&(!d.release_date||d.release_date<=today());rows[i]={...d,year:within?d.year:1900,release_date:d.release_date,first_air_date:d.release_date,genre_ids:entry.genreIds,origin_country:entry.originCountries,is_anime:entry.anime,policyChecked:entry.policyChecked,_item:entry};}}));
   const last=Number(data.total_pages)||1,total=data.total_results||((last-1)*20+(Number(data.page)===last?rows.length:20));
   if(Number(data.page)<last)while(rows.length<20)rows.push({id:'hidden-'+rows.length,year:0});
   return Response.json({page:Number(data.page)||Number(p.get('page')),total_results:total,results:rows});
  }
  // Ambiguous animated listings are deliberately not accepted without origin metadata.
  return Response.json({genre_ids:[16]});
 }
 const browser=createCatalogueBrowser({fetcher:adapter,cachePath,provider:'bingr',sourcePageSize:20,browsePageSize:20,mapMovie:r=>r._item,mapSeries:r=>r._item,pageTimeout:10000});
 return {...browser,
  async page(input,context){return {...await browser.page(input,context),activeSource:'Bingr',estimatedTotal:!input?.query,warning:input?.query?'':'Bingr counts exclude some hidden listings; broad browsing is capped at 500 source pages. Narrow the year range to find more titles.'};},
  async scrape(){const [movies,shows]=await Promise.all([browser.page({sort:'hot'}),browser.page({type:'tv',sort:'hot'})]);return [...movies.items.filter(i=>i.releaseDate<=today()).map((i,n)=>({...i,trendingRank:n+1})),...shows.items];},
  async series(item){const d=await detail('tv',item.remoteId);return {description:d.overview||item.description,seasons:(d.seasons||[]).filter(s=>s.season>0&&s.air_date&&s.air_date<=today()).map(s=>({number:s.season,name:s.name||'Season '+s.season,count:s.episodes,total:s.episodes}))};},
  async episodes(show,season){if(!Number.isSafeInteger(season)||season<0||season>1000)throw new Error('Invalid season.');const data=await read(`${API}/episodes/${show.remoteId}/${season}`);return (data.episodes||[]).filter(e=>e.air_date&&e.air_date<=today()).map(e=>({...show,id:undefined,externalId:`episode:${show.remoteId}:${season}:${e.episode}`,type:'episode',series:show.title,title:e.title||'Episode '+e.episode,season,episode:e.episode,description:e.overview||'',releaseDate:e.air_date,year:e.air_date.slice(0,4),poster:e.still||show.poster}));},
  async resolve(item){
   if(!/^\d+$/.test(item.remoteId))throw new Error('Invalid Bingr title.');
   const path=item.type==='episode'?`/watch/tv/${item.remoteId}/${item.season}/${item.episode}`:`/watch/movie/${item.remoteId}`;
   const html=await read(ORIGIN+path,{json:false});
   // Read a normal link supplied in server-rendered HTML. Never execute or
   // decrypt remote player code, or synthesize a signed URL.
   const urls=[...html.matchAll(/https:\/\/[^\s"<>\\]+\.m3u8[^\s"<>\\]*/g)].map(m=>m[0].replaceAll('&amp;','&'));
   for(const url of [...new Set(urls)]){try{const manifest=await read(url,{json:false});if(manifest.trimStart().startsWith('#EXTM3U'))return {url,type:'hls',server:'Bingr Direct',subtitles:[],imdb:(await detail(item.type==='episode'?'tv':'movie',item.remoteId)).imdb_id||'',provider:'bingr'};}catch{}}
   throw new Error('Bingr did not provide an available direct stream for this title.');
  }
 };
}
export function createFailover(primary,backup,{now=Date.now,cooldown=60000}={}){
 let blockedUntil=0,active='Bingr';
 return {async page(options,context){let error;if(now()>=blockedUntil){try{const result=await primary.page(options,context);active='Bingr';return {...result,activeSource:active};}catch(e){if(context?.signal?.aborted)throw e;error=e;blockedUntil=now()+cooldown;}}
  try{const result=await backup.page(options,context);active='BingeBang';return {...result,activeSource:active,warning:'Switched to BingeBang because Bingr is unavailable.'};}catch(e){throw new Error(`Both live sources are unavailable. ${error?.message||e.message}`);}},
  clear(){blockedUntil=0;primary.clear();backup.clear();},async flush(){await Promise.all([primary.flush(),backup.flush()]);},async cachedItems(){return [...await primary.cachedItems(),...await backup.cachedItems()];},status(){return {active,primary:'Bingr',backup:'BingeBang',retryAt:blockedUntil};}};
}
