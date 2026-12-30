import { MIN_MOVIE_YEAR, titleYear, genreIds, animeStatus } from './policy.mjs';
import { createHash } from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {toVtt} from './lib.mjs';

export const BINGE_ORIGIN = 'https://bingebang.st';
// This is the public response format used by the site's ordinary web player,
// not a video DRM key. No source JavaScript is evaluated.
const RESPONSE_SALT = '9e2b7c41a0f6d85b3c1e7a94f25d0b86';
const genres = {10759:'Action & Adventure',10765:'Sci-fi & Fantasy',10762:'Kids',10764:'Reality',10766:'Soap',10767:'Talk',10768:'War & Politics',28:'Action',12:'Adventure',16:'Animation',35:'Comedy',80:'Crime',99:'Documentary',18:'Drama',10751:'Family',14:'Fantasy',36:'History',27:'Horror',10402:'Music',9648:'Mystery',10749:'Romance',878:'Sci-fi',10770:'TV movie',53:'Thriller',10752:'War',37:'Western'};
let retryAt = 0;
export function decodeResponse(input, ticket, salt = RESPONSE_SALT) {
  if (!input?.enc) return input;
  const bytes = Buffer.from(input.enc, 'base64url');
  if (bytes.length < 17 || bytes.length > 8 * 1024 * 1024) throw new Error('Invalid provider response.');
  const key = createHash('sha256').update(salt + ticket).digest();
  const nonce = bytes.subarray(0, 16), data = bytes.subarray(16), plain = Buffer.alloc(data.length);
  for (let start = 0; start < data.length; start += 32) {
    const counter = Buffer.alloc(4); counter.writeUInt32BE(start / 32);
    const block = createHash('sha256').update(Buffer.concat([key, nonce, counter])).digest();
    for (let i = 0; i < Math.min(32, data.length - start); i++) plain[start + i] = data[start + i] ^ block[i];
  }
  try { return JSON.parse(plain.toString('utf8')); } catch { throw new Error('The source changed its player protocol. Its source page is still available.'); }
}
export function playerConfig(html) {
  // Read the publicly embedded data without eval(), new Function(), or a browser.
  let text = html;
  const encoded = /var k=\[([\d,\s]+)\],d=\[([\d,\s]+)\]/.exec(html);
  if (encoded) {
    const key = JSON.parse('[' + encoded[1] + ']'), data = JSON.parse('[' + encoded[2] + ']');
    if (!key.length || data.length > 200000) throw new Error('Invalid player page.');
    text = Buffer.from(data.map((v, i) => v ^ key[i % key.length])).toString('utf8');
  }
  const ticket = /\bticket:\s*"([^"\r\n]{10,3000})"/.exec(text)?.[1];
  if (!ticket) throw new Error(/turnstile|captcha|just a moment/i.test(html) ? 'The source requires browser verification. Open its source page; verification is not bypassed.' : 'The source did not provide a public playback ticket.');
  return { ticket, imdb: /\bimdb:\s*"(tt\d+)"/.exec(text)?.[1] || '', sourcesUrl: '/api/player/sources' };
}
async function limited(response, max = 8 * 1024 * 1024) {
  if (Number(response.headers.get('content-length')) > max) throw new Error('Provider response is too large.');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) { size += chunk.length; if (size > max) throw new Error('Provider response is too large.'); chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks).toString('utf8');
}
async function request(path, { ticket, json = true, fetcher = fetch, signal, timeoutMs = 25000 } = {}) {
  if (Date.now() < retryAt) throw new Error('Source rate limit reached. Wait before retrying.');
  const url = new URL(path, BINGE_ORIGIN);
  if (url.origin !== BINGE_ORIGIN) throw new Error('Invalid provider URL.');
  const response = await fetcher(url.href, { signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs), headers: { Accept: json ? 'application/json' : 'text/html', Referer: BINGE_ORIGIN + '/', ...(ticket ? { 'X-BB-Player': '1', 'X-BB-Ticket': ticket } : {}) } });
  if (response.status === 429) { retryAt = Date.now() + Math.max(60, Number(response.headers.get('retry-after')) || 60) * 1000; throw new Error('The source is rate limiting requests. Try again later.'); }
  if (!response.ok) throw new Error(`BingeBang returned HTTP ${response.status}.`);
  const text = await limited(response);
  if (!json) return text;
  let data; try { data = JSON.parse(text); } catch { throw new Error('The source returned a verification page instead of catalogue data.'); }
  const decoded = ticket ? decodeResponse(data, ticket) : data;
  if (decoded?.error === 'turnstile_required' || decoded?.error === 'turnstile_failed') throw new Error('The source requires browser verification. Open its source page; verification is not bypassed.');
  if (decoded?.error === 'rate_limited') { retryAt = Date.now() + (decoded.retry_after || 60) * 1000; throw new Error('Source rate limit reached. Try again later.'); }
  return decoded;
}
const picture = (file, size = 'w780') => /^\/[\w.-]+$/.test(file || '') ? `https://image.tmdb.org/t/p/${size}${file}` : '';
function sourcePath(value) { const u = new URL(value, BINGE_ORIGIN); if (u.origin !== BINGE_ORIGIN || !/^\/(movie|tv)\/(watch|play)\/[\w-]+(?:\/\d+\/\d+)?$/.test(u.pathname)) throw new Error('Invalid source page.'); return u; }
export function catalogueMovie(row) {
  const page = sourcePath(row.url);
  return { ...policyFields(row), externalId: 'movie:' + row.id, provider: 'bingebang', remoteId: String(row.id), sourcePage: page.href, url: '', title: row.title || row.original_title, type:'movie', year:String(row.year || row.release_date?.slice(0,4) || ''), releaseDate:row.release_date || '1900-01-01', duration:row.runtime ? row.runtime + ' min' : '', genre:(row.genre_ids || []).map(id=>genres[id]).filter(Boolean).join(' · ') || 'Movie', description:row.overview || '', poster:picture(row.poster_path), backdrop:picture(row.backdrop_path, 'w1280'), credit:'Catalogue & playback source: BingeBang', creditUrl:page.href };
}
export function catalogueEpisode(row) {
  const page = sourcePath(row.show_url);
  return { ...policyFields(row), externalId:'episode:' + (row.episode_id || `${row.show_id}:${row.season}:${row.episode}`), provider:'bingebang', remoteId:String(row.show_id), sourcePage:page.href, url:'', title:row.show_name + ' · S' + String(row.season).padStart(2,'0') + 'E' + String(row.episode).padStart(2,'0'), type:'episode', series:row.show_name, season:row.season, episode:row.episode, genre:'TV episode', description:row.name || '', poster:picture(row.still_path || row.show_backdrop), backdrop:picture(row.show_backdrop,'w1280'), releaseDate:row.air_date || '1900-01-01', credit:'Catalogue & playback source: BingeBang', creditUrl:page.href };
}
const metadataCaches=new WeakMap();
function metadataCache(fetcher){let cache=metadataCaches.get(fetcher);if(!cache){cache=new Map();metadataCaches.set(fetcher,cache);}return cache;}
function policyFields(row){return {heat:Number(row.popularity || row.heat)||0,trendingRank:Number(row.trendingRank)||0,featuredRank:Number(row.featuredRank)||0,policyChecked:true,anime:animeStatus(row)===true,genreIds:genreIds(row),originalLanguage:row.original_language || row.originalLanguage || '',originCountries:(row.production_countries || row.origin_country || []).map(c=>typeof c==='string'?c:c.code || c.iso_3166_1).filter(Boolean)};}
export async function filterCatalogueRows(rows,type='movie',fetcher=fetch,{signal,timeoutMs=8000,requestDetail,onIncomplete}={}){
 const cache=metadataCache(fetcher),accepted=new Array(rows.length);let next=0;
 const detailRequest=requestDetail || ((url,options)=>request(url,{...options,fetcher}));
 // Preserve source order while checking ambiguous animation with a small,
 // bounded worker pool. Known live-action titles need no metadata requests.
 const worker=async()=>{
  for(;;){
   signal?.throwIfAborted();const index=next++;if(index>=rows.length)return;
   const row=rows[index];if(titleYear(row)<MIN_MOVIE_YEAR)continue;
   let full=row,status=animeStatus(row);
   if(status===null){
    const key=type+':'+row.id;let saved=cache.get(key);
    if(!saved || saved.until<Date.now()){
     try{const detail=await detailRequest(`/api/${type}/${encodeURIComponent(row.id)}`,{signal,timeoutMs});saved={data:detail,until:Date.now()+24*60*60*1000};}
     catch(error){signal?.throwIfAborted();saved={error:true,until:Date.now()+30000};}
     cache.set(key,saved);if(cache.size>5000)cache.delete(cache.keys().next().value);
    }
    if(saved.error){onIncomplete?.();continue;}
    full={...row,...saved.data};status=animeStatus(full);
   }
   if(status===false)accepted[index]={...full,policyChecked:true,anime:false};
  }
 };
 await Promise.all(Array.from({length:Math.min(3,rows.length)},worker));
 return accepted.filter(Boolean);
}
export function catalogueSeries(row){
 const page=sourcePath(row.url);
 return {...policyFields(row),externalId:'series:'+row.id,provider:'bingebang',remoteId:String(row.id),sourcePage:page.href,url:'',title:row.name || row.original_name,type:'series',series:row.name || row.original_name,year:String(row.year || row.first_air_date?.slice(0,4) || ''),releaseDate:row.first_air_date || '1900-01-01',seasonCount:Number(row.number_of_seasons)||0,duration:row.number_of_seasons?row.number_of_seasons+' seasons':'TV series',genre:(row.genre_ids || []).map(id=>genres[id]).filter(Boolean).join(' · ') || 'TV series',description:row.overview || '',poster:picture(row.poster_path),backdrop:picture(row.backdrop_path,'w1280'),credit:'Catalogue & playback source: BingeBang',creditUrl:page.href};
}
export async function getSeriesDetails(item,fetcher=fetch){
 const detail=await request('/api/tv/'+encodeURIComponent(item.remoteId),{fetcher});
 if(animeStatus(detail)!==false)throw new Error('Anime is hidden by your catalogue preferences.');
 return {description:detail.overview || item.description,seasons:(detail.seasons || []).filter(s=>Number(s.available_episodes)>0).map(s=>({number:s.season_number,name:s.name || 'Season '+s.season_number,count:s.available_episodes,total:s.episode_count}))};
}
export async function getSeriesEpisodes(item,season,fetcher=fetch){
 if(!Number.isSafeInteger(season)||season<0||season>1000)throw new Error('Invalid season.');
 const data=await request(`/api/tv/${encodeURIComponent(item.remoteId)}/season/${season}`,{fetcher});
 return (data.episodes || []).filter(e=>e.play_url).map(e=>({...catalogueEpisode({episode_id:e.id,show_id:item.remoteId,show_name:item.title,show_url:item.sourcePage,still_path:e.still_path,show_backdrop:'',season,episode:e.episode_number,name:e.overview || e.name,air_date:e.air_date,genreIds:item.genreIds,originalLanguage:item.originalLanguage,policyChecked:true,anime:false}),title:e.name || 'Episode '+e.episode_number,year:e.air_date?.slice(0,4) || item.year,duration:e.runtime?e.runtime+' min':'',poster:picture(e.still_path) || item.poster}));
}
export async function scrapeCatalogue(fetcher=fetch){
 const [daily,weekly,movies,shows,victorious,icarly,brooklyn]=await Promise.all([
  request('/api/list/trending_movie_day?limit=48',{fetcher}),request('/api/list/trending_movie_week?limit=48',{fetcher}),request('/api/discover/movie?sort=popularity.desc&year_gte=2001',{fetcher}),request('/api/discover/tv?sort=popularity.desc&year_gte=2001',{fetcher}),request('/api/search/tv?query=Victorious',{fetcher}),request('/api/search/tv?query=iCarly',{fetcher}),request('/api/search/tv?query=Brooklyn%20Nine-Nine',{fetcher})
 ]);
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const movieMap=new Map();for(const row of [...(daily.results || []),...(weekly.results || []),...(movies.results || [])])if(!movieMap.has(row.id)&&(!row.release_date || row.release_date<=today))movieMap.set(row.id,row);
 const eligible=await filterCatalogueRows([...movieMap.values()],'movie',fetcher);
 const dailyIds=(daily.results || []).map(r=>r.id).filter(id=>eligible.some(r=>r.id===id));
 const hot=eligible.map(r=>catalogueMovie({...r,trendingRank:dailyIds.includes(r.id)?dailyIds.indexOf(r.id)+1:0})).sort((a,b)=>(a.trendingRank || 9999)-(b.trendingRank || 9999)||b.heat-a.heat);
 const showMap=new Map();let featured=0;for(const row of [...(victorious.results || []),...(icarly.results || []),...(brooklyn.results || [])]){if(!showMap.has(row.id))showMap.set(row.id,{...row,featuredRank:++featured});}
 for(const row of shows.results || [])if(!showMap.has(row.id))showMap.set(row.id,row);
 const series=(await filterCatalogueRows([...showMap.values()],'tv',fetcher)).map(catalogueSeries);
 if(!hot.length)throw new Error('The source returned no matching trending movies.');
 return [...hot,...series];
}
function subtitleLanguage(s) { const value=String(s.lang || s.language || s.label || s.name || '').toLowerCase(); return /^(en|eng|english)(\b|-)/.test(value) ? 'en' : /^(zh|chi|zht|zho|chinese)|中文/.test(value) ? (value.includes('hant') || value.includes('traditional') ? 'zh-Hant' : 'zh') : ''; }
export async function resolvePlayback(item, fetcher = fetch) {
  const page = sourcePath(item.sourcePage);
  let playPath = page.pathname.replace('/watch/','/play/');
  if (item.type === 'episode') {
    // Episode paths are returned by the provider's season catalogue.
    const season = await request(`/api/tv/${encodeURIComponent(item.remoteId)}/season/${item.season}`, {fetcher});
    const episode = (season.episodes || season.results || []).find(e=>Number(e.episode_number || e.episode) === Number(item.episode));
    if (episode?.play_url) playPath = sourcePath(episode.play_url).pathname;
    else playPath += '/' + item.season + '/' + item.episode;
  }
  const html = await request(playPath, {json:false,fetcher});
  const config = playerConfig(html);
  const result = await request(config.sourcesUrl,{ticket:config.ticket,fetcher});
  const servers = (result.servers || []).slice(0,5);
  if (!servers.length) throw new Error('No streaming servers are currently available for this title.');
  let lastError;
  for (const server of servers) {
    try {
      const resolved = await request('/api/player/resolve?src=' + encodeURIComponent(server.source_url),{ticket:config.ticket,fetcher});
      if (!resolved.ok || !/^https?:\/\//.test(resolved.url || '')) throw new Error(resolved.error || 'Server did not return a stream.');
      if (/drm|widevine|fairplay/i.test(resolved.type || '')) throw new Error('This stream needs a protected player and cannot be relayed.');
      return { url:resolved.url, type:resolved.type || 'hls', server:String(server.label || 'Auto'), imdb:config.imdb, ticket:config.ticket, subtitles:(resolved.subtitles || []).flatMap(s=>{const lang=subtitleLanguage(s),url=s.url || s.file || s.src;return lang && /^https?:\/\//.test(url || '') ? [{lang,label:s.label || (lang==='en'?'English':'中文'),url}] : [];}) };
    } catch(error) { lastError=error; if(Date.now()<retryAt || /verification/.test(error.message)) throw error; }
  }
  throw lastError || new Error('All source servers are unavailable.');
}
export async function findSubtitle(playback, item, lang, fetcher = fetch) {
  if (!playback.imdb) throw new Error('This title does not have an IMDb reference for subtitle search.');
  const code = lang === 'en' ? 'eng' : 'chi', imdb=playback.imdb.replace(/^tt/,'');
  const params=item.type==='episode' ? `episode-${item.episode}/imdbid-${imdb}/season-${item.season}` : `imdbid-${imdb}`;
  const response=await fetcher(`https://rest.opensubtitles.org/search/${params}/sublanguageid-${code}`,{signal:AbortSignal.timeout(15000),headers:{'X-User-Agent':'TemporaryUserAgent'}});
  if(!response.ok)throw new Error(`Subtitle search returned HTTP ${response.status}. Upload a subtitle file instead.`);
  const results=JSON.parse(await limited(response,3*1024*1024));
  if(!Array.isArray(results)||!results.length)throw new Error(`No ${lang==='en'?'English':'Chinese'} subtitles were found for this title yet.`);
  const match=results.sort((a,b)=>(Number(b.SubDownloadsCnt)||0)-(Number(a.SubDownloadsCnt)||0)).find(s=>/^\d+$/.test(String(s.IDSubtitleFile)));
  if(!match)throw new Error('No compatible subtitle result was found.');
  if(playback.provider==='bingr'){
    const url=new URL(match.SubDownloadLink||'https://dl.opensubtitles.org/');
    if(!['http:','https:'].includes(url.protocol)||url.hostname!=='dl.opensubtitles.org'||!url.pathname.startsWith('/'))throw new Error('The subtitle provider did not supply a supported download link. Upload an SRT or VTT file instead.');
    url.protocol='https:';
    const response=await fetcher(url.href,{signal:AbortSignal.timeout(15000)});if(!response.ok)throw new Error('Subtitle download is unavailable. Upload an SRT or VTT file instead.');
    const reader=response.body.getReader(),chunks=[];let length=0;for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>3*1024*1024){await reader.cancel();throw new Error('Subtitle file is too large.');}chunks.push(value);}
    let bytes=Buffer.concat(chunks);if(bytes[0]===0x1f&&bytes[1]===0x8b)bytes=gunzipSync(bytes,{maxOutputLength:5*1024*1024});
    return {lang,label:lang==='en'?'English':'中文',content:toVtt(bytes.toString('utf8'))};
  }
  const subtitle=await request('/api/player/subtitle?id='+match.IDSubtitleFile,{ticket:playback.ticket,fetcher});
  if(!subtitle.ok || typeof subtitle.vtt!=='string')throw new Error('Subtitle download failed. You can upload an SRT or VTT file.');
  return {lang,label:lang==='en'?'English':'中文',content:subtitle.vtt};
}

export { request as sourceRequest };
