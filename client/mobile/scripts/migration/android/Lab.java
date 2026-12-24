package cloud.baizhi.chat.upgradelab;

import java.io.*;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.UUID;

final class Lab {
    interface Assets { InputStream open(String name) throws IOException; }
    private static native String run(String folder, int version, String sample, String service);

    private static byte[] read(Assets assets, String file) throws IOException {
        try (InputStream input = assets.open(file); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] block = new byte[16384];
            for (int n; (n = input.read(block)) != -1;) output.write(block, 0, n);
            return output.toByteArray();
        }
    }

    private static void check(Path source, String[] checks) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        for (String line : checks) {
            StringBuilder hex = new StringBuilder();
            for (byte b : digest.digest(Files.readAllBytes(source.resolve(line.substring(65))))) {
                hex.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16));
            }
            if (!line.startsWith(hex + " ")) throw new IOException("样本已变化");
        }
    }

    static String execute(File folder, int version, Assets assets) throws Exception {
        Path root = folder.toPath();
        Files.createDirectories(root);
        try (FileOutputStream lock = new FileOutputStream(new File(folder, "lab.lock"), true);
             FileLock held = lock.getChannel().tryLock()) {
            if (held == null) return "停止\n已有演练任务运行，请稍后重试。";
            String[] checks = new String(read(assets, "checks.txt"), StandardCharsets.UTF_8).trim().split("\n");
            if (checks.length != 8) throw new IOException("样本清单无效");
            Path source = root.resolve("source");
            if (!Files.exists(source)) {
                if (version != 1) return "停止\n没有发现旧版样本。必须先打开 01，再依次覆盖安装。";
                Path staging = Files.createTempDirectory(root, "seed-");
                for (String line : checks) {
                    String name = line.substring(65);
                    Path target = staging.resolve(name);
                    Files.createDirectories(target.getParent());
                    Files.write(target, read(assets, "seed/" + name), StandardOpenOption.CREATE_NEW);
                }
                Files.write(staging.resolve("sample"), UUID.randomUUID().toString().getBytes(StandardCharsets.UTF_8));
                check(staging, checks);
                Files.move(staging, source, StandardCopyOption.ATOMIC_MOVE);
            }
            check(source, checks);
            String sample = new String(Files.readAllBytes(source.resolve("sample")), StandardCharsets.UTF_8);
            UUID.fromString(sample);
            System.loadLibrary("upgrade_lab");
            String result = run(root.toString(), version, sample, version == 1 ? "" :
                    new String(read(assets, "service.json"), StandardCharsets.UTF_8));
            check(source, checks);
            return result + "\n样本编号  " + sample.substring(0, 8) + "  ·  旧文件校验通过";
        }
    }
}
