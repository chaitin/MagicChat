package com.magicchat.sdk;

import java.io.IOException;
import java.time.Instant;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import okhttp3.*;
import org.json.*;

/** 每个账号独立的认证传输。HTTP 和 WebSocket 握手共享身份校验和凭据轮换。 */
final class Transport {
    static final class InvalidSession extends Exception {}

    private static final MediaType JSON = MediaType.get("application/json");
    private final String base;
    private final String userId;
    private final SessionVault vault;
    private final OkHttpClient net;
    private final AtomicBoolean closed;
    private volatile boolean verified;
    private volatile boolean signedOut;
    private volatile JSONObject session;

    static OkHttpClient newClient() {
        return new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
                .callTimeout(25, TimeUnit.SECONDS).build();
    }

    Transport(String base, String userId, SessionVault vault, OkHttpClient net, AtomicBoolean closed) {
        this.base = base;
        this.userId = userId;
        this.vault = vault;
        this.net = net;
        this.closed = closed;
    }

    void restore(String sessionJson) throws Exception {
        session = sessionJson == null ? vault.read() : new JSONObject(sessionJson);
        session.getString("token");
    }

    Request socketRequest() throws Exception {
        verify();
        return builder("/v2/ws", session).build();
    }

    Request speechRequest() throws Exception {
        verify();
        return builder("/asr/realtime", session).build();
    }

    void disconnected() {
        verified = false;
    }

    String request(JSONObject args, AttachmentIO files) throws Exception {
        String path = args.getString("path");
        if (path.equals("/auth/logout"))
            return logout();
        verify();
        if (args.has("upload")) {
            return fetch(path, "POST", files.multipart(args.getJSONObject("upload")), true);
        }
        String body = args.isNull("body") ? "{}" : args.get("body").toString();
        if (path.equals("/me/deactivation/code")) body = "";
        return fetch(path, args.getString("method"), body, true);
    }

    String logout() throws Exception {
        synchronized (vault) {
            try {
                if (session.has("refresh_token")) {
                    fetch("/auth/native/revoke", "POST", refreshBody(session), false);
                } else {
                    fetch("/auth/logout", "POST", "{}", false);
                }
            } catch (InvalidSession ignored) {
                // 已被远端撤销时仍执行本地清理。
            } finally {
                clearCredentials();
            }
        }
        return new JSONObject().put("success", true).put("data", new JSONObject()).toString();
    }

    private String refreshBody(JSONObject current) throws JSONException {
        return new JSONObject().put("refresh_token", current.getString("refresh_token")).toString();
    }

    private Request.Builder builder(String path, JSONObject credential) throws JSONException {
        return new Request.Builder()
                .url(base + path)
                .header("X-MagicChat-Native-Session", "2")
                .header("X-MagicChat-UI-Version", "1")
                .header("Authorization", "Bearer " + credential.getString("token"));
    }

    private String fetch(String path, String method, String body, boolean retry) throws Exception {
        RequestBody content =
                (method.equals("GET") || method.equals("DELETE")) ? null : RequestBody.create(body, JSON);
        return fetch(path, method, content, retry);
    }

    private String fetch(String path, String method, RequestBody content, boolean retry) throws Exception {
        return fetch(path, method, content, retry, null, 0);
    }
    void downloadApplicationFile(String path, java.io.File destination, long limit) throws Exception {
        try {
            verify();
            fetch(path, "GET", (RequestBody)null, true, destination, limit);
        } catch (InvalidSession error) {
            clearCredentials();
            throw error;
        }
    }
    private String fetch(String path, String method, RequestBody content, boolean retry, java.io.File destination, long limit) throws Exception {
        if (signedOut)
            throw new InvalidSession();
        if (retry)
            renew(session, false);
        JSONObject used = session;
        // 表情上传没有幂等键。阻止 OkHttp 在服务端可能已接收正文后自行重放。
        RequestBody body = content;
        if (path.equals("/me/stickers") && content instanceof MultipartBody) {
            body = new RequestBody() {
                @Override public boolean isOneShot() { return true; }
                @Override public MediaType contentType() { return content.contentType(); }
                @Override public long contentLength() throws IOException { return content.contentLength(); }
                @Override public void writeTo(okio.BufferedSink sink) throws IOException { content.writeTo(sink); }
            };
        }
        Call call = net.newCall(builder(path, used).method(method, body).build());
        if (content instanceof MultipartBody)
            call.timeout().timeout(30, TimeUnit.MINUTES);
        try (Response res = call.execute()) {
            if (res.code() != 401) {
                if (res.code() >= 500 || res.code() == 429
                        || (!res.isSuccessful() && path.equals("/auth/native/revoke")))
                    throw new IOException();
                if (res.body() == null)
                    throw new IOException();
                if (destination != null) {
                    if (!res.isSuccessful()) throw new IOException(res.code() == 403 ? "forbidden" : res.code() == 404 ? "not_found" : "network");
                    if (res.body().contentLength() > limit) throw new IOException("request_too_large");
                    try (java.io.InputStream input = res.body().byteStream(); java.io.OutputStream output = new java.io.FileOutputStream(destination)) {
                        byte[] buffer = new byte[64 * 1024];
                        long bytes = 0;
                        for (int n; (n = input.read(buffer)) != -1;) {
                            bytes += n;
                            if (bytes > limit) throw new IOException("request_too_large");
                            output.write(buffer, 0, n);
                        }
                    } catch (Exception error) {
                        destination.delete();
                        throw error;
                    }
                    return "";
                }
                return res.body().string();
            }
            if (path.equals("/me/deactivation") && res.body() != null) {
                String raw = res.body().string();
                try {
                    JSONObject envelope = new JSONObject(raw);
                    if (Boolean.FALSE.equals(envelope.opt("success"))
                            && "invalid_code".equals(envelope.getJSONObject("error").optString("code")))
                        return raw;
                } catch (JSONException ignored) {
                    // 非业务错误仍按普通 401 处理。
                }
            }
        }
        if (!retry || path.equals("/auth/logout"))
            throw new InvalidSession();
        renew(used, true);
        return fetch(path, method, content, false, destination, limit);
    }

    private void renew(JSONObject used, boolean force) throws Exception {
        if (!force
                && (!used.has("refresh_token") || !used.has("expires_at")
                        || Instant.parse(used.getString("expires_at"))
                                   .isAfter(Instant.now().plusSeconds(300))))
            return;
        synchronized (vault) {
            if (closed.get())
                throw new IOException();
            if (used != session)
                return;
            if (signedOut || !used.has("refresh_token"))
                throw new InvalidSession();
            String input = refreshBody(used);
            JSONObject fresh = new JSONObject(fetch("/auth/native/refresh", "POST", input, false))
                                       .getJSONObject("data");
            try (Response res = net.newCall(builder("/me", fresh).get().build()).execute()) {
                if (!res.isSuccessful() || res.body() == null
                        || !userId.equals(new JSONObject(res.body().string())
                                                  .getJSONObject("data")
                                                  .getJSONObject("user")
                                                  .getString("id")))
                    throw new InvalidSession();
            }
            // 如果关闭在轮换中开始，仍须保存已经取得的新凭据。
            if (signedOut)
                throw new IOException();
            vault.save(fresh);
            session = fresh;
            verified = true;
        }
    }

    private synchronized void verify() throws Exception {
        if (signedOut)
            throw new InvalidSession();
        renew(session, false);
        if (verified)
            return;
        JSONObject me = new JSONObject(fetch("/me", "GET", "", true));
        if (!userId.equals(me.getJSONObject("data").getJSONObject("user").getString("id")))
            throw new InvalidSession();
        synchronized (vault) {
            if (closed.get() || signedOut)
                throw new IOException();
            vault.save(session);
            verified = true;
        }
    }

    void clearCredentials() {
        synchronized (vault) {
            if (closed.get())
                return;
            signedOut = true;
            vault.clear();
            verified = false;
        }
    }
}
