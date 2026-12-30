package com.magicchat.sdk;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

// 只在后台线程使用；文件不参与系统备份，密钥由 Android Keystore 保存。
final class SessionVault {
    private final AtomicFile file;
    private final String alias;
    SessionVault(File folder) {
        this(folder, false);
    }
    SessionVault(File folder, boolean metadata) {
        file = new AtomicFile(new File(folder, metadata ? "account.bin" : "session.bin"));
        alias = (metadata ? "com.magicchat.account." : "com.magicchat.") + folder.getName();
    }
    boolean exists() {
        return file.getBaseFile().isFile();
    }
    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(alias))
            return (SecretKey) store.getKey(alias, null);
        KeyGenerator gen = KeyGenerator.getInstance("AES", "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec
                         .Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                         .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                         .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                         .build());
        return gen.generateKey();
    }
    JSONObject read() throws Exception {
        byte[] data = file.readFully();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Arrays.copyOf(data, 12)));
        return new JSONObject(
                new String(cipher.doFinal(data, 12, data.length - 12), StandardCharsets.UTF_8));
    }
    void save(JSONObject session) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] encrypted = cipher.doFinal(session.toString().getBytes(StandardCharsets.UTF_8));
        FileOutputStream output = file.startWrite();
        try {
            output.write(cipher.getIV());
            output.write(encrypted);
            file.finishWrite(output);
        } catch (Exception error) {
            file.failWrite(output);
            throw error;
        }
    }
    void clear() {
        file.delete();
    }
}
