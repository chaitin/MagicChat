"""提取 APK 的实际 assets，分进程运行同源 Java + JNI 逻辑；不是 Android 设备安装测试。"""
import hashlib
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def verify(work, library, apks):
    classes = work / 'classes'
    subprocess.run(['javac','--release','11','-encoding','UTF-8','-d',classes,'Lab.java','Probe.java'],check=True)
    assets = {}
    for version, apk in enumerate(apks,1):
        assets[version] = work / str(version) / 'assets'
        with ZipFile(apk) as z:
            for name in z.namelist():
                if name.startswith('assets/'):
                    z.extract(name, work / str(version))

    def launch(folder, version, title):
        result = subprocess.run(['java',f'-Djava.library.path={library}','-cp',classes,
                                 'cloud.baizhi.chat.upgradelab.Probe',assets[version],folder,str(version),title],
                                text=True, capture_output=True, timeout=45)
        if title=='损坏':
            assert result.returncode != 0 and '样本已变化' in result.stderr
            return
        if result.returncode:
            raise RuntimeError(f'第 {version} 包未达到预期状态：{result.stdout[:120]} {result.stderr[-300:]}')
        return result.stdout

    home=work / 'positive'
    ids=set()
    for version,title in [(1,'旧版样本'),(1,'旧版样本'),(2,'迁移核验'),(2,'迁移核验'),(3,'恢复核验'),(3,'恢复核验')]:
        report=launch(home,version,title)
        ids.add(re.search('样本编号  ([0-9a-f]{8})',report)[1])
        if version>1:
            with sqlite3.connect((home/'progress.db').as_uri()+'?mode=ro',uri=True) as db:
                assert db.execute('SELECT phase FROM phase ORDER BY phase').fetchall()==([(2,)] if version==2 else [(3,)])+[(3,)]*3
    assert len(ids)==1
    for row in (assets[1]/'checks.txt').read_text().splitlines():
        expected, name=row.split(' ')
        assert hashlib.sha256((home/'source'/name).read_bytes()).hexdigest()==expected
    counts=[]
    for path in (home/'targets').glob('*/client.db'):
        with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True) as db:
            assert db.execute('PRAGMA integrity_check').fetchone()==('ok',)
            assert db.execute('SELECT COUNT(*) FROM messages WHERE seq IS NULL OR status<>0').fetchone()==(0,)
            assert db.execute('SELECT COUNT(*) FROM conversations WHERE pending_read_seq IS NOT NULL').fetchone()==(0,)
            counts.append(db.execute('SELECT COUNT(*) FROM messages').fetchone()[0])
    assert sorted(counts)==[2,2,6,6]
    assert '没有发现旧版样本' in launch(work/'missing',2,'停止')
    other=work/'negative'
    launch(other,1,'旧版样本')
    assert '未发现 02' in launch(other,3,'停止')
    damaged=other/'source'/'resources.json'
    damaged.write_bytes(b'{}')
    launch(other,2,'损坏')
    assert not (other/'targets').exists()
    print('跨进程核验通过：各版本运行两次、断点恢复、旧文件完整性、跳步和损坏拦截。')


if __name__=='__main__':
    assert len(sys.argv)==5
    with TemporaryDirectory(prefix='mc-upgrade-check-') as folder:
        verify(Path(folder), Path(sys.argv[1]).resolve(),sys.argv[2:])
