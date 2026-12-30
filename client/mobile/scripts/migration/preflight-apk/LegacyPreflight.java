package cloud.baizhi.sdk;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import java.security.MessageDigest;
import java.time.Year;
import java.time.ZoneOffset;

// 仅在单独编译的预检包中使用。正式应用的 Expo 模块和其默认关闭的入口不参与此构建。
public final class LegacyPreflight {
    private LegacyPreflight() {}

    private static native String inspect(String directory, String official, int year);

    @SuppressWarnings("deprecation")
    public static boolean trusted(Context context) {
        try {
            if (!Release.ID.equals(context.getPackageName())) return false;
            boolean modern = Build.VERSION.SDK_INT >= 28;
            PackageInfo info = context.getPackageManager().getPackageInfo(Release.ID,
                    modern ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES);
            long code = modern ? info.getLongVersionCode() : info.versionCode;
            Signature[] signers = modern ? info.signingInfo.getApkContentsSigners() : info.signatures;
            if (code != Release.CODE || signers.length != 1) return false;
            byte[] fingerprint = MessageDigest.getInstance("SHA-256").digest(signers[0].toByteArray());
            StringBuilder hex = new StringBuilder();
            for (byte b : fingerprint) {
                hex.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16));
            }
            return Release.CERT.equals(hex.toString());
        } catch (Exception unavailable) {
            return false;
        }
    }

    // 只允许读取本应用私有目录；没有来自 Intent 或外部配置的路径、服务地址或 SQL。
    public static String read(Context context) {
        if (!trusted(context)) return "签名或版本不匹配，已停止检查。";
        try {
            System.loadLibrary("legacy_preflight");
            String result = inspect(context.getApplicationInfo().dataDir, Release.SERVER, Year.now(ZoneOffset.UTC).getValue());
            return Report.format(result);
        } catch (Exception | LinkageError unavailable) {
            return Report.BLOCKED;
        }
    }
}
