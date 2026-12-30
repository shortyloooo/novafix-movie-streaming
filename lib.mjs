import { createHash } from 'node:crypto';

export function httpUrl(value) {
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : ''; } catch { return ''; }
}
export function mediaUrl(value) {
  return typeof value === 'string' && /^\/media\/[a-zA-Z0-9._%/-]+$/.test(value) && !value.includes('..') ? value : httpUrl(value);
}
export function normalizeItem(item, sourceId = 'manual') {
  const url = mediaUrl(item.url);
  const sourcePage = httpUrl(item.sourcePage);
  const provider = sourcePage && ((item.provider === 'bingebang' && new URL(sourcePage).origin === 'https://bingebang.st') || (item.provider === 'bingr' && new URL(sourcePage).origin === 'https://bingr.st' && /^\/(movie|tv)\/\d+$/.test(new URL(sourcePage).pathname))) ? item.provider : '';
  if (!item.title?.trim() || (!url && !provider)) throw new Error('A title and direct HTTP(S) video URL are required.');
  const short = (v, n = 300) => String(v ?? '').slice(0, n);
  return {
    id: createHash('sha256').update(sourceId + ':' + (item.externalId || sourcePage || url)).digest('hex').slice(0, 20),
    heat:Number(item.heat)||0,trendingRank:Number(item.trendingRank)||0,featuredRank:Number(item.featuredRank)||0,seasonCount:Number(item.seasonCount)||0,policyChecked:!!item.policyChecked,anime:!!item.anime,genreIds:Array.isArray(item.genreIds)?item.genreIds:[],originalLanguage:String(item.originalLanguage || ''),originCountries:Array.isArray(item.originCountries)?item.originCountries:[],
    provider, sourcePage: provider ? sourcePage : '', remoteId: provider ? String(item.remoteId || '').replace(/[^0-9]/g, '') : '', externalId: String(item.externalId || '').slice(0,100), backdrop: httpUrl(item.backdrop),
    sourceId, title: short(item.title, 160), url,
    description: short(item.description, 2000), type: ['episode','series'].includes(item.type) ? item.type : 'movie',
    year: short(item.year, 4), duration: short(item.duration, 30), genre: short(item.genre, 80) || 'Your collection',
    series: short(item.series, 160), season: Math.max(0, Number(item.season) || 0), episode: Math.max(0, Number(item.episode) || 0),
    poster: httpUrl(item.poster) || (/^\/assets\/[\w.-]+$/.test(item.poster || '') ? item.poster : ''),
    releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(item.releaseDate) && !isNaN(Date.parse(item.releaseDate)) ? item.releaseDate : new Date().toISOString().slice(0, 10),
    addedAt: new Date().toISOString(),
    subtitles: (Array.isArray(item.subtitles) ? item.subtitles : []).slice(0, 12).flatMap(t => {
      const src = mediaUrl(t.url) || (/^\/subtitles\/[\w.-]+$/.test(t.url || '') ? t.url : '');
      return src && ['en', 'zh', 'zh-Hans', 'zh-Hant'].includes(t.lang) ? [{ lang: t.lang, label: short(t.label || (t.lang === 'en' ? 'English' : '中文'), 80), url: src }] : [];
    }),
    credit: short(item.credit, 500), creditUrl: httpUrl(item.creditUrl),
  };
}
export function toVtt(text) {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (clean.startsWith('WEBVTT')) return clean;
  return 'WEBVTT\n\n' + clean.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}
export function byteRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size === 0) throw new Error('Invalid range');
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] ? (match[2] ? Math.min(Number(match[2]), size - 1) : size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) throw new Error('Invalid range');
  return { start, end };
}
export const DEMOS = [
  { title: 'Sintel', year: '2010', duration: '15 min', genre: 'Fantasy · Adventure', releaseDate: '2010-09-27',
    description: 'A chance encounter. An extraordinary friendship. A young traveler crosses a breathtaking world in search of the little dragon she once called her own.',
    url: 'https://video.blender.org/object-storage/web_videos/0eb052d0-fd51-43e6-aa33-ecdbf77a5d40-720.mp4', poster: '/assets/Sintel.jpg',
    credit: '© Blender Foundation | durian.blender.org · CC BY 3.0', creditUrl: 'https://durian.blender.org/',
    subtitles: [{lang:'en',label:'English',url:'/subtitles/sintel.en.vtt'},{lang:'zh',label:'中文',url:'/subtitles/sintel.zh.vtt'}] },
  { title: 'Big Buck Bunny', year: '2008', duration: '10 min', genre: 'Animation · Comedy', releaseDate: '2008-04-10',
    description: 'A gentle giant has a very bad day. Join a big-hearted rabbit and three mischievous forest creatures in this colorful open movie.',
    url: 'https://video.blender.org/object-storage/web_videos/bf1f3fb5-b119-4f9f-9930-8e20e892b898-720.mp4', poster: '/assets/BigBuckBunny.jpg',
    credit: '© 2008 Blender Foundation | bigbuckbunny.org · CC BY 3.0', creditUrl: 'https://peach.blender.org/about/' },
  { title: 'Tears of Steel', year: '2012', duration: '12 min', genre: 'Sci-fi · Action', releaseDate: '2012-09-26',
    description: 'In a futuristic Amsterdam, a group of warriors and scientists makes one last attempt to save the world from destructive robots.',
    url: 'https://video.blender.org/object-storage/web_videos/8533ea43-4271-4a57-9694-e9d0b35e1aa1-720.mp4', poster: '/assets/TearsOfSteel.jpg',
    credit: '© Blender Foundation | mango.blender.org · CC BY 3.0', creditUrl: 'https://mango.blender.org/' },
  { title: 'Elephants Dream', year: '2006', duration: '11 min', genre: 'Animation · Sci-fi', releaseDate: '2006-03-24',
    description: 'Two unlikely companions explore a strange mechanical world where imagination and reality begin to unravel.',
    url: 'https://video.blender.org/object-storage/web_videos/cccc3e60-0291-4ecc-aa56-39b2e2c7d0d5-720.mp4', poster: '/assets/ElephantsDream.jpg',
    credit: '© Blender Foundation / Netherlands Media Art Institute · CC BY 2.5', creditUrl: 'https://orange.blender.org/' },
].map(item => normalizeItem(item, 'demo'));
