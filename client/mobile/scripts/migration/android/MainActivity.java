package cloud.baizhi.chat.upgradelab;

import android.app.Activity;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private static final int PAPER = 0xfff1f5f3, DARK = 0xff123f38, INK = 0xff172f2c, MUTED = 0xff526962;
    private TextView title, details, retry;
    private int version;

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private GradientDrawable pill(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }
    private TextView label(LinearLayout parent, String content, int sp, int color, int margin, boolean bold) {
        TextView text = new TextView(this);
        text.setText(content);
        text.setTextSize(sp);
        text.setTextColor(color);
        text.setLineSpacing(dp(3), 1);
        if (bold) text.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams bounds = new LinearLayout.LayoutParams(-1, -2);
        bounds.topMargin = dp(margin);
        parent.addView(text, bounds);
        return text;
    }
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        try { version = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode; }
        catch (Exception e) { finish(); return; }
        if (version < 1 || version > 3 || !getPackageName().equals("cloud.baizhi.chat.upgradelab")) { finish(); return; }
        getWindow().setStatusBarColor(PAPER);
        getWindow().setNavigationBarColor(PAPER);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(PAPER);
        scroll.setFitsSystemWindows(true);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(22), dp(32), dp(22), dp(32));
        scroll.addView(body);
        label(body, "本机演练     /     0" + version + "   共 3 步", 14, 0xff057752, 0, true);
        String[] headings = {"模拟旧版", "升级迁移", "恢复验证"};
        label(body, headings[version - 1], 31, INK, 6, true);
        label(body, "离线运行，只使用合成样本。", 15, MUTED, 3, false);
        LinearLayout rail = new LinearLayout(this);
        rail.setOrientation(LinearLayout.HORIZONTAL);
        rail.setPadding(0, dp(24), 0, dp(20));
        body.addView(rail);
        for (int i=0; i<3; i++) {
            View part = new View(this);
            part.setBackground(pill(i < version ? 0xff159466 : 0xffd5e2db, 3));
            LinearLayout.LayoutParams bounds = new LinearLayout.LayoutParams(0, dp(5), 1);
            if (i>0) bounds.leftMargin=dp(6);
            rail.addView(part, bounds);
        }
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(pill(DARK, 20));
        card.setPadding(dp(19), dp(22), dp(19), dp(22));
        body.addView(card);
        title = label(card, "", 21, 0xff8cf7c8, 0, true);
        title.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        details = label(card, "", 15, 0xfff2fbf7, 12, false);
        details.setLineSpacing(dp(7), 1);
        label(body, "如何判断升级成功", 16, INK, 25, true);
        label(body, "按 01 → 02 → 03 安装，每次打开并等待结果。三个版本的样本编号应当相同。中途不要卸载或清除数据。", 14, MUTED, 6, false);
        retry = label(body, "重新核验", 16, DARK, 22, true);
        retry.setBackground(pill(0xffd8ede4, 15));
        retry.setGravity(Gravity.CENTER);
        retry.setMinHeight(dp(52));
        retry.setOnClickListener(v -> check());
        label(body, "这是独立测试应用，不读取正式版或 SDK 测试版账号。", 13, MUTED, 14, false);
        setContentView(scroll);
        check();
    }

    private void check() {
        title.setTextColor(0xff8cf7c8);
        title.setText("正在核验…");
        details.setText("请等待本机处理完成。");
        retry.setEnabled(false);
        WORKER.execute(() -> {
            String result;
            try {
                result = Lab.execute(new File(getNoBackupFilesDir(), "upgrade-v1"), version, name -> getAssets().open(name));
            } catch (Exception | LinkageError error) {
                result = "停止\n无法核验旧样本或载入本机组件。请保留数据，检查安装顺序和剩余空间。";
            }
            final String[] lines = result.split("\n", 2);
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing()) return;
                title.setTextColor(lines[0].equals("停止") ? 0xffffcd90 : 0xff8cf7c8);
                title.setText(lines[0]);
                details.setText(lines.length == 2 ? lines[1] : "");
                retry.setEnabled(true);
            });
        });
    }
}
