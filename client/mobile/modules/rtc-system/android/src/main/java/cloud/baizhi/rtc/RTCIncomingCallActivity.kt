package cloud.baizhi.rtc

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/** A native incoming surface that is available before React starts, including over keyguard. */
class RTCIncomingCallActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private var uuid = ""
    private var answered = false
    private var opening = false
    private val checkCall = object : Runnable {
        override fun run() {
            val current = synchronized(RTCBridge.stateLock) {
                RTCBridge.activeCallUUID == uuid && RTCBridge.phase == "ringing"
            }
            if (!current) finish()
            else handler.postDelayed(this, 250)
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        uuid = state?.getString("callUUID") ?: ""
        answered = state?.getBoolean("answered") ?: false
        showIncoming(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        showIncoming(intent)
    }

    private fun showIncoming(incoming: Intent) {
        val next = incoming.getStringExtra("rtcCallUUID") ?: ""
        val valid = synchronized(RTCBridge.stateLock) {
            RTCBridge.restore(this)
            next.isNotEmpty() && RTCBridge.activeCallUUID == next && RTCBridge.phase == "ringing"
        }
        // A delayed PendingIntent must not replace the current call's surface.
        if (!valid) {
            val stillCurrent = synchronized(RTCBridge.stateLock) {
                uuid.isNotEmpty() && RTCBridge.activeCallUUID == uuid && RTCBridge.phase == "ringing"
            }
            if (!stillCurrent) finish()
            return
        }
        if (uuid != next) {
            answered = false
            opening = false
        }
        uuid = next
        setIntent(incoming)
        render(incoming.getStringExtra("rtcCallerName") ?: "即应来电")
        handler.removeCallbacks(checkCall)
        handler.post(checkCall)
        if (incoming.getStringExtra("rtcAction") == "answer" && !answered) accept()
    }

    private fun render(name: String) {
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(32, 32, 32, 32)
        }
        content.addView(TextView(this).apply {
            text = name
            textSize = 28f
            gravity = Gravity.CENTER
        })
        content.addView(TextView(this).apply {
            text = if (answered) "正在接听，请解锁进入通话" else "即应通话邀请"
            textSize = 18f
            gravity = Gravity.CENTER
        })
        content.addView(Button(this).apply {
            text = if (answered) "进入通话" else "接听"
            setOnClickListener { if (answered) openApplication() else accept() }
        })
        content.addView(Button(this).apply {
            text = "拒绝"
            setOnClickListener {
                synchronized(RTCBridge.stateLock) {
                    if (RTCBridge.activeCallUUID == uuid && RTCBridge.phase == "ringing") {
                        RTCBridge.action(this@RTCIncomingCallActivity, RTCBridge.activeScope, RTCBridge.activeId, "end")
                        RTCIncomingNotification.end(this@RTCIncomingCallActivity, uuid)
                    }
                }
                finish()
            }
        })
        setContentView(content)
    }

    private fun accept() {
        if (!RTCBridge.answer(this, uuid)) {
            finish()
            return
        }
        answered = true
        intent.removeExtra("rtcAction")
        render(intent.getStringExtra("rtcCallerName") ?: "即应来电")
        openApplication()
    }

    private fun openApplication() {
        if (opening) return
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard.isKeyguardLocked && Build.VERSION.SDK_INT >= 26) {
            opening = true
            val requestedUUID = uuid
            keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() {
                    if (uuid == requestedUUID) { opening = false; launchApplication() }
                }
                override fun onDismissCancelled() { if (uuid == requestedUUID) opening = false }
                override fun onDismissError() { if (uuid == requestedUUID) opening = false }
            })
        } else launchApplication()
    }

    private fun launchApplication() {
        val valid = synchronized(RTCBridge.stateLock) { RTCBridge.activeCallUUID == uuid }
        if (valid && !isFinishing && !isDestroyed) {
            packageManager.getLaunchIntentForPackage(packageName)?.let {
                startActivity(it.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP))
            }
        }
        finish()
    }

    override fun onDestroy() {
        handler.removeCallbacks(checkCall)
        super.onDestroy()
    }

    override fun onSaveInstanceState(state: Bundle) {
        state.putString("callUUID", uuid)
        state.putBoolean("answered", answered)
        super.onSaveInstanceState(state)
    }
}
