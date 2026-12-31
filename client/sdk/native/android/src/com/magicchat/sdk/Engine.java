package com.magicchat.sdk;

import android.content.Context;
import android.net.Uri;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import okhttp3.*;
import org.json.*;

/** 一个账号一个后台队列。输出回调运行在后台，桥接方只需转发结果和通知。 */
public final class Engine implements AutoCloseable {
    static {
        System.loadLibrary("magicchat_mobile");
    }
    private static native long nativeOpen(String path);
    private static native byte[] nativeDispatch(long key, byte[] frame);
    private static native void nativeClose(long key);
    public interface Listener {
        void onFrame(String frame);
    }
    private final ScheduledThreadPoolExecutor loop = new ScheduledThreadPoolExecutor(1);
    private final ExecutorService io = Executors.newFixedThreadPool(4);
    private final OkHttpClient net = Transport.newClient();
    // 仅聊天长连接主动探活。OkHttp 在下一次 Ping 时仍未收到 Pong 会回调 onFailure。
    private final OkHttpClient realtime = net.newBuilder().pingInterval(10, TimeUnit.SECONDS).build();
    private final AtomicBoolean closed = new AtomicBoolean();
    private final Listener listener;
    private final String userId;
    private final Transport transport;
    private final String server;
    private final SessionVault vault;
    private String claimedKey;
    private final AttachmentIO files;
    private volatile long handle;
    private WebSocket socket;
    private WebSocket speech;
    private String speechId;
    private Listener speechListener;
    private long generation;

    /** sessionJson 为服务端 mobile_session；传 null 时恢复本账号已保存的凭证。 */
    public Engine(Context context, String serverId, String serverUrl, String userId, String sessionJson,
            Listener listener) throws Exception {
        HttpUrl url = HttpUrl.get(serverUrl);
        if (!url.isHttps() || !url.username().isEmpty() || !url.password().isEmpty() || url.query() != null
                || url.fragment() != null)
            throw new IllegalArgumentException("invalid_server");
        this.listener = listener;
        this.userId = UUID.fromString(userId).toString();
        server = url.toString().replaceAll("/+$", "");
        String base = server + "/api/client";
        String key = AccountStore.accountKey(serverId, serverUrl, this.userId);
        File folder = AccountStore.folder(context, key);
        vault = new SessionVault(folder);
        transport = new Transport(base, this.userId, vault, net, closed);
        files = new AttachmentIO(folder, context.getApplicationContext().getContentResolver(), net,
                (transferId, direction, bytes, total)
                        -> submit(()
                                          -> pump(obj("t", "transfer", "value",
                                                  obj("transferId", transferId, "direction", direction,
                                                          "bytes", bytes, "totalBytes", total)))));
        loop.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
        loop.execute(() -> {
            try {
                if (!AccountStore.claim(key)) {
                    fatal("account_busy");
                    return;
                }
                claimedKey = key;
                if (!folder.mkdirs() && !folder.isDirectory())
                    throw new IOException();
                transport.restore(sessionJson);
                handle = nativeOpen(new File(folder, "client.db").getPath());
                if (handle == 0)
                    throw new IOException();
                listener.onFrame(obj("t", "ready", "value", obj("closeAck", true)).toString());
            } catch (Exception ex) {
                fatal("mobile_open_failed");
            }
        });
    }

    private static JSONObject obj(Object... pairs) {
        JSONObject value = new JSONObject();
        try {
            for (int i = 0; i < pairs.length; i += 2) value.put((String) pairs[i], pairs[i + 1]);
        } catch (JSONException ex) {
            throw new IllegalArgumentException(ex);
        }
        return value;
    }

    private void submit(Runnable job) {
        if (!closed.get())
            try {
                loop.execute(() -> {
                    if (!closed.get())
                        job.run();
                });
            } catch (RejectedExecutionException ignored) {
            }
    }

    public void post(String frame) {
        submit(() -> {
            try {
                JSONObject input = new JSONObject(frame);
                String type = input.getString("t");
                if (!type.equals("call") && !type.equals("cancel"))
                    throw new JSONException("frame");
                String op = input.optString("op");
                if ((op.equals("start") || op.equals("migration.start"))
                        && !userId.equals(input.getJSONObject("args").getString("userId")))
                    throw new JSONException("account");
                pump(input);
            } catch (Exception error) {
                fatal("invalid_frame");
            }
        });
    }

    /** 仅供可信原生宿主在 IO 线程读取同源 JSON；资源名由宿主固定，不得直接转发 JS 传入的路径。 */
    public String readApplicationJSON(String resource, String itemId, Map<String, String> query) throws IOException {
        if (closed.get() || handle == 0 || !resource.matches("[a-z][a-z0-9_-]{0,63}"))
            throw new IOException("unavailable");
        Uri.Builder path = new Uri.Builder().path("/" + resource);
        if (itemId != null) path.appendPath(UUID.fromString(itemId).toString());
        for (Map.Entry<String, String> pair : query.entrySet())
            path.appendQueryParameter(pair.getKey(), pair.getValue());
        try {
            String result = transport.request(obj("method", "GET", "path", path.toString()), files);
            if (closed.get()) throw new IOException("closed");
            return result;
        } catch (Transport.InvalidSession error) {
            transport.clearCredentials();
            submit(() -> pump(obj("t", "disconnect", "error", "unauthorized")));
            throw new IOException("unauthorized");
        } catch (Exception error) {
            throw new IOException("network");
        }
    }

    /** Trusted application host only; the app owns the operation whitelist. */
    public String requestApplicationJSON(String path, String method, JSONObject body) throws IOException {
        if (closed.get() || handle == 0 || (!path.matches("(?:/[a-zA-Z0-9_.:-]+)+") || java.util.Arrays.stream(path.split("/")).anyMatch(p -> p.equals(".") || p.equals(".."))) || !java.util.Arrays.asList("GET", "POST", "PUT", "PATCH", "DELETE").contains(method)) throw new IOException("unavailable");
        try {
            String result = transport.request(obj("path", path, "method", method, "body", body), files);
            if (closed.get()) throw new IOException("closed");
            return result;
        } catch (Transport.InvalidSession error) {
            transport.clearCredentials();
            submit(() -> pump(obj("t", "disconnect", "error", "unauthorized")));
            throw new IOException("unauthorized");
        } catch (Exception error) { throw new IOException("network"); }
    }

    public void downloadApplicationFile(String resource, String id, String variant, java.io.File destination, long maxBytes) throws Exception {
        if (closed.get() || handle == 0 || !resource.matches("[a-z][a-z0-9_-]{0,63}") || !variant.matches("[a-z][a-z0-9_-]{0,63}")) throw new IOException("closed");
        try {
            transport.downloadApplicationFile("/" + resource + "/" + UUID.fromString(id) + "/" + variant, destination, maxBytes);
            if (closed.get()) { destination.delete(); throw new IOException("closed"); }
        } catch (Transport.InvalidSession error) {
            destination.delete();
            transport.clearCredentials();
            submit(() -> pump(obj("t", "disconnect", "error", "unauthorized")));
            throw new IOException("unauthorized");
        }
    }

    public void setForeground(boolean active) {
        submit(()
                        -> pump(obj("t", "call", "op", "device.lifecycle", "args",
                                obj("foreground", active), "id", 0)));
    }

    private void done(long id, Object value, String error) {
        submit(() -> pump(obj("t", "done", "id", id, "value", value, "error", error)));
    }

    private void pump(JSONObject frame) {
        if (closed.get())
            return;
        try {
            byte[] raw = nativeDispatch(handle, frame.toString().getBytes(StandardCharsets.UTF_8));
            JSONArray output = new JSONArray(new String(raw, StandardCharsets.UTF_8));
            for (int i = 0; i < output.length(); i++) {
                JSONObject f = output.getJSONObject(i);
                if (!f.getString("t").equals("io")) {
                    listener.onFrame(f.toString());
                    if (f.optString("t").equals("fatal")) {
                        close();
                        return;
                    }
                    continue;
                }
                long id = f.getLong("id");
                switch (f.getString("op")) {
                    case "uuid":
                        done(id, UUID.randomUUID().toString(), null);
                        break;
                    case "delay":
                        loop.schedule(() -> done(id, null, null), f.getLong("args"), TimeUnit.MILLISECONDS);
                        break;
                    case "http":
                        JSONObject args = f.getJSONObject("args");
                        io.execute(() -> request(id, args));
                        break;
                    case "files":
                        fileOperation(id, f.getJSONObject("args"));
                        break;
                    case "connect":
                        openSocket();
                        done(id, null, null);
                        break;
                    case "socket_send":
                        boolean sent = socket != null && socket.queueSize() <= 65536
                                && socket.send(f.getString("args"));
                        done(id, null, sent ? null : "realtime_unavailable");
                        break;
                    case "disconnect":
                        stopSocket();
                        done(id, null, null);
                        break;
                    case "forget_session":
                        io.execute(() -> {
                            transport.clearCredentials();
                            done(id, null, null);
                        });
                        break;
                    default:
                        done(id, null, "host");
                }
            }
        } catch (Exception error) {
            fatal("native_failure");
        }
    }

    private void fileOperation(long id, JSONObject args) {
        try {
            String action = args.getString("action");
            if (action.equals("cancel")) {
                files.cancel(args.getString("fileId"));
                done(id, null, null);
                return;
            }
            Call call = (action.equals("download") || action.equals("avatar")) ? files.prepare(args, server)
                                                                               : null;
            io.execute(() -> {
                try {
                    if (call != null) {
                        done(id, files.download(call, args), null);
                    } else if (action.equals("avatarThumbnail")) {
                        done(id, files.avatarThumbnail(args), null);
                    } else if (action.equals("stage"))
                        done(id, files.stage(args), null);
                    else
                        done(id, null, "unsupported_host");
                } catch (AttachmentIO.Failure e) {
                    done(id, null, e.getMessage());
                } catch (Exception e) {
                    done(id, null, call == null ? "storage" : "network");
                }
            });
        } catch (Exception e) {
            done(id, null, "invalid_source");
        }
    }

    private void request(long id, JSONObject args) {
        try {
            done(id, transport.request(args, files), null);
        } catch (Transport.InvalidSession ex) {
            transport.clearCredentials();
            done(id, null, "unauthorized");
        } catch (AttachmentIO.Failure error) {
            done(id, null, error.getMessage());
        } catch (Exception ex) {
            done(id, null, "network");
        }
    }

    // 识别和 IM 共用此引擎的传输与轮换锁，不接受调用方指定的地址或请求头。
    public void openSpeech(String id, Listener receive) {
        submit(() -> {
            finishSpeech();
            speechId = id;
            speechListener = receive;
            if (socket == null) { finishSpeech(); return; }
            io.execute(() -> {
                try {
                    Request request = transport.speechRequest();
                    submit(() -> {
                        if (!id.equals(speechId)) return;
                        speech = net.newWebSocket(request, new WebSocketListener() {
                            public void onMessage(WebSocket ws, String raw) {
                                submit(() -> { if (speech == ws) receive.onFrame(raw); });
                            }
                            public void onClosing(WebSocket ws, int code, String reason) { ws.close(code, null); }
                            public void onClosed(WebSocket ws, int code, String reason) { closeSpeech(id); }
                            public void onFailure(WebSocket ws, Throwable error, Response res) { closeSpeech(id); }
                        });
                    });
                } catch (Exception error) { closeSpeech(id); }
            });
        });
    }

    public void writeSpeech(String id, byte[] pcm) {
        submit(() -> {
            if (!id.equals(speechId)) return;
            if (speech == null || speech.queueSize() > 262144 || pcm.length > 65536 || pcm.length % 2 != 0
                    || !(pcm.length == 0 ? speech.send("{\"type\":\"commit\"}") : speech.send(okio.ByteString.of(pcm))))
                finishSpeech();
        });
    }

    public void closeSpeech(String id) {
        submit(() -> { if (id.equals(speechId)) finishSpeech(); });
    }

    private void finishSpeech() {
        if (speech != null) speech.cancel();
        speech = null;
        speechId = null;
        if (speechListener != null) speechListener.onFrame("");
        speechListener = null;
    }

    private void stopSocket() {
        finishSpeech();
        generation++;
        if (socket != null)
            socket.cancel();
        socket = null;
    }

    private void openSocket() {
        stopSocket();
        long epoch = generation;
        io.execute(() -> {
            try {
                Request req = transport.socketRequest();
                submit(() -> {
                    if (generation != epoch)
                        return;
                    socket = realtime.newWebSocket(req, new WebSocketListener() {
                        public void onMessage(WebSocket ws, String raw) {
                            submit(() -> {
                                if (epoch == generation)
                                    pump(obj("t", "socket", "value", raw));
                            });
                        }
                        public void onClosing(WebSocket ws, int code, String reason) {
                            ws.close(code, null);
                        }
                        public void onClosed(WebSocket ws, int code, String reason) {
                            lost(epoch, null);
                        }
                        public void onFailure(WebSocket ws, Throwable error, Response res) {
                            lost(epoch, null);
                        }
                    });
                });
            } catch (Transport.InvalidSession ex) {
                transport.clearCredentials();
                lost(epoch, "unauthorized");
            } catch (Exception ex) {
                lost(epoch, null);
            }
        });
    }

    private void lost(long epoch, String error) {
        submit(() -> {
            if (epoch == generation) {
                transport.disconnected();
                stopSocket();
                pump(obj("t", "disconnect", "error", error));
            }
        });
    }

    private void fatal(String code) {
        listener.onFrame(obj("t", "fatal", "error", code).toString());
        close();
    }

    @Override
    public void close() {
        if (!closed.compareAndSet(false, true))
            return;
        loop.execute(() -> {
            stopSocket();
            synchronized (vault) {
                // renew 持有同一把锁；不能在轮换和安全写入之间释放账号。
                net.dispatcher().cancelAll();
                io.shutdownNow();
                net.connectionPool().evictAll();
                if (handle != 0)
                    nativeClose(handle);
                handle = 0;
            }
            loop.shutdown();
            if (claimedKey != null) AccountStore.release(claimedKey);
            listener.onFrame(obj("t", "closed").toString());
        });
    }
}
