package cloud.baizhi.sdk;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.Collections;
import java.util.UUID;

/** 仅在应用还未挂载 AsyncStorage 和旧认证时运行。按键操作，绝不整体重建 RKStorage。 */
final class AndroidLegacyStorage implements LegacyReset.Storage {
    private static final String RESET_WRITE = "magicchat.legacy-reset.v1.write";
    private final Context context;
    private final Path root;

    AndroidLegacyStorage(Context context) throws IOException {
        this.context = context;
        root = context.getDataDir().toPath().toRealPath();
    }

    String run(boolean consent) throws Exception {
        return new LegacyReset(root, context.getNoBackupFilesDir().toPath(), this).run(consent);
    }

    private boolean secure(boolean remove) throws IOException {
        boolean found = false;
        // Expo SecureStore 的当前、无服务前缀及旧默认偏好。只枚举键，不解密或返回值。
        for (String name : new String[]{"SecureStore", context.getPackageName() + "_preferences"}) {
            SharedPreferences prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = null;
            for (String key : prefs.getAll().keySet()) {
                if (!LegacyReset.legacySecret(key)) continue;
                found = true;
                if (remove) {
                    if (editor == null) editor = prefs.edit();
                    editor.remove(key);
                }
            }
            // commit 可能已修改内存却未落盘。把不含账号信息的标志和删除放在同一笔提交里，
            // 重试时即使只剩内存中的标志，也强制产生一次新的写入，不能靠空编辑器判断成功。
            if (prefs.contains(RESET_WRITE)) {
                found = true;
                if (remove && editor == null) editor = prefs.edit();
            }
            if (editor != null) {
                if (!editor.putString(RESET_WRITE, UUID.randomUUID().toString()).commit()) {
                    throw new IOException("secure_storage");
                }
                if (!prefs.edit().remove(RESET_WRITE).commit()) throw new IOException("secure_cleanup");
            }
        }
        return found;
    }

    private boolean index(boolean remove) throws IOException {
        Path file = root.resolve("databases/RKStorage");
        if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) return false;
        if (!file.equals(file.toRealPath()) || !Files.isRegularFile(file)) throw new IOException("index_path");
        int mode = remove ? SQLiteDatabase.OPEN_READWRITE : SQLiteDatabase.OPEN_READONLY;
        String[] keys = LegacyReset.INDEX.toArray(new String[0]);
        String match = "key IN (" + String.join(",", Collections.nCopies(keys.length, "?")) + ")";
        // 默认损坏处理器可能删除数据库，必须在此处明确禁止自动修复。
        try (SQLiteDatabase db = SQLiteDatabase.openDatabase(file.toString(), null,
                mode | SQLiteDatabase.NO_LOCALIZED_COLLATORS, ignored -> { throw new IllegalStateException("index_corrupt"); })) {
            if (db.getVersion() != 1) throw new IOException("index_version");
            if (remove) {
                db.delete("catalystLocalStorage", match, keys);
            }
            try (Cursor cursor = db.rawQuery("SELECT 1 FROM catalystLocalStorage WHERE " + match + " LIMIT 1", keys)) {
                return cursor.moveToFirst();
            }
        }
    }

    @Override public boolean hasLegacy() throws IOException { return index(false) || secure(false); }
    @Override public void removeLegacy() throws IOException {
        secure(true);
        if (index(true)) throw new IOException("index_not_removed");
    }
}
