package android.database;

public final class Cursor implements AutoCloseable {
    private final String[] rows;
    private int i=-1;
    public Cursor(String result){rows=result.lines().toArray(String[]::new);}
    public boolean moveToFirst(){i=0;return rows.length>0;}
    public boolean moveToNext(){return ++i<rows.length;}
    public String getString(int column){return rows[i].split("\t",2)[column];}
    public void close(){}
}
