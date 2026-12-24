package android.database.sqlite;

import android.database.Cursor;
import java.io.*;
import java.nio.file.Path;
import java.util.*;
import java.util.function.Consumer;

// 执行来自 AndroidLegacyStorage 的 SQL；绑定参数仅允许测试用固定键，路径限定到临时样本。
public final class SQLiteDatabase implements AutoCloseable {
    public static final int OPEN_READONLY=1,OPEN_READWRITE=0,NO_LOCALIZED_COLLATORS=16;
    private final boolean readOnly;
    private SQLiteDatabase(int flags){readOnly=(flags&OPEN_READONLY)!=0;}
    public static SQLiteDatabase openDatabase(String name,Object factory,int flags,Consumer<SQLiteDatabase> error) throws IOException {
        if (!Path.of(name).equals(Path.of("sandbox/databases/RKStorage").toRealPath())) throw new IOException();
        return new SQLiteDatabase(flags);
    }
    private String execute(String query,String[] args) throws IOException {
        List<String> command=new ArrayList<>(Arrays.asList("sqlite3","-batch","-tabs"));
        if(readOnly)command.add("-readonly");
        command.add("sandbox/databases/RKStorage");
        if(args!=null) for(String key:args){
            if(!key.matches("[a-zA-Z0-9@/._-]+"))throw new IOException();
            query=query.replaceFirst("[?]","'"+key+"'");
        }
        command.add(query);
        Process p=new ProcessBuilder(command).start();
        try {
            String rows=new String(p.getInputStream().readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
            if(p.waitFor()!=0)throw new IOException("样本 SQL 未通过");
            return rows;
        } catch(InterruptedException e){throw new IOException(e);}
    }
    public int getVersion() throws IOException{return Integer.parseInt(execute("PRAGMA user_version",null).trim());}
    public void delete(String table,String where,String[] keys) throws IOException{
        if(!table.equals("catalystLocalStorage") || readOnly)throw new IOException();
        execute("DELETE FROM catalystLocalStorage WHERE "+where,keys);
    }
    public Cursor rawQuery(String sql,String[] keys)throws IOException{return new Cursor(execute(sql,keys));}
    public void close(){}
}
