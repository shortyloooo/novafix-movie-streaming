import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createDownloads,downloadName} from '../downloads.mjs';

async function finish(manager,id){for(let i=0;i<300;i++){const j=await manager.get(id);if(j.state!=='preparing')return j;await delay(50);}throw new Error('Preparation timed out');}
const tracks=[['en','English','Hello'],['zh','中文','你好']].map(([lang,label,text])=>({lang,label,content:`WEBVTT\n\n00:00:00.500 --> 00:00:02.500\n${text}\n`}));
test('download filenames are safe, missing FFmpeg is actionable, and an unready file is not exposed',async t=>{
 assert.equal(downloadName({title:'Bad/\r\nmovie:*?'}),'Badmovie');
 const directory=await mkdtemp(path.join(tmpdir(),'novafix-download-test-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const manager=createDownloads({directory,ffmpeg:path.join(directory,'missing')});
 const job=await manager.start({item:{id:'1',title:'Movie'},input:'http://127.0.0.1/video.mp4'});
 const failed=await finish(manager,job.id);assert.equal(failed.state,'failed');assert.match(failed.error,/FFmpeg/);await assert.rejects(()=>manager.file(job.id),/not ready/);
 await assert.rejects(()=>manager.start({item:{id:'1',title:'Movie'},input:'x',burn:'dual',subtitleTracks:tracks.slice(0,1)}),/Load the selected subtitles/);
});

test('real FFmpeg writes seekable downloads with both subtitles, persists ready files, and burns a bilingual TV copy',{skip:!process.env.NOVAFIX_TEST_FFMPEG},async t=>{
 const directory=await mkdtemp(path.join(tmpdir(),'novafix-download-real-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const ffmpeg=process.env.NOVAFIX_TEST_FFMPEG,input=path.join(directory,'input.mp4');
 const generated=spawnSync(ffmpeg,['-v','error','-f','lavfi','-i','color=c=black:s=640x360:r=25','-f','lavfi','-i','sine=frequency=440','-t','3','-c:v','libx264','-c:a','aac',input]);assert.equal(generated.status,0,generated.stderr.toString());
 const manager=createDownloads({directory,ffmpeg});t.after(()=>manager.close());
 const item={id:'sample',title:'Sample'},job=await manager.start({item,input,duration:3,subtitleTracks:tracks});
 const completed=await finish(manager,job.id);assert.equal(completed.state,'ready',completed.error);assert.equal(completed.subtitles.length,2);
 const file=await manager.file(job.id),bytes=await readFile(file.file);
 assert.ok(bytes.indexOf(Buffer.from('moov'))<bytes.indexOf(Buffer.from('mdat')),'MP4 starts with its seekable index');
 const info=spawnSync(ffmpeg,['-hide_banner','-i',file.file],{encoding:'utf8'}).stderr;
 assert.match(info,/Subtitle: mov_text/);assert.match(info,/\(eng\)/);assert.match(info,/\(zho\)/);
 // Poll until the atomic completion manifest is committed, then simulate a new process.
 for(let i=0;i<100;i++){if(JSON.parse(await readFile(path.join(directory,job.id,'job.json'))).state==='ready')break;await delay(10);}
 const restarted=createDownloads({directory,ffmpeg});assert.equal((await restarted.get(job.id)).state,'ready');assert.equal((await restarted.list()).length,1);
 const burned=await manager.start({item,input,duration:3,subtitleTracks:tracks,burn:'dual'});
 assert.notEqual(burned.id,job.id,'changing subtitle format must prepare a new copy');
 const tv=await finish(manager,burned.id);assert.equal(tv.state,'ready',tv.error);assert.equal(tv.burn,'dual');
 const frame=spawnSync(ffmpeg,['-v','error','-ss','1','-i',(await manager.file(tv.id)).file,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);assert.equal(frame.status,0,frame.stderr.toString());
 const bright=[...frame.stdout].filter(v=>v>180).length;assert.ok(bright>200,'captions must be visible in decoded video pixels: '+bright);
 const same=await manager.start({item,input,duration:3,subtitleTracks:tracks,burn:'dual'});assert.equal(same.id,tv.id);
});

test('HLS downloads follow the local relay and remux a complete MP4',{skip:!process.env.NOVAFIX_TEST_FFMPEG},async t=>{
 const {createServer}=await import('node:http');
 const {once}=await import('node:events');
 const directory=await mkdtemp(path.join(tmpdir(),'novafix-hls-download-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const ffmpeg=process.env.NOVAFIX_TEST_FFMPEG;
 const generated=spawnSync(ffmpeg,['-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=25','-t','3','-c:v','libx264','-g','25','-f','hls','-hls_time','1','-hls_list_size','0',path.join(directory,'source.m3u8')]);assert.equal(generated.status,0,generated.stderr.toString());
 const server=createServer(async(req,res)=>{const name=path.basename(req.url);try{res.setHeader('Content-Type',name.endsWith('.m3u8')?'application/vnd.apple.mpegurl':'application/octet-stream');res.end(await readFile(path.join(directory,name)));}catch{res.writeHead(404);res.end();}});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 const manager=createDownloads({directory,ffmpeg});t.after(()=>manager.close());
 const job=await manager.start({item:{id:'hls',title:'HLS sample'},input:'http://127.0.0.1:'+server.address().port+'/source.m3u8',hls:true,duration:3});
 const result=await finish(manager,job.id);assert.equal(result.state,'ready',result.error);
 const inspection=spawnSync(ffmpeg,['-hide_banner','-i',(await manager.file(job.id)).file],{encoding:'utf8'}).stderr;assert.match(inspection,/Duration: 00:00:03/);assert.match(inspection,/Video: h264/);
});
