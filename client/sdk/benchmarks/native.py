"""在 Linux 实际调用移动端 C ABI；独立临时库，不连接外部服务。"""
import ctypes as c
import json
import sys
import tempfile
import time
from pathlib import Path
from uuid import uuid4

lib = c.CDLL(str(Path('native/target/release/libmagicchat_mobile.so').resolve()))
lib.dbsdk_open.argtypes = [c.c_char_p]
lib.dbsdk_open.restype = c.c_int64
lib.dbsdk_dispatch.argtypes = [c.c_int64, c.c_char_p]
lib.dbsdk_dispatch.restype = c.c_void_p
lib.dbsdk_free.argtypes = [c.c_void_p]
lib.dbsdk_free.restype = None
lib.dbsdk_close.argtypes = [c.c_int64]
lib.dbsdk_close.restype = None


def invoke(handle, idx, op, **args):
    frame = json.dumps(dict(t='call', id=idx, op=op, args=args)).encode()
    ptr = lib.dbsdk_dispatch(handle, frame)
    assert ptr
    try:
        result = json.loads(c.string_at(ptr))
        reply = next(p for p in result if p['t'] == 'reply' and p['id'] == idx)
        assert 'error' not in reply, reply
        return reply.get('value')
    finally:
        lib.dbsdk_free(ptr)


def rss():
    return int(Path('/proc/self/status').read_text().split('VmRSS:')[1].split()[0])


count = int(sys.argv[1]) if len(sys.argv) > 1 else 100000
assert 1000 <= count <= 10000000
user, cid = str(uuid4()), str(uuid4())
samples = []
start = time.monotonic()
with tempfile.TemporaryDirectory(prefix='sdk-soak-') as work:
    path = str(Path(work) / 'client.db').encode()
    key = lib.dbsdk_open(path)
    try:
        assert key != 0
        invoke(key, 1, 'start', userId=user, online=False)
        for i in range(count):
            if i % 20 == 0:
                invoke(key, i+2, 'drafts.save', conversationId=cid, body={'revision':i})
            else:
                saved = invoke(key, i+2, 'drafts.get', conversationId=cid)
                assert saved['revision'] == i - i % 20
            if (i+1) % (count//10) == 0:
                samples.append(rss())
    finally:
        lib.dbsdk_close(key)
    key = lib.dbsdk_open(path)
    try:
        assert key != 0
        invoke(key, 1, 'start', userId=user, online=False)
        assert invoke(key, 2, 'drafts.get',conversationId=cid)['revision'] == ((count-1)//20)*20
    finally:
        lib.dbsdk_close(key)
print(json.dumps({'操作数':count,'耗时秒':round(time.monotonic()-start,2),'进程RSS采样KiB':samples,'关闭并重开':True},ensure_ascii=False))
