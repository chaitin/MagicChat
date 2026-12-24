package cloud.baizhi.sdk;

import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.channels.FileLock;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Arrays;
import java.util.Collections;
import java.util.Set;
import java.util.HashSet;
import java.util.regex.Pattern;

/** 只运行在旧业务和 SDK 都未启动的冷启动阶段。不能从 JS 传入文件名、键或目录。 */
final class LegacyReset {
    private static final String DB = "magicchat-messages-v1.db";
    private static final String CACHE = "cache/magicchat-resources-v1";
    private static final String[] SUFFIXES = {"-wal", "-shm", "-journal", ""};
    private static final byte PENDING = 1, DONE = 2;
    static final Set<String> INDEX = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "@magicchat/account-index/v2", "@magicchat/auth-session/v1", "@magicchat/account-migration/v2",
        "@magicchat/resource-cache/v1", "@magicchat/push-revocations/v2")));
    private static final Pattern SECURE = Pattern.compile(
        "(?:key_v1-)?magicchat\\.(?:(?:session|login-account)\\.v2\\.account_v2_[0-9a-f]+|" +
        "credentials\\.v1\\.[0-9a-f]{8}|push\\.(?:installation|delegation|pending-route)\\.v1)");

    static boolean legacySecret(String key) { return SECURE.matcher(key).matches(); }

    interface Storage {
        boolean hasLegacy() throws Exception;
        void removeLegacy() throws Exception;
    }

    private final Path data, state;
    private final Storage storage;

    LegacyReset(Path data, Path privateDir, Storage storage) throws IOException {
        this.data = data.toRealPath();
        this.state = privateDir.toRealPath().resolve("legacy-reset-v1");
        this.storage = storage;
    }

    private Path checked(String relative) throws IOException {
        Path path = data;
        for (Path part : Paths.get(relative)) {
            path = path.resolve(part);
            if (Files.isSymbolicLink(path)) throw new IOException("unsafe_legacy_path");
        }
        return path;
    }

    private boolean present() throws Exception {
        boolean found = false;
        for (String suffix : SUFFIXES) {
            Path path = checked("files/SQLite/" + DB + suffix);
            if (Files.notExists(path, LinkOption.NOFOLLOW_LINKS)) continue;
            if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) throw new IOException("invalid_db");
            found = true;
        }
        Path cache = checked(CACHE);
        if (!Files.notExists(cache, LinkOption.NOFOLLOW_LINKS)) {
            if (!Files.isDirectory(cache, LinkOption.NOFOLLOW_LINKS)) throw new IOException("invalid_cache");
            found = true;
        }
        return storage.hasLegacy() || found;
    }

    private void mark(byte phase) throws IOException {
        Path tmp = Files.createTempFile(state.getParent(), "reset-", ".tmp");
        try {
            try (FileOutputStream out = new FileOutputStream(tmp.toFile())) {
                out.write(phase);
                out.getFD().sync();
            }
            Files.move(tmp, state, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            if (!Arrays.equals(Files.readAllBytes(state), new byte[]{phase})) throw new IOException("reset_state");
        } finally { Files.deleteIfExists(tmp); }
    }

    String run(boolean confirmed) throws Exception {
        Path lock = state.resolveSibling("legacy-reset-v1.lock");
        try (FileOutputStream channel = new FileOutputStream(lock.toFile(), true);
             FileLock held = channel.getChannel().tryLock()) {
            if (held == null || Files.isSymbolicLink(state)) throw new IOException("reset_busy");
            boolean pending = !Files.notExists(state, LinkOption.NOFOLLOW_LINKS);
            if (pending) {
                byte[] phase = Files.readAllBytes(state);
                if (Arrays.equals(phase, new byte[]{DONE})) return "ready";
                if (!Arrays.equals(phase, new byte[]{PENDING})) throw new IOException("unknown_reset_state");
            }
            boolean old = present();
            if ((pending || old) && !confirmed) return pending ? "interrupted" : "consent";
            // 上次提交失败后，进程内的偏好缓存可能已经为空。仍须重新执行并确认持久化。
            if (old || pending) {
                if (!pending) mark(PENDING);
                storage.removeLegacy();
                for (String suffix : SUFFIXES) Files.deleteIfExists(checked("files/SQLite/" + DB + suffix));
                Path cache = checked(CACHE);
                if (Files.exists(cache, LinkOption.NOFOLLOW_LINKS)) {
                    // 默认不跟随链接，任何失败均保留未完成标志，不能带病放行。
                    Files.walkFileTree(cache, new SimpleFileVisitor<Path>() {
                        @Override public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                            Files.delete(file);
                            return FileVisitResult.CONTINUE;
                        }
                        @Override public FileVisitResult postVisitDirectory(Path dir, IOException error) throws IOException {
                            if (error != null) throw error;
                            Files.delete(dir);
                            return FileVisitResult.CONTINUE;
                        }
                    });
                }
                if (present()) throw new IOException("legacy_remains");
            }
            mark(DONE);
            return "ready";
        }
    }
}
