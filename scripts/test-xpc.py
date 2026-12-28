import sys, subprocess, json, io, os
from pathlib import Path
os.chdir(Path(__file__).resolve().parents[1])
sys.path.insert(0,'bridge/bin/yt-dlp.pyz')
import yt_dlp
from yt_dlp.networking import Response
from yt_dlp.networking.common import RequestHandler
args=json.loads(subprocess.check_output(['bridge/bin/node','-e',r"""
process.env.ONE_DOWNLOAD_BIN='bridge/bin';
const assert=require('node:assert/strict');
const {xpcArgs,cleanError,xpcUrl,ytDlpInvocation,parseVideoInfo,ytDlpBaseArgs}=require('./bridge/bridge.js');
const XPC_ENTRY=require('fs').readFileSync('bridge/xpc.py','utf8');
const url='https://www.xinpianchang.com/a11686186?from=UserProfile';
assert.deepEqual(xpcArgs(url),xpcArgs('https://xinpianchang.com/a11686186'));
for(const other of ['https://youtube.com/a11686186','https://www.xinpianchang.com.example.org/a11686186'])assert.deepEqual(xpcArgs(other),[]);
assert.match(cleanError('ERROR: [Xinpianchang] a11686186: Unable to download JSON metadata: HTTP Error 403'),/新片场/);
assert.equal(xpcUrl('https://www.xinpianchang.com/a12896981?searchKw=abc&from=search_post'),'https://www.xinpianchang.com/a12896981');
assert.match(cleanError('[Xinpianchang] a12896981: Unable to extract next.js data'),/未读到/);
assert.equal(ytDlpInvocation('https://youtube.com/watch?v=1').args.at(-1).endsWith('yt-dlp.pyz'),true);
assert.equal(parseVideoInfo({title:'fixture',formats:[{url:'https://example.org/1.mp4',format_id:'1',height:720,ext:'mp4',protocol:'https'}]},url).options[0].height,720);
console.log(JSON.stringify([ytDlpBaseArgs(url),XPC_ENTRY]));
"""]))
args,entry=args
url='https://www.xinpianchang.com/a11686186'
seen=[]
def send(self,req):
    seen.append((req.url,dict(self._get_headers(req))))
    if req.url==url:
        body='<script id="__NEXT_DATA__" type="application/json">'+json.dumps(dict(props=dict(pageProps=dict(detail=dict(video=dict(vid='fixture',appKey='demo',token='test',expiredAt=123456))))))+'</script>'
    else:
        assert req.url.startswith('https://mod-api.xinpianchang.com/mod/api/v2/media/fixture?')
        body=json.dumps(dict(data=dict(title='fixture',resource=dict(progressive=[dict(url='https://example.org/test.mp4',height=1080,width=1920)]))))
    return Response(io.BytesIO(body.encode()),req.url,{'Content-Type':'text/html'})
RequestHandler.send=send
for flags in [[],args]:
    if flags:
        sys.argv.insert(1,'bridge/bin/yt-dlp.pyz')
        exec(entry,{'__name__':'fixture'})
    seen.clear()
    opts=yt_dlp.parse_options([*flags,'--simulate','--quiet','--',url])
    with yt_dlp.YoutubeDL(opts.ydl_opts) as y:
        result=y.extract_info(url,download=False)
    assert len(seen)==2 and result['height']==1080
    h={k.lower():v for k,v in seen[1][1].items()}
    print('metadata',h.get('origin'),h.get('referer'))
    if flags:
        assert 'token=test' in seen[1][0] and 'expiredAt=123456' in seen[1][0]
        assert h['origin']=='https://www.xinpianchang.com' and h['referer']==h['origin']+'/'
        assert result['http_headers']['Referer']==h['referer']
