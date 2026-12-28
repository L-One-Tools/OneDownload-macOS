"""Single public Xiaoyuzhou episode. No account or browser storage needed."""
import re
import sys
import urllib.parse
sys.path.insert(0, sys.argv.pop(1))
import yt_dlp
from yt_dlp.extractor.generic import GenericIE
from yt_dlp.utils import ExtractorError, determine_ext, mimetype2ext, int_or_none

def episode(self, url):
    eid = urllib.parse.urlsplit(url).path.rstrip('/').split('/')[-1]
    page = self._download_webpage(url, eid)
    props = self._search_nextjs_data(page, eid, default={}).get('props', {}).get('pageProps', {})
    item = props.get('episode') or {}
    if item.get('eid') != eid:
        raise ExtractorError('未找到小宇宙单集，请检查链接。', expected=True)
    if item.get('isPrivateMedia') or item.get('payType') != 'FREE' or any(
            p.get('name') == 'DOWNLOAD' and p.get('status') != 'PERMITTED'
            for p in item.get('permissions', [])):
        raise ExtractorError('小宇宙单集为私密或付费内容，或未开放下载权限。', expected=True)
    media = item.get('media') or {}
    src = (item.get('enclosure') or {}).get('url') or (media.get('source') or {}).get('url')
    if not src or urllib.parse.urlsplit(src).scheme not in ('http','https'):
        raise ExtractorError('单集没有公开的音频地址。', expected=True)
    ext = determine_ext(src, None) or mimetype2ext(media.get('mimeType')) or 'm4a'
    if ext not in ('m4a','mp3','aac','ogg','wav','flac','opus','mp4'):
        raise ExtractorError('未识别的单集音频格式。', expected=True)
    return dict(id=eid, title=item['title'], uploader=(item.get('podcast') or {}).get('title'),
                duration=int_or_none(item.get('duration')), formats=[dict(url=src, format_id='original',
                ext=ext, vcodec='none', acodec='未知' if ext not in ('mp3','aac') else ext,
                filesize=int_or_none(media.get('size')) or None)])

if __name__ == '__main__':
    # Only this process handles the prevalidated episode URL.
    GenericIE._real_extract = episode
    yt_dlp.main()
