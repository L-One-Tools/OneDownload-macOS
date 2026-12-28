"""New Studio public article adapter, isolated to this invocation."""
import sys
sys.path.insert(0, sys.argv.pop(1))
import yt_dlp
from yt_dlp.extractor.xinpianchang import XinpianchangIE as XPC
from yt_dlp.utils import ExtractorError
read_page = XPC._search_nextjs_data
read_json = XPC._download_json

def page(self, html, *args, **kwargs):
    if '__NEXT_DATA__' not in html and 'captcha' in html.lower():
        raise ExtractorError('XPC_VERIFY', expected=True)
    data = read_page(self, html, *args, **kwargs)
    detail = data['props']['pageProps']['detail']
    if (detail.get('user_permission') or {}).get('download_status') is False:
        raise ExtractorError('XPC_PERMISSION', expected=True)
    self._od_video = detail.get('video') or {}
    return data

def media(self, url, *args, **kwargs):
    v = getattr(self, '_od_video', {})
    if url == 'https://mod-api.xinpianchang.com/mod/api/v2/media/' + str(v.get('vid')):
        if v.get('token') and v.get('expiredAt'):
            kwargs['query'] = dict(kwargs.get('query') or {}, token=v['token'], expiredAt=v['expiredAt'])
    return read_json(self, url, *args, **kwargs)

XPC._search_nextjs_data = page
XPC._download_json = media
if __name__ == '__main__':
    yt_dlp.main()
