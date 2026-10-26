import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { mkdir, readdir, stat, readFile, writeFile, rm, rename } from 'node:fs/promises';
import path from 'node:path';
import { parseCues, dualCues, formatTime } from './captions.mjs';

const DAY = 86400000;
const error = message => Object.assign(new Error(message), { status: 400 });
export const downloadName = item => (item.type === 'episode' ? `${item.series} S${String(item.season).padStart(2,'0')}E${String(item.episode).padStart(2,'0')} - ${item.title}` : item.title).replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '').slice(0,150) || 'Novafix movie';
const bundled = fileURLToPath(new URL(process.platform==='win32'?'./.runtime/ffmpeg.exe':'./.runtime/ffmpeg', import.meta.url));

export function createDownloads({ directory, ffmpeg = process.env.NOVAFIX_FFMPEG_PATH || (existsSync(bundled) ? bundled : 'ffmpeg'), launch = spawn, maxBytes = Number(process.env.NOVAFIX_DOWNLOAD_LIMIT_GB || 12) * 1024**3 } = {}) {
  if (!Number.isFinite(maxBytes) || maxBytes < 1024) throw error('NOVAFIX_DOWNLOAD_LIMIT_GB must be a positive size.');
  const jobs = new Map(); let active = 0, closed = false;
  const snapshot = j => ({ id:j.id, itemId:j.itemId, title:j.title, state:j.state, progress:j.progress, burn:j.burn, subtitles:j.subtitles||[], error:j.error, filename:j.filename, expiresAt:j.expiresAt, createdAt:j.createdAt, url:j.state === 'ready' ? `/downloads/${j.id}/${encodeURIComponent(j.filename)}` : '', playbackUrl:j.state === 'ready' ? `/downloads/${j.id}/${encodeURIComponent(j.filename)}?play=1` : '' });
  const folder = id => path.join(directory, id);
  const persist = async j => {const file=path.join(folder(j.id),'job.json');await writeFile(file+'.tmp',JSON.stringify({...snapshot(j),cacheKey:j.cacheKey}));await rename(file+'.tmp',file);};
  const ready = (async () => {
    await mkdir(directory, {recursive:true});
    for (const id of await readdir(directory)) {
      if (!/^[a-f0-9]{48}$/.test(id)) continue;
      try {
        const j = JSON.parse(await readFile(path.join(folder(id),'job.json'),'utf8'));
        if (j.id !== id || !Number.isFinite(j.expiresAt)) continue;
        if (j.expiresAt < Date.now()) { await rm(folder(id),{recursive:true,force:true}); continue; }
        if (j.state === 'preparing') { j.state='failed'; j.error='Preparation was interrupted by a server restart. Start a new download.'; await rm(path.join(folder(id),'video.part.mp4'),{force:true}); }
        if (j.state === 'ready') await stat(path.join(folder(id),'video.mp4'));
        jobs.set(id,j);
      } catch { /* A partial manifest is ignored; source and library data are independent. */ }
    }
  })();
  async function cleanup() {
    await ready;
    for (const [id,j] of jobs) if (!j.child && j.expiresAt < Date.now()) { jobs.delete(id); await rm(folder(id),{recursive:true,force:true}); }
  }
  const requireJob = id => { const j=jobs.get(id); if (!j || j.expiresAt < Date.now()) throw Object.assign(error('Download expired. Prepare it again.'),{status:404}); return j; };
  return {
    async start({item,input,hls=false,duration=0,subtitleTracks=[],burn=''}) {
      await cleanup();
      if (closed) throw error('The server is shutting down.');
      if (!['','en','zh','zh-Hans','zh-Hant','dual'].includes(burn)) throw error('Choose English, Chinese, or English + Chinese.');
      // The server supplies this URL; FFmpeg can only read via our validated relay.
      const cacheKey=createHash('sha256').update(JSON.stringify([item.id,burn,subtitleTracks])).digest('hex');
      const previous=[...jobs.values()].find(j=>j.cacheKey===cacheKey&&['preparing','ready'].includes(j.state));
      if (previous) return snapshot(previous);
      if (active >= 2) throw error('Two copies are preparing. Wait for one to finish.');
      const tracks=subtitleTracks.map(t=>({...t,cues:parseCues(t.content)}));
      let burned;
      if (burn) {
        const en=tracks.find(t=>t.lang==='en'),zh=tracks.find(t=>t.lang.startsWith('zh'));
        burned=burn==='dual'&&en&&zh ? dualCues(en.cues,zh.cues) : tracks.find(t=>t.lang===burn || burn==='zh'&&t.lang.startsWith('zh'))?.cues;
        if (!burned?.length) throw error('Load the selected subtitles before preparing a TV-safe copy.');
      }
      // Reserve a slot before filesystem awaits so simultaneous requests cannot exceed the limit.
      active++;
      const id=randomBytes(24).toString('hex'),dir=folder(id),temp=path.join(dir,'video.part.mp4');
      const job={id,itemId:item.id,title:downloadName(item),filename:downloadName(item)+(burn?' - TV subtitles':'')+'.mp4',state:'preparing',progress:0,error:'',burn,subtitles:burn?[]:tracks.map(({lang,label})=>({lang,label})),cacheKey,createdAt:Date.now(),expiresAt:Date.now()+DAY};
      try {
        await mkdir(dir);
        for (let i=0;i<tracks.length;i++) await writeFile(path.join(dir,`subtitle-${i}.vtt`),tracks[i].content);
        if (burned) await writeFile(path.join(dir,'burn.vtt'),'WEBVTT\n\n'+burned.map((c,i)=>`${i+1}\n${formatTime(c.start)} --> ${formatTime(c.end)}\n${c.text}\n`).join('\n'));
        jobs.set(id,job); await persist(job);
        const args=['-hide_banner','-nostdin','-loglevel','error','-y','-rw_timeout','45000000'];
        if (hls) args.push('-protocol_whitelist','http,tcp,crypto','-allowed_extensions','ALL');
        args.push('-i',input);
        if (!burned) tracks.forEach((t,i)=>args.push('-i',`subtitle-${i}.vtt`));
        args.push('-map','0:v:0','-map','0:a:0?');
        if (burned) args.push('-vf',"subtitles=burn.vtt:force_style='Fontsize=22,Outline=2,MarginV=24',scale=trunc(iw/2)*2:trunc(ih/2)*2",'-c:v','libx264','-preset','veryfast','-crf','21','-pix_fmt','yuv420p','-c:a','aac','-b:a','160k');
        else {
          tracks.forEach((t,i)=>args.push('-map',`${i+1}:0`));
          args.push('-c:v','copy','-c:a','copy');
          if (tracks.length) { args.push('-c:s','mov_text'); tracks.forEach((t,i)=>args.push(`-metadata:s:s:${i}`,`language=${t.lang==='en'?'eng':'zho'}`,`-metadata:s:s:${i}`,`title=${t.label||t.lang}`)); }
        }
        args.push('-movflags','+faststart','-fs',String(maxBytes+1),'-progress','pipe:1',temp);
        const child=launch(ffmpeg,args,{cwd:dir,stdio:['ignore','pipe','pipe']}); job.child=child;
        let progress='',settled=false;
        const timer=setTimeout(()=>{job.error='Preparation exceeded two hours. Reopen the title and retry.';child.kill('SIGKILL');},2*3600000);timer.unref();
        child.stdout.on('data',chunk=>{progress+=chunk;const lines=progress.split('\n');progress=lines.pop();for(const line of lines){const m=/^out_time_us=(\d+)/.exec(line);if(m&&duration>0)job.progress=Math.min(99,Math.round(Number(m[1])/1e6/duration*100));}});
        child.stderr.resume();
        const finish=async(code,problem)=>{
          if (settled) return; settled=true; clearTimeout(timer); active--;
          try {
            if (problem?.code==='ENOENT') throw error('Downloads need FFmpeg. Run npm run setup:ffmpeg and restart Novafix. Docker includes FFmpeg.');
            if (code!==0 || job.error) throw error(job.error || 'Preparation failed. Reopen the title to refresh its stream, or try without embedded subtitles.');
            const info=await stat(temp);
            if (info.size>maxBytes) throw error('This copy exceeds the configured download size limit.');
            if (info.size<1024) throw error('The source returned an empty video.');
            await rename(temp,path.join(dir,'video.mp4'));job.state='ready';job.progress=100;job.expiresAt=Date.now()+DAY;
          } catch (e) { job.state='failed';job.error=e.message;await rm(temp,{force:true}); }
          finally {
            delete job.child;
            await Promise.all(['burn.vtt',...tracks.map((t,i)=>`subtitle-${i}.vtt`)].map(name=>rm(path.join(dir,name),{force:true})));
            await persist(job).catch(console.error);
          }
        };
        child.once('error',e=>{finish(null,e).catch(console.error);});child.once('close',code=>{finish(code).catch(console.error);});
        return snapshot(job);
      } catch (e) { active--; jobs.delete(id); await rm(dir,{recursive:true,force:true}); throw e; }
    },
    async list() { await cleanup(); return [...jobs.values()].sort((a,b)=>b.createdAt-a.createdAt).map(snapshot); },
    async get(id) { await ready; return snapshot(requireJob(id)); },
    async file(id) { await ready; const j=requireJob(id);if(j.state!=='ready')throw error('Download is not ready.'); return {file:path.join(folder(id),'video.mp4'),filename:j.filename}; },
    async cancel(id) { await ready;const j=requireJob(id);if(j.child){j.error='Download cancelled.';j.child.kill('SIGKILL');}return snapshot(j); },
    close() {closed=true;for(const j of jobs.values())j.child?.kill('SIGKILL');},
    cleanup,
  };
}
