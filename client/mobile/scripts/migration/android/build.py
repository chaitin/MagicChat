"""离线构建三个专用演练包；每批单独生成临时签名，绝不使用应用正式密钥。"""
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent
MOBILE = HERE.parents[2]
SDK = MOBILE.parent / 'sdk'
ANDROID = Path(os.environ['ANDROID_HOME'])
TOOLS = ANDROID / 'build-tools/36.0.0'
API = ANDROID / 'platforms/android-36/android.jar'
APP = 'cloud.baizhi.chat.upgradelab'
TARGETS = {'arm64-v8a': 'aarch64-linux-android', 'x86_64': 'x86_64-linux-android'}
NAMES = ['01-Legacy', '02-Migrate', '03-Recover']


def run(*args, cwd=HERE, extra=None):
    return subprocess.run(args, cwd=cwd, check=True, stdout=subprocess.PIPE, text=True,
                          env={**os.environ, **(extra or {})}).stdout


def build(work, out):
    target = Path(os.environ.get('CARGO_TARGET_DIR', work / 'target')).resolve()
    run('sh', 'native.sh', extra={'CARGO_TARGET_DIR': str(target)})
    run('node', '--disable-warning=ExperimentalWarning', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        '--experimental-strip-types', '--experimental-loader=./tests/alias-loader.mjs',
        HERE / 'export.mjs', work, cwd=MOBILE)
    classes, dex = work / 'classes', work / 'dex'
    dex.mkdir()
    run('javac', '--release', '11', '-encoding', 'UTF-8', '-cp', API, '-d', classes, 'MainActivity.java', 'Lab.java')
    run(TOOLS / 'd8', '--release', '--min-api', '26', '--lib', API, '--output', dex, *classes.rglob('*.class'))
    run(TOOLS / 'aapt2', 'compile', '--dir', 'res', '-o', work / 'icons.zip')
    store = work / 'lab.p12'
    secret = {'LAB_PASS': secrets.token_hex(24)}
    run('keytool', '-genkeypair', '-alias', 'lab', '-keystore', store, '-storetype', 'PKCS12',
        '-storepass:env', 'LAB_PASS', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '3650',
        '-dname', 'CN=Local Upgrade Rehearsal', extra=secret)
    signers = set()
    packages = []
    for version, name in enumerate(NAMES, 1):
        apk = work / f'MagicChat-Upgrade-{name}.apk'
        unsigned, aligned = work / f'base-{version}.apk', work / f'aligned-{version}.apk'
        run(TOOLS / 'aapt2', 'link', '-I', API, '--manifest', 'AndroidManifest.xml', '--min-sdk-version', '26',
            '--target-sdk-version', '35', '--version-name', f'1.0.{version}', '--version-code', str(version),
            '-o', unsigned, work / 'icons.zip')
        with ZipFile(unsigned, 'a', ZIP_DEFLATED) as z:
            z.write(dex / 'classes.dex', 'classes.dex')
            z.write(work / 'checks.txt', 'assets/checks.txt')
            if version == 1:
                for file in (work / 'seed').rglob('*'):
                    if file.is_file():
                        z.write(file, 'assets/' + file.relative_to(work).as_posix())
            else:
                z.write(work / 'service.json', 'assets/service.json')
            for abi, triple in TARGETS.items():
                z.write(target / triple / 'release/libupgrade_lab.so', f'lib/{abi}/libupgrade_lab.so')
        run(TOOLS / 'zipalign', '-P', '16', '4', unsigned, aligned)
        run(TOOLS / 'apksigner', 'sign', '--ks', store, '--ks-pass', 'env:LAB_PASS',
            '--v4-signing-enabled', 'false', '--out', apk, aligned, extra=secret)
        check = run(TOOLS / 'apksigner', 'verify', '--print-certs', apk)
        signers.add(re.search(r'certificate SHA-256 digest: ([0-9a-f]{64})',check)[1])
        run(TOOLS / 'zipalign', '-c', '-P', '16', '4', apk)
        meta = run(TOOLS / 'aapt', 'dump', 'badging', apk)
        assert f"package: name='{APP}' versionCode='{version}'" in meta
        assert f"launchable-activity: name='{APP}.MainActivity'" in meta
        assert 'uses-permission:' not in meta and 'application-debuggable' not in meta
        with ZipFile(apk) as z:
            assert z.testzip() is None
            assert (sum(n.startswith('assets/seed/') for n in z.namelist()) == (8 if version==1 else 0))
            assert ('assets/service.json' in z.namelist()) == (version!=1)
            assert b'Probe;' not in z.read('classes.dex')
            for abi in TARGETS:
                lib = z.read(f'lib/{abi}/libupgrade_lab.so')
                assert (SDK / 'dist/core.wasm').read_bytes() in lib
                assert b'Java_cloud_baizhi_chat_upgradelab_Lab_run' in lib
        packages.append(apk)
    assert len(signers)==1
    print(run('python3','verify.py',target / 'release',*packages).strip())
    out.mkdir(parents=True,exist_ok=False)
    for apk in packages:
        shutil.copyfile(apk,out / apk.name)
        print(apk.name, hashlib.sha256((out / apk.name).read_bytes()).hexdigest())
    print('演练签名 SHA-256',signers.pop())


if __name__ == '__main__':
    output = MOBILE / 'builds/upgrade-lab-01'
    if output.exists():
        raise SystemExit('输出目录已存在，请保留旧版本并换新目录构建。')
    with tempfile.TemporaryDirectory(prefix='mc-lab-build-') as folder:
        build(Path(folder),output)
