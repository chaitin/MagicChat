"""独立重置验收。仅使用合成数据和本批临时签名，绝不连接手机。"""
import hashlib
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent
MOBILE = HERE.parents[2]
SDK = Path(os.environ['ANDROID_HOME'])
BT = SDK / 'build-tools/36.0.0'
PROD = MOBILE / 'modules/magicchat-sdk/android/src/main/java/cloud/baizhi/sdk'
SHARED = [PROD / 'LegacyReset.java', PROD / 'AndroidLegacyStorage.java', HERE / 'ResetCase.java']
APP = 'cloud.baizhi.chat.resetlab'


def run(*args, cwd=HERE, extra=None):
    return subprocess.run(args, cwd=cwd, check=True, stdout=subprocess.PIPE, text=True,
                          env={**os.environ, **(extra or {})}).stdout


def verify(work, packages):
    run('javac', '--release', '11', '-encoding', 'UTF-8', '-d', work / 'test',
        *SHARED, *(HERE / 'host').glob('*.java'))
    probe = ['java', '-ea', '-cp', work / 'test', 'cloud.baizhi.sdk.Probe']
    for scenario in ('positive', 'negative'):
        directory = work / scenario
        data = directory / 'sandbox'
        (data / 'no_backup').mkdir(parents=True)
        for i, apk in enumerate(packages, 1):
            with ZipFile(apk) as z:
                for name in z.namelist():
                    if name.startswith('assets/'):
                        z.extract(name, directory / str(i))
            (directory / str(i) / 'assets').rename(directory / f'assets-{i}')

        def step(version, action, expected):
            run(*probe, str(version), action, expected, cwd=directory)

        if scenario == 'negative':
            step(2, 'open', '停止')
            step(1, 'open', '样本已就绪')
            step(3, 'open', '停止')
            (data / 'files/SQLite/magicchat-messages-v1.db.other').write_bytes(b'damaged')
            step(2, 'confirm', '停止')
            assert (data / 'files/SQLite/magicchat-messages-v1.db').exists()
            continue
        step(1, 'open', '样本已就绪')
        sample = (data / 'no_backup/sample-id').read_bytes()
        step(2, 'open', '等待确认')
        step(2, 'cancel', '取消保护通过')
        step(2, 'confirm', '已按计划中断')
        step(2, 'open', '已按计划中断')
        step(3, 'open', '发现未完成的清理')
        step(3, 'cancel', '重试已取消')
        step(3, 'confirm', '重置核验通过')
        step(3, 'open', '重置核验通过')
        assert (data / 'no_backup/sample-id').read_bytes() == sample
        assert not (data / 'files/SQLite/magicchat-messages-v1.db').exists()
        assert not (data / 'cache/magicchat-resources-v1').exists()
        sdk = data / 'no_backup/magicchat' / ('a' * 64) / 'client.db'
        with sqlite3.connect(sdk.as_uri() + '?mode=ro', uri=True) as db:
            assert db.execute('SELECT COUNT(*) FROM drafts').fetchone() == (1,)
            assert db.execute('SELECT COUNT(*) FROM messages WHERE status=1 AND seq IS NULL').fetchone() == (1,)
    print('已通过签名包样本的 9 次正向及 4 次异常分支进程验证；新版草稿、待发及附件保持原样。')


def build(work, out):
    run('node', '--disable-warning=ExperimentalWarning', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        '--experimental-strip-types', '--experimental-loader=./tests/alias-loader.mjs', HERE / 'seed.mjs',work,cwd=MOBILE)
    android = SDK / 'platforms/android-36/android.jar'
    (work / 'dex').mkdir()
    run('javac', '--release','11','-encoding','UTF-8','-cp',android,'-d',work / 'classes',*SHARED,'ResetActivity.java')
    run(BT/'d8','--release','--min-api','26','--lib',android,'--output',work/'dex',*(work/'classes').rglob('*.class'))
    run(BT/'aapt2','compile','--dir',HERE.parent/'android/res','-o',work/'res.zip')
    store = work / 'test.p12'
    secret = {'LAB_PASS': secrets.token_hex(24)}
    run('keytool','-genkeypair','-alias','test','-keystore',store,'-storetype','PKCS12',
        '-storepass:env','LAB_PASS','-keyalg','RSA','-keysize','3072','-validity','3650',
        '-dname','CN=Reset Lab',extra=secret)
    signers, packages = set(), []
    for v, label in enumerate(('Seed','Interrupt','Resume'),1):
        apk = work / f'Jiying-Reset-0{v}-{label}.apk'
        raw, aligned = work / f'base-{v}.apk', work / f'aligned-{v}.apk'
        run(BT/'aapt2','link','-I',android,'--manifest','AndroidManifest.xml','--min-sdk-version','26',
            '--target-sdk-version','36','--version-name',f'1.0.{v}','--version-code',str(v),'-o',raw,work/'res.zip')
        with ZipFile(raw,'a',ZIP_DEFLATED) as z:
            z.write(work/'dex/classes.dex','classes.dex')
            z.write(work/'checks.txt','assets/checks.txt')
            if v==1:
                for item in (work/'seed').rglob('*'):
                    if item.is_file(): z.write(item, 'assets/'+item.relative_to(work).as_posix())
        run(BT/'zipalign','4',raw,aligned)
        run(BT/'apksigner','sign','--ks',store,'--ks-pass','env:LAB_PASS','--v4-signing-enabled','false','--out',apk,aligned,extra=secret)
        cert = run(BT/'apksigner','verify','--print-certs',apk)
        signers.add(re.search(r'certificate SHA-256 digest: ([0-9a-f]{64})',cert)[1])
        run(BT/'zipalign','-c','4',apk)
        info = run(BT/'aapt','dump','badging',apk)
        assert f"package: name='{APP}' versionCode='{v}'" in info
        assert "launchable-activity: name='cloud.baizhi.sdk.ResetActivity'" in info
        assert 'uses-permission:' not in info and 'application-debuggable' not in info
        with ZipFile(apk) as z:
            assert z.testzip() is None
            assert sum(n.startswith('assets/seed/') for n in z.namelist())==(11 if v==1 else 0)
            dex = z.read('classes.dex')
            assert b'AndroidLegacyStorage;' in dex and b'legacy-reset-v1' in dex and b'Probe;' not in dex
        packages.append(apk)
    assert len(signers)==1
    verify(work,packages)
    out.mkdir(parents=True,exist_ok=False)
    for apk in packages:
        shutil.copyfile(apk,out/apk.name)
        print(apk.name,hashlib.sha256((out/apk.name).read_bytes()).hexdigest())
    print('本批测试证书摘要', signers.pop())


if __name__=='__main__':
    out = MOBILE/'builds/reset-lab-02'
    if out.exists() or not __debug__: raise SystemExit('不覆盖已有成品，且不可关闭验收断言。')
    with tempfile.TemporaryDirectory(prefix='mc-reset-validation-') as tmp:
        build(Path(tmp),out)
