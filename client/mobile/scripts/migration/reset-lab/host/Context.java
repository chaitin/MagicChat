package android.content;

import java.io.File;
import java.nio.file.Path;

/** 仅为桌面探针提供固定的临时目录，不进入 APK。 */
public final class Context {
    public static final int MODE_PRIVATE=0;
    private final Path home=Path.of("sandbox").toAbsolutePath();
    public String getPackageName(){return "cloud.baizhi.chat.resetlab";}
    public File getDataDir(){return home.toFile();}
    public File getNoBackupFilesDir(){return home.resolve("no_backup").toFile();}
    public SharedPreferences getSharedPreferences(String name,int mode){return new SharedPreferences(home.resolve(name+".prefs"));}
}
