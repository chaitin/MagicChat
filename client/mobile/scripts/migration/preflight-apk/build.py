"""构建仅供内部签名的 Android 预检件，不签名、不部署。"""
import json
import os
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_STORED

from verify import APP, ABIS, CERT, CODE, TOOLS, UNSIGNED, VERSION, baseline, digest, payload, require, run

HERE = Path(__file__).resolve().parent
MOBILE = HERE.parents[2]
SDK = MOBILE.parent / 'sdk'
CRATE = MOBILE / 'modules/magicchat-sdk/android/preflight'
ANDROID = TOOLS.parents[1] / 'platforms/android-36/android.jar'
RETURN = MOBILE / 'android/app/build/outputs/apk/release/app-release.apk'
OUT = MOBILE / 'builds/release-preflight-35'


def native(work):
    bin_dir = Path(os.environ['ANDROID_NDK_HOME']) / 'toolchains/llvm/prebuilt/linux-x86_64/bin'
    target = Path(os.environ.get('CARGO_TARGET_DIR', work / 'target')).resolve()
    os.environ.update(CARGO_HOME=str(SDK / '.build/cargo'), CARGO_NET_OFFLINE='true',
                      CARGO_TARGET_DIR=str(target), PATH=str(SDK / '.build/rust/bin') + ':' + os.environ['PATH'])
    for abi, triple in ABIS.items():
        cc = str(bin_dir / (triple + '26-clang'))
        os.environ['CARGO_TARGET_' + triple.upper().replace('-', '_') + '_LINKER'] = cc
        os.environ.update(TARGET_CC=cc, TARGET_AR=str(bin_dir / 'llvm-ar'))
        run('cargo', 'rustc', '--manifest-path', CRATE / 'Cargo.toml', '--offline', '--locked', '--release',
            '--target', triple, '--lib', '--crate-type', 'cdylib', '--', '-C', 'link-arg=-Wl,-z,max-page-size=16384')
        lib = target / triple / 'release/liblegacy_preflight.so'
        loads = [line.split()[-1] for line in run('readelf', '-lW', lib).splitlines() if line.strip().startswith('LOAD')]
        require(loads and all(int(align, 16) >= 16384 for align in loads), '原生库页对齐错误。')
        yield abi, lib


def build(work):
    baseline(RETURN)
    config = json.loads((MOBILE / 'app.json').read_text())['expo']
    require((config['android']['package'], config['android']['versionCode'], config['version']) ==
            (APP, CODE, VERSION), '工作区正式版本已变，停止打包。')
    settings = (MOBILE / 'src/config/app-config.ts').read_text()
    url = re.search(r'officialServerUrl:\s*"(https://[A-Za-z0-9.-]+)"', settings)
    require(url and url[1] == 'https://app.jiying.chat', '服务器身份已变，停止打包。')
    release = work / 'Release.java'
    release.write_text(f'''package cloud.baizhi.sdk;
final class Release {{
    static final String ID = "{APP}";
    static final int CODE = {CODE};
    static final String SERVER = "{url[1]}";
    static final String CERT = "{CERT}";
}}
''')
    classes, dex = work / 'classes', work / 'dex'
    dex.mkdir()
    run('javac', '--release', '11', '-encoding', 'UTF-8', '-cp', ANDROID, '-d', classes, release,
        HERE / 'MainActivity.java', HERE / 'LegacyPreflight.java', HERE / 'Report.java')
    run(TOOLS / 'd8', '--release', '--min-api', '26', '--lib', ANDROID, '--output', dex, *classes.rglob('*.class'))
    run(TOOLS / 'aapt2', 'compile', '--dir', HERE / 'res', '-o', work / 'res.zip')
    raw = work / 'base.apk'
    run(TOOLS / 'aapt2', 'link', '-I', ANDROID, '--manifest', HERE / 'AndroidManifest.xml', '--version-name',
        VERSION + '-preflight', '--version-code', str(CODE), '-o', raw, work / 'res.zip')
    with ZipFile(raw, 'a', ZIP_STORED) as z:
        z.write(dex / 'classes.dex', 'classes.dex')
        for abi, lib in native(work):
            z.write(lib, f'lib/{abi}/liblegacy_preflight.so')
    apk = work / UNSIGNED
    run(TOOLS / 'zipalign', '-P', '16', '4', raw, apk)
    payload(apk)
    OUT.mkdir(parents=True, exist_ok=False)
    # 保留同一份已签名基线供本地核对及后续回装，不将其作为预检件一起分发。
    recovery = OUT / 'private-baseline'
    recovery.mkdir(mode=0o700)
    baseline(Path(shutil.copyfile(RETURN, recovery / 'Jiying-2.9.2-35-original.apk')))
    shutil.copyfile(apk, OUT / UNSIGNED)
    require(digest(apk) == digest(OUT / UNSIGNED), '预检件复制不一致。')
    print('待签名文件：', UNSIGNED, digest(apk))


if __name__ == '__main__':
    require(not OUT.exists(), '本批输出已存在，不覆盖旧文件。')
    with TemporaryDirectory(prefix='jiying-preflight-') as work:
        build(Path(work))
