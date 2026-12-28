'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const routes=require('../bridge/platforms');
const media=require('../bridge/media');
const b=require('../bridge/bridge');
async function main() {
  const links={
    youtube:'https://youtu.be/OAKza5wcUQA',
    xpc:'https://www.xinpianchang.com/a13193949?from=search_post',
    dy:'https://v.douyin.com/abc/',
    xhs:'https://xhslink.com/a/xyz',
    xyz:'https://www.xiaoyuzhoufm.com/episode/5f97f48b83c34e85dddac648',
    ig:'https://www.instagram.com/reel/abcd/'
  };
  for(const [k,u] of Object.entries(links)){
    assert.equal(routes.site(routes.normalize('复制这段文案 '+u+' 查看')).id,k==='dy'?'douyin':k);
    assert.equal(routes.steps(u).reduce((a,b)=>a+b.timeoutMs,0),50000);
  }
  assert.throws(()=>routes.normalize(links.ig+' '+links.xpc));
  assert.throws(()=>routes.normalize('file:///any.mp4'));
  assert.equal(routes.normalize('https://www.douyin.com/?modal_id=42'),'https://www.douyin.com/video/42');
  assert.equal(routes.site('https://www.instagram.com.example.com/').id,'generic');
  assert.equal(routes.normalize('https://www.xiaohongshu.com/user/profile/abcd/6411cf99000000001300b6d9?xsec_token=test'),'https://www.xiaohongshu.com/explore/6411cf99000000001300b6d9?xsec_token=test');
  assert(!routes.redact('GET https://example.com/a?token=test').includes('test'));
  assert.equal(routes.describe(new Error(b.cleanError('ERROR: XPC_PERMISSION')),links.xpc).code,'restricted');
  assert.equal(routes.describe(new Error('login required'),links.ig).code,'login');
  assert.equal(routes.describe(new Error('HTTP 429'),links.dy).code,'rate_limit');
  assert.equal(routes.describe(new Error('HTTP 403'),links.xpc).code,'forbidden');
  assert.equal(routes.describe(new Error('验证码 captcha'),links.xpc).code,'verification');
  assert.equal(routes.describe(new Error('DRM'),links.ig).code,'restricted');
  assert(!media.allowed(links.ig,'https://127.0.0.1/track'));
  assert(!media.allowed(links.xpc,'https://video.cdninstagram.com/movie'));
  assert(!media.allowed(links.xhs,'https://video.xhscdn.com/movie.m3u8'));
  await assert.rejects(b.analyze(links.ig,{protectedMedia:true}),/限制/);
  const clip=b.parseVideoInfo({title:'短片',formats:[{ext:'mp4',format_id:'dash-1',vcodec:'avc1',acodec:'none',width:720,height:1280,url:'https://example.com/a'}]},links.ig);
  assert(clip.options[0].silent && clip.options[0].label.includes('720 × 1280') && clip.options[0].label.includes('无音轨'));
  assert.throws(()=>b.parseVideoInfo({title:'DRM',formats:[{ext:'mp4',format_id:'1',height:720,has_drm:true,url:'https://example.com/a'}]},links.ig));
  console.log('PASS 路由、分享文案、短链接、错误分类和访问限制');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'od-verify-'));
  const oldFetch=global.fetch;
  try {
    const fixture=path.join(temp,'sample.mp4');
    execFileSync(path.resolve(__dirname,'../bridge/bin/ffmpeg'),['-loglevel','error','-f','lavfi','-i','color=s=128x72:d=1','-f','lavfi','-i','sine=d=1','-c:v','mpeg4','-c:a','aac','-shortest',fixture]);
    const bytes=await fs.readFile(fixture);
    const script=await fs.readFile(path.resolve(__dirname,'../extension/content.js'),'utf8');
    const fn=script.slice(script.indexOf('  function wantsPageVideo'),script.indexOf('  function waitForPageVideo'));
    for (const [url,videoUrl] of [[links.ig,'https://vid.cdninstagram.com/a'],[links.dy,'https://v.douyinvod.com/a'],['https://www.xiaohongshu.com/explore/abc','https://v.xhscdn.com/a']]){
      const v={currentSrc:videoUrl,videoWidth:128,videoHeight:72,paused:false,duration:1,getBoundingClientRect:()=>({left:1,top:1,right:129,bottom:73,width:128,height:72})};
      const mock={URL,innerWidth:480,innerHeight:900,location:new URL(url),document:{querySelectorAll:()=>[{...v,paused:true,currentSrc:'https://other.invalid/wrong'},v],querySelector:()=>null,title:'样本'}};
      const page=vm.runInNewContext(fn+'\ncollectPage()',mock);
      assert.equal(page.videoUrl,videoUrl);
      assert(media.allowed(url,page.videoUrl));
      const execute=()=>media.stage(temp,dir=>media.copyPage({url,page},{},dir,'test','测试',b.probeFile));
      global.fetch=async()=>new Response(bytes,{headers:{'content-type':'video/mp4'}});
      const out=await execute();
      assert(out.probe.video && out.probe.audio);
      global.fetch=async()=>new Response('wrong',{headers:{'content-type':'video/mp4'}});
      await assert.rejects(execute(),/未通过/);
      global.fetch=async()=>new Response('<html>',{headers:{'content-type':'text/html'}});
      await assert.rejects(execute(),/完整视频/);
      global.fetch=async()=>new Response(null,{status:302,headers:{location:'http://localhost/test'}});
      await assert.rejects(execute(),/不匹配/);
    }
    const names=await fs.readdir(temp);
    assert(names.includes('测试 (2).mp4'));
    assert(!names.some(n=>n.startsWith('.onedownload')));
    console.log('PASS 模拟页面选片、真实 FFprobe、同名保护、错误文件与重定向拦截');
  } finally {global.fetch=oldFetch;await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
