"""Read a single public Douyin share page and preserve its published media URL."""
import sys
import re
import json
from urllib.parse import urlsplit
sys.path.insert(0, sys.argv.pop(1))
import yt_dlp
from yt_dlp.extractor.generic import GenericIE
from yt_dlp.utils import ExtractorError

MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

def stop(message):
    raise ExtractorError(message, expected=True)

def single_id(link):
    u=urlsplit(link)
    if u.hostname in ('www.douyin.com','douyin.com','www.iesdouyin.com','iesdouyin.com'):
        m=re.fullmatch(r'/(?:share/)?video/(\d+)/?',u.path)
        if m: return m[1]
    return None

def parse(html, expected):
    match=re.search(r'window\._ROUTER_DATA\s*=\s*',html)
    if not match:
        stop('抖音返回验证页。' if 'captcha' in html.lower() else '抖音分享页未提供作品数据。')
    state=json.JSONDecoder().raw_decode(html,match.end())[0]
    pages=state.get('loaderData') or {}
    items=[x for block in pages.values() if isinstance(block,dict)
           for x in ((block.get('videoInfoRes') or {}).get('item_list') or [])
           if str(x.get('aweme_id'))==expected]
    if len(items)!=1: stop('抖音分享页没有匹配的单条作品。')
    item=items[0]
    video=item.get('video') or {}
    if item.get('is_private') or item.get('prevent_download') or item.get('allow_download') is False or video.get('has_drm'):
        stop('抖音未开放下载权限。')
    urls=(video.get('play_addr') or {}).get('url_list') or []
    for url in urls:
        u=urlsplit(url)
        if u.scheme=='https' and not u.username and not u.password and not u.port and (
                u.hostname=='aweme.snssdk.com' or (u.hostname or '').endswith(('.douyinvod.com','.douyin.com'))):
            break
    else: stop('抖音分享页未提供公开的视频文件。')
    title=(item.get('desc') or '').strip().splitlines()
    return dict(id=expected,title=(title[0][:64] if title else '抖音 '+expected),
                uploader=(item.get('author') or {}).get('nickname'),
                duration=(video.get('duration') or 0)/1000,
                formats=[dict(url=url,format_id='share',ext='mp4',width=video.get('width'),
                              height=video.get('height'),http_headers={'User-Agent':MOBILE})])

def share(self,url):
    expected=single_id(url)
    if expected:
        url='https://www.iesdouyin.com/share/video/'+expected+'/'
    elif urlsplit(url).hostname!='v.douyin.com':
        stop('请复制单条抖音视频链接。')
    html,res=self._download_webpage_handle(url,expected or 'share',headers={'User-Agent':MOBILE})
    final=single_id(res.url)
    if not final or (expected and expected!=final): stop('分享链接没有指向唯一视频。')
    return parse(html,final)

if __name__=='__main__':
    GenericIE._real_extract=share
    yt_dlp.main()
