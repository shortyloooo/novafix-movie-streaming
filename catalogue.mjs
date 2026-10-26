import { sourceRequest, catalogueMovie, catalogueSeries, filterCatalogueRows } from './sources.mjs';

const SOURCE_PAGE_SIZE = 48;
const SOURCE_PAGE_LIMIT = 500;
export const BROWSE_PAGE_SIZE = 24;
const GENRES = { Animation:16, Action:28, Drama:18, Horror:27, 'Sci-fi':878, Fantasy:14, Comedy:35, Crime:80, Documentary:99, Romance:10749, Thriller:53 };

export function catalogueOptions(input = {}) {
  const year = (value) => {
    if (value === '' || value === undefined || value === null) return null;
    if (!/^\d{4}$/.test(String(value)) || Number(value) < 2001) throw new Error('Choose a year from 2001 onward.');
    return Number(value);
  };
  const from = year(input.from) || 2001, to = year(input.to) || 9999;
  if (from && to && from > to) throw new Error('The first year must be earlier than the last year.');
  const page = Number(input.page ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw new Error('Enter a valid catalogue page.');
  if (input.genre && input.genre !== 'all' && !GENRES[input.genre]) throw new Error('Unknown genre.');
  return { page, query:(input.type==='tv' && /^(b99|brooklyn\s*99)$/i.test(String(input.query || '').trim())?'Brooklyn Nine-Nine':String(input.query || '').trim()).slice(0,200), type:input.type === 'tv' ? 'tv' : 'movie', sort:['latest','hot'].includes(input.sort) ? input.sort : 'oldest', genre:input.genre && input.genre !== 'all' ? input.genre : '', from, to };
}

export function createCatalogueBrowser({ fetcher = fetch, requestGap = 400, sourcePageLimit = SOURCE_PAGE_LIMIT, now = Date.now } = {}) {
  const pages = new Map(), plans = new Map();
  let queue = Promise.resolve(), lastRequest = 0;
  const schedule = action => {
    const result = queue.then(async()=>{
      const wait=Math.max(0,lastRequest+requestGap-now());
      if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
      lastRequest=now();return action();
    });
    queue=result.catch(()=>{});return result;
  };
  function remember(map,key,value,limit) { map.delete(key);map.set(key,value);if(map.size>limit)map.delete(map.keys().next().value); }
  async function raw({ page=1, sort='latest', genre='', from=null, to=null, query='', type='movie' }) {
    const params = new URLSearchParams({page:String(page)});
    let endpoint='/api/discover/'+type;
    if(query){endpoint='/api/search/'+type;params.set('query',query);}
    else {
      params.set('sort',sort==='hot'?'popularity.desc':sort==='oldest'?'date.asc':'date.desc');
      if(genre)params.set('genres',String(type==='tv' && ['Action','Sci-fi','Fantasy'].includes(genre) ? genre==='Action'?10759:10765 : GENRES[genre]));
      if(from)params.set('year_gte',String(from));
      if(to)params.set('year_lte',String(to));
    }
    const path=endpoint+'?'+params;
    const cached=pages.get(path);
    if(cached && cached.expires>now())return cached.promise;
    const promise=schedule(async()=>{
      const data=await sourceRequest(path,{fetcher});
      if(!Array.isArray(data.results))throw new Error('The source did not return movie results.');
      const actualPage=Number(data.page || page);
      if(actualPage!==page)throw new Error('The source cannot serve this page. Narrow the year range or search for a title.');
      return {rows:data.results,total:Math.max(0,Number(data.total_results)||0),page:actualPage};
    });
    remember(pages,path,{promise,expires:now()+15*60*1000},256);
    try{return await promise;}catch(error){pages.delete(path);throw error;}
  }
  async function makePlan(options) {
    const key=JSON.stringify([options.type,options.genre,options.from,options.to,options.sort==='hot']);
    const cached=plans.get(key);
    if(cached && cached.expires>now())return cached.promise;
    const promise=(async()=>{
      const base={genre:options.genre,type:options.type};
      const root=await raw({...base,from:options.from,to:options.to});
      const capacity=SOURCE_PAGE_SIZE*sourcePageLimit;
      // Small selections, including most decades, can use ordinary source pages.
      if(root.total<=capacity)return {total:root.total,buckets:[{from:options.from,to:options.to,count:root.total}]};
      const split=async(from,to)=>{
        const data=await raw({...base,from,to});
        if(!data.total)return [];
        if(data.total<=capacity)return [{from,to,count:data.total}];
        if(from===to)throw new Error('This year has too many results. Select a genre to narrow it down.');
        const mid=Math.floor((from+to)/2);
        return [...await split(from,mid),...await split(mid+1,to)];
      };
      if(options.sort==='hot')throw new Error('Choose a smaller year range to browse more shows by popularity.');
      const currentYear=Number(new Intl.DateTimeFormat('en',{timeZone:'Asia/Kuala_Lumpur',year:'numeric'}).format(new Date(now())));
      const buckets=[];
      if(options.from<=currentYear)buckets.push(...await split(options.from,Math.min(options.to,currentYear)));
      if(options.to>currentYear)buckets.push(...await split(Math.max(options.from,currentYear+1),options.to));
      return {total:buckets.reduce((n,b)=>n+b.count,0),buckets};
    })();
    remember(plans,key,{promise,expires:now()+60*60*1000},24);
    try{return await promise;}catch(error){plans.delete(key);throw error;}
  }
  const mapItems=async(rows,type)=>{const allowed=await filterCatalogueRows(rows,type,fetcher);return allowed.flatMap(row=>{try{return [type==='tv'?catalogueSeries(row):catalogueMovie(row)];}catch{return [];}});};
  return {
    async page(input={}) {
      const options=catalogueOptions(input);
      if(options.query){
        const offset=(options.page-1)*BROWSE_PAGE_SIZE;
        const sourcePage=Math.floor(offset/SOURCE_PAGE_SIZE)+1;
        if(sourcePage>sourcePageLimit)throw new Error('Please use a more specific title to narrow this search.');
        const data=await raw({query:options.query,page:sourcePage,type:options.type});
        const allSmall=data.total<=SOURCE_PAGE_SIZE?await mapItems(data.rows,options.type):null;
        const total=allSmall?allSmall.length:data.total;const totalPages=Math.ceil(total/BROWSE_PAGE_SIZE);
        if(options.page>Math.max(1,totalPages))throw new Error('That page is outside the search results.');
        return {items:allSmall?allSmall.slice(offset,offset+BROWSE_PAGE_SIZE):await mapItems(data.rows.slice(offset%SOURCE_PAGE_SIZE,offset%SOURCE_PAGE_SIZE+BROWSE_PAGE_SIZE),options.type),total,page:options.page,totalPages,pageSize:BROWSE_PAGE_SIZE,query:options.query};
      }
      const plan=await makePlan(options);
      const totalPages=Math.ceil(plan.total/BROWSE_PAGE_SIZE);
      if(options.page>Math.max(1,totalPages))throw new Error('That page is outside this catalogue selection.');
      const dated=plan.buckets.filter(b=>!b.undated).sort((a,b)=>(a.from || 0)-(b.from || 0));
      if(options.sort==='latest')dated.reverse();
      const ordered=[...dated,...plan.buckets.filter(b=>b.undated)];
      let skip=(options.page-1)*BROWSE_PAGE_SIZE, remaining=BROWSE_PAGE_SIZE;
      const rows=[];
      for(const bucket of ordered){
        if(skip>=bucket.count){skip-=bucket.count;continue;}
        let position=skip;skip=0;
        while(remaining && position<bucket.count){
          const sourcePage=Math.floor(position/SOURCE_PAGE_SIZE)+1;
          const data=await raw({type:options.type,genre:options.genre,from:bucket.undated?null:bucket.from,to:bucket.undated?null:bucket.to,sort:bucket.undated?'oldest':options.sort,page:sourcePage});
          const start=position%SOURCE_PAGE_SIZE;
          const take=Math.min(remaining,bucket.count-position,SOURCE_PAGE_SIZE-start);
          const part=data.rows.slice(start,start+take);
          if(part.length!==take)throw new Error('The source catalogue changed while paging. Refresh this selection and try again.');
          rows.push(...part);position+=take;remaining-=take;
        }
        if(!remaining)break;
      }
      return {items:await mapItems(rows,options.type),total:plan.total,page:options.page,totalPages,pageSize:BROWSE_PAGE_SIZE,query:'',sort:options.sort};
    },
    clear(){pages.clear();plans.clear();}
  };
}
