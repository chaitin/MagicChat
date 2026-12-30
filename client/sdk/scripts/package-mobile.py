"""将本仓库构建的原生库封装为 Android AAR 和本地 Swift Package。"""
import os
import json
from pathlib import Path
import plistlib
import shutil
import struct
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist/mobile'
VERSION = '0.24.0'


def android():
    android_home = Path(os.environ['ANDROID_HOME'])
    api = os.environ.get('ANDROID_API', '36')
    gradle = Path.home() / '.gradle/caches/modules-2/files-2.1'
    custom = os.environ.get('MOBILE_CLASSPATH')
    if not custom:
        jars = [next((gradle / dep).glob('*/*.jar')) for dep in [
            'com.squareup.okhttp3/okhttp/4.12.0', 'com.squareup.okio/okio-jvm/3.16.0',
            'org.jetbrains.kotlin/kotlin-stdlib/2.2.21']]
        custom = os.pathsep.join(map(str,jars))
    cp = str(android_home / ('platforms/android-'+api+'/android.jar'))+os.pathsep+custom
    src = ROOT/'native/android'
    work = ROOT/'.build/android-classes'
    work.mkdir(parents=True, exist_ok=True)
    subprocess.run(['javac','--release','11','-encoding','UTF-8','-cp',cp,'-d',str(work),
                    *map(str,sorted(src.rglob('*.java')))],check=True)
    out = DIST/'packages/android'
    out.mkdir(parents=True, exist_ok=True)
    classes = ROOT/'.build/classes.jar'
    subprocess.run(['jar','cf',str(classes),'-C',str(work),'com/magicchat/sdk'], check=True)
    with zipfile.ZipFile(out/f'magicchat-sdk-{VERSION}.aar','w',zipfile.ZIP_DEFLATED) as aar:
        for file in ('AndroidManifest.xml','proguard.txt'):
            aar.write(src/file,file)
        aar.write(classes,'classes.jar')
        aar.writestr('R.txt','')
        for abi in ('arm64-v8a','x86_64'):
            lib='jni/'+abi+'/libmagicchat_mobile.so'
            data=(DIST/'android'/lib).read_bytes()
            assert data[:4]==b'\x7fELF' and b'Java_com_magicchat_sdk_Engine_nativeDispatch' in data
            aar.writestr(lib,data)


def simulator_archive():
    # 两个 thin .a 的标准 Mach-O FAT 容器。Linux 不依赖 Xcode 的 lipo。
    archives = [('aarch64-apple-ios-sim',0x0100000c,0), ('x86_64-apple-ios',0x01000007,3)]
    result=bytearray(struct.pack('>II',0xcafebabe,len(archives))+bytes(20*len(archives)))
    for i,(target,cpu,sub) in enumerate(archives):
        data=(DIST/'ios'/target/'libmagicchat_mobile.a').read_bytes()
        assert data.startswith(b'!<arch>\n') and b'_dbsdk_dispatch' in data
        result.extend(bytes((-len(result))%16384))
        struct.pack_into('>IIIII',result,8+i*20,cpu,sub,len(result),len(data),14)
        result.extend(data)
    return result


def ios():
    src=ROOT/'native/ios'
    out=DIST/'packages/ios'
    out.mkdir(parents=True,exist_ok=True)
    shutil.copy2(src/'Package.swift',out)
    shutil.copytree(src/'Sources',out/'Sources',dirs_exist_ok=True)
    framework=out/'MagicChatCore.xcframework'
    libs=[]
    for sim in (False,True):
        identifier='ios-arm64_x86_64-simulator' if sim else 'ios-arm64'
        dest=framework/identifier
        shutil.copytree(src/'include',dest/'Headers',dirs_exist_ok=True)
        filename='libmagicchat_mobile.a'
        if sim:
            (dest/filename).write_bytes(simulator_archive())
        else:
            shutil.copy2(DIST/'ios/aarch64-apple-ios'/filename,dest/filename)
        lib=dict(LibraryIdentifier=identifier,LibraryPath=filename,HeadersPath='Headers',
                 SupportedArchitectures=['arm64','x86_64'] if sim else ['arm64'],SupportedPlatform='ios')
        if sim: lib['SupportedPlatformVariant']='simulator'
        libs.append(lib)
    (framework/'Info.plist').write_bytes(plistlib.dumps(dict(AvailableLibraries=libs,
        CFBundlePackageType='XFWK',XCFrameworkFormatVersion='1.0')))


if __name__=='__main__':
    for platform in sys.argv[1:] or ['android','ios']:
        {'android':android,'ios':ios}[platform]()
