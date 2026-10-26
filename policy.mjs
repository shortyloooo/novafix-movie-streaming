export const MIN_MOVIE_YEAR = 2001;
export function titleYear(row){return Number(row.year || row.release_date?.slice(0,4) || row.first_air_date?.slice(0,4) || row.releaseDate?.slice(0,4)) || 0;}
export function genreIds(row){return row.genre_ids || row.genreIds || (row.genres || []).map(g=>g.id).filter(Number.isFinite);}
export function animated(row){return genreIds(row).includes(16) || /animation|anime/i.test(String(row.genre || ''));}
export function animeStatus(row){
 if(row.is_anime===true || row.anime===true || /\banime\b/i.test(String(row.genre || '')))return true;
 if(!animated(row))return false;
 const language=String(row.original_language || row.originalLanguage || '').toLowerCase();
 const countries=[...(row.origin_country || []),...(row.production_countries || []),...(row.originCountries || [])].map(c=>typeof c==='string'?c:c.code || c.iso_3166_1 || '').filter(Boolean);
 const tags=JSON.stringify(row.keywords || []);
 if(/\banime\b/i.test(tags))return true;
 if(['ja','zh','ko'].includes(language) || countries.some(c=>['JP','CN','KR'].includes(c)))return true;
 if(language || countries.length || row.policyChecked)return false;
 return null;
}
export function contentAllowed(item){
 if(['movie','series','episode'].includes(item.type) && titleYear(item)<MIN_MOVIE_YEAR)return false;
 if(item.type==='episode' && item.provider && !item.policyChecked)return false;
 if(item.sourceId==='demo')return true;
 return animeStatus(item)===false;
}
