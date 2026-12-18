package com.magicchat.sdk;

import android.content.Context;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.UUID;
import okhttp3.HttpUrl;
import org.json.JSONArray;
import org.json.JSONObject;

/** 由原生桥的后台队列调用。账号索引和凭据分别加密，只有 Engine 读取凭据。 */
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

    public static synchronized void saveAccount(Context context, String key, String metadata) throws Exception {
        File dir = folder(context, key);
        JSONObject record = new JSONObject(metadata);
        if (!active.contains(key) || !key.equals(record.getString("key")) || !new SessionVault(dir).exists())
            throw new IOException("account_changed");
        new SessionVault(dir, true).save(record);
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
