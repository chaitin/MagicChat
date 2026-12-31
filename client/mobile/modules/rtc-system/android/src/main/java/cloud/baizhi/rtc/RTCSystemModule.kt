package cloud.baizhi.rtc

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import org.json.JSONObject
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner

// A React Native Modal owns a Dialog window, so the visible resumed Activity
// may legitimately have no window focus when the call becomes connected.
internal fun rtcCanStartForegroundService(activity: Activity?): Boolean =
    activity != null && !activity.isFinishing && !activity.isDestroyed &&
        (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true

internal object RTCBridge {
    val stateLock = Any()
    var activeScope = ""
    var activeId = ""
    var activeCallUUID = ""
    var phase = ""
    var pushGrant = ""
    var pushRoute = ""
    var pushExpires = 0L
    private var deadlineUUID = ""
    private var ringingExpires = 0L

    fun validIncoming(data: JSONObject, now: Long = System.currentTimeMillis()): Boolean {
        val uuid = data.optString("call_uuid")
        val canonical = runCatching { java.util.UUID.fromString(uuid).toString() }.getOrNull()
        return canonical?.equals(uuid, ignoreCase = true) == true &&
            data.optString("event") == "rtc.invitation.created" &&
            data.optString("grant_id").isNotEmpty() &&
            data.optString("route_token").length >= 32 &&
            // Allow a modest server/device clock offset at admission. The
            // local ringing deadline below remains capped at thirty seconds.
            data.optLong("call_expires_at") > now && data.optLong("call_expires_at") <= now + 35000
    }

    fun armIncomingDeadline(context: Context, uuid: String, expires: Long) {
        val now = System.currentTimeMillis()
        val deadline = minOf(expires, now + 30000,
            if (deadlineUUID == uuid && ringingExpires > 0) ringingExpires else Long.MAX_VALUE)
        deadlineUUID = uuid
        ringingExpires = deadline
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            synchronized(stateLock) {
                if (activeCallUUID == uuid && phase == "ringing" &&
                    deadlineUUID == uuid && ringingExpires == deadline)
                    RTCIncomingNotification.end(context, uuid)
            }
        }, (deadline - now).coerceAtLeast(1))
    }

    fun clearIncomingDeadline() {
        deadlineUUID = ""
        ringingExpires = 0
    }

    fun restore(context: Context) {
        synchronized(stateLock) {
            if (activeCallUUID.isNotEmpty()) return
            val prefs = context.getSharedPreferences("rtc_system", 0)
            val raw = prefs.getString("incoming", null) ?: return
            val data = runCatching { JSONObject(raw) }.getOrNull()
            if (data == null || !validIncoming(data)) {
                prefs.edit().remove("incoming").apply()
                context.getSystemService(NotificationManager::class.java).cancel(49211)
                return
            }
            activeScope = ""
            activeId = data.optString("call_uuid")
            activeCallUUID = activeId
            phase = "ringing"
            pushGrant = data.optString("grant_id")
            pushRoute = data.optString("route_token")
            pushExpires = data.optLong("call_expires_at")
            armIncomingDeadline(context, activeCallUUID, pushExpires)
        }
    }

    var listener: ((Map<String, String>) -> Unit)? = null

    fun clearGrant(context: Context, grant: String) {
        if (grant.isEmpty()) return
        synchronized(stateLock) {
            restore(context)
            val prefs = context.getSharedPreferences("rtc_system", 0)
            val incoming = runCatching { JSONObject(prefs.getString("incoming", null) ?: "") }.getOrNull()
            val storedGrant = incoming?.optString("grant_id") == grant
            if (pushGrant == grant || (storedGrant && phase == "ringing" &&
                    incoming?.optString("call_uuid") == activeCallUUID))
                RTCIncomingNotification.end(context, activeCallUUID)
            else if (storedGrant) prefs.edit().remove("incoming").apply()
            val action = runCatching { JSONObject(prefs.getString("action", null) ?: "") }.getOrNull()
            if (action?.optString("grantId") == grant) prefs.edit().remove("action").apply()
        }
    }

    fun discardIncomingRecovery(context: Context, uuid: String) {
        synchronized(stateLock) {
            if (activeCallUUID != uuid || phase == "ringing") return
            // Business acceptance has replaced the cold-push route. A process
            // restart or duplicate push must not turn it back into ringing.
            context.getSharedPreferences("rtc_system", 0).edit()
                .remove("incoming")
                .putLong("cancelled_$uuid", System.currentTimeMillis() + 30000)
                .apply()
            clearIncomingDeadline()
        }
    }

    fun consumeAction(context: Context, eventId: String) {
        synchronized(stateLock) {
            val prefs = context.getSharedPreferences("rtc_system", 0)
            val action = runCatching { JSONObject(prefs.getString("action", null) ?: "") }.getOrNull()
            if (action?.optString("eventId") == eventId) prefs.edit().remove("action").apply()
        }
    }

    fun endScopedCall(context: Context, scope: String, id: String, uuid: String) {
        synchronized(stateLock) {
            if (activeScope == scope && activeId == id && activeCallUUID == uuid)
                RTCIncomingNotification.end(context, uuid)
        }
    }

    fun handleAnswerIntent(context: Context?, intent: Intent?) {
        // The foreground callback can precede ReactContext creation. Keep the
        // Activity intent intact so the next lifecycle callback can retry it.
        if (context == null) return
        if (intent?.getStringExtra("rtcAction") != "answer") return
        val uuid = intent.getStringExtra("rtcCallUUID") ?: return
        intent.removeExtra("rtcAction")
        answer(context, uuid)
    }

    fun answer(context: Context, uuid: String): Boolean = synchronized(stateLock) {
        restore(context)
        if (activeCallUUID != uuid || phase != "ringing") return@synchronized false
        val expires = if (deadlineUUID == uuid) ringingExpires else pushExpires
        if (expires > 0 && expires <= System.currentTimeMillis()) {
            RTCIncomingNotification.end(context, uuid)
            return@synchronized false
        }
        action(context, activeScope, activeId, "answer")
        context.getSystemService(NotificationManager::class.java).cancel(49211)
        // Keep the original deadline until JS confirms business acceptance.
        true
    }

    fun action(context: Context, scope: String, id: String, action: String) {
        val event =
            JSONObject()
                .put("scope", scope)
                .put("id", id)
                .put("action", action)
                .put("eventId", java.util.UUID.randomUUID().toString())
        event.put("callUUID", activeCallUUID)
        if (scope.isEmpty() && pushGrant.isNotEmpty()) {
            event.put("grantId", pushGrant)
            event.put("routeToken", pushRoute)
            event.put("expiresAt", pushExpires.toString())
        }
        context
            .getSharedPreferences("rtc_system", 0)
            .edit()
            .putString("action", event.toString())
            .apply()
        listener?.invoke(event.keys().asSequence().associateWith { event.optString(it) })
    }
}

class RTCCallActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: return
        val scope = intent.getStringExtra("scope") ?: return
        synchronized(RTCBridge.stateLock) {
            RTCBridge.restore(context)
            if (RTCBridge.activeCallUUID != intent.getStringExtra("call_uuid")) return
            RTCBridge.action(
                context,
                RTCBridge.activeScope,
                RTCBridge.activeId,
                intent.getStringExtra("action") ?: "end",
            )
            RTCIncomingNotification.end(context, RTCBridge.activeCallUUID)
        }
    }
}

class RTCCallService : Service() {
    private data class Owner(val scope: String, val id: String, val uuid: String)
    private var foregroundOwner: Owner? = null
    private var runtimeTask: Pair<HeadlessJsTaskContext, Int>? = null
    private var callWakeLock: PowerManager.WakeLock? = null

    @android.annotation.SuppressLint("WakelockTimeout") // Released with the foreground call service.
    private fun keepCallRuntimeActive() {
        if (runtimeTask != null) return
        val react = (application as? ReactApplication)?.reactHost?.currentReactContext ?: return
        val tasks = HeadlessJsTaskContext.getInstance(react)
        // React Native otherwise pauses its timers when the Activity enters PiP.
        // Keep only the ongoing call alive; onDestroy releases both leases.
        val task = tasks.startTask(HeadlessJsTaskConfig("MagicChatOngoingCall", Arguments.createMap(), 0, true))
        runtimeTask = tasks to task
        callWakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MagicChat:OngoingCall")
            .apply { acquire() }
    }

    override fun onDestroy() {
        runtimeTask?.let { (tasks, id) -> if (tasks.isTaskRunning(id)) tasks.finishTask(id) }
        runtimeTask = null
        callWakeLock?.let { if (it.isHeld) it.release() }
        callWakeLock = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return synchronized(RTCBridge.stateLock) { startCall(intent, startId) }
    }

    private fun currentOwner() =
        Owner(RTCBridge.activeScope, RTCBridge.activeId, RTCBridge.activeCallUUID)

    private fun ignoreStart(startId: Int): Int {
        // Commands from a previous account or call can arrive after the current
        // service is already foreground. They must not stop its notification or
        // microphone foreground capability.
        if (foregroundOwner != currentOwner() || RTCBridge.activeCallUUID.isEmpty())
            stopSelf(startId)
        return START_NOT_STICKY
    }

    private fun startCall(intent: Intent?, startId: Int): Int {
        if (intent == null) {
            return ignoreStart(startId)
        }
        val id =
            intent.getStringExtra("id")
                ?: return ignoreStart(startId)
        val scope =
            intent.getStringExtra("scope")
                ?: return ignoreStart(startId)
        val uuid = intent.getStringExtra("call_uuid") ?: return ignoreStart(startId)
        val owner = Owner(scope, id, uuid)
        if (uuid.isEmpty() || owner != currentOwner()) return ignoreStart(startId)
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel("rtc_ongoing", "通话中", NotificationManager.IMPORTANCE_LOW)
        )
        val launch =
            packageManager
                .getLaunchIntentForPackage(packageName)
                ?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val open =
            launch?.let {
                PendingIntent.getActivity(
                    this,
                    0,
                    it,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
            }
        val endIntent =
            Intent(this, RTCCallActionReceiver::class.java)
                .putExtra("scope", scope)
                .putExtra("id", id)
                .putExtra("call_uuid", uuid)
                .setData(android.net.Uri.parse("magicchat://rtc/$uuid/ongoing-end"))
        val end =
            PendingIntent.getBroadcast(
                this,
                0,
                endIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        val notification =
            Notification.Builder(this, "rtc_ongoing")
                .setContentTitle("即应通话中")
                .setContentText("点击返回通话")
                .setSmallIcon(android.R.drawable.sym_call_incoming)
                .setOngoing(true)
                .setCategory(Notification.CATEGORY_CALL)
                .setContentIntent(open)
                .addAction(Notification.Action.Builder(null, "挂断", end).build())
                .build()
        val video = intent.getBooleanExtra("video", false)
        if (Build.VERSION.SDK_INT >= 29) {
            var types =
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
            if (video) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
            startForeground(49210, notification, types)
        } else startForeground(49210, notification)
        foregroundOwner = owner
        keepCallRuntimeActive()
        return START_NOT_STICKY
    }
}

class RTCSystemModule : Module() {
    private val stateLock = RTCBridge.stateLock
    private val pictureInPicture = RTCPictureInPicture { sendEvent("onPictureInPicture", it) }

    private fun handleIntent(intent: Intent?) {
        pictureInPicture.handleIntent(intent)
        RTCBridge.handleAnswerIntent(appContext.reactContext, intent)
    }

    override fun definition() = ModuleDefinition {
        Name("MagicChatRTCSystem")
        Events("onCallAction", "onPictureInPicture")
        OnCreate { RTCBridge.listener = { sendEvent("onCallAction", it) } }
        OnDestroy { RTCBridge.listener = null; android.os.Handler(android.os.Looper.getMainLooper()).post { pictureInPicture.close() } }
        OnUserLeavesActivity { pictureInPicture.onUserLeave() }
        AsyncFunction("configurePictureInPictureAsync") { scope: String, enabled: Boolean, audio: Boolean ->
            pictureInPicture.configure(appContext.currentActivity, scope, enabled, audio)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("enterPictureInPictureAsync") { scope: String, promise: Promise ->
            pictureInPicture.enter(scope) { promise.resolve(it) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("isPictureInPictureAsync") { pictureInPicture.active() }.runOnQueue(Queues.MAIN)
        AsyncFunction("requestDesktopAudioDockPermissionAsync") { promise: Promise ->
            pictureInPicture.requestCompactPermission(appContext.currentActivity) { promise.resolve(it) }
        }.runOnQueue(Queues.MAIN)
        OnNewIntent { intent -> handleIntent(intent) }
        OnActivityEntersForeground {
            pictureInPicture.onForeground()
            handleIntent(appContext.currentActivity?.intent)
        }
        AsyncFunction("syncAsync") {
            scope: String,
            id: String,
            name: String,
            phase: String,
            video: Boolean,
            expires: Double,
            callUUID: String ->
            synchronized(stateLock) {
                val context = appContext.reactContext ?: return@AsyncFunction false
                val manager = context.getSystemService(NotificationManager::class.java)
                if (phase == "ended") {
                    RTCBridge.endScopedCall(context, scope, id, callUUID)
                    return@AsyncFunction true
                }
                RTCBridge.activeScope = scope
                RTCBridge.activeId = id
                RTCBridge.activeCallUUID = callUUID
                RTCBridge.pushGrant = ""
                RTCBridge.pushRoute = ""
                RTCBridge.pushExpires = 0L
                RTCBridge.phase = phase
                if (phase != "ringing") RTCBridge.discardIncomingRecovery(context, callUUID)
                RTCTelecom.sync(context, callUUID, name, phase, expires)
                if (phase == "ringing") {
                    RTCIncomingNotification.show(context, name, expires)
                    return@AsyncFunction true
                }
                manager.cancel(49211)
                if (phase != "connected") return@AsyncFunction true
                if (
                    context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                        PackageManager.PERMISSION_GRANTED
                )
                    return@AsyncFunction false
                // A microphone foreground service must be started from the visible app.
                if (!rtcCanStartForegroundService(appContext.currentActivity)) return@AsyncFunction false
                val intent =
                    Intent(context, RTCCallService::class.java)
                        .putExtra("scope", scope)
                        .putExtra("id", id)
                        .putExtra("call_uuid", callUUID)
                        .putExtra(
                            "video",
                            video &&
                                context.checkSelfPermission(Manifest.permission.CAMERA) ==
                                    PackageManager.PERMISSION_GRANTED,
                        )
                context.startForegroundService(intent)
                true
            }
        }
        AsyncFunction("clearAsync") { scope: String ->
            synchronized(stateLock) {
                appContext.reactContext?.let {
                    if (RTCBridge.activeScope == scope) {
                        RTCIncomingNotification.end(it, RTCBridge.activeCallUUID)
                    }
                    val prefs = it.getSharedPreferences("rtc_system", 0)
                    val raw = prefs.getString("action", null)
                    if (raw != null && JSONObject(raw).optString("scope") == scope)
                        prefs.edit().remove("action").apply()
                }
            }
            Unit
        }
        AsyncFunction("clearGrantAsync") { grant: String ->
            appContext.reactContext?.let { RTCBridge.clearGrant(it, grant) }
            Unit
        }
        AsyncFunction("endCallAsync") { uuid: String ->
            synchronized(stateLock) {
                appContext.reactContext?.let { RTCIncomingNotification.end(it, uuid) }
            }
            Unit
        }
        AsyncFunction("setSpeakerAsync") { enabled: Boolean, promise: Promise ->
            RTCTelecom.speaker(enabled) { promise.resolve(it) }
        }
        AsyncFunction("getPendingActionAsync") {
            val raw =
                appContext.reactContext
                    ?.getSharedPreferences("rtc_system", 0)
                    ?.getString("action", null)
            if (raw == null) null
            else
                JSONObject(raw).let { v -> v.keys().asSequence().associateWith { v.optString(it) } }
        }
        AsyncFunction("consumeActionAsync") { eventId: String ->
            appContext.reactContext?.let { RTCBridge.consumeAction(it, eventId) }
        }
    }
}
