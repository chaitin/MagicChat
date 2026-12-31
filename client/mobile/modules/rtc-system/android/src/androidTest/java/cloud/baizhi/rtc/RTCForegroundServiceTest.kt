package cloud.baizhi.rtc

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.Dialog
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.test.platform.app.InstrumentationRegistry
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

// A visible test-only Activity satisfies the platform's foreground-start rule.
// No microphone or camera is opened by the Activity or the service tests.
class RTCServiceFixtureActivity : Activity(), LifecycleOwner {
    private val registry = LifecycleRegistry(this)
    override val lifecycle: Lifecycle get() = registry
    override fun onCreate(state: android.os.Bundle?) { super.onCreate(state); registry.handleLifecycleEvent(Lifecycle.Event.ON_CREATE) }
    override fun onStart() { super.onStart(); registry.handleLifecycleEvent(Lifecycle.Event.ON_START) }
    override fun onResume() { super.onResume(); registry.handleLifecycleEvent(Lifecycle.Event.ON_RESUME) }
    override fun onPause() { registry.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE); super.onPause() }
    override fun onStop() { registry.handleLifecycleEvent(Lifecycle.Event.ON_STOP); super.onStop() }
    override fun onDestroy() { registry.handleLifecycleEvent(Lifecycle.Event.ON_DESTROY); super.onDestroy() }
}

class RTCForegroundServiceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val notifications get() = context.getSystemService(NotificationManager::class.java)
    private val preferences get() = context.getSharedPreferences("rtc_system", 0)
    private var activity: Activity? = null
    private lateinit var uuid: String
    private var previousActivity: Long? = null

    private fun main(block: () -> Unit) = instrumentation.runOnMainSync {
        synchronized(RTCBridge.stateLock) { block() }
    }

    private fun eventually(label: String, check: () -> Boolean) {
        val deadline = System.nanoTime() + 5_000_000_000L
        while (System.nanoTime() < deadline) {
            if (check()) return
            Thread.sleep(25)
        }
        assertTrue(label, check())
    }

    @Suppress("DEPRECATION")
    private fun runningService() = context.getSystemService(ActivityManager::class.java)
        .getRunningServices(100)
        .singleOrNull { it.service.className == RTCCallService::class.java.name }

    private fun foreground() = runningService()?.foreground == true

    @Test fun visibleCallModalDoesNotRequireActivityWindowFocusForServiceAdmission() {
        var dialog: Dialog? = null
        try {
            main { dialog = Dialog(activity!!).apply { show() } }
            eventually("Dialog owns window focus while its Activity remains resumed") {
                dialog!!.window!!.decorView.hasWindowFocus() && !activity!!.hasWindowFocus()
            }
            assertTrue(rtcCanStartForegroundService(activity))
            assertFalse(rtcCanStartForegroundService(null))
            start()
            connectedNotification()
            assertTrue(foreground())
            main { activity!!.moveTaskToBack(true) }
            eventually("background lifecycle must still be rejected") { !rtcCanStartForegroundService(activity) }
        } finally { main { dialog?.dismiss() } }
    }

    @Before
    fun prepare() {
        assumeTrue("foreground service tests require API 33+", Build.VERSION.SDK_INT >= 33)
        instrumentation.uiAutomation.grantRuntimePermission(
            context.packageName, Manifest.permission.POST_NOTIFICATIONS,
        )
        // Permission delegation is limited to this test and is dropped after
        // stopping the service. Other tests retain their original permissions.
        instrumentation.uiAutomation.adoptShellPermissionIdentity(
            Manifest.permission.RECORD_AUDIO,
        )
        activity = instrumentation.startActivitySync(
            Intent(context, RTCServiceFixtureActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        eventually("test Activity visible") { activity?.hasWindowFocus() == true }
        uuid = UUID.randomUUID().toString()
        main {
            preferences.edit().clear().commit()
            RTCBridge.activeScope = "foreground-account"
            RTCBridge.activeId = "foreground-session"
            RTCBridge.activeCallUUID = uuid
            RTCBridge.phase = "connected"
        }
    }

    @After
    fun cleanup() {
        try {
            main {
                RTCIncomingNotification.end(context, RTCBridge.activeCallUUID)
                context.stopService(Intent(context, RTCCallService::class.java))
                preferences.edit().clear().commit()
                activity?.finish()
            }
            eventually("foreground service and notification stopped") {
                !foreground() && notifications.activeNotifications.none { it.id == 49210 }
            }
        } finally {
            instrumentation.uiAutomation.dropShellPermissionIdentity()
        }
    }

    private fun start(
        scope: String = "foreground-account",
        id: String = "foreground-session",
        callUUID: String = uuid,
    ) {
        previousActivity = runningService()?.lastActivityTime
        context.startForegroundService(
            Intent(context, RTCCallService::class.java)
                .putExtra("scope", scope)
                .putExtra("id", id)
                .putExtra("call_uuid", callUUID)
                .putExtra("video", false),
        )
    }

    private fun connectedNotification(): Notification {
        eventually("real foreground service running") { foreground() }
        eventually("ongoing call notification posted") {
            notifications.activeNotifications.any { it.id == 49210 }
        }
        return notifications.activeNotifications.single { it.id == 49210 }.notification
    }

    private fun awaitStartDelivered() {
        // The platform updates lastActivityTime when dispatching a new service
        // command. Wait for that change before draining the app's main queue.
        eventually("service start command processed") {
            val service = runningService()
            service == null || service.lastActivityTime != previousActivity
        }
        instrumentation.waitForIdleSync()
    }

    @Test
    fun connectedServiceShowsOngoingCallNotification() {
        start()
        val notification = connectedNotification()
        assertEquals(Notification.CATEGORY_CALL, notification.category)
        assertTrue(notification.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertNotNull(notification.contentIntent)
        assertEquals(1, notification.actions.size)
    }

    @Test
    fun notificationHangupStopsServiceAndPersistsScopedEnd() {
        start()
        val hangup = connectedNotification().actions.single().actionIntent
        val delivered = CountDownLatch(1)
        hangup.send(context, 0, null, { _, _, _, _, _ -> delivered.countDown() }, Handler(Looper.getMainLooper()))
        assertTrue(delivered.await(5, TimeUnit.SECONDS))
        eventually("hangup stops foreground service") { !foreground() }
        eventually("hangup removes ongoing notification") {
            notifications.activeNotifications.none { it.id == 49210 }
        }
        val event = JSONObject(preferences.getString("action", null)!!)
        assertEquals("end", event.getString("action"))
        assertEquals("foreground-account", event.getString("scope"))
        assertEquals("foreground-session", event.getString("id"))
        assertEquals(uuid, event.getString("callUUID"))
        assertEquals("", RTCBridge.activeCallUUID)
    }

    @Test
    fun remoteEndStopsForegroundServiceAndNotification() {
        start()
        connectedNotification()
        main { RTCIncomingNotification.end(context, uuid) }
        eventually("remote end stops foreground service") { !foreground() }
        eventually("remote end removes ongoing notification") {
            notifications.activeNotifications.none { it.id == 49210 }
        }
        assertFalse(preferences.contains("action"))
    }

    @Test
    fun staleAccountStartCannotStopCurrentForegroundService() {
        start()
        connectedNotification()
        start(scope = "old-account")
        awaitStartDelivered()
        assertTrue("stale account start must preserve current call service", foreground())
        assertEquals(uuid, RTCBridge.activeCallUUID)
    }

    @Test
    fun staleSessionStartCannotStopCurrentForegroundService() {
        start()
        connectedNotification()
        start(id = "old-session")
        awaitStartDelivered()
        assertTrue("stale session start must preserve current call service", foreground())
        assertEquals(uuid, RTCBridge.activeCallUUID)
    }

    @Test
    fun duplicateStartKeepsOneOngoingNotification() {
        start()
        connectedNotification()
        start()
        awaitStartDelivered()
        assertTrue(foreground())
        assertEquals(1, notifications.activeNotifications.count { it.id == 49210 })
    }

    @Test
    fun staleCallUUIDCannotStopCurrentForegroundService() {
        start()
        connectedNotification()
        start(callUUID = UUID.randomUUID().toString())
        awaitStartDelivered()
        assertTrue("old UUID must preserve current call service", foreground())
        assertEquals(uuid, RTCBridge.activeCallUUID)
    }

    @Test
    fun oldOngoingNotificationCannotHangUpReplacementCallInSameSession() {
        start()
        val old = connectedNotification().actions.single().actionIntent
        main {
            RTCBridge.activeCallUUID = UUID.randomUUID().toString()
            uuid = RTCBridge.activeCallUUID
        }
        start()
        awaitStartDelivered()
        val delivered = CountDownLatch(1)
        old.send(context, 0, null, { _, _, _, _, _ -> delivered.countDown() }, Handler(Looper.getMainLooper()))
        assertTrue(delivered.await(5, TimeUnit.SECONDS))
        assertTrue("old ongoing notification must not hang up replacement", foreground())
        assertEquals(uuid, RTCBridge.activeCallUUID)
        assertFalse(preferences.contains("action"))
    }
}
