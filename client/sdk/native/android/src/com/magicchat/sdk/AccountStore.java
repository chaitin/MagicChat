package com.magicchat.sdk;

import android.content.Context;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HashSet;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import org.json.JSONArray;
import org.json.JSONObject;

/** 由原生桥的后台队列调用。凭据只在原生层读取，离线检查只返回是否允许。 */
public final class AccountStore {
    private static final HashSet<String> active = new HashSet<>();
    private AccountStore() {}

    public static String accountKey(String serverId, String serverUrl, String userId) throws Exception {
        String base = HttpUrl.get(serverUrl).toString().replaceAll("/+$", "") + "/api/client";
        String identity = serverId + "\n" + base + "\n" + UUID.fromString(userId);
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(identity.getBytes(StandardCharsets.UTF_8));
        StringBuilder key = new StringBuilder();
        for (byte n : hash) key.append(String.format("%02x", n));
        return key.toString();
    }

    static File folder(Context context, String key) {
        if (!key.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("invalid_account");
        return new File(context.getNoBackupFilesDir(), "magicchat/" + key);
    }
    static synchronized boolean claim(String key) { return active.add(key); }
    static synchronized void release(String key) { active.remove(key); }

    public static synchronized String loadAccount(Context context, String key) throws Exception {
        File dir = folder(context, key);
        SessionVault index = new SessionVault(dir, true);
        if (!index.exists() || !new SessionVault(dir).exists()) return null;
        JSONObject record = index.read();
        if (!key.equals(record.getString("key"))) throw new org.json.JSONException("account_mismatch");
        return record.toString();
    }

    public static synchronized String listAccounts(Context context) throws Exception {
        JSONArray out = new JSONArray();
        File root = new File(context.getNoBackupFilesDir(), "magicchat");
        if (!root.exists()) return "[]";
        File[] dirs = root.listFiles();
        if (dirs == null) throw new IOException("storage");
        for (File dir : dirs) {
            if (!dir.getName().matches("[0-9a-f]{64}")) continue;
            try {
                String raw = loadAccount(context, dir.getName());
                if (raw != null) out.put(new JSONObject(raw));
            } catch (org.json.JSONException | javax.crypto.BadPaddingException | java.security.InvalidKeyException
                    | IllegalArgumentException | java.io.FileNotFoundException corrupt) {
                // 单项格式、密钥或密文损坏不影响其他账号；系统存储故障仍向上传递。
                continue;
            }
        }
        return out.toString();
    }

    public static synchronized boolean canOpenOffline(Context context, String key) {
        try {
            if (active.contains(key) || loadAccount(context, key) == null) return false;
            JSONObject value = new SessionVault(folder(context, key)).read();
            Instant now = Instant.now();
            return !value.getString("token").isEmpty() && !value.getString("refresh_token").isEmpty()
                    && Instant.parse(value.getString("refresh_expires_at")).isAfter(now)
                    && Instant.parse(value.getString("refresh_absolute_expires_at")).isAfter(now);
        } catch (Exception unavailable) {
            return false;
        }
    }

    public static synchronized void saveAccount(Context context, String key, String metadata) throws Exception {
        File dir = folder(context, key);
        JSONObject record = new JSONObject(metadata);
        if (!active.contains(key) || !key.equals(record.getString("key")) || !new SessionVault(dir).exists())
            throw new IOException("account_changed");
        new SessionVault(dir, true).save(record);
    }

    // 与引擎争用同一账号锁，不启动数据库、实时连接、已读或待发任务。
    public static boolean logoutSaved(Context context, String key, long lastUsedAt) throws Exception {
        File dir = folder(context, key);
        if (!claim(key)) throw new IOException("account_busy");
        try {
            String raw = loadAccount(context, key);
            if (raw == null) throw new IOException("account_not_found");
            JSONObject record = new JSONObject(raw);
            String user = record.getString("userId"), server = record.getString("serverUrl");
            HttpUrl url = HttpUrl.get(server);
            if (record.getLong("lastUsedAt") != lastUsedAt || !user.equals(record.getJSONObject("user").getString("id"))
                    || !key.equals(accountKey(record.getString("serverId"), server, user)) || !url.isHttps()
                    || !url.username().isEmpty() || !url.password().isEmpty() || url.query() != null || url.fragment() != null)
                throw new IOException("account_changed");
            SessionVault vault = new SessionVault(dir);
            OkHttpClient net = Transport.newClient();
            Transport transport = new Transport(url.toString().replaceAll("/+$", "") + "/api/client",
                    user, vault, net, new AtomicBoolean());
            try {
                transport.restore(null);
                boolean revoked = true;
                try {
                    transport.logout();
                } catch (Exception unconfirmed) {
                    revoked = false;
                }
                if (vault.exists()) throw new IOException("storage");
                removeAccount(context, key, false);
                return revoked;
            } finally {
                net.connectionPool().evictAll();
            }
        } finally {
            release(key);
        }
    }

    public static synchronized void removeAccount(Context context, String key, boolean forgetSession) throws IOException {
        File dir = folder(context, key);
        if (forgetSession) {
            if (active.contains(key)) throw new IOException("account_busy");
            SessionVault session = new SessionVault(dir);
            session.clear();
            if (session.exists()) throw new IOException("storage");
        }
        SessionVault index = new SessionVault(dir, true);
        index.clear();
        if (index.exists()) throw new IOException("storage");
    }
}
