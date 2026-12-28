'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {pipeline}=require('node:stream/promises');
const {createWriteStream}=require('node:fs');
const {site}=require('./platforms');
const hosts={
  douyin:['douyin.com','douyinvod.com','bytecdn.cn','byteimg.com','bytedance.com','douyinpic.com','amemv.com','ixigua.com'],
  xhs:['xhscdn.com','xiaohongshu.com','xhslink.com'],
  ig:['cdninstagram.com','fbcdn.net','instagram.com']
};
function allowed(page,src) {
  try {
    const u=new URL(src);
    const list=hosts[site(page).id] || [];
    return !u.username && !u.password && !u.port && /^https?:$/.test(u.protocol)
      && list.some(h=>u.hostname===h || u.hostname.endsWith('.'+h))
      && !/\.(m3u8|mpd)(?:$|\?)/i.test(src);
  } catch {return false;}
}
async function copyPage(job,analysis,directory,ua,stem,probeFile) {
  let src=job.page.videoUrl;
  const signal=AbortSignal.timeout(45*60*1000);
  let response;
  for(let i=0;i<6;i++) {
    if(!allowed(job.url,src)) throw Error('页面媒体地址不匹配，请在原作品页重新解析。');
    response=await fetch(src,{redirect:'manual',signal,headers:{
      'User-Agent':ua,Referer:new URL(job.url).origin+'/','Accept-Encoding':'identity'
    }});
    if(![301,302,303,307,308].includes(response.status)) break;
    await response.body?.cancel();
    src=new URL(response.headers.get('location'),src).href;
  }
  const type=response.headers.get('content-type')||'';
  if(!response.ok || !response.body || /html|json|mpegurl|dash\+xml|^text/i.test(type)) {
    await response.body?.cancel();
    throw Error('页面没有返回完整视频（HTTP '+response.status+'），请重新播放后解析。');
  }
  const total=Number(response.headers.get('content-length')||0);
  const part=path.join(directory,'media.part');
  let received=0;
  await pipeline(response.body,async function* (chunks){
    for await(const chunk of chunks) {
      received+=chunk.length;
      job.percent=total?Math.min(95,received/total*95):job.percent;
      job.message='页面视频 · '+(received/1048576).toFixed(1)+' MB';
      job.updatedAt=Date.now();
      yield chunk;
    }
  },createWriteStream(part,{flags:'wx'}),{signal});
  if(!received || (total && received!==total)) throw Error('页面视频传输不完整。');
  const probe=await probeFile(part);
  if(!probe?.video || !probe.duration) throw Error('文件未通过视频轨和时长检查。');
  const ext={MP4:'mp4',WEBM:'webm',MKV:'mkv',MOV:'mov'}[probe.container];
  if(!ext) throw Error('页面返回了不支持的媒体容器。');
  const file=path.join(directory,Array.from(stem).slice(0,55).join('')+'.'+ext);
  await fs.rename(part,file);
  return {file,probe};
}
// Stage each job separately, then publish without overwriting a previous file.
async function stage(directory,work) {
  const tmp=await fs.mkdtemp(path.join(directory,'.onedownload-'));
  try {
    const result=await work(tmp);
    if(path.dirname(path.resolve(result.file))!==path.resolve(tmp) || !(await fs.lstat(result.file)).isFile())
      throw Error('成品文件路径异常。');
    const {name,ext}=path.parse(result.file);
    for(let i=0;i<10000;i++){
      const file=path.join(directory,name+(i?' ('+i+')':'')+ext);
      try {
        try {await fs.link(result.file,file);}
        catch(e) {
          if(!['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV'].includes(e.code)) throw e;
          await fs.copyFile(result.file,file,fs.constants.COPYFILE_EXCL);
        }
        return {...result,file};
      }catch(e){if(e.code!=='EEXIST') throw e;}
    }
    throw Error('同名文件过多，请更换目录。');
  }finally{await fs.rm(tmp,{recursive:true,force:true}).catch(()=>{});}
}
module.exports={allowed,copyPage,stage};
