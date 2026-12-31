package cloud.baizhi.rtc

import android.app.Activity
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.WindowInsets
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.hypot
import kotlin.math.roundToInt

/** A small audio-only desktop surface. Media stays with the existing call service. */
internal class RTCDesktopAudioDock(private val host: Activity, private val restore: () -> Unit) {
    private val manager = host.getSystemService(WindowManager::class.java)
    private var view: View? = null
    val visible get() = view != null

    fun show(): Boolean {
        if (visible) return true
        if (!Settings.canDrawOverlays(host)) return false
        val density = host.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).roundToInt()
        // Activity display metrics shrink to the PiP window. The desktop dock
        // must be positioned against the display, not that miniature viewport.
        val bounds = if (Build.VERSION.SDK_INT >= 30) {
            val metrics = manager.maximumWindowMetrics
            val bars = metrics.windowInsets.getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            android.graphics.Rect(0, 0, metrics.bounds.width() - bars.left - bars.right,
                metrics.bounds.height() - bars.top - bars.bottom)
        } else {
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            manager.defaultDisplay.getRealMetrics(metrics)
            android.graphics.Rect(0, 0, metrics.widthPixels, metrics.heightPixels - dp(48))
        }
        val params = WindowManager.LayoutParams(
            dp(176), dp(48), WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (bounds.width() - width - dp(12)).coerceAtLeast(0)
            y = (bounds.height() - height - dp(96)).coerceAtLeast(0)
            title = "MagicChat 语音悬浮窗"
        }
        val dock = LinearLayout(host).apply {
            gravity = Gravity.CENTER
            orientation = LinearLayout.HORIZONTAL
            elevation = dp(8).toFloat()
            background = GradientDrawable().apply { setColor(Color.rgb(32, 32, 32)); cornerRadius = dp(24).toFloat() }
            setPadding(dp(16), 0, dp(16), 0)
            contentDescription = "返回通话"
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            isClickable = true
            isFocusable = true
            addView(TextView(host).apply { text = "●"; setTextColor(Color.rgb(22, 163, 106)); textSize = 14f })
            addView(TextView(host).apply {
                text = "返回通话"; setTextColor(Color.WHITE); textSize = 14f
                setPadding(dp(10), 0, 0, 0)
            })
            setOnClickListener { restore() }
        }
        var downX = 0f
        var downY = 0f
        var originX = 0
        var originY = 0
        var dragging = false
        val slop = ViewConfiguration.get(host).scaledTouchSlop
        dock.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX; downY = event.rawY
                    originX = params.x; originY = params.y; dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX; val dy = event.rawY - downY
                    if (hypot(dx, dy) > slop) dragging = true
                    if (dragging) {
                        params.x = (originX + dx.roundToInt()).coerceIn(0, (bounds.width() - params.width).coerceAtLeast(0))
                        params.y = (originY + dy.roundToInt()).coerceIn(0, (bounds.height() - params.height).coerceAtLeast(0))
                        if (visible) manager.updateViewLayout(dock, params)
                    }
                    true
                }
                MotionEvent.ACTION_UP -> { if (!dragging) dock.performClick(); true }
                MotionEvent.ACTION_CANCEL -> { dragging = false; true }
                else -> false
            }
        }
        return runCatching { manager.addView(dock, params); view = dock; true }.getOrDefault(false)
    }

    fun hide() {
        view?.let { runCatching { manager.removeViewImmediate(it) } }
        view = null
    }
}

