package cloud.baizhi.sdk;

// 仅用于 JVM 合成夹具，不进入 Android 源集。不接受数据目录或 SQL 参数。
final class LegacyPreflight {
    private static native String inspect(String directory, String official, int year);
    public static void main(String[] args) {
        System.loadLibrary("legacy_preflight");
        System.out.print(inspect("synthetic-only", "https://official.invalid", 2026));
    }
}
