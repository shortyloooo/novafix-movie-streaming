import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCues,dualCues,subtitlePlaylist,captionMaster,transportTimestamp} from '../captions.mjs';
import {createSession,addSubtitle,packageCaptions,getSession} from '../relay.mjs';

export function sampleTransport(pts=900000){
 const b=Buffer.alloc(376,0xff);b[0]=b[188]=0x47;b[1]=0x40;b[2]=0x100>>8;b[3]=0x10;
 b.set([0,0,1,0xe0,0,0,0x80,0x80,5],4);
 b[13]=0x21|((Math.floor(pts/2**30)&7)<<1);b[14]=Math.floor(pts/2**22)&255;b[15]=1|((Math.floor(pts/2**15)&127)<<1);b[16]=Math.floor(pts/2**7)&255;b[17]=1|((pts&127)<<1);return b;
}
test('bilingual captions preserve both languages across differing cue boundaries',()=>{
 const en=parseCues('1\n00:00:01,000 --> 00:00:03,000\nHello\n'),zh=parseCues('WEBVTT\n\n00:00:02.000 --> 00:00:04.000\n你好\n');
 assert.deepEqual(dualCues(en,zh).map(c=>[c.start,c.end,c.text]),[[1,2,'Hello'],[2,3,'Hello\n你好'],[3,4,'你好']]);
 const playlist=subtitlePlaylist(61,(i)=>i+'.vtt');assert.equal((playlist.match(/#EXTINF:/g)||[]).length,3);assert.match(playlist,/#EXTINF:1.000,/);assert.match(playlist,/#EXT-X-ENDLIST/);
});
test('AirPlay master connects each video quality to a standards-compliant default bilingual rendition',()=>{
 const master=captionMaster('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a",SUBTITLES="old"\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nb.m3u8','video.m3u8',[{id:'en',lang:'en',label:'English',url:'en.m3u8'},{id:'dual',lang:'mul',label:'English + 中文',url:'dual.m3u8'}],'dual');
 assert.equal((master.match(/SUBTITLES="novafix-captions"/g)||[]).length,2);assert.match(master,/LANGUAGE="mul",DEFAULT=YES,AUTOSELECT=YES/);assert.match(master,/AUDIO="a"/);assert.doesNotMatch(master,/SUBTITLES="old"/);
});
test('caption packaging maps the video clock and includes cues after seeking',async()=>{
 assert.equal(transportTimestamp(sampleTransport()),900000);
 const session=createSession({url:'https://cdn.example/movie.m3u8',type:'hls'},{id:'movie',subtitles:[]});
 addSubtitle(session.session,{lang:'en',label:'English',content:'WEBVTT\n\n00:00:29.000 --> 00:00:32.000\nHello\n'});
 addSubtitle(session.session,{lang:'zh',label:'中文',content:'WEBVTT\n\n00:00:30.000 --> 00:00:32.000\n你好\n'});
 const request=async url=>({url,response:new Response(url.endsWith('.m3u8')?'#EXTM3U\n#EXTINF:31,\nseg1.ts\n#EXTINF:30,\nseg2.ts\n#EXT-X-ENDLIST\n':sampleTransport())});
 const result=await packageCaptions(session.session,'dual',{request});assert.equal(result.selection,'dual');assert.equal(result.duration,61);assert.equal(result.tracks.length,3);
 const resources=getSession(session.session).resources,master=resources.get(result.url.split('/').pop()).content;assert.match(master,/LANGUAGE="mul",DEFAULT=YES/);
 const segment=[...resources.values()].find(r=>r.kind==='caption-segment'&&r.start===30&&r.cues.some(c=>c.text.includes('Hello')&&c.text.includes('你好')));assert.equal(segment.timestamp,900000);assert.ok(segment.cues.some(c=>c.start===29));
 await assert.rejects(()=>packageCaptions(session.session,'fr',{request}),/Choose English/);
});

test('HLS timing follows an ordinary AES-128 encrypted transport stream',async()=>{
 const {createCipheriv}=await import('node:crypto');
 const secret=Buffer.alloc(16,7),iv=Buffer.alloc(16);iv.writeBigUInt64BE(12n,8);
 const cipher=createCipheriv('aes-128-cbc',secret,iv),encrypted=Buffer.concat([cipher.update(sampleTransport(450000)),cipher.final()]);
 const session=createSession({url:'https://cdn.example/encrypted.m3u8',type:'hls'},{id:'encrypted',subtitles:[]});
 addSubtitle(session.session,{lang:'en',label:'English',content:'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n'});
 const request=async url=>({url,response:new Response(url.endsWith('.m3u8')?'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\nsegment.ts\n#EXT-X-ENDLIST\n':url.endsWith('key.bin')?secret:encrypted)});
 const packaged=await packageCaptions(session.session,'en',{request});assert.equal(packaged.duration,6);
 const segment=[...getSession(session.session).resources.values()].find(r=>r.kind==='caption-segment');assert.equal(segment.timestamp,450000);
});
