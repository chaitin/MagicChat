package cloud.baizhi.sdk;

import java.io.IOException;
import java.nio.file.*;
import java.util.*;

/** 独立 JVM 合成夹具，不附带任何 Android 目录或真实账号。 */
public final class ResetProbe {
    private static void check(boolean passed) {
        if (!passed) throw new AssertionError("旧数据清理范围或断点异常");
    }

    private static class Store implements LegacyReset.Storage {
        final Set<String> secure = new HashSet<>(Arrays.asList(
            "magicchat.session.v2.account_v2_aaaa", "key_v1-magicchat.login-account.v2.account_v2_abcd",
            "key_v1-magicchat.credentials.v1.0123aeff", "magicchat.push.delegation.v1",
            "key_v1-magicchat.push.reminder.v1", "other", "other-magicchat.session.v2.account_v2_aaaa"));
        final Set<String> index = new HashSet<>(Arrays.asList("@magicchat/account-index/v2", "@magicchat/sdk/auto-account/v1",
            "@magicchat/theme-preference/v1", "@magicchat/servers/v1", "@magicchat/resource-cache/v1"));
        int calls;
        boolean fail = true;
        public boolean hasLegacy() {
            return secure.stream().anyMatch(LegacyReset::legacySecret) || !Collections.disjoint(index,LegacyReset.INDEX);
        }
        public void removeLegacy() throws IOException {
            calls++;
            secure.removeIf(LegacyReset::legacySecret);
            if (fail) throw new IOException("模拟写入中断");
            index.removeAll(LegacyReset.INDEX);
        }
    }

    // SharedPreferences 会先更新进程内的值；commit 返回 false 时磁盘仍可保留原记录。
    private static void verifyFailedCommit(Path root) throws Exception {
        class CachedStore implements LegacyReset.Storage {
            boolean memory = true, disk = true;
            int writes;
            public boolean hasLegacy() { return memory; }
            public void removeLegacy() throws IOException {
                memory = false;
                if (++writes <= 2) throw new IOException("模拟偏好写入失败");
                disk = memory;
            }
        }
        CachedStore store = new CachedStore();
        for (int i = 0; i < 2; i++) {
            LegacyReset reset = new LegacyReset(root,root,store);
            check(reset.run(false).equals(i == 0 ? "consent" : "interrupted"));
            try { reset.run(true); throw new AssertionError("提交失败不能放行"); }
            catch (IOException expected) { check(store.disk && !store.memory); }
        }
        LegacyReset retry = new LegacyReset(root,root,store);
        check(retry.run(false).equals("interrupted") && store.writes == 2);
        check(retry.run(true).equals("ready") && store.writes == 3);
        store.memory = store.disk;
        check(!store.hasLegacy() && new LegacyReset(root,root,store).run(false).equals("ready"));
    }

    public static void main(String[] args) throws Exception {
        Path root = Files.createTempDirectory("reset-fixture-");
        try {
            verifyFailedCommit(Files.createDirectory(root.resolve("commit-failed")));
            Path journal=Files.createDirectories(root.resolve("no_backup"));
            Path sdk=Files.createDirectories(journal.resolve("magicchat/account")).resolve("client.db");
            Files.write(sdk,new byte[]{42});
            Path db=Files.createDirectories(root.resolve("files/SQLite"));
            String name="magicchat-messages-v1.db";
            for(String suffix:new String[]{"","-wal","-shm","-journal",".other"}) Files.createFile(db.resolve(name+suffix));
            Path cache=Files.createDirectories(root.resolve("cache/magicchat-resources-v1/files"));
            Files.createFile(cache.resolve("video"));
            Files.createSymbolicLink(cache.resolve("not-a-real-attachment"),sdk.getParent());
            Store store=new Store();
            LegacyReset first=new LegacyReset(root,journal,store);
            check(first.run(false).equals("consent") && first.run(false).equals("consent"));
            check(store.calls==0 && Files.exists(cache) && Files.exists(db.resolve(name)));
            try { first.run(true);throw new AssertionError(); } catch(IOException e) {check(store.calls==1);}
            store.fail=false;
            LegacyReset next=new LegacyReset(root,journal,store);
            check(next.run(false).equals("interrupted") && store.calls==1);
            check(next.run(true).equals("ready") && store.calls==2);
            check(store.index.equals(Set.of("@magicchat/servers/v1","@magicchat/theme-preference/v1","@magicchat/sdk/auto-account/v1")));
            check(store.secure.equals(Set.of("key_v1-magicchat.push.reminder.v1","other","other-magicchat.session.v2.account_v2_aaaa")));
            check(Files.readAllBytes(sdk)[0]==42 && Files.exists(db.resolve(name+".other")) && !Files.exists(cache));
            for(String suffix:new String[]{"","-wal","-shm","-journal"}) check(!Files.exists(db.resolve(name+suffix)));
            Files.createFile(db.resolve(name));
            check(new LegacyReset(root,journal,store).run(true).equals("ready") && Files.exists(db.resolve(name)) && store.calls==2);
            Path clean=Files.createDirectory(root.resolve("fresh"));
            check(new LegacyReset(clean,clean,store).run(false).equals("ready") && store.calls==2);
            Path unsafe=Files.createDirectory(root.resolve("unsafe"));
            Files.createSymbolicLink(unsafe.resolve("cache"),sdk.getParent());
            try {new LegacyReset(unsafe,unsafe,store).run(true);throw new AssertionError();}catch(IOException e){check(Files.exists(sdk));}
            System.out.println("已验证：无旧数据、未确认、失败中断、显式重试、重启防重、目录越界及 SDK 与个人偏好保护");
        } finally {
            try (var paths=Files.walk(root)) {
                for(Path item:paths.sorted(Comparator.reverseOrder()).toArray(Path[]::new)) Files.delete(item);
            }
        }
    }
}
