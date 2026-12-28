'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const root=path.resolve(__dirname,'..');
const home=os.homedir();
const runtime=path.join(home,'Library/Application Support/OneDownloadMac/runtime');
const extension=path.join(home,'Applications/OneDownload for Mac Extension');
const service='gui/'+process.getuid()+'/com.lone.onedownload.mac';
const base='http://127.0.0.1:17890';
const sha=p=>fs.existsSync(p)?crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'):null;
const checks=require('./release.json');
const target=name=>name.startsWith('extension/')?path.join(extension,path.basename(name)):path.join(runtime,name);
const fail=s=>{throw Error(s);};
function plan(){
  const changes=[];
  for(const [name,{before,after}] of Object.entries(checks)){
    if(!/^(bridge|extension|ui)\/[\w.-]+$/.test(name)) fail('更新清单路径无效');
    const src=path.join(root,name),dest=target(name);
    if(sha(src)!==after) fail(name+' 文件校验失败，未安装。');
    const current=sha(dest);
    if(current===after) continue;
    if(current!==before) fail(name+' 与预期版本不一致，已保留原文件。');
    changes.push({name,src,dest,current,after});
  }
  return changes;
}
function put(src,dest){
  const tmp=dest+'.new-'+crypto.randomUUID();
  try{
    fs.copyFileSync(src,tmp,fs.constants.COPYFILE_EXCL);
    if(sha(src)!==sha(tmp)) fail('写入校验失败');
    fs.renameSync(tmp,dest);
  }finally{fs.rmSync(tmp,{force:true});}
}
async function request(route){
  const r=await fetch(base+route,{signal:AbortSignal.timeout(3000)});
  const j=await r.json();
  if(!r.ok||!j.ok) fail('本机服务未就绪');
  return j;
}
function restart(){execFileSync('/bin/launchctl',['kickstart','-k',service],{timeout:15000});}
async function verify(){
  for(let i=0;i<25;i++){
    await sleep(400);
    try{
      const h=await request('/health');
      if(h.version==='0.3.0' && h.platforms.length===6 && Object.values(h.tools).every(Boolean))return;
    }catch{}
  }
  fail('新版服务启动检查失败');
}
async function apply(changes,check){
  if(!changes.length)return check();
  const backup=fs.mkdtempSync(path.join(path.dirname(runtime),'backup-0.3.0-'));
  console.log('备份位置',backup);
  const completed=[];
  try{
    for(const item of changes){
      const {name,src,dest,current}=item;
      if(sha(dest)!==current)fail(name+' 已在更新期间发生变化');
      if(current){
        fs.mkdirSync(path.dirname(path.join(backup,name)),{recursive:true});
        fs.copyFileSync(dest,path.join(backup,name));
      }
      put(src,dest);completed.push(item);
      if(sha(dest)!==item.after)fail('更新后校验失败');
    }
    await check();
  }catch(error){
    for(const {name,dest,current} of completed.reverse()){
      if(current)put(path.join(backup,name),dest);
      else fs.rmSync(dest,{force:true});
    }
    console.log('已恢复更新前的文件。');
    throw error;
  }
}
async function main(){
  const changes=plan();
  if(process.argv[2]==='--check'){console.log('校验通过，待更新文件',changes.length);return;}
  const jobs=await request('/jobs');
  if(jobs.jobs.some(j=>j.status==='running'))fail('有下载任务进行中，请在结束后运行更新。');
  let restarted=false;
  try{
    await apply(changes,async()=>{
      restarted=true;restart();await verify();
    });
  }catch(e){
    if(restarted)restart();
    throw e;
  }
  console.log('OneDownload 0.3.0 已启动，六个平台模块已注册。');
  console.log('请退出并重新打开 OneDownload 面板。Chrome 中打开 chrome://extensions，重新加载 OneDownload for Mac 0.11.0，再刷新作品页。');
}
if(require.main===module)main().catch(e=>{console.error('更新未完成。',e.message);process.exitCode=1;});
module.exports={apply,plan};
