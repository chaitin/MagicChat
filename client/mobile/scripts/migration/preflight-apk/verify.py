"""签名前后均只分析本地 APK。不会接触手机、读取签名密钥或发起安装。"""
import hashlib
import os
import re
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_STORED

APP = 'cloud.baizhi.chat'
CODE = 35
VERSION = '2.9.2'
CERT = 'd260eac5915fed30283485fb5d89f85cd713ddd2d572a95026ac780597fbe07c'
BASE_HASH = 'a707d49bff22f99c94b37d77045448dde040138b11831cb637dbe9fc2198fe7a'
ABIS = {'arm64-v8a': 'aarch64-linux-android', 'x86_64': 'x86_64-linux-android'}
TOOLS = Path(os.environ['ANDROID_HOME']) / 'build-tools/36.0.0'
UNSIGNED = 'Jiying-2.9.2-35-Preflight-UNSIGNED.apk'


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def run(*args):
    return subprocess.run(args, stdout=subprocess.PIPE, text=True, check=True).stdout


def metadata(apk, version):
    data = run(TOOLS / 'aapt', 'dump', 'badging', apk)
    require(f"package: name='{APP}' versionCode='{CODE}' versionName='{version}'" in data,
            '应用 ID、版本号或构建号不匹配。')
    require(f"launchable-activity: name='{APP}.MainActivity'" in data and 'application-debuggable' not in data,
            '应用入口或调试设置不匹配。')
    return data


def signer(apk):
    check = subprocess.run([TOOLS / 'apksigner', 'verify', '--verbose', '--print-certs', apk],
                           text=True, capture_output=True)
    require(check.returncode == 0 and 'Verified using v2 scheme (APK Signature Scheme v2): true' in check.stdout,
            '未签名或签名验证不通过，禁止安装。')
    fingerprints = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$', check.stdout, re.M)
    require(fingerprints == [CERT], '不是本批确认的正式版基线证书，禁止使用。')


def baseline(apk):
    require(digest(apk) == BASE_HASH, '回装基线文件已变，必须重新核验。')
    metadata(apk, VERSION)
    signer(apk)


def payload(apk):
    data = metadata(apk, VERSION + '-preflight')
    require('uses-permission' not in data and "sdkVersion:'26'" in data and "targetSdkVersion:'36'" in data,
            '预检包存在权限声明或系统要求不符。')
    manifest = run(TOOLS / 'aapt', 'dump', 'xmltree', apk, 'AndroidManifest.xml')
    tags = re.findall(r'^\s*E: ([\w.-]+)', manifest, re.M)
    require(tags == ['manifest','uses-sdk','application','activity','intent-filter','action','category'],
            '存在额外组件或权限，不能使用。')
    require(re.search(r'android:allowBackup\([^)]*\)=\(type 0x12\)0x0\b', manifest), '备份未关闭。')
    run(TOOLS / 'zipalign', '-c', '-P', '16', '4', apk)
    with ZipFile(apk) as z:
        require(z.testzip() is None and len(set(z.namelist())) == len(z.namelist()), 'APK 文件损坏或重名。')
        libs = {f'lib/{abi}/liblegacy_preflight.so' for abi in ABIS}
        names = {n for n in z.namelist() if not re.fullmatch(r'META-INF/(MANIFEST\.MF|[\w-]+\.(SF|RSA|EC|DSA))', n)}
        require(names == libs | {'classes.dex','resources.arsc','AndroidManifest.xml','res/drawable/ic_preflight.xml'},
                '发现非清单内文件，请检查构建。')
        for name in libs:
            require(z.getinfo(name).compress_type == ZIP_STORED and b'Java_cloud_baizhi_sdk_LegacyPreflight_inspect' in z.read(name),
                    '原生预检库不可用。')
        dex = z.read('classes.dex')
        require(CERT.encode() in dex and b'legacy_preflight' in dex and b'Lcloud/baizhi/chat/MainActivity;' in dex,
                '缺少签名校验或预检入口。')
        return {n: hashlib.sha256(z.read(n)).digest() for n in names}


if __name__ == '__main__':
    require(len(sys.argv) == 3, '用法：python3 verify.py 正式回装基线.apk 已签名预检包.apk')
    baseline(Path(sys.argv[1]))
    signed = Path(sys.argv[2])
    signer(signed)
    require(payload(signed) == payload(Path(__file__).with_name(UNSIGNED)), '签名后的程序内容不一致。')
    print('基线、证书、版本和签名后载荷核验通过；仍须核对设备及回装条件。')
