package cloud.baizhi.chat;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import cloud.baizhi.sdk.LegacyPreflight;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MainActivity extends Activity {
    private static final AtomicBoolean RUNNING = new AtomicBoolean();
    private static final int PAPER = 0xfff4f7f5, INK = 0xff163a32, MUTED = 0xff4f655f;
    private TextView action, result;

    private int dp(int size) { return Math.round(size * getResources().getDisplayMetrics().density); }

    private TextView line(LinearLayout body, String content, int size, int color, int top) {
        TextView view = new TextView(this);
        view.setText(content);
        view.setTextColor(color);
        view.setTextSize(size);
        view.setLineSpacing(dp(5), 1);
        view.setSaveEnabled(false);
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
        layout.topMargin = dp(top);
        body.addView(view, layout);
        return view;
    }

    private void panel(TextView view, int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(16));
        view.setBackground(shape);
        view.setPadding(dp(18), dp(16), dp(18), dp(16));
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(PAPER);
        scroll.setFitsSystemWindows(true);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(22), dp(32), dp(22), dp(36));
        scroll.addView(body);
        line(body, "即应    /    仅限本机", 14, 0xff087257, 0).setTypeface(Typeface.DEFAULT_BOLD);
        line(body, "迁移前检查", 28, INK, 7).setTypeface(Typeface.DEFAULT_BOLD);
        line(body, "此版本不提供聊天或推送。检查完成后，需用已核验的正式版覆盖安装才能恢复使用。请勿卸载或清除数据。", 15, MUTED, 11);
        TextView scope = line(body, "检查范围\n本机账号索引、消息缓存和附件状态。仅在本机显示汇总，不登录、不联网，不读取密码或登录令牌。", 15, INK, 21);
        panel(scope, 0xffffffff);
        action = line(body, "开始只读检查", 16, 0xffffffff, 18);
        panel(action, 0xff08664e);
        action.setGravity(Gravity.CENTER);
        action.setFilterTouchesWhenObscured(true);
        action.setTypeface(Typeface.DEFAULT_BOLD);
        result = line(body, "尚未读取本机数据。", 15, MUTED, 16);
        result.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        if (LegacyPreflight.trusted(this)) {
            action.setOnClickListener(view -> confirm());
        } else {
            action.setVisibility(View.GONE);
            result.setText("应用身份、版本或证书不符，未读取数据。请联系发布负责人。");
        }
        setContentView(scroll);
    }

    private void confirm() {
        if (RUNNING.get()) { result.setText("上一次检查尚未结束，请稍后再试。"); return; }
        AlertDialog prompt = new AlertDialog.Builder(this)
            .setTitle("检查本机正式版数据？")
            .setMessage("检查器会在本机解析缓存记录并核对附件大小，不改变数据，也不会执行迁移。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认检查", (dialog, which) -> startInspection())
            .create();
        prompt.show();
        prompt.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
    }

    private void startInspection() {
        if (!RUNNING.compareAndSet(false, true)) return;
        action.setEnabled(false);
        action.setText("正在检查…");
        result.setText("正在统计本机缓存，请保留此页面。");
        new Thread(() -> {
            String report;
            try { report = LegacyPreflight.read(getApplicationContext()); }
            finally { RUNNING.set(false); }
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing()) return;
                result.setText(report);
                action.setText("重新检查");
                action.setEnabled(true);
            });
        }, "local-inventory").start();
    }
}
