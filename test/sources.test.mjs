import test from 'node:test';
import assert from 'node:assert/strict';
import {playerConfig,catalogueMovie,catalogueEpisode,scrapeCatalogue,resolvePlayback} from '../sources.mjs';
import {normalizeItem} from '../lib.mjs';
import {rewritePlaylist,publicAddress} from '../relay.mjs';

test('public player configuration is read as data without evaluating page scripts',()=>{
 const config='window.__BB_PLAYER__ = {ticket: "public-test-ticket-123", imdb: "tt12345"};';
 const key=[12,85,101],bytes=[...Buffer.from(config)].map((b,i)=>b^key[i%key.length]);
 assert.deepEqual(playerConfig(`<script>var k=${JSON.stringify(key)},d=${JSON.stringify(bytes)}; doNotRunAnything();</script>`),{ticket:'public-test-ticket-123',imdb:'tt12345',sourcesUrl:'/api/player/sources'});
 assert.throws(()=>playerConfig('captcha verification'),/verification/);
});
test('source entries preserve distinct episode IDs and require the actual source origin',()=>{
 const movie=normalizeItem(catalogueMovie({id:123,title:'Test movie',url:'/movie/watch/test-movie-abcd',release_date:'2026-01-01',genre_ids:[878]}),'scrape:bingebang');assert.equal(movie.provider,'bingebang');assert.equal(movie.genre,'Sci-fi');assert.equal(movie.url,'');
 const episode={episode_id:11,show_id:9,show_name:'A show',season:1,episode:1,show_url:'/tv/watch/a-show-abcd'};
 assert.notEqual(normalizeItem(catalogueEpisode(episode),'a').id,normalizeItem(catalogueEpisode({...episode,episode_id:12,episode:2}),'a').id);
 assert.throws(()=>catalogueMovie({id:1,title:'Bad',url:'https://other.example/movie/watch/test'}));
});
test('catalogue extraction excludes future release cards and merges duplicate movies',async()=>{
 const rows=[{id:1,title:'Available',url:'/movie/watch/test-a',release_date:'2020-01-01'},{id:2,title:'Future',url:'/movie/watch/test-b',release_date:'2099-01-01'}];
 const fetcher=async url=>new Response(JSON.stringify({results:url.includes('/tv')?[]:rows}),{headers:{'Content-Type':'application/json'}});
 const items=await scrapeCatalogue(fetcher);assert.equal(items.length,1);assert.equal(items[0].title,'Available');
});
test('stream resolution uses the public page ticket and stops on verification',async()=>{
 const calls=[];const fetcher=async(url)=>{calls.push(url);if(url.includes('/movie/play/'))return new Response('ticket: "public-playback-ticket-123", imdb: "tt1234"');if(url.endsWith('/api/player/sources'))return Response.json({ok:true,servers:[{label:'Test',source_url:'source-1'}]});return Response.json({ok:true,url:'https://cdn.example/master.m3u8',type:'hls',subtitles:[]});};
 const result=await resolvePlayback({sourcePage:'https://bingebang.st/movie/watch/test-abcd',type:'movie'},fetcher);assert.equal(result.type,'hls');assert.equal(calls.length,3);
 await assert.rejects(()=>resolvePlayback({sourcePage:'https://bingebang.st/movie/watch/test-abcd',type:'movie'},async()=>new Response('captcha')),/verification/);
});
test('HLS rewriting preserves timing, rewrites nested playlists, media and AES key URIs',()=>{
 const session={id:'session',resources:new Map()};const result=rewritePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:2.0,\nsegment.html?token=abc\nchild.m3u8\n','https://cdn.example/path/master.m3u8',session);
 assert.match(result,/#EXTINF:2.0,/);assert.equal(session.resources.size,3);assert.ok([...session.resources.values()].some(r=>r.url==='https://cdn.example/path/segment.html?token=abc'));assert.ok([...session.resources.values()].some(r=>r.kind==='playlist'));assert.equal((result.match(/\/stream\/session\//g)||[]).length,3);
 assert.throws(()=>rewritePlaylist('#EXTM3U\nfile:///etc/passwd','https://cdn.example/master.m3u8',session));
 assert.throws(()=>rewritePlaylist('<html>blocked</html>','https://cdn.example/master.m3u8',session));
});
test('the relay blocks private, loopback and link-local destinations',()=>{
 for(const value of ['127.0.0.1','10.0.0.2','192.168.1.1','172.16.2.1','169.254.169.254','100.64.1.1','::1','::ffff:127.0.0.1','fe80::1','fc00::1'])assert.equal(publicAddress(value),false,value);
 assert.equal(publicAddress('8.8.8.8'),true);assert.equal(publicAddress('2606:4700:4700::1111'),true);
});
