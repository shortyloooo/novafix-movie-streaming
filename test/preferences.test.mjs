import test from 'node:test';
import assert from 'node:assert/strict';
import {contentAllowed,animeStatus} from '../policy.mjs';
import {filterCatalogueRows,scrapeCatalogue,catalogueSeries,getSeriesDetails,getSeriesEpisodes} from '../sources.mjs';
import {createCatalogueBrowser,catalogueOptions} from '../catalogue.mjs';
import {normalizeItem} from '../lib.mjs';
const movie=(id,year=2020)=>({id,year,title:'Movie '+id,release_date:year+'-01-01',url:'/movie/watch/movie-'+id,genre_ids:[18],popularity:id});
const show={id:20,name:'Victorious',year:2010,first_air_date:'2010-03-27',url:'/tv/watch/victorious-test',genre_ids:[35],number_of_seasons:4,original_language:'en'};

test('the year boundary is 2001 and anime is distinct from Japanese live action and Western animation',()=>{
 assert.equal(contentAllowed({type:'movie',year:'2000',genreIds:[18]}),false);
 assert.equal(contentAllowed({type:'movie',year:'2001',genreIds:[18]}),true);
 assert.equal(contentAllowed({type:'series',year:'2010',genreIds:[18],originalLanguage:'ja'}),true);
 assert.equal(contentAllowed({type:'series',year:'2010',genreIds:[16],originalLanguage:'en'}),true);
 assert.equal(contentAllowed({type:'series',year:'2010',genreIds:[16],originalLanguage:'ja'}),false);
 assert.equal(animeStatus({genre_ids:[16]}),null);
 assert.equal(contentAllowed({type:'movie',year:'2010',genreIds:[16]}),false);
 assert.throws(()=>catalogueOptions({from:2000}),/2001/);
 assert.equal(catalogueOptions({type:'tv',query:'Brooklyn 99'}).query,'Brooklyn Nine-Nine');
});
test('ambiguous animation is checked against title metadata and anime is removed',async()=>{
 let details=0;
 const fetcher=async()=>{details++;return Response.json({id:30,year:2010,genre_ids:[16],original_language:'ja',production_countries:[{code:'JP'}]});};
 const rows=[show,{...show,id:30,genre_ids:[16],original_language:''},{...show,id:31,genre_ids:[16],original_language:'en'}];
 const allowed=await filterCatalogueRows(rows,'tv',fetcher);
 assert.deepEqual(allowed.map(r=>r.id),[20,31]);assert.equal(details,1);
});
test('Discover preserves daily trending order rather than release date or lifetime popularity',async()=>{
 const a=movie(1,2010),b=movie(200,2020),old=movie(3,2000),anime={...movie(4),genre_ids:[16],original_language:'ja'};
 const fetcher=async input=>{const url=new URL(input);const p=url.pathname;
  if(p.includes('trending_movie_day'))return Response.json({results:[old,anime,a,b]});
  if(p.includes('trending_movie_week'))return Response.json({results:[b,a]});
  if(p.endsWith('/discover/movie'))return Response.json({results:[b,a]});
  return Response.json({results:[show]});
 };
 const rows=await scrapeCatalogue(fetcher),movies=rows.filter(i=>i.type==='movie');
 assert.deepEqual(movies.map(i=>i.remoteId),['1','200']);assert.deepEqual(movies.map(i=>i.trendingRank),[1,2]);
 assert.equal(rows.filter(i=>i.type==='series').length,1);
});
test('series browsing uses the TV catalogue and season selection returns playable episode entries',async()=>{
 const calls=[];
 const fetcher=async input=>{const url=new URL(input);calls.push(url);
  if(url.pathname.endsWith('/season/1'))return Response.json({episodes:[{id:101,episode_number:1,name:'Pilot',air_date:'2010-03-27',runtime:30,play_url:'/tv/play/victorious-test/1/1'}]});
  if(url.pathname.endsWith('/tv/20'))return Response.json({...show,seasons:[{season_number:1,name:'Season 1',available_episodes:19,episode_count:19},{season_number:2,available_episodes:0}]});
  return Response.json({page:1,total_results:1,total_pages:1,results:[show]});
 };
 const client=createCatalogueBrowser({fetcher,requestGap:0});const page=await client.page({type:'tv',sort:'hot'});
 assert.equal(page.items[0].type,'series');assert.equal(page.items[0].title,'Victorious');assert.ok(calls.some(u=>u.pathname.endsWith('/discover/tv')&&u.searchParams.get('sort')==='popularity.desc'));
 const item=normalizeItem(catalogueSeries(show),'scrape:bingebang');
 const details=await getSeriesDetails(item,fetcher);assert.equal(details.seasons.length,1);assert.equal(details.seasons[0].count,19);
 const episodes=await getSeriesEpisodes(item,1,fetcher);assert.equal(episodes[0].type,'episode');assert.equal(episodes[0].title,'Pilot');assert.equal(episodes[0].episode,1);assert.equal(episodes[0].policyChecked,true);
});
