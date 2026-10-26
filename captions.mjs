// WebVTT renditions carried by HLS, including one combined bilingual rendition.
import { toVtt } from './lib.mjs';
export function cueTime(value) {
 const parts=value.replace(',','.').split(':').map(Number);
 return parts.length===3?parts[0]*3600+parts[1]*60+parts[2]:parts[0]*60+parts[1];
}
export function formatTime(seconds) {
 const ms=Math.round(Math.max(0,seconds)*1000);
 return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor(ms/60000)%60).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}.${String(ms%1000).padStart(3,'0')}`;
}
export function parseCues(text) {
 const cues=[];
 for(const block of toVtt(text).split(/\n\s*\n/)) {
  const lines=block.split('\n');if(/^(NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0]))continue;
  const i=lines.findIndex(l=>l.includes('-->'));if(i<0)continue;
  const m=/^((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})(?:\s+(.*))?$/.exec(lines[i]);
  if(!m)continue;
  const start=cueTime(m[1]),end=cueTime(m[2]),body=lines.slice(i+1).join('\n').trim();
  if(Number.isFinite(start)&&end>start&&start>=0&&body)cues.push({start,end,text:body,settings:m[3]||''});
  if(cues.length>30000)throw new Error('Subtitle has too many cues.');
 }
 if(!cues.length)throw new Error('This subtitle file has no readable timed captions.');
 return cues.sort((a,b)=>a.start-b.start);
}
export function dualCues(english,chinese) {
 const events=[];for(const [lang,cues]of [english,chinese].entries())for(const cue of cues){const entry={...cue,lang};events.push({time:cue.start,add:entry},{time:cue.end,remove:entry});}
 events.sort((a,b)=>a.time-b.time);const active=new Set(),out=[];let previous=events[0]?.time;
 for(let i=0;i<events.length;){
  const time=events[i].time;
  const text=[...active].sort((a,b)=>a.lang-b.lang||a.start-b.start).map(c=>c.text.replace(/<[^>]*>/g,'')).join('\n');
  if(time>previous&&text){const last=out.at(-1);if(last&&last.end===previous&&last.text===text)last.end=time;else out.push({start:previous,end:time,text,settings:''});}
  while(i<events.length&&events[i].time===time){const e=events[i++];if(e.remove)active.delete(e.remove);else active.add(e.add);}previous=time;
 }
 return out;
}
export function vttSegment(cues,start,end,timestamp) {
 return `WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:${timestamp}\n\n`+cues.filter(c=>c.start<end&&c.end>start).map((c,i)=>`${i+1}\n${formatTime(c.start)} --> ${formatTime(c.end)}${c.settings?' '+c.settings:''}\n${c.text}\n`).join('\n');
}
export function subtitlePlaylist(duration,segmentUrl) {
 if(!Number.isFinite(duration)||duration<=0||duration>86400)throw new Error('Subtitles require a finite video duration (up to 24 hours).');
 const lines=['#EXTM3U','#EXT-X-VERSION:3','#EXT-X-TARGETDURATION:30','#EXT-X-MEDIA-SEQUENCE:0','#EXT-X-PLAYLIST-TYPE:VOD'];
 for(let start=0,index=0;start<duration;start+=30,index++)lines.push(`#EXTINF:${Math.min(30,duration-start).toFixed(3)},`,segmentUrl(index,start,Math.min(duration,start+30)));
 return lines.concat('#EXT-X-ENDLIST','').join('\n');
}
const attr=value=>String(value).replace(/[\r\n"\\]/g,'');
export function captionMaster(playlist,videoUrl,tracks,selection) {
 const lines=playlist.split(/\r?\n/);
 const renditions=tracks.map(t=>`#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="novafix-captions",NAME="${attr(t.label)}",LANGUAGE="${attr(t.lang)}",DEFAULT=${selection===t.id?'YES':'NO'},AUTOSELECT=YES,FORCED=NO,URI="${t.url}"`);
 if(lines.some(l=>l.startsWith('#EXT-X-STREAM-INF:'))){
  // Retain audio groups, codecs and every video quality from the source master.
  const out=lines.map(l=>l.startsWith('#EXT-X-STREAM-INF:')?l.replace(/,?SUBTITLES="[^"]*"/g,'')+',SUBTITLES="novafix-captions"':l.startsWith('#EXT-X-VERSION:')?'#EXT-X-VERSION:'+Math.max(4,Number(l.slice(15))||4):l);
  out.splice(1,0,...(lines.some(l=>l.startsWith('#EXT-X-VERSION:'))?[]:['#EXT-X-VERSION:4']),...renditions);return out.join('\n');
 }
 return ['#EXTM3U','#EXT-X-VERSION:4',...renditions,'#EXT-X-STREAM-INF:BANDWIDTH=12000000,SUBTITLES="novafix-captions"',videoUrl,''].join('\n');
}
// Read the first PES presentation time instead of assuming every HLS starts at PTS 0.
export function transportTimestamp(bytes) {
 let audio;
 for(let offset=0;offset<Math.min(bytes.length-188,188);offset++){
  if(bytes[offset]!==0x47||bytes[offset+188]!==0x47)continue;
  for(let p=offset;p+188<=bytes.length;p+=188){
   if(bytes[p]!==0x47||!(bytes[p+1]&0x40))continue;
   const control=(bytes[p+3]>>4)&3;if(control===0||control===2)continue;
   let q=p+4;if(control===3)q+=bytes[q]+1;
   if(q+14>p+188||bytes[q]!==0||bytes[q+1]!==0||bytes[q+2]!==1||!(bytes[q+7]&0x80))continue;
   const id=bytes[q+3],b=q+9;
   const pts=((bytes[b]>>1)&7)*2**30+bytes[b+1]*2**22+(bytes[b+2]>>1)*2**15+bytes[b+3]*2**7+(bytes[b+4]>>1);
   if(id>=0xe0&&id<=0xef)return pts;
   if(id>=0xc0&&id<=0xdf)audio??=pts;
  }
  return audio;
 }
}
function boxes(bytes,start=0,end=bytes.length) {
 const out=[];for(let p=start;p+8<=end;){let size=bytes.readUInt32BE(p),head=8;const type=bytes.toString('ascii',p+4,p+8);if(size===1){if(p+16>end)break;size=Number(bytes.readBigUInt64BE(p+8));head=16;}if(size===0)size=end-p;if(size<head||p+size>end)break;out.push({type,start:p+head,end:p+size});p+=size;}return out;
}
export function fragmentedTimestamp(segment,init) {
 const moov=boxes(init).find(b=>b.type==='moov');if(!moov)return;
 const tracks=[];
 for(const trak of boxes(init,moov.start,moov.end).filter(b=>b.type==='trak')){
  const children=boxes(init,trak.start,trak.end),tkhd=children.find(b=>b.type==='tkhd'),mdia=children.find(b=>b.type==='mdia');if(!tkhd||!mdia)continue;
  const media=boxes(init,mdia.start,mdia.end),mdhd=media.find(b=>b.type==='mdhd'),hdlr=media.find(b=>b.type==='hdlr');if(!mdhd||!hdlr)continue;
  const id=init.readUInt32BE(tkhd.start+(init[tkhd.start]===1?20:12)),scale=init.readUInt32BE(mdhd.start+(init[mdhd.start]===1?20:12));
  tracks.push({id,scale,video:init.toString('ascii',hdlr.start+8,hdlr.start+12)==='vide'});
 }
 tracks.sort((a,b)=>Number(b.video)-Number(a.video));
 const moof=boxes(segment).find(b=>b.type==='moof');if(!moof)return;
 for(const track of tracks)for(const traf of boxes(segment,moof.start,moof.end).filter(b=>b.type==='traf')){
  const children=boxes(segment,traf.start,traf.end),tfhd=children.find(b=>b.type==='tfhd'),tfdt=children.find(b=>b.type==='tfdt'),trun=children.find(b=>b.type==='trun');
  if(!tfhd||!tfdt||segment.readUInt32BE(tfhd.start+4)!==track.id||!track.scale)continue;
  let time=segment[tfdt.start]===1?Number(segment.readBigUInt64BE(tfdt.start+4)):segment.readUInt32BE(tfdt.start+4);
  if(trun){const flags=segment.readUIntBE(trun.start+1,3);if(flags&0x800){let p=trun.start+8+(flags&1?4:0)+(flags&4?4:0)+(flags&0x100?4:0)+(flags&0x200?4:0)+(flags&0x400?4:0);time+=segment[trun.start]===1?segment.readInt32BE(p):segment.readUInt32BE(p);}}
  return Math.round(time/track.scale*90000)%(2**33);
 }
}
