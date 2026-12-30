// A clearly labelled subset for when the live catalogue cannot be reached.
export function localCataloguePage(items, input={}) {
 const page=Math.max(1,Number(input.page)||1),size=24,from=Number(input.from)||2001,to=Number(input.to)||9999;
 const query=String(input.query||'').trim().toLowerCase().replace(/^(b99|brooklyn\s*99)$/,'brooklyn nine-nine');
 const matches=[...new Map(items.map(item=>[item.id,item])).values()].filter(item=>{
  const year=Number(item.year||item.releaseDate?.slice(0,4));
  return item.type===(input.type==='tv'?'series':'movie') && year>=Math.max(2001,from) && year<=to && !item.anime &&
   (!query || item.title.toLowerCase().includes(query)) &&
   (!input.genre || input.genre==='all' || String(item.genre).toLowerCase().includes(input.genre.toLowerCase()));
 });
 matches.sort((a,b)=>input.sort==='hot'?(b.heat||0)-(a.heat||0):
  (String(a.releaseDate||a.year).localeCompare(String(b.releaseDate||b.year))||String(a.id).localeCompare(String(b.id)))*(input.sort==='latest'?-1:1));
 return {items:matches.slice((page-1)*size,page*size),total:matches.length,totalPages:Math.ceil(matches.length/size),page,pageSize:size,localFallback:true};
}
