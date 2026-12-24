package cloud.baizhi.sdk;

import android.content.Context;
import java.nio.file.*;
import java.io.IOException;

public final class Probe {
    public static void main(String[] args)throws Exception {
        int version=Integer.parseInt(args[0]);
        try {
            ResetCase lab=new ResetCase(new Context(), name->Files.newInputStream(Path.of("assets-"+version,name)));
            String result=lab.run(version,args[1].equals("confirm"),args[1].equals("cancel"));
            if(!result.startsWith(args[2]+"\n"))throw new AssertionError("不符合预期状态");
        } catch(IOException failure) {
            if(!args[2].equals("停止"))throw failure;
        }
        System.out.println(args[2]);
    }
}
