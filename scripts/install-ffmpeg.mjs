import { mkdtemp, mkdir, cp, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(path.join(tmpdir(),'novafix-ffmpeg-'));
try {
  execFileSync(process.platform==='win32'?'npm.cmd':'npm',['install','--prefix',temp,'--ignore-scripts','--no-audit','--no-fund','ffmpeg-static@5.3.0'],{stdio:'inherit'});
  const pkg=path.join(temp,'node_modules/ffmpeg-static');
  execFileSync(process.execPath,[path.join(pkg,'install.js')],{cwd:pkg,stdio:'inherit'});
  const runtime=path.join(root,'.runtime');await mkdir(runtime,{recursive:true});
  const executable=process.platform==='win32'?'ffmpeg.exe':'ffmpeg';
  await cp(path.join(pkg,executable),path.join(runtime,executable));
  if(process.platform!=='win32')await chmod(path.join(runtime,executable),0o755);
  for(const file of ['LICENSE','ffmpeg.LICENSE','ffmpeg.README'])await cp(path.join(pkg,file),path.join(runtime,file));
  console.log('FFmpeg installed privately in .runtime/. Restart Novafix to enable downloads.');
} finally {await rm(temp,{recursive:true,force:true});}
