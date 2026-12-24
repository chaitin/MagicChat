package android.content;

import java.io.*;
import java.nio.file.*;
import java.util.*;

/** 用于跨 JVM 核对持久化，不模拟 Android 密钥库。 */
public final class SharedPreferences {
    private final Properties values=new Properties();
    private final Path path;
    SharedPreferences(Path path) {
        this.path=path;
        if (Files.exists(path)) try (InputStream in=Files.newInputStream(path)) { values.load(in); }
        catch(IOException e){ throw new UncheckedIOException(e); }
    }
    public Map<String,?> getAll(){
        Map<String,String> all=new HashMap<>();
        for(String key:values.stringPropertyNames())all.put(key,values.getProperty(key));
        return all;
    }
    public boolean contains(String key){return values.containsKey(key);}
    public Editor edit(){return new Editor();}
    public final class Editor {
        public Editor remove(String key){values.remove(key);return this;}
        public Editor putString(String key,String value){values.setProperty(key,value);return this;}
        public boolean commit(){
            try(OutputStream out=Files.newOutputStream(path)){values.store(out,null);return true;}
            catch(IOException e){return false;}
        }
    }
}
