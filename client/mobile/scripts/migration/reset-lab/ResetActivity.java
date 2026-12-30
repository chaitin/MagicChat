package cloud.baizhi.sdk;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

public final class ResetActivity extends Activity {
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private TextView status, detail, action;
    private int version;

    private int dp(int n) {return Math.round(n*getResources().getDisplayMetrics().density);}
    private TextView label(LinearLayout body,String title,int size,int color,int top) {
        TextView view = new TextView(this);
        view.setText(title);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setLineSpacing(dp(5),1);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1,-2);
        params.topMargin=dp(top);
        body.addView(view,params);
        return view;
    }
    private void panel(TextView v,int color) {
        GradientDrawable bg=new GradientDrawable();
        bg.setColor(color);bg.setCornerRadius(dp(16));
        v.setBackground(bg);v.setPadding(dp(18),dp(16),dp(18),dp(16));
    }
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        try {version=getPackageManager().getPackageInfo(getPackageName(),0).versionCode;}
        catch (Exception e) {finish();return;}
        if (!ResetCase.APP.equals(getPackageName()) || version<1 || version>3) {finish();return;}
        ScrollView scroll=new ScrollView(this);
        scroll.setFitsSystemWindows(true);scroll.setBackgroundColor(0xfff1f5f3);
        LinearLayout body=new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(22),dp(36),dp(22),dp(32));
        scroll.addView(body);
        label(body,"重置验收    /    0"+version+"   共 3 步",14,0xff087257,0);
        String[] titles={"建立旧版样本","验证取消与中断","恢复并核对结果"};
        label(body,titles[version-1],27,0xff163a32,8).setTypeface(Typeface.DEFAULT_BOLD);
        label(body,"仅使用本应用的合成数据，不连接服务器。",15,0xff526962,10);
        status=label(body,"",19,0xff103e39,26);status.setTypeface(Typeface.DEFAULT_BOLD);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        detail=label(body,"",15,0xfff2fbf7,12);panel(detail,0xff103e39);
        action=label(body,"",16,0xffffffff,20);panel(action,0xff08664e);
        action.setGravity(Gravity.CENTER);action.setFilterTouchesWhenObscured(true);
        action.setOnClickListener(v->confirm());
        label(body,"建议先点取消，确认未删除，再继续。每次覆盖安装后打开应用，核对编号一致。中途不要卸载或清除数据。",14,0xff526962,20);
        setContentView(scroll);run(false,false);
    }
    private void confirm() {
        new AlertDialog.Builder(this).setTitle("确认清理演练样本？")
            .setMessage("只清理「重置验收」中的模拟旧数据，不操作正式版或即应候选版。")
            .setNegativeButton("取消",(d,w)->run(false,true))
            .setPositiveButton("确认清理",(d,w)->run(true,false))
            .setOnCancelListener(d->run(false,true)).show();
    }
    private void run(boolean confirmed,boolean cancelled) {
        status.setText("正在核验…");detail.setText("核对本机演练样本，请稍候。");action.setVisibility(View.GONE);
        WORKER.execute(()->{
            String result;
            try {result=new ResetCase(getApplicationContext(),name->getAssets().open(name)).run(version,confirmed,cancelled);}
            catch(Exception e){ result="已停止\n样本、升级顺序或保护项校验失败。请保留现场，不要继续覆盖。"; }
            String[] parts=result.split("\n",2);
            runOnUiThread(()->{
                if(isFinishing()||isDestroyed())return;
                status.setText(parts[0]);detail.setText(parts[1]);
                if(parts[0].equals("等待确认")||parts[0].equals("取消保护通过")||parts[0].equals("发现未完成的清理")||parts[0].equals("重试已取消")){
                    action.setText(version==2?"清理样本并模拟中断":"继续清理并核验");action.setVisibility(View.VISIBLE);
                }
            });
        });
    }
}
