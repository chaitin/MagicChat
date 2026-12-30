package com.magicchat.sdk;

import android.content.ContentResolver;
import android.net.Uri;
import android.os.SystemClock;
import java.io.*;
import java.util.Iterator;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import okhttp3.*;
import okio.BufferedSink;
import org.json.*;

/** 原生流在 I/O 线程中运行。正式文件只由 Rust 宿主检查并原子发布。 */
final class AttachmentIO {
    interface Progress {
        void emit(String key, String direction, long count, long total);
    }
    static final class Failure extends IOException {
        Failure(String code) {
            super(code);
        }
    }
    private final File folder;
    private final ContentResolver resolver;
    private final Progress progress;
    private final OkHttpClient net;
    private final ConcurrentHashMap<String, Call> jobs = new ConcurrentHashMap<>();

    AttachmentIO(File parent, ContentResolver resolver, OkHttpClient http, Progress progress) {
        folder = new File(parent, "attachments");
        this.resolver = resolver;
        this.progress = progress;
        // 独立的签名请求不带账号认证头，也不跟随重定向。
        net = http.newBuilder().callTimeout(30, TimeUnit.MINUTES).build();
    }
    private File path(String id, String suffix) {
        return new File(folder, UUID.fromString(id).toString() + suffix);
    }
    void cancel(String key) {
        Call job = jobs.get(key);
        if (job != null)
            job.cancel();
    }
    long stage(JSONObject args) throws Exception {
        String source = args.getString("source");
        Uri uri = Uri.parse(source);
        File target = path(args.getString("fileId"), ".upload");
        long limit = args.getLong("limit");
        InputStream sourceStream;
        if ("content".equals(uri.getScheme()))
            sourceStream = resolver.openInputStream(uri);
        else {
            File file = new File("file".equals(uri.getScheme()) ? uri.getPath() : source);
            if (!file.isAbsolute() || !file.isFile())
                throw new Failure("invalid_source");
            sourceStream = new FileInputStream(file);
        }
        if (sourceStream == null)
            throw new Failure("invalid_source");
        try (InputStream in = sourceStream) {
            return copy(in, target, limit, null);
        }
    }
    private long copy(InputStream input, File dest, long expected, String downloadId) throws IOException {
        byte[] buf = new byte[64 * 1024];
        long total = 0, last = 0;
        try (FileOutputStream out = new FileOutputStream(dest)) {
            for (int n; (n = input.read(buf)) != -1;) {
                total += n;
                if (total > expected)
                    throw new Failure(downloadId == null ? "invalid_size" : "size_mismatch");
                out.write(buf, 0, n);
                if (downloadId != null
                        && (SystemClock.elapsedRealtime() - last >= 120 || total == expected)) {
                    last = SystemClock.elapsedRealtime();
                    progress.emit(downloadId, "download", total, expected);
                }
            }
            if (downloadId != null && total != expected)
                throw new Failure("size_mismatch");
            out.getFD().sync();
        }
        return total;
    }
    Call prepare(JSONObject args, String base) throws Exception {
        boolean avatar = "avatar".equals(args.optString("action"));
        String source = args.getString("url");
        HttpUrl url = avatar ? HttpUrl.get(base + "/").resolve(source) : HttpUrl.get(source);
        if (url == null || !url.isHttps() || !url.username().isEmpty() || !url.password().isEmpty()
                || (avatar && url.fragment() != null))
            throw new Failure("invalid_url");
        Call call = net.newCall(new Request.Builder().url(url).get().build());
        if (avatar)
            call.timeout().timeout(20, TimeUnit.SECONDS);
        jobs.put(args.getString("fileId"), call);
        return call;
    }
    JSONObject download(Call call, JSONObject args) throws Exception {
        String id = args.getString("fileId");
        try (Response res = call.execute()) {
            int status = res.code();
            if (status == 401 || status == 403 || status == 404 || status == 410)
                throw new Failure("url_expired");
            if (status != 200 || res.body() == null)
                throw new Failure("network");
            if ("avatar".equals(args.optString("action"))) {
                File part = path(id, ".part");
                long size = copy(res.body().byteStream(), part, args.getLong("limit"), null);
                JSONArray header = new JSONArray();
                try (InputStream input = new FileInputStream(part)) {
                    for (int i = 0; i < 16; i++) {
                        int b = input.read();
                        if (b < 0)
                            break;
                        header.put(b);
                    }
                }
                String mime = res.header("Content-Type", "")
                                      .split(";", 2)[0]
                                      .trim()
                                      .toLowerCase(java.util.Locale.ROOT);
                return new JSONObject()
                        .put("canResize", true)
                        .put("sizeBytes", size)
                        .put("header", header)
                        .put("contentType", mime);
            }
            copy(res.body().byteStream(), path(id, ".part"), args.getLong("sizeBytes"), id);
            return null;
        } catch (IOException e) {
            if (call.isCanceled())
                throw new Failure("cancelled");
            throw e;
        } finally {
            jobs.remove(id, call);
        }
    }
    long avatarThumbnail(JSONObject args) throws Exception {
        String id = args.getString("fileId");
        return AvatarThumbnail.create(path(id, ".part"), path(id, ".thumb"), args.getInt("maxEdge"),
                args.getInt("quality"));
    }
    RequestBody multipart(JSONObject upload) throws Exception {
        String key = upload.getString("key");
        File file = path(key, ".upload");
        long size = upload.getLong("sizeBytes");
        if (!file.isFile() || file.length() != size)
            throw new Failure("upload_missing");
        MediaType mime = MediaType.get(upload.getString("contentType"));
        MultipartBody.Builder form = new MultipartBody.Builder().setType(MultipartBody.FORM);
        JSONObject fields = upload.getJSONObject("fields");
        for (Iterator<String> entries = fields.keys(); entries.hasNext();) {
            String k = entries.next();
            form.addFormDataPart(k, fields.getString(k));
        }
        return form
                .addFormDataPart(upload.getString("field"), upload.getString("name"),
                        new RequestBody() {
                            public MediaType contentType() {
                                return mime;
                            }
                            public long contentLength() {
                                return size;
                            }
                            public void writeTo(BufferedSink sink) throws IOException {
                                byte[] buf = new byte[64 * 1024];
                                long total = 0, last = 0;
                                try (InputStream in = new FileInputStream(file)) {
                                    for (int n; (n = in.read(buf)) != -1;) {
                                        sink.write(buf, 0, n);
                                        total += n;
                                        if (SystemClock.elapsedRealtime() - last >= 120 || total == size) {
                                            last = SystemClock.elapsedRealtime();
                                            progress.emit(key, "upload", total, size);
                                        }
                                    }
                                }
                            }
                        })
                .build();
    }
}
