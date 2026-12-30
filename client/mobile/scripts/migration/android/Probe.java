package cloud.baizhi.chat.upgradelab;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;

// 只在 JVM 测试使用，不打入 APK。每次调用都是新的进程。
public final class Probe {
    public static void main(String[] args) throws Exception {
        Path assets = Path.of(args[0]);
        String report = Lab.execute(new File(args[1]), Integer.parseInt(args[2]),
                name -> Files.newInputStream(assets.resolve(name)));
        System.out.println(report);
        if (!report.startsWith(args[3])) throw new AssertionError("运行状态不符");
    }
}
