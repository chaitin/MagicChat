package cloud.baizhi.rtc

import android.app.Activity
import android.app.PictureInPictureParams
import android.app.PendingIntent
import android.app.RemoteAction
import android.content.Intent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import android.net.Uri
import android.provider.Settings
import android.graphics.drawable.Icon
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.graphics.Rect
import android.util.Rational
import androidx.activity.ComponentActivity
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.util.Consumer
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle

/** Video uses system PiP; audio can additionally use a small desktop dock. */
internal class RTCPictureInPicture(private val emit: (Map<String, Any>) -> Unit) {
    private var activity: ComponentActivity? = null
    private var scope = ""
    private var enabled = false
    private var audio = false
    private var requestedPresentation: String? = null
    private var desktopDock: RTCDesktopAudioDock? = null
    private var permissionResult: ((Boolean) -> Unit)? = null
    private var permissionHost: Activity? = null
    private val main = Handler(Looper.getMainLooper())
    private val pendingEntries = mutableListOf<(Boolean) -> Unit>()
    private var entryTimeout: Runnable? = null
    private fun finishEntry(started: Boolean) {
        entryTimeout?.let(main::removeCallbacks)
        entryTimeout = null
        val pending = pendingEntries.toList()
        pendingEntries.clear()
        pending.forEach { it(started) }
    }
    private val compactReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.getStringExtra("meetingPiPScope") == scope) compact()
        }
    }
    private val listener = Consumer<PictureInPictureModeChangedInfo> { info ->
        val event = mutableMapOf<String, Any>("scope" to scope, "active" to info.isInPictureInPictureMode)
        if (!info.isInPictureInPictureMode) {
            if (!enabled) event["restore"] = false
            requestedPresentation?.let { event["presentation"] = it }
            if (enabled && requestedPresentation == null &&
                activity?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == true) {
                event["restore"] = true
                event["presentation"] = "fullScreen"
            }
            requestedPresentation = null
        }
        emit(event)
        if (info.isInPictureInPictureMode) finishEntry(enabled)
    }

    fun configure(current: Activity?, owner: String, allow: Boolean, audioOnly: Boolean = false): Boolean {
        if (!allow && owner != scope) return false
        val host = current as? ComponentActivity ?: return false
        if (Build.VERSION.SDK_INT < 26 || !host.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return false
        if (activity !== host || scope != owner || !allow) finishEntry(false)
        if (activity !== host) {
            activity?.let {
                it.removeOnPictureInPictureModeChangedListener(listener)
                it.unregisterReceiver(compactReceiver)
            }
            desktopDock?.hide()
            host.addOnPictureInPictureModeChangedListener(listener)
            ContextCompat.registerReceiver(host, compactReceiver,
                IntentFilter("${host.packageName}.meeting.pip.compact"), ContextCompat.RECEIVER_NOT_EXPORTED)
            activity = host
            desktopDock = RTCDesktopAudioDock(host) {
                host.startActivity(Intent(host, host.javaClass)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra("meetingPiPScope", scope)
                    .putExtra("meetingPiPPresentation", "fullScreen"))
            }
        }
        if (scope != owner || !allow || !audioOnly) desktopDock?.hide()
        scope = owner
        enabled = allow
        audio = audioOnly
        if (!allow) requestedPresentation = null
        host.setPictureInPictureParams(params())
        if (!allow && host.isInPictureInPictureMode) host.moveTaskToBack(true)
        return true
    }

    private fun params(): PictureInPictureParams {
        val builder = PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9))
        activity?.window?.decorView?.let { view ->
            val bounds = Rect()
            if (view.getGlobalVisibleRect(bounds)) builder.setSourceRectHint(bounds)
        }
        if (enabled && desktopDock?.visible != true) {
            val actions = mutableListOf<RemoteAction>()
            if (audio && activity?.let { Settings.canDrawOverlays(it) } == true)
                action("compact", R.drawable.rtc_pip_compact, "收起为通话条")?.let(actions::add)
            builder.setActions(actions)
        } else builder.setActions(emptyList())
        if (Build.VERSION.SDK_INT >= 31) builder.setAutoEnterEnabled(enabled && desktopDock?.visible != true).setSeamlessResizeEnabled(false)
        return builder.build()
    }

    // Compact is a broadcast: it must never bring the main task to the front.
    // Android supplies the standard full-screen action itself.
    private fun action(presentation: String, icon: Int, label: String): RemoteAction? {
        val host = activity ?: return null
        val intent = Intent("${host.packageName}.meeting.pip.$presentation")
            .setPackage(host.packageName)
            .putExtra("meetingPiPScope", scope)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pending = PendingIntent.getBroadcast(host, presentation.hashCode(), intent, flags)
        return RemoteAction(Icon.createWithResource(host, icon), label, label, pending)
    }

    fun handleIntent(intent: Intent?) {
        val presentation = intent?.getStringExtra("meetingPiPPresentation") ?: return
        val owner = intent.getStringExtra("meetingPiPScope")
        intent.removeExtra("meetingPiPPresentation")
        intent.removeExtra("meetingPiPScope")
        if (!enabled || owner != scope || presentation != "fullScreen") return
        desktopDock?.hide()
        activity?.setPictureInPictureParams(params())
        requestedPresentation = if (active()) presentation else null
        emit(mapOf("scope" to scope, "active" to false, "restore" to true, "presentation" to presentation))
    }

    private fun compact() {
        val host = activity ?: return
        if (!enabled || !audio || host.isFinishing || host.isDestroyed || desktopDock?.show() != true) return
        requestedPresentation = if (active()) "compact" else null
        host.setPictureInPictureParams(params())
        emit(mapOf("scope" to scope, "active" to false, "restore" to false, "presentation" to "compact"))
        // Moving a pinned task back removes its system PiP surface and retains
        // the Activity and call. The launcher/previous app stays in front.
        host.moveTaskToBack(true)
    }

    fun requestCompactPermission(host: Activity?, done: (Boolean) -> Unit) {
        if (host == null || host.isFinishing || host.isDestroyed || Build.VERSION.SDK_INT < 26) { done(false); return }
        if (Settings.canDrawOverlays(host)) { done(true); return }
        if (permissionResult != null) { done(false); return }
        permissionHost = host
        permissionResult = done
        runCatching { host.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${host.packageName}"))) }
            .onFailure { permissionResult = null; permissionHost = null; done(false) }
    }

    fun onForeground() {
        val host = permissionHost
        val done = permissionResult
        permissionResult = null
        permissionHost = null
        if (done != null) done(host?.let { Settings.canDrawOverlays(it) } == true)
        if (desktopDock?.visible == true) {
            desktopDock?.hide()
        }
        activity?.setPictureInPictureParams(params())
    }

    private fun requestEntry(owner: String): Boolean {
        val host = activity ?: return false
        if (!enabled || owner != scope || host.isFinishing || host.isDestroyed) return false
        return host.isInPictureInPictureMode || runCatching { host.enterPictureInPictureMode(params()) }.getOrDefault(false)
    }

    fun enter(owner: String, done: (Boolean) -> Unit) {
        val host = activity
        if (host == null || !enabled || owner != scope || host.isFinishing || host.isDestroyed) { done(false); return }
        if (pendingEntries.isNotEmpty()) { pendingEntries.add(done); return }
        if (active()) { done(true); return }
        pendingEntries.add(done)
        val timeout = Runnable { finishEntry(enabled && scope == owner && active()) }
        entryTimeout = timeout
        main.postDelayed(timeout, 5000)
        // Android's Boolean is admission, not completion. Keep the promise
        // pending until the Activity's actual PiP callback arrives.
        val accepted = requestEntry(owner)
        if (!accepted && !active()) finishEntry(false)
    }

    fun onUserLeave() {
        if (!enabled || desktopDock?.visible == true) return
        activity?.setPictureInPictureParams(params())
        // Prepare the existing video surface before Android's shrink animation,
        // rather than briefly exposing the meeting page during the transition.
        emit(mapOf("scope" to scope, "active" to true))
        if (Build.VERSION.SDK_INT < 31) requestEntry(scope)
        val owner = scope
        activity?.window?.decorView?.postDelayed({
            if (enabled && scope == owner && !active()) emit(mapOf("scope" to owner, "active" to false, "restore" to false))
        }, 5000)
    }

    fun active() = activity?.isInPictureInPictureMode == true

    fun close() {
        finishEntry(false)
        permissionResult?.invoke(false)
        permissionResult = null
        permissionHost = null
        enabled = false
        requestedPresentation = null
        desktopDock?.hide()
        desktopDock = null
        activity?.let { host ->
            if (Build.VERSION.SDK_INT >= 26) host.setPictureInPictureParams(params())
            host.removeOnPictureInPictureModeChangedListener(listener)
            host.unregisterReceiver(compactReceiver)
        }
        activity = null
    }
}
