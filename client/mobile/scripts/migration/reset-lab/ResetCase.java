package cloud.baizhi.sdk;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;

/** 只允许在验收包中使用内置样本。实际重置控制器、存储适配器直接编译移动工程的源码。 */
final class ResetCase {
    static final String APP = "cloud.baizhi.chat.resetlab";
    interface Assets { InputStream open(String path) throws IOException; }
    private static final String DB = "files/SQLite/magicchat-messages-v1.db";
    private static final String CACHE = "cache/magicchat-resources-v1/";
    private static final String INDEX = "databases/RKStorage";
    private static final String[] STORES = {"SecureStore", APP + "_preferences"};
    private static final String[] SECRET = {"key_v1-magicchat.session.v2.account_v2_aabb",
        "magicchat.login-account.v2.account_v2_ccdd", "magicchat.credentials.v1.12345678",
        "key_v1-magicchat.push.delegation.v1", "magicchat.push.installation.v1", "magicchat.push.pending-route.v1"};
    private static final String[] KEEP = {"key_v1-magicchat.push.reminder.v1", "magicchat.push.jpush-consent.v1",
        "other-magicchat.session.v2.account_v2_aabb"};
    private final Context context;
    private final Path root, marker;
    private final Map<String,String> hashes = new LinkedHashMap<>();
    private final Assets assets;

    ResetCase(Context context, Assets assets) throws Exception {
        check(APP.equals(context.getPackageName()));
        this.context = context;
        this.assets = assets;
        root = context.getDataDir().toPath().toRealPath();
        marker = context.getNoBackupFilesDir().toPath().resolve("sample-id");
        try (BufferedReader in = new BufferedReader(new InputStreamReader(assets.open("checks.txt"),StandardCharsets.UTF_8))) {
            for (String line; (line=in.readLine())!=null;) {
                String[] pair=line.split(" ");
                check(pair.length==2 && !pair[0].contains("..") && !pair[0].startsWith("/"));
                hashes.put(pair[0],pair[1]);
            }
        }
        check(hashes.size()==20 && hashes.containsKey(INDEX) && hashes.containsKey(DB));
    }

    private static void check(boolean ok) throws IOException {
        if (!ok) throw new IOException("样本或保护项不匹配");
    }
    private static String hash(byte[] bytes) throws Exception {
        StringBuilder out = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) {
            out.append(Character.forDigit((b & 255) >>> 4,16)).append(Character.forDigit(b & 15,16));
        }
        return out.toString();
    }

    private void seed() throws Exception {
        if (Files.exists(marker)) return;
        for (String file : hashes.keySet()) {
            if (file.startsWith("@")) continue;
            Path path = root.resolve(file);
            if (!Files.exists(path)) {
                Files.createDirectories(path.getParent());
                try (InputStream in=assets.open("seed/"+file)) { Files.copy(in,path); }
            }
            check(hash(Files.readAllBytes(path)).equals(hashes.get(file)));
        }
        for (String name:STORES) {
            SharedPreferences.Editor edit=context.getSharedPreferences(name,0).edit();
            for(String key:SECRET) edit.putString(key,"synthetic");
            for(String key:KEEP) edit.putString(key,"preserve");
            check(edit.commit());
        }
        Files.write(marker, UUID.randomUUID().toString().getBytes(StandardCharsets.UTF_8),StandardOpenOption.CREATE_NEW);
    }

    private static final class Pause extends IOException {}
    private static LegacyReset.Storage interruptAfterIndices(AndroidLegacyStorage store) {
        return new LegacyReset.Storage() {
            public boolean hasLegacy() throws Exception { return store.hasLegacy(); }
            public void removeLegacy() throws Exception {
                store.removeLegacy();
                throw new Pause();
            }
        };
    }

    String run(int version, boolean confirm, boolean cancelled) throws Exception {
        if (version==1) seed();
        check(Files.isRegularFile(marker));
        String sample = UUID.fromString(new String(Files.readAllBytes(marker),StandardCharsets.UTF_8)).toString().substring(0,8);
        String note = "\n样本编号  " + sample;
        if (version==1) {
            verify(false,false);
            return "样本已就绪\n3 个旧账号 · 14 条消息 · 5 份旧附件\n已写入服务器配置、主题及新版草稿和待发样本。\n请覆盖安装 02。" + note;
        }
        AndroidLegacyStorage store = new AndroidLegacyStorage(context);
        String state = store.run(false);
        if (version==2 && state.equals("consent")) {
            verify(false,false);
            if (!confirm) return (cancelled ? "取消保护通过" : "等待确认") +
                    "\n旧库、缓存、账号和偏好保持原样。\n确认后将在移除旧索引时模拟一次中断。" + note;
            try {
                new LegacyReset(root,marker.getParent(),interruptAfterIndices(store)).run(true);
                throw new IOException("未触发预期断点");
            } catch (Pause expected) { state = store.run(false); }
        }
        if (state.equals("interrupted")) {
            verify(true,false);
            if (version==2) return "已按计划中断\n旧索引和旧凭据已移除，旧库和附件尚在。\n未放行，下一步覆盖安装 03。" + note;
            check(version==3);
            if (!confirm) return (cancelled ? "重试已取消" : "发现未完成的清理") +
                    "\n尚未继续删除，服务器和新版数据仍在。\n请确认继续处理本次样本。" + note;
            state=store.run(true);
        }
        check(version==3 && state.equals("ready"));
        verify(true,true);
        // 用拒绝任何再次扫描的适配器检查 DONE 短路，而非仅统计“第二次恰好删了零项”。
        LegacyReset.Storage never = new LegacyReset.Storage() {
            public boolean hasLegacy() throws Exception { throw new IOException("重复扫描"); }
            public void removeLegacy() throws Exception { throw new IOException("重复清理"); }
        };
        check(new LegacyReset(root,marker.getParent(),never).run(false).equals("ready"));
        return "重置核验通过\n旧库、附件、索引和旧凭据已清除。\n服务器、主题、新版草稿、待发和同名附件未变。\n再次启动不会重复清理。" + note;
    }

    // 期望值独立于生产删除白名单，避免清理范围出错时断言也跟着放宽。
    private void verify(boolean indicesRemoved, boolean filesRemoved) throws Exception {
        for (String name:STORES) {
            SharedPreferences prefs=context.getSharedPreferences(name,0);
            for(String key:SECRET) check(indicesRemoved ? !prefs.contains(key) : "synthetic".equals(prefs.getAll().get(key)));
            for(String key:KEEP) check("preserve".equals(prefs.getAll().get(key)));
            check(!prefs.contains("magicchat.legacy-reset.v1.write"));
        }
        int count=0;
        try (SQLiteDatabase db=SQLiteDatabase.openDatabase(root.resolve(INDEX).toString(),null,
                SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS, ignored->{throw new IllegalStateException();});
             Cursor c=db.rawQuery("SELECT key,value FROM catalystLocalStorage",null)) {
            while(c.moveToNext()) {
                String key=c.getString(0);
                if(indicesRemoved) check(key.equals("@magicchat/servers/v1") || key.equals("@magicchat/theme-preference/v1") || key.startsWith("@magicchat/sdk/"));
                check(hash(c.getString(1).getBytes(StandardCharsets.UTF_8)).equals(hashes.get(key)));
                count++;
            }
        }
        check(count==(indicesRemoved?4:9));
        for(String name:hashes.keySet()) {
            if(name.startsWith("@") || name.equals(INDEX)) continue;
            Path path=root.resolve(name);
            if(filesRemoved && (name.startsWith(CACHE)||name.equals(DB))) check(Files.notExists(path));
            else check(hash(Files.readAllBytes(path)).equals(hashes.get(name)));
        }
        if(filesRemoved) {
            check(Files.notExists(root.resolve(CACHE)));
            for(String suffix:new String[]{"-journal","-wal","-shm"})check(Files.notExists(root.resolve(DB+suffix)));
        }
    }
}
