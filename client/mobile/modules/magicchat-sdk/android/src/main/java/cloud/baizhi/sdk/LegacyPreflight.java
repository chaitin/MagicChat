package cloud.baizhi.sdk;

// 仅随单独批准的只读检查构建启用，正式包默认既不加载也不打包检查器。
final class LegacyPreflight {
    static final boolean ENABLED = false;

    static String read(String appData, String official, int year) {
        if (!ENABLED) throw new IllegalStateException("preflight_disabled");
        System.loadLibrary("legacy_preflight");
        return inspect(appData, official, year);
    }

    private static native String inspect(String appData, String official, int year);
}
