import { localCataloguePage } from './catalogue-fallback.js';
const $ = (q, root = document) => root.querySelector(q);
const $$ = (q, root = document) => [...root.querySelectorAll(q)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
function read(key, fallback) { try { return JSON.parse(localStorage.getItem('novafix:' + key)) ?? fallback; } catch { return fallback; } }
function write(key, value) { try { localStorage.setItem('novafix:' + key, JSON.stringify(value)); } catch { /* Private browsing can disable storage. */ } }
let library = { items: [], feeds: [], sources: [] }, view = 'home', filter = 'all', query = '', current = null, uploadMode = 'url';
let saved = new Set(read('list', [])), history = read('history', {}), preference = read('language', 'en');
let toastTimer, lastSaved = 0, captionEpoch = 0, visibleLimit=24, hls=null, playbackSession=null, activePlaybackType='', startupRetries=0;
const video = $('#video');
let captionsInHls=false,captionPreparation=0,captionReadySelection=null,downloadJob=null,downloadTimer=null;
video.textTracks.addEventListener('addtrack',()=>setTimeout(setSubtitleMode,0));
let catalogue={key:'',page:1,items:[],total:0,totalPages:0,loading:false,error:''};
let catalogueEpoch=0, catalogueTimer, catalogueAbort, playIntent=0, seriesEpoch=0, activeSeries=null, seriesEpisodes=[];
const catalogueSaves=new Map(),cataloguePageCache=new Map();
let catalogueRefreshTimer,catalogueRefreshAttempts=0;
function browsingCatalogue(){return ['movies','series'].includes(view) || (view==='home' && !!query);}
function itemById(id){return library.items.find(i=>i.id===id) || catalogue.items.find(i=>i.id===id) || seriesEpisodes.find(i=>i.id===id);}
async function ensureLibraryItem(id){
  const existing=library.items.find(i=>i.id===id);if(existing)return existing;
  if(catalogueSaves.has(id))return catalogueSaves.get(id);
  const promise=api('/api/catalogue/save',{method:'POST',body:JSON.stringify({id})}).then(item=>{if(!library.items.some(i=>i.id===item.id))library.items.push(item);return item;});
  catalogueSaves.set(id,promise);try{return await promise;}finally{catalogueSaves.delete(id);}
}
function catalogueParams(page=catalogue.page){
  return new URLSearchParams({type:view==='series'?'tv':'movie',page:String(page),query,genre:filter,from:$('#catalogueFrom').value,to:$('#catalogueTo').value,sort:$('#catalogueSort').value});
}
function refreshCatalogue({resetPage=true,force=false,immediate=false}={}){
  clearTimeout(catalogueTimer);clearTimeout(catalogueRefreshTimer);catalogueRefreshAttempts=0;if(resetPage)catalogue.page=1;
  catalogueEpoch++;catalogueAbort?.abort();catalogueAbort=null;
  if(!browsingCatalogue())return;
  const key=catalogueParams().toString(),cached=cataloguePageCache.get(key);
  const previous=catalogue.key===key&&catalogue.items.length?catalogue:null;
  if(force)cataloguePageCache.clear();
  const local=localCataloguePage(library.items,Object.fromEntries(catalogueParams()));
  const reusable=cached&&Date.now()-cached.updated<10*60*1000?cached.data:previous|| (local.items.length?local:null);
  catalogue=reusable?{...reusable,key,loading:!!force||!!reusable.localFallback,error:'',warning:reusable.localFallback?'Showing saved titles while contacting the live catalogue.':''}:{...catalogue,key,loading:true,error:'',warning:'',items:[]};
  render();const epoch=catalogueEpoch;
  catalogueTimer=setTimeout(()=>{if(epoch===catalogueEpoch)fetchCatalogue(force);},immediate||reusable?0:250);
}
async function fetchCatalogue(force=false){
  if(!browsingCatalogue())return;
  const epoch=++catalogueEpoch,params=catalogueParams(),key=params.toString();catalogue.key=key;
  const controller=new AbortController();catalogueAbort?.abort();catalogueAbort=controller;
  if(force)params.set('refresh','1');
  try{
    const data=await api('/api/catalogue/'+(view==='series'?'series':'movies')+'?'+params,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
    if(epoch!==catalogueEpoch)return;
    catalogue={...data,key,loading:false,error:''};
    cataloguePageCache.delete(key);cataloguePageCache.set(key,{data,updated:Date.now()});
    while(cataloguePageCache.size>24)cataloguePageCache.delete(cataloguePageCache.keys().next().value);
    render();
    if(data.refreshing&&catalogueRefreshAttempts++<20)catalogueRefreshTimer=setTimeout(()=>{if(epoch===catalogueEpoch&&browsingCatalogue())fetchCatalogue();},1500);
  }catch(error){
    if(epoch===catalogueEpoch&&error.name!=='AbortError'){
      catalogue.loading=false;
      if(catalogue.items.length){catalogue.error='';catalogue.warning=(catalogue.localFallback?'Live catalogue unavailable. Showing matching saved titles only. ':'Showing previously loaded results. ')+(error.name==='TimeoutError'?'The source did not respond in time. Try Refresh catalogues later.':error.message);catalogue.refreshing=false;}
      else catalogue.error=error.name==='TimeoutError'?'The live catalogue did not respond in time. Try Refresh catalogues later.':error.message;
      render();
    }
  }finally{if(catalogueAbort===controller)catalogueAbort=null;}
}
function renderCatalogue(){
  $('#catalogueControls').hidden=false;$('#catalogueHint').hidden=false;$('.sort-label').hidden=true;$('#allMoviesLink').hidden=true;
  const searching=!!query,isSeries=view==='series';
  $('#catalogueSort option[data-tv-only]').hidden=!isSeries;$('#catalogueSort option[data-tv-only]').disabled=!isSeries;
  $$('#catalogueControls input, #catalogueControls select, #filters button').forEach(el=>el.disabled=searching);
  $('#catalogueHint').textContent=(searching?'Searching matching titles from 2001 onward. Anime is hidden.':'Movies and series from 2001 onward · Anime hidden · Browse by year or search for a title.')+(catalogue.warning?' '+catalogue.warning:catalogue.refreshing?' Showing cached results while the source refreshes.':'');
  $('#shelfKicker').textContent=isSeries?'FULL SERIES · SEASONS & EPISODES':'THE FULL MOVIE CATALOGUE';
  $('#shelfTitle').innerHTML=esc(searching?`Results for “${query}”`:isSeries?'Find your next series':'Movies from 2001 onward')+'<span>.</span>';
  $('#collectionCount').textContent=catalogue.loading?(catalogue.items.length?'Updating…':'Loading…'):catalogue.error?'':(catalogue.estimatedTotal?'Up to ':'')+catalogue.total.toLocaleString()+(catalogue.localFallback?' saved matches':' source matches');
  $('#latestEpisodeSection').hidden=true;$('#continueSection').hidden=true;
  const pagination=$('#cataloguePagination');pagination.hidden=(catalogue.loading&&!catalogue.items.length) || !!catalogue.error || !catalogue.total;
  $('#movieGrid').setAttribute('aria-busy',String(catalogue.loading));
  if(catalogue.loading&&!catalogue.items.length)$('#movieGrid').innerHTML='<div class="empty-state"><h3>Opening the full catalogue…</h3><p>Finding matching titles from 2001 onward. The first visit can take a few seconds.</p></div>';
  else if(catalogue.error)$('#movieGrid').innerHTML=`<div class="empty-state"><h3>The catalogue couldn’t be loaded.</h3><p>${esc(catalogue.error)}</p><button class="button outline" data-action="retry-catalogue">Refresh this selection</button></div>`;
  else if(!catalogue.items.length)$('#movieGrid').innerHTML='<div class="empty-state"><h3>No matching titles on this page</h3><p>Movies and series before 2001 and anime are hidden. Try another title, year range, or the next page.</p><button class="button outline" data-action="reset-catalogue">Clear search & filters</button></div>';
  else $('#movieGrid').innerHTML=catalogue.items.map(card).join('');
  $('#cataloguePrev').disabled=catalogue.page<=1;$('#catalogueNext').disabled=catalogue.page>=catalogue.totalPages;
  $('#cataloguePageInput').value=catalogue.page;$('#cataloguePageInput').max=Math.max(1,catalogue.totalPages);
  $('#cataloguePageCount').textContent='of '+Math.max(1,catalogue.totalPages).toLocaleString();
  $('#sourceStatus').textContent=catalogue.loading?(catalogue.items.length?'Updating the catalogue…':'Loading matching catalogue titles…'):catalogue.error?'BingeBang catalogue needs attention':catalogue.localFallback?'Saved catalogue · live source unavailable':(catalogue.activeSource||'Live catalogue')+' · 2001 onward · Anime hidden';
}

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...(options.body && typeof options.body === 'string' ? { 'Content-Type':'application/json' } : {}), ...options.headers } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}
function toast(message) { $('#toast').textContent = message; $('#toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 3500); }
function open(id) { const d = $('#' + id); if (!d.open) d.showModal(); }
function close(id) { $('#' + id).close(); }
function updateCounts() { $('#listCount').textContent = library.items.filter(i => saved.has(i.id)).length; }
async function toggleSaved(id) {
  try{
    if(!saved.has(id))await ensureLibraryItem(id);
    if(saved.has(id)){saved.delete(id);toast('Removed from your list');}else{saved.add(id);toast('Saved for your next movie night');}
    write('list',[...saved]);render();updateHero();if(current)updatePlayerList();
  }catch(error){toast(error.message);}
}
function card(item) {
  const isSaved = saved.has(item.id);
  return `<article class="movie-card"><div class="card-art">${item.poster ? `<img src="${esc(item.poster)}" alt="${esc(item.title)} artwork" loading="lazy">` : `<div class="poster-placeholder">${esc(item.title.slice(0,2))}</div>`}<span class="card-badge">${item.type === 'series' ? 'TV SERIES' : item.type === 'episode' ? `S${item.season} · E${item.episode}` : view==='home' && item.trendingRank ? '#'+item.trendingRank+' TRENDING' : item.provider ? item.provider.toUpperCase() : item.sourceId === 'demo' ? 'OPEN MOVIE' : 'IN YOUR LIBRARY'}</span><button class="card-play" data-play="${item.id}" aria-label="Watch ${esc(item.title)}"><span class="play-circle">${icon('play')}</span></button><button class="card-list ${isSaved ? 'saved' : ''}" data-save="${item.id}" aria-label="${isSaved ? 'Remove' : 'Save'} ${esc(item.title)} ${isSaved ? 'from' : 'to'} my list" aria-pressed="${isSaved}">${icon(isSaved ? 'check' : 'plus')}</button><span class="card-runtime">${esc(item.duration)}</span></div><div class="card-info"><button class="card-title" data-play="${item.id}">${esc(item.title)}</button><div class="card-meta">${item.year ? `<span>${esc(item.year)}</span>` : ''}<span>${esc(item.genre.split(' · ')[0])}</span>${item.subtitles.length ? `<span class="card-sub">${item.subtitles.some(s => s.lang === 'en') && item.subtitles.some(s => s.lang.startsWith('zh')) ? 'EN / 中文' : item.subtitles.some(s => s.lang.startsWith('zh')) ? '中文' : 'EN'}</span>` : ''}</div></div></article>`;
}
function render() {
  updateCounts();
  if(browsingCatalogue()){renderCatalogue();return;}
  $('#movieGrid').removeAttribute('aria-busy');
  $('#catalogueControls').hidden=true;$('#catalogueHint').hidden=true;$('#cataloguePagination').hidden=true;$('.sort-label').hidden=false;$('#allMoviesLink').hidden=view!=='home';
  $$('#filters button').forEach(el=>el.disabled=false);
  const items = library.items.filter(item => ((view!=='movies' && (view!=='home' || !!query)) || item.type === 'movie') && (view !== 'series' || item.type === 'episode') && (view !== 'watchlist' || saved.has(item.id)) && (filter === 'all' || item.genre.toLowerCase().includes(filter.toLowerCase())) && (!query || [item.title, item.genre, item.series, item.description].join(' ').toLowerCase().includes(query.toLowerCase())));
  const sort = $('#sortSelect').value;
  if (sort === 'hot') items.sort((a,b)=>(a.trendingRank || 9999)-(b.trendingRank || 9999)||(b.heat || 0)-(a.heat || 0));
  if (sort === 'title') items.sort((a,b) => a.title.localeCompare(b.title));
  if (sort === 'latest') items.sort((a,b) => b.releaseDate.localeCompare(a.releaseDate));
  if (sort === 'added') items.sort((a,b) => b.addedAt.localeCompare(a.addedAt));
  const titles = {home:library.items.some(i=>i.provider) ? 'Hot movies right now' : 'Something worth watching',movies:'Make it a movie night',series:'One more episode',watchlist:'Your next great watch'};
  $('#shelfTitle').innerHTML = esc(query ? `Results for “${query}”` : titles[view]) + '<span>.</span>';
  $('#shelfKicker').textContent = query ? 'FIND YOUR NEXT FAVORITE' : view === 'series' ? 'FOLLOW THE STORY' : view === 'watchlist' ? 'SAVED FOR A GOOD NIGHT' : 'A GOOD NIGHT STARTS HERE';
  $('#collectionCount').textContent = `${items.length} title${items.length === 1 ? '' : 's'}`;
  if (items.length) $('#movieGrid').innerHTML = items.slice(0,visibleLimit).map(card).join('') + (items.length>visibleLimit ? '<div class="load-more"><button class="button outline" data-action="more">Show more titles</button></div>' : '');
  else {
    const explanation = query || filter !== 'all' ? 'Try another title or genre, or clear your filters.' : view === 'watchlist' ? 'Tap the + on a movie to save it for later.' : view === 'series' ? 'Add your first episode, or connect a catalogue feed to keep up with new releases.' : 'Bring your favorite stories home. Add a video link or upload a movie.';
    $('#movieGrid').innerHTML = `<div class="empty-state">${icon(view === 'watchlist' ? 'plus' : 'play')}<h3>${query || filter !== 'all' ? 'No matching titles' : view === 'watchlist' ? 'A little anticipation is a good thing.' : 'The next story starts with you.'}</h3><p>${explanation}</p><button class="button outline" data-action="${query || filter !== 'all' ? 'clear' : view === 'watchlist' ? 'discover' : 'add'}">${query || filter !== 'all' ? 'Clear filters' : view === 'watchlist' ? 'Discover movies' : 'Add to library'}</button></div>`;
  }
  const recentEpisodes=library.items.filter(i=>i.type==='series').sort((a,b)=>(a.featuredRank || 9999)-(b.featuredRank || 9999)||(b.heat || 0)-(a.heat || 0)).slice(0,8);
  $('#latestEpisodeSection').hidden=view!=='home' || !!query || !recentEpisodes.length;
  $('#latestEpisodeGrid').innerHTML=recentEpisodes.map(card).join('');
  const continued = library.items.filter(i => history[i.id]?.time > 5 && history[i.id]?.time < history[i.id]?.duration - 15).sort((a,b) => history[b.id].updated - history[a.id].updated).slice(0,3);
  $('#continueSection').hidden = view !== 'home' || !!query || !continued.length;
  $('#continueGrid').innerHTML = continued.map(i => { const h = history[i.id]; return `<button class="continue-card" data-play="${i.id}">${i.poster ? `<img src="${esc(i.poster)}" alt="">` : ''}<span><strong>${esc(i.type==='episode'?i.series+' · S'+i.season+' E'+i.episode:i.title)}</strong><small>${Math.ceil((h.duration - h.time)/60)} min left · Resume</small></span><span class="progress-track"><span class="progress-fill" data-progress="${Math.min(100,h.time/h.duration*100)}"></span></span></button>`; }).join('');
  $$('.progress-fill').forEach(el => el.style.width = el.dataset.progress + '%');
}
function setView(next) {
  visibleLimit=24;
  view = ['home','movies','series','watchlist'].includes(next) ? next : 'home'; filter = 'all';
  $$('[data-view]').forEach(el => { el.classList.toggle('active', el.dataset.view === view); if(el.dataset.view === view) el.setAttribute('aria-current','page'); else el.removeAttribute('aria-current'); });
  $$('.filter').forEach(el => el.classList.toggle('active', el.dataset.filter === 'all'));
  if(view==='home')$('#sortSelect').value='hot';
  if(view==='series')$('#catalogueSort').value='hot';else if($('#catalogueSort').value==='hot')$('#catalogueSort').value='latest';
  $('#searchScope').value=view==='series'?'series':'movies';$('#searchInput').placeholder=view==='series'?'Search series, e.g. Victorious…':'Search movies from 2001 onward…';
  document.body.classList.toggle('browsing', view !== 'home' || !!query);
  if(browsingCatalogue())refreshCatalogue({immediate:true});else{catalogueEpoch++;clearTimeout(catalogueTimer);clearTimeout(catalogueRefreshTimer);catalogueAbort?.abort();render();}
}
function updateHero() {
  const candidates=library.items.filter(i=>i.type==='movie' && i.provider).sort((a,b)=>(a.trendingRank || 9999)-(b.trendingRank || 9999)||(b.heat || 0)-(a.heat || 0));
  const featured=candidates.find(i=>i.backdrop && i.poster) || candidates[0] || library.items.find(i=>i.sourceId==='demo' && i.title==='Sintel') || library.items.find(i=>i.type==='movie');
  $('#hero').hidden=!featured; $('#heroPlay').disabled=!featured; $('#heroList').disabled=!featured;
  if(!featured)return;
  const isSaved=saved.has(featured.id);$('#heroList').innerHTML=icon(isSaved?'check':'plus')+(isSaved?'In my list':'My list');$('#heroList').setAttribute('aria-pressed',isSaved);
  $('#heroPlay').onclick=()=>play(featured.id);$('#heroList').onclick=()=>toggleSaved(featured.id);
  $('#hero').classList.toggle('dynamic',!!featured.provider);
  $('#heroTitle').innerHTML=esc(featured.title)+'<span>.</span>';$('#heroTitle').classList.toggle('long',featured.title.length>28);
  $('.hero-art').src=featured.backdrop || featured.poster || '/assets/hero.jpg';$('.hero-art').alt=featured.title+' artwork';
  $('.eyebrow').innerHTML='<span></span>'+ (featured.provider?'TRENDING NOW · '+featured.provider.toUpperCase():'THE OPEN CINEMA COLLECTION');
  $('.hero-overline').textContent=featured.provider?'Today’s hot movies, ranked by the source.':'A little courage. An extraordinary journey.';
  $('.hero-meta').innerHTML=[featured.year,featured.duration,featured.genre].filter(Boolean).map(v=>'<span>'+esc(v)+'</span>').join('<span class="meta-dot">·</span>');
  $('.hero-description').textContent=featured.description.length>220?featured.description.slice(0,217)+'…':featured.description;
  $('.hero-subtitles').innerHTML=icon('subtitles')+(featured.provider?'English / 中文 search & uploads':'English & 中文 subtitles')+'<span>·</span>'+icon('airplay')+'AirPlay controls';
  $('.hero-caption').innerHTML='<div><b>See what is hot right now.</b><br>'+(featured.provider?'Daily trending order · 2001 onward · No anime.':'Your couch is the best seat in the house.')+'</div>';
}
function renderWebsiteSource(){
  const source=library.sources?.find(s=>s.id==='bingr'&&!s.error&&s.lastSync)||library.sources?.find(s=>s.id==='bingebang');if(!source)return;
  $('#bingeEnabled').checked=library.sources.some(s=>s.enabled);$('#refreshSource').disabled=!!library.sourceSyncing;
  const states=(library.sources||[]).map(s=>s.name+': '+(s.error?s.error:s.lastSync?'updated '+new Date(s.lastSync).toLocaleString():'waiting')).join(' · ');
  const message=states+' · '+(source.error ? source.error : library.sourceSyncing ? 'Refreshing live movies and episodes…' : source.lastSync ? `${source.count} trending titles refreshed · Last updated ${new Date(source.lastSync).toLocaleString()}` : 'Waiting for the first website scrape.');
  $('#websiteStatus').textContent=message;$('#websiteStatus').classList.toggle('error',!!source.error);
  $('#sourceStatus').textContent=source.error?source.name+' needs attention · see Library & sources':library.sourceSyncing?'Refreshing the live catalogue…':source.lastSync?source.name+' · 2001 onward · Movies & series · No anime':'Your personal cinema is ready.';
}
async function load() { library = await api('/api/library'); render(); updateHero(); renderFeeds(); renderLan(); renderWebsiteSource(); if(browsingCatalogue())renderCatalogue(); if(library.sourceSyncing && startupRetries++<30)setTimeout(()=>load().catch(()=>{}),2000); }
function saveProgress() {
  if (!current || !Number.isFinite(video.duration) || !video.currentTime) return;
  history[current.id] = {time:video.currentTime,duration:video.duration,updated:Date.now()}; write('history',history);
}
function updatePlayerList() { $('#playerWatchlist').textContent = saved.has(current.id) ? '✓ Saved to my list' : '+ Save to my list'; }
function subtitlesForCurrent(selected = preference) {
  const tracks = current.subtitles;
  $('#subtitleSelect').innerHTML = '<option value="off">Subtitles off</option>' + tracks.map((t,i) => `<option value="${i}">${esc(t.label)}</option>`).join('') + ((!captionsInHls||activePlaybackType==='hls') && tracks.some(t => t.lang === 'en') && tracks.some(t => t.lang.startsWith('zh')) ? '<option value="dual">English + 中文</option>' : '');
  let index = tracks.findIndex(t => t.lang.startsWith(selected));
  if (selected === 'dual' && $('#subtitleSelect option[value="dual"]')) $('#subtitleSelect').value = 'dual';
  else $('#subtitleSelect').value = index >= 0 ? String(index) : 'off';
  setSubtitleMode();
}
function chosenLanguage(){const choice=$('#subtitleSelect').value;return ['off','dual'].includes(choice)?choice:current?.subtitles[Number(choice)]?.lang||'off';}
function trackLanguage(t){return ({eng:'en',zho:'zh',chi:'zh'})[t.language]||t.language;}
function setSubtitleMode() {
 if(!current)return;
 const choice=chosenLanguage();
 const sidecars=new Set($$('track',video).map(el=>el.track)),tracks=[...video.textTracks],native=tracks.filter(t=>!sidecars.has(t));
 const matches=t=>{const lang=trackLanguage(t);return choice==='dual'?lang==='mul':choice!=='off'&&(lang===choice||choice==='zh'&&lang.startsWith('zh'));};
 const inStream=captionsInHls&&native.find(matches);
 tracks.forEach(t=>{const lang=trackLanguage(t);t.mode=inStream?(t===inStream?'showing':'disabled'):choice==='dual'&&sidecars.has(t)&&(lang==='en'||lang.startsWith('zh'))?'hidden':sidecars.has(t)&&matches(t)?'showing':'disabled';});
 if(hls&&captionsInHls){hls.subtitleTrack=choice==='off'?-1:hls.subtitleTracks.findIndex(t=>t.lang===(choice==='dual'?'mul':choice));hls.subtitleDisplay=choice!=='off';}
 $('#dualCaptions').replaceChildren();drawDual();
}
function mountPlayback(url,{time=0,paused=false}={}) {
 if(hls){hls.destroy();hls=null;}
 const epoch=captionEpoch;
 video.addEventListener('loadedmetadata',()=>{if(epoch!==captionEpoch)return;if(time>0&&time<video.duration)video.currentTime=time;setSubtitleMode();if(!paused)video.play().catch(()=>{});},{once:true});
 if(activePlaybackType==='hls'&&!video.canPlayType('application/vnd.apple.mpegurl')){
  if(!window.Hls?.isSupported())throw new Error('Use Safari for this stream and AirPlay.');
  hls=new window.Hls({enableWorker:true,maxBufferLength:30});hls.loadSource(url);hls.attachMedia(video);
  hls.on(window.Hls.Events.SUBTITLE_TRACKS_UPDATED,setSubtitleMode);
  hls.on(window.Hls.Events.ERROR,(_,data)=>{if(data.fatal)$('#playerNote').textContent='The source stopped responding. Reopen this title to refresh its stream.';});
 }else video.src=url;
}
async function prepareTVSubtitles({initial=false,force=false}={}) {
 if(!current||!playbackSession||activePlaybackType!=='hls'||!current.subtitles.length)return false;
 const selection=chosenLanguage(),session=playbackSession,epoch=++captionPreparation,id=current.id;
 if(!force&&captionsInHls&&captionReadySelection===selection)return true;
 $('#tvCaptionStatus').textContent='Preparing subtitles for TV…';
 try{
  const prepared=await api('/api/playback/'+session+'/captions',{method:'POST',body:JSON.stringify({selection})});
  if(epoch!==captionPreparation||playbackSession!==session||current?.id!==id)return false;
  const time=initial?(history[id]?.time||0):video.currentTime,paused=initial?false:video.paused;
  captionsInHls=true;captionReadySelection=selection;mountPlayback(prepared.url,{time,paused});attachTracks(selection);setSubtitleMode();
  $('#tvCaptionStatus').textContent=selection==='off'?'TV subtitle tracks ready · captions off':'TV subtitles ready · '+(selection==='dual'?'English + 中文':selection==='en'?'English':'中文');
  return true;
 }catch(error){if(epoch===captionPreparation)$('#tvCaptionStatus').textContent='TV subtitles: '+error.message;return false;}
}
function drawDual() {
  if ($('#subtitleSelect').value !== 'dual' || [...video.textTracks].some(t=>trackLanguage(t)==='mul'&&t.mode==='showing')) return;
  const content = [];
  for (const track of [...video.textTracks].filter(t => t.mode === 'hidden')) {
    const text = [...(track.activeCues || [])].map(cue => cue.text.replace(/<[^>]*>/g, '')).join('\n');
    if (text) { const span = document.createElement('span'); span.textContent = text; content.push(span); }
  }
  $('#dualCaptions').replaceChildren(...content);
}
function attachTracks(selected=preference) {
  $$('track', video).forEach(t => t.remove());
  for (const t of current.subtitles.filter(t=>t.url)) {
    const track = document.createElement('track'); track.kind = 'subtitles'; track.srclang = t.lang; track.label = t.label; track.src = t.url;
    track.addEventListener('load', () => { setSubtitleMode(); track.track.addEventListener('cuechange', drawDual); });
    track.addEventListener('error', () => { $('#playerNote').textContent = `Couldn’t load ${t.label} subtitles. Remote tracks need WebVTT format and CORS support. You can upload an SRT or VTT file instead.`; });
    video.append(track);
  }
  subtitlesForCurrent(selected);
}
function renderPlayerEpisodes(item){
  const episodes=item.series?[...new Map([...library.items,...seriesEpisodes].filter(i=>i.type==='episode'&&i.series===item.series).map(i=>[i.id,i])).values()].sort((a,b)=>a.season-b.season||a.episode-b.episode):[];
  $('#episodeList').innerHTML=episodes.length?'<h3>Episodes</h3>'+episodes.map(e=>`<button data-play="${e.id}" class="${e.id===item.id?'current':''}">S${e.season} E${e.episode} · ${esc(e.title)}</button>`).join(''):'';
}
async function play(id) {
  const intent=++playIntent;let item=itemById(id);if(!item)return;
  try{item=await ensureLibraryItem(id);}catch(error){toast(error.message);return;}if(intent!==playIntent)return;
  if(item.type==='series'){showSeries(item);return;}if($('#seriesDialog').open)close('seriesDialog');
  saveProgress();video.pause();if(hls){hls.destroy();hls=null;}video.removeAttribute('src');video.load();current={...item,subtitles:[...item.subtitles]};const captured=++captionEpoch;playbackSession=null;captionsInHls=false;captionReadySelection=null;captionPreparation++;$('#tvCaptionStatus').textContent='';$('#downloadButton').disabled=true;
  $('#playerTitle').textContent=item.type==='episode'?`${item.series ? item.series+' · ' : ''}S${item.season} E${item.episode} — ${item.title}`:item.title;
  $('#playerDescription').textContent=item.description;$('#playerCredit').textContent=item.provider?'Open title on '+(item.provider==='bingr'?'Bingr':'BingeBang')+' ↗':item.credit;$('#playerCredit').href=item.sourcePage || item.creditUrl || '#';$('#playerCredit').hidden=!item.provider&&!item.credit;
  $('#playerNote').textContent=item.provider?'Finding a working stream on '+(item.provider==='bingr'?'Bingr':'BingeBang')+'…':'';$('#findSubtitles').hidden=!item.provider;
  video.poster=item.backdrop || item.poster;updatePlayerList();open('playerDialog');
  renderPlayerEpisodes(item);
  if(item.type==='episode' && !seriesEpisodes.some(e=>e.series===item.series && e.season===item.season)){
    const parent=library.items.find(i=>i.type==='series' && i.remoteId===item.remoteId);
    if(parent)api('/api/series/'+parent.id+'/season/'+item.season).then(data=>{if(current?.id===id){seriesEpisodes=data.items;renderPlayerEpisodes(current);}}).catch(()=>{});
  }
  try{
    const playback=await api('/api/items/'+id+'/resolve',{method:'POST'});
    if(captured!==captionEpoch || !current)return;
    playbackSession=playback.session || null;activePlaybackType=playback.type || (/\.m3u8(?:[?#]|$)/i.test(playback.url)?'hls':'');
    current.subtitles=[...current.subtitles,...(playback.subtitles || []).filter(t=>!current.subtitles.some(s=>s.lang===t.lang))];
    video.crossOrigin='anonymous';
    attachTracks();
    const prepared=await prepareTVSubtitles({initial:true});if(captured!==captionEpoch)return;
    if(!prepared)mountPlayback(playback.url,{time:history[id]?.time||0});
    $('#downloadButton').disabled=false;
    if(activePlaybackType!=='hls')$('#tvCaptionStatus').textContent='For TV captions with this file, use TV-safe copy below.';
    $('#playerNote').textContent=item.provider?`Source: ${item.provider==='bingr'?'Bingr':'BingeBang'} · Server: ${playback.server||'Auto'}. ${current.subtitles.length?'Choose subtitles before AirPlay.':'Use Find EN / 中文 or upload a subtitle file, then choose your language before AirPlay.'}`:'';
    try{await video.play();}catch(error){if(error.name==='NotAllowedError')$('#playerNote').textContent+=' Press play to start.';}
  }catch(error){if(captured===captionEpoch)$('#playerNote').textContent=error.message+' You can open the source page below.';}
}
video.addEventListener('timeupdate', () => { drawDual(); if (Date.now() - lastSaved > 5000) { saveProgress(); lastSaved = Date.now(); } });
video.addEventListener('pause', saveProgress);
video.addEventListener('ended', () => { saveProgress(); render(); });
video.addEventListener('error', () => { if(current && video.error && video.error.code !== 1) $('#playerNote').textContent = 'This video couldn’t be played. Check the source link and connection. H.264 MP4 works best with Safari and AirPlay; HLS needs Safari. A protected webpage or expired link cannot be played directly.'; });
video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => { $('#airplayButton span').textContent = video.webkitCurrentPlaybackTargetIsWireless ? 'Playing on TV' : 'AirPlay'; });
$('#playerDialog').addEventListener('close', () => { saveProgress(); video.pause(); if(hls){hls.destroy();hls=null;} playbackSession=null;captionPreparation++;captionsInHls=false;video.removeAttribute('src'); $$('track',video).forEach(t => t.remove()); video.load(); current = null; captionEpoch++; playIntent++; $('#airplayButton span').textContent = 'AirPlay'; render(); });
$('#subtitleSelect').addEventListener('change',()=>{setSubtitleMode();prepareTVSubtitles();});
$('#back10').onclick = () => video.currentTime = Math.max(0,video.currentTime-10);
$('#forward10').onclick = () => { if(Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration,video.currentTime+10); };
$('#airplayButton').onclick = () => {
  if (current?.subtitles.length && activePlaybackType==='hls' && (!captionsInHls || captionReadySelection!==chosenLanguage())) { prepareTVSubtitles().then(ready=>{if(ready)toast('TV subtitles ready. Tap AirPlay again to choose your TV.');}); return; }
  if (typeof video.webkitShowPlaybackTargetPicker === 'function') { try { video.webkitShowPlaybackTargetPicker(); } catch { $('#playerNote').textContent = 'Start playback, then tap AirPlay again. Make sure your TV is on the same Wi-Fi.'; } }
  else { renderLan(); open('tvDialog'); }
};
$('#playerWatchlist').onclick = () => current && toggleSaved(current.id);
$('#deleteItem').onclick = async () => {
  if (!current) return; const id = current.id;
  try { await api('/api/items/' + id,{method:'DELETE'}); close('playerDialog'); await load(); toast('Title removed. Uploaded files are retained in media/.'); } catch (error) { toast(error.message); }
};
$('#uploadSubtitle').onclick = () => $('#subtitleFile').click();
$('#subtitleFile').onchange = async event => {
  const file = event.target.files[0]; if (!file || !current) return;
  const id = current.id; $('#uploadSubtitle').disabled = true;
  try {
    if (!/\.(srt|vtt)$/i.test(file.name)) throw new Error('Choose an SRT or VTT subtitle file.');
    if (file.size > 5*1024*1024) throw new Error('Subtitle files must be smaller than 5 MB.');
    // Ask for the language explicitly; file names are often ambiguous.
    pendingSubtitle = {file, id}; openSubtitleLanguage();
  } catch (error) { toast(error.message); }
  finally { $('#uploadSubtitle').disabled = false; event.target.value = ''; }
};
let pendingSubtitle;
function openSubtitleLanguage() {
  let d = $('#languageDialog');
  if (!d) {
    d = document.createElement('dialog'); d.id = 'languageDialog'; d.className = 'panel-dialog';
    d.innerHTML = `<div class="dialog-heading"><h2>Subtitle language<span>.</span></h2><button class="icon-button" data-close="languageDialog" aria-label="Close">${icon('close')}</button></div><p class="field-help">Choose the language of your uploaded file.</p><label>Language<select id="uploadLanguage"><option value="en">English</option><option value="zh">中文 · Chinese</option></select></label><div id="subtitleMessage" class="form-message" role="status"></div><button class="button primary full" id="confirmSubtitle">Add subtitle track</button>`;
    document.body.append(d);
    $('#confirmSubtitle').onclick = async () => {
      const pending = pendingSubtitle; if (!pending) return;
      $('#confirmSubtitle').disabled = true; $('#subtitleMessage').textContent = 'Uploading subtitles…';
      try {
        const result = await upload(pending.file);
        const lang = $('#uploadLanguage').value;
        const updated = await api('/api/items/' + pending.id + '/subtitles',{method:'POST', body:JSON.stringify({lang,label:lang === 'en' ? 'English' : '中文',url:result.url})});
        library.items = library.items.map(i => i.id === pending.id ? updated : i);
        if (current?.id === pending.id) { current = {...updated,subtitles:[...current.subtitles.filter(t=>!updated.subtitles.some(u=>u.lang===t.lang)),...updated.subtitles]}; attachTracks(); const idx = current.subtitles.findIndex(t => t.lang === lang); $('#subtitleSelect').value = String(idx); setSubtitleMode(); await prepareTVSubtitles({force:true}); }
        close('languageDialog'); toast('Subtitle track added'); render(); pendingSubtitle = null;
      } catch (error) { $('#subtitleMessage').textContent = error.message; }
      finally { $('#confirmSubtitle').disabled = false; }
    };
  }
  $('#subtitleMessage').textContent = ''; open('languageDialog');
}
async function upload(file, progress) {
  return new Promise((resolve,reject) => {
    const xhr = new XMLHttpRequest(); xhr.open('POST','/api/upload?name=' + encodeURIComponent(file.name));
    if(progress) xhr.upload.onprogress = e => { if(e.lengthComputable) progress(Math.round(e.loaded/e.total*100)); };
    xhr.onload = () => { try { const data = JSON.parse(xhr.responseText); xhr.status < 300 ? resolve(data) : reject(new Error(data.error)); } catch { reject(new Error('Upload failed.')); } };
    xhr.onerror = () => reject(new Error('Upload connection lost. Please try again.'));
    xhr.send(file);
  });
}
$('#addForm').onsubmit = async event => {
  event.preventDefault(); const form = event.target; const values = Object.fromEntries(new FormData(form));
  if (uploadMode === 'url' && !values.url) { $('#addMessage').textContent = 'Enter a direct video URL.'; return; }
  if (values.type === 'episode' && !values.series.trim()) { $('#addMessage').textContent = 'Enter the show name for this episode.'; return; }
  $('#addSubmit').disabled = true;
  try {
    if(uploadMode === 'file') {
      const file = $('#videoFile').files[0]; if(!file) throw new Error('Choose a video file first.');
      const uploaded = await upload(file,p => $('#addMessage').textContent = `Uploading ${file.name} · ${p}%`); values.url = uploaded.url;
    }
    $('#addMessage').textContent = 'Adding to your library…';
    values.subtitles = [];
    if(values.english) values.subtitles.push({lang:'en',label:'English',url:values.english});
    if(values.chinese) values.subtitles.push({lang:'zh',label:'中文',url:values.chinese});
    await api('/api/items',{method:'POST',body:JSON.stringify(values)});
    form.reset(); $('#episodeFields').hidden = true; $('#addMessage').textContent = ''; close('addDialog'); await load(); toast('A new story in your library');
  } catch(error) { $('#addMessage').textContent = error.message; }
  finally { $('#addSubmit').disabled = false; }
};
$('#addMode').onclick = event => {
  const b = event.target.closest('[data-mode]'); if(!b) return; uploadMode = b.dataset.mode;
  $$('[data-mode]').forEach(e => e.classList.toggle('active',e === b)); $('#urlField').hidden = uploadMode !== 'url'; $('#fileField').hidden = uploadMode !== 'file';
  $('#addForm [name="url"]').disabled = uploadMode !== 'url';
};
$('#videoFile').onchange = event => { const file = event.target.files[0]; if(file && !$('#addForm [name="title"]').value) $('#addForm [name="title"]').value = file.name.replace(/\.[^.]+$/,'').replace(/[_.]/g,' '); };
$('#itemType').onchange = event => $('#episodeFields').hidden = event.target.value !== 'episode';
function renderFeeds() {
  $('#feedList').innerHTML = library.feeds.length ? library.feeds.map(f => `<div class="feed-item"><div><b>${esc(f.name)}</b><small>${esc(f.url)}</small><small class="${f.error ? 'feed-error' : ''}">${f.error ? esc(f.error) : f.lastSync ? `${f.count || 0} titles · Synced ${esc(new Date(f.lastSync).toLocaleString())}` : 'Waiting for first sync'}</small></div><button class="icon-button" data-remove-feed="${esc(f.id)}" aria-label="Disconnect ${esc(f.name)}">${icon('close')}</button></div>`).join('') : '<p class="field-help">No custom feeds connected. Use the website source above to browse movies.</p>';
}
$('#feedForm').onsubmit = async event => {
  event.preventDefault(); const button = $('button[type="submit"]',event.target); button.disabled = true; $('#feedMessage').textContent = 'Connecting and syncing…';
  try { const reports = await api('/api/feeds',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(event.target)))}); await load(); const errors = reports.filter(r=>r.error); $('#feedMessage').textContent = errors.length ? errors.map(r=>r.name + ': ' + r.error).join('\n') : 'Connected. Your catalogue will refresh every 15 minutes.'; if(!errors.length) event.target.reset(); }
  catch(error) { $('#feedMessage').textContent = error.message; }
  finally { button.disabled = false; }
};
$('#syncButton').onclick = async () => {
  cataloguePageCache.clear();
  if(browsingCatalogue()){refreshCatalogue({resetPage:false,force:true,immediate:true});return;}
  if(!library.feeds.length && !library.sources?.some(s=>s.enabled)) { open('settingsDialog'); return; }
  $('#syncButton').disabled = true; $('#syncButton').classList.add('spin');
  try { const reports = await api('/api/sync',{method:'POST'}); await load(); toast(reports.some(r=>r.error) ? 'Some sources couldn’t sync. See Library & sources.' : 'Your catalogue is up to date'); }
  catch(error) { toast(error.message); }
  finally { $('#syncButton').disabled = false; $('#syncButton').classList.remove('spin'); }
};
$('#preferredLanguage').value = preference;
$('#preferredLanguage').onchange = event => { preference = event.target.value; write('language',preference); toast('Subtitle preference saved'); };
function renderLan() {
  $('#lanInfo').innerHTML = library.publicUrl ? `Your homelab address:<br><a href="${esc(library.publicUrl)}">${esc(library.publicUrl)}</a><br>Your TV must be able to reach this address. Keep Novafix running while watching.` : library.lan ? `Your phone / TV address:<br>${library.addresses.map(a=>`<a href="http://${esc(a)}:${library.port}">http://${esc(a)}:${library.port}</a>`).join('<br>') || 'No Wi-Fi address detected. Connect this computer to your local network.'}<br>Keep this computer awake while watching.` : 'For uploaded videos on your TV, stop the server and run <code>npm run start:lan</code>. Open the network address printed in the terminal on your iPhone. Keep this computer awake.';
}
$('#exportLibrary').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({items:library.items},null,2)],{type:'application/json'}));
  const a = document.createElement('a'); a.href=url; a.download='novafix-catalogue.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000); toast('Library catalogue exported');
};
$('#clearHistory').onclick = () => { history={}; write('history',history); render(); toast('Watch history cleared'); };
$('#searchScope').onchange=event=>{location.hash=event.target.value;};
$('#searchToggle').onclick = () => { $('#searchPanel').hidden = !$('#searchPanel').hidden; if(!$('#searchPanel').hidden) $('#searchInput').focus(); else { query=''; $('#searchInput').value=''; setView(view); } };
$('#searchInput').oninput = event => { query=event.target.value.trim(); document.body.classList.toggle('browsing',view !== 'home' || !!query); if(browsingCatalogue())refreshCatalogue();else{catalogueEpoch++;catalogueAbort?.abort();render();} };
$('#sortSelect').onchange = render;
$('#filters').onclick = event => { const b = event.target.closest('[data-filter]'); if(!b) return; visibleLimit=24;filter=b.dataset.filter;  $$('.filter').forEach(e=>e.classList.toggle('active',e===b)); if(browsingCatalogue())refreshCatalogue({immediate:true});else render(); };
$('#addButton').onclick = () => open('addDialog');
for(const id of ['settingsButton','sourcesButton']) $('#' + id).onclick=()=>open('settingsDialog');
for(const id of ['tvHelp','tvGuide']) $('#' + id).onclick=()=>{renderLan();open('tvDialog');};
window.addEventListener('hashchange',()=>setView(location.hash.slice(1)));
window.addEventListener('pagehide',saveProgress);
setInterval(async () => { try { await load(); } catch { /* Show refresh errors only for explicit actions. */ } },60000);
document.addEventListener('click',async event=>{
  const closeButton=event.target.closest('[data-close]'); if(closeButton) close(closeButton.dataset.close);
  const playButton=event.target.closest('[data-play]'); if(playButton) play(playButton.dataset.play);
  const saveButton=event.target.closest('[data-save]'); if(saveButton) toggleSaved(saveButton.dataset.save);
  const action=event.target.closest('[data-action]')?.dataset.action;
  if(action==='retry-catalogue')refreshCatalogue({resetPage:false,force:true,immediate:true});
  if(action==='reset-catalogue'){query='';filter='all';$('#searchInput').value='';$('#catalogueFrom').value='';$('#catalogueTo').value='';$('#catalogueEra').value='all';setView('movies');}
  if(action==='more'){visibleLimit+=24;render();}
  if(action==='add') open('addDialog');
  if(action==='discover') location.hash='home';
  if(action==='clear'){query='';filter='all';$('#searchInput').value='';setView(view);}
  const remove=event.target.closest('[data-remove-feed]');
  if(remove){try{await api('/api/feeds/'+remove.dataset.removeFeed,{method:'DELETE'});await load();toast('Catalogue disconnected and its titles removed');}catch(error){toast(error.message);}}
});
for(const dialog of $$('dialog')) dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}});
document.addEventListener('keydown',event=>{
  if(event.key==='/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !document.querySelector('dialog[open]')){event.preventDefault();$('#searchPanel').hidden=false;$('#searchInput').focus();}
  if(event.key==='Escape' && !document.querySelector('dialog[open]')){$('#searchPanel').hidden=true;query='';$('#searchInput').value='';setView(view);}
});
$('#movieGrid').addEventListener('error',event=>{if(event.target.tagName==='IMG'){event.target.hidden=true;const placeholder=document.createElement('div');placeholder.className='poster-placeholder';placeholder.textContent=event.target.alt.slice(0,2);event.target.after(placeholder);}},true);
async function showSeries(item){
  const epoch=++seriesEpoch;activeSeries=item;seriesEpisodes=[];$('#seriesTitle').textContent=item.title+' · '+item.year;$('#seriesDescription').textContent=item.description;$('#seriesStatus').textContent='Loading seasons…';$('#seriesEpisodeGrid').replaceChildren();$('#seriesSeason').replaceChildren();open('seriesDialog');
  try{const data=await api('/api/series/'+item.id);if(epoch!==seriesEpoch)return;$('#seriesDescription').textContent=data.description;$('#seriesSeason').innerHTML=data.seasons.map(s=>`<option value="${s.number}">${esc(s.name)} · ${s.count} episodes</option>`).join('');if(!data.seasons.length){$('#seriesStatus').textContent='The source has no available episodes for this show.';return;}$('#seriesSeason').value=String(data.seasons.find(s=>s.number>0)?.number ?? data.seasons[0].number);await loadSeriesSeason();}catch(error){if(epoch===seriesEpoch)$('#seriesStatus').textContent=error.message;}
}
async function loadSeriesSeason(){
  if(!activeSeries)return;const item=activeSeries,epoch=++seriesEpoch,season=$('#seriesSeason').value;$('#seriesStatus').textContent='Loading episodes…';$('#seriesEpisodeGrid').replaceChildren();
  try{const data=await api('/api/series/'+item.id+'/season/'+season);if(epoch!==seriesEpoch)return;seriesEpisodes=data.items;$('#seriesStatus').textContent=data.items.length+' episodes available';$('#seriesEpisodeGrid').innerHTML=data.items.map(e=>`<button class="series-episode" data-play="${e.id}">${e.poster?`<img src="${esc(e.poster)}" alt="" loading="lazy">`:''}<span><b>${e.episode}. ${esc(e.title)}</b><small>${esc(e.duration)}${e.year?' · '+esc(e.year):''}</small><p>${esc(e.description.slice(0,180))}</p></span>${icon('play')}</button>`).join('');}catch(error){if(epoch===seriesEpoch)$('#seriesStatus').textContent=error.message;}
}
$('#seriesSeason').onchange=loadSeriesSeason;
$('#seriesDialog').addEventListener('close',()=>{seriesEpoch++;activeSeries=null;});
$('#catalogueEra').onchange=event=>{
  const era=event.target.value;
  if(era==='custom'){$('#catalogueFrom').focus();return;}
  $('#catalogueFrom').value=era==='all'?'':String(Math.max(2001,Number(era)));
  $('#catalogueTo').value=era==='all'?'':String(Number(era)+9);

  refreshCatalogue({immediate:true});
};
for(const id of ['catalogueFrom','catalogueTo'])$('#'+id).onchange=()=>{$('#catalogueEra').value='custom';refreshCatalogue();};
$('#catalogueSort').onchange=()=>refreshCatalogue({immediate:true});
function changeCataloguePage(page){
  if(!Number.isSafeInteger(page)||page<1||page>catalogue.totalPages){toast('Choose a page from 1 to '+catalogue.totalPages.toLocaleString());return;}
  catalogue.page=page;refreshCatalogue({resetPage:false,immediate:true});$('#librarySection').scrollIntoView({behavior:'smooth',block:'start'});
}
$('#cataloguePrev').onclick=()=>changeCataloguePage(catalogue.page-1);
$('#catalogueNext').onclick=()=>changeCataloguePage(catalogue.page+1);
$('#cataloguePageForm').onsubmit=event=>{event.preventDefault();changeCataloguePage(Number($('#cataloguePageInput').value));};
try { await load(); setView(location.hash.slice(1)); } catch(error) { $('#movieGrid').innerHTML=`<div class="empty-state"><h3>Let’s reconnect.</h3><p>${esc(error.message)} Start the Novafix server and refresh this page.</p></div>`; }

$('#refreshSource').onclick=()=>$('#syncButton').click();
$('#bingeEnabled').onchange=async event=>{const enabled=event.target.checked;event.target.disabled=true;$('#websiteStatus').textContent=enabled?'Connecting to BingeBang…':'Pausing automatic website updates…';try{await api('/api/sources/bingebang',{method:'PATCH',body:JSON.stringify({enabled})});await load();}catch(error){toast(error.message);event.target.checked=!enabled;}finally{event.target.disabled=false;}};
$('#findSubtitles').onclick=async()=>{
 if(!playbackSession){toast('Start a source stream before searching for subtitles.');return;}
 $('#findSubtitles').disabled=true;$('#playerNote').textContent='Searching English and Chinese subtitles…';const id=current.id,session=playbackSession;
 const results=await Promise.allSettled(['en','zh'].map(lang=>api('/api/playback/'+session+'/subtitles',{method:'POST',body:JSON.stringify({lang})})));
 if(current?.id===id && playbackSession===session){
  const found=results.filter(r=>r.status==='fulfilled').map(r=>r.value);current.subtitles=[...current.subtitles.filter(s=>!found.some(f=>f.lang===s.lang)),...found];attachTracks();await prepareTVSubtitles({force:true});
  $('#playerNote').textContent=found.length?'Found '+found.map(s=>s.label).join(' & ')+'. Choose a track in the subtitle menu. '+results.filter(r=>r.status==='rejected').map(r=>r.reason.message).join(' '):results.map(r=>r.reason.message).join(' ');
 }
 $('#findSubtitles').disabled=false;
};

// Preparation stays on the server; saving streams the finished file to the browser.
function renderDownload(job) {
 downloadJob=job;
 $('#downloadStatus').textContent=job.state==='preparing'?`Preparing ${job.title} · ${job.progress}%${job.burn?' · TV-safe subtitles':''}`:job.state==='ready'?`${job.title} is ready. Save it to your device, or play this copy and AirPlay it. Kept on the server for 24 hours.`:job.error;
 $('#downloadProgress').hidden=job.state!=='preparing';$('#downloadProgress').value=job.progress;
 $('#downloadSave').hidden=job.state!=='ready';$('#downloadPlay').hidden=job.state!=='ready';$('#downloadCancel').hidden=job.state!=='preparing';
 if(job.url){$('#downloadSave').href=job.url;$('#downloadSave').download=job.filename;}
}
async function recentDownloads() {
 const data=await api('/api/downloads');
 $('#downloadList').innerHTML=data.items.length?'<h3>Recent copies</h3>'+data.items.map(j=>`<button class="download-entry" data-download-id="${esc(j.id)}"><span>${esc(j.title)}${j.burn?' · TV-safe':''}</span><small>${j.state==='ready'?'Ready to save':j.state==='preparing'?j.progress+'% · Preparing':'Failed · Retry from player'}</small></button>`).join(''):'<p class="field-help">Your prepared copies will appear here, including after a server restart.</p>';
}
async function pollDownload() {
 clearTimeout(downloadTimer);
 if(!downloadJob||!$('#downloadDialog').open)return;
 try{const job=await api('/api/downloads/'+downloadJob.id);renderDownload(job);if(job.state==='preparing')downloadTimer=setTimeout(pollDownload,2000);else await recentDownloads();}catch(error){$('#downloadStatus').textContent=error.message;}
}
async function openDownloads(tvSafe=false) {
 $('#downloadMovie').textContent=current?`Prepare ${current.type==='episode'?current.series+' · ':''}${current.title}`:'Play a movie or episode to prepare a new copy.';
 $('#prepareDownload').disabled=!playbackSession;
 const language=chosenLanguage();
 $('#downloadMode').innerHTML='<option value="soft">MP4 · include available subtitle tracks</option><option value="none">MP4 · video and audio only</option>'+(current?.subtitles||[]).map(t=>`<option value="${esc(t.lang)}">TV-safe · burn in ${esc(t.label)}</option>`).join('')+(current?.subtitles.some(t=>t.lang==='en')&&current?.subtitles.some(t=>t.lang.startsWith('zh'))?'<option value="dual">TV-safe · burn in English + 中文</option>':'');
 if(tvSafe && language!=='off' && [...$('#downloadMode').options].some(o=>o.value===language))$('#downloadMode').value=language;
 else if(tvSafe && current?.subtitles.length)$('#downloadMode').value=current.subtitles[0].lang;
 $('#downloadStatus').textContent=tvSafe?'TV-safe copies keep the subtitles in the picture, including on TVs that omit caption tracks. This takes longer to prepare.':'';
 for(const id of ['downloadProgress','downloadSave','downloadPlay','downloadCancel'])$('#'+id).hidden=true;
 open('downloadDialog');
 try{await recentDownloads();if(downloadJob){renderDownload(downloadJob);pollDownload();}}catch(error){$('#downloadStatus').textContent=error.message;}
}
$('#downloadButton').onclick=()=>openDownloads();
$('#downloadsButton').onclick=()=>openDownloads();
$('#tvFallback').onclick=()=>openDownloads(true);
$('#prepareDownload').onclick=async()=>{
 if(!playbackSession)return;
 $('#prepareDownload').disabled=true;$('#downloadStatus').textContent='Starting preparation…';
 try{
  const mode=$('#downloadMode').value;
  const job=await api('/api/playback/'+playbackSession+'/download',{method:'POST',body:JSON.stringify({duration:video.duration,subtitles:mode!=='none',burn:['soft','none'].includes(mode)?'':mode})});
  renderDownload(job);pollDownload();await recentDownloads();
 }catch(error){$('#downloadStatus').textContent=error.message;}finally{$('#prepareDownload').disabled=!playbackSession;}
};
$('#downloadList').onclick=async event=>{const b=event.target.closest('[data-download-id]');if(!b)return;try{renderDownload(await api('/api/downloads/'+b.dataset.downloadId));pollDownload();}catch(error){toast(error.message);}};
$('#downloadCancel').onclick=async()=>{if(!downloadJob)return;try{await api('/api/downloads/'+downloadJob.id,{method:'DELETE'});pollDownload();}catch(error){toast(error.message);}};
$('#downloadPlay').onclick=async()=>{
 if(downloadJob?.state!=='ready')return;
 const job=downloadJob;saveProgress();video.pause();captionEpoch++;captionPreparation++;captionsInHls=true;captionReadySelection=null;
 const item=library.items.find(i=>i.id===job.itemId);current={...(item||{id:job.itemId,title:job.title}),subtitles:job.subtitles||[]};playbackSession=null;activePlaybackType='file';
 $$('track',video).forEach(t=>t.remove());$('#dualCaptions').replaceChildren();subtitlesForCurrent(job.burn?'off':preference);
 $('#playerTitle').textContent=job.title;$('#playerDescription').textContent=job.burn?'Prepared copy with subtitles permanently in the picture.':'Prepared MP4 with available embedded subtitles.';$('#playerCredit').hidden=true;$('#findSubtitles').hidden=true;$('#downloadButton').disabled=true;
 $('#playerNote').textContent=job.burn?'TV-safe subtitles are part of this video. Tap AirPlay to watch on TV.':'Use the native player subtitle menu for embedded tracks.';$('#tvCaptionStatus').textContent='';$('#episodeList').replaceChildren();updatePlayerList();
 close('downloadDialog');open('playerDialog');mountPlayback(job.playbackUrl);video.play().catch(()=>{});
};
$('#downloadDialog').addEventListener('close',()=>clearTimeout(downloadTimer));
