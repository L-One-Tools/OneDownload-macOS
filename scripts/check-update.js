'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert/strict');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'od-test-'));
const real=os.homedir();
process.env.HOME=home;
const folders=['Library/Application Support/OneDownloadMac/runtime','Applications/OneDownload for Mac Extension'];
async function check(){
  const checks=require('./release.json');
  for(const [name,{before}] of Object.entries(checks)){
    const p=name.startsWith('extension/')?path.join(folders[1],path.basename(name)):path.join(folders[0],name);
    fs.mkdirSync(path.dirname(path.join(home,p)),{recursive:true});
    if(before) fs.copyFileSync(path.join(real,p),path.join(home,p));
  }
  const {plan,apply}=require('./update');
  const changes=plan();
  assert(changes.length>0 && changes.every(i=>i.dest.startsWith(home+path.sep)));
  await assert.rejects(apply(changes,async()=>{throw Error('forced failure');}),/forced failure/);
  assert.equal(plan().length,changes.length);
  await apply(plan(),async()=>assert.equal(plan().length,0));
  console.log('PASS 备份、故障回滚、成功更新、重复安装检查');
}
check().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(home,{recursive:true,force:true}));
