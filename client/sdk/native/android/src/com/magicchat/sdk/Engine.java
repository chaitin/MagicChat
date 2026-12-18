package com.magicchat.sdk;

import android.content.Context;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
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
    private final OkHttpClient net = new OkHttpClient.Builder()
                                             .followRedirects(false)
                                             .followSslRedirects(false)
                                             .callTimeout(25, TimeUnit.SECONDS)
                                             .build();
    private final AtomicBoolean closed = new AtomicBoolean();
    private final Listener listener;
    private final String userId;
    private final Transport transport;
    private final String server;
    private final SessionVault vault;
    private String claimedKey;
    private final AttachmentIO files;
    private long handle;
    private WebSocket socket;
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
                if (input.optString("op").equals("start")
                        && !userId.equals(input.getJSONObject("args").getString("userId")))
                    throw new JSONException("account");
                pump(input);
            } catch (Exception error) {
                fatal("invalid_frame");
            }
        });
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

    private void stopSocket() {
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
                    socket = net.newWebSocket(req, new WebSocketListener() {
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
