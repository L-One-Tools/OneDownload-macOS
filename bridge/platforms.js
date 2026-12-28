'use strict';
const sites = [
  ['youtube','YouTube',['youtube.com','youtu.be','youtube-nocookie.com']],
  ['xpc','新片场',['xinpianchang.com']],
  ['douyin','抖音',['douyin.com','iesdouyin.com']],
  ['xhs','小红书',['xiaohongshu.com','xhslink.com']],
  ['xyz','小宇宙',['xiaoyuzhoufm.com']],
  ['ig','Instagram',['instagram.com','instagr.am']]
].map(([id,name,hosts])=>({id,name,hosts}));
function site(value) {
  const h = new URL(value).hostname.toLowerCase();
  return sites.find(s=>s.hosts.some(d=>h===d || h.endsWith('.'+d))) || {id:'generic',name:h};
}
function normalize(value) {
  const links = String(value || '').trim().match(/https?:\/\/[^\s<>"“”【】]+/ig) || [];
  if (links.length!==1) throw Error('请一次粘贴一条完整链接，可含分享文案。');
  const u = new URL(links[0].replace(/[，。！？、）》」】,;!]+$/u,''));
  if(u.username || u.password || u.href.length>8192) throw Error('不支持带账号密码或过长的链接。');
  const {id} = site(u);
  if(id==='xhs') u.pathname=u.pathname.replace(/^\/user\/profile\/[\da-f]+\/([\da-f]{24})\/?$/i,'/explore/$1');
  if(id==='xpc' && /^\/a\d+\/?$/.test(u.pathname)) {
    for(const k of ['searchKw','from','index']) u.searchParams.delete(k);
    u.hash='';
  }
  if(id==='xyz' && !/^\/episode\/[a-f0-9]{24}\/?$/i.test(u.pathname)) throw Error('小宇宙请复制具体单集的链接。');
  if(id==='douyin' && u.searchParams.has('modal_id') && /^\d+$/.test(u.searchParams.get('modal_id')))
    return 'https://www.douyin.com/video/'+u.searchParams.get('modal_id');
  return u.href;
}
function steps(url) {
  return ['xpc','xyz','douyin','xhs','ig'].includes(site(url).id)
    ? [{label:'primary',timeoutMs:25000},{label:'retry',timeoutMs:25000}]
    : [{label:'first',timeoutMs:10000},{label:'second',timeoutMs:10000},{label:'extended',timeoutMs:30000}];
}
function describe(error,url) {
  const message=error.message || String(error);
  const {id,name}=site(url);
  const fail=(code,msg)=>Object.assign(new Error(msg),{code});
  if(/XPC_PERMISSION|下载标志|下载权限|私密或付费|DRM|copyright|private video|private account|members.only/i.test(message))
    return fail('restricted',/下载标志|下载权限|私密或付费/.test(message)?message:name+' · 内容访问受限，请使用平台授权的下载方式。');
  if(/验证页|captcha|not a bot|verify you|challenge_required/i.test(message))
    return fail('verification',name+' · 网站要求验证，请在浏览器打开作品确认。');
  if(/sign.in|login|log.in|cookies|登录/i.test(message))
    return fail('login',name+' · 链接解析缺少有效会话。请在浏览器打开原作品，确认可访问后使用页面下载选项。');
  if(/429|rate.limit/i.test(message)) return fail('rate_limit',name+' · 请求频繁，请稍后再试。');
  if(error.analyzeTimedOut || error.analyzeRetryable || /timed out|connection reset|network is unreachable|resolve host/i.test(message))
    return Object.assign(error,{code:'network',analyzeRetryable:true});
  if(/403|Forbidden/i.test(message)) return fail('forbidden',name+' · 服务器拒绝访问（403），请确认链接和访问权限。');
  if(/404|not available|has been removed/i.test(message)) return fail('unavailable',name+' · 内容不可用或链接已失效。');
  if(['ig','xhs','douyin'].includes(id))
    return fail('page_needed',name+' · 链接未返回可用格式。请打开原作品并播放，点击页面上的 OneDownload 箭头。');
  return Object.assign(error,{code:'extract'});
}
function redact(text) {
  return String(text).replace(/https?:\/\/[^\s"']+/gi, s=>{
    try {const u=new URL(s);const k=['v','modal_id','vid'].find(k=>u.searchParams.has(k));return u.origin+u.pathname+(k?'?'+k+'='+encodeURIComponent(u.searchParams.get(k)):'');}catch{return '[链接]';}
  }).replace(/[\r\n]+/g,' ');
}
module.exports={site,sites,normalize,steps,describe,redact};
