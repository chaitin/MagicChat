package cloud.baizhi.rtc

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Intent
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.os.Build
import android.telecom.Connection
import android.telephony.TelephonyManager
import android.widget.Button
import android.view.View
import android.view.ViewGroup
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Emulator-only system scenarios, run through tests/android/rtc-runtime.mjs.
 * No media device is opened. These assertions concern the actual Android
 * keyguard, idle mode, telephony, production receivers, Telecom and service. */
class RTCPlatformRuntimeTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val power get() = context.getSystemService(PowerManager::class.java)
    private val keyguard get() = context.getSystemService(KeyguardManager::class.java)
    private val notifications get() = context.getSystemService(NotificationManager::class.java)
    private val nonce = InstrumentationRegistry.getArguments().getString("rtcRuntimeNonce", "")
    private var activity: Activity? = null
    private var oldLockDisabled: String? = null
    private var prepared = false
    private val uuid = UUID.randomUUID().toString()

    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command))
            .bufferedReader().use { it.readText().trim() }

    private fun main(block: () -> Unit) = instrumentation.runOnMainSync {
        synchronized(RTCBridge.stateLock) { block() }
    }

    private fun eventually(label: String, check: () -> Boolean) {
        val deadline = System.nanoTime() + 15_000_000_000L
        while (System.nanoTime() < deadline) {
            if (check()) return
            Thread.sleep(50)
        }
        assertTrue(label, check())
    }

    @Suppress("DEPRECATION")
    private fun foreground() = context.getSystemService(ActivityManager::class.java)
        .getRunningServices(100).any { it.service.className == RTCCallService::class.java.name && it.foreground }

    private fun ongoing() = notifications.activeNotifications.any { it.id == 49210 }

    @Before
    fun prepare() {
        assumeTrue("use pnpm test:rtc:android:runtime on an emulator", nonce.isNotEmpty())
        assertEquals("runtime runner is restricted to emulator", "1", shell("getprop ro.kernel.qemu"))
        prepared = true
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        instrumentation.uiAutomation.adoptShellPermissionIdentity(Manifest.permission.RECORD_AUDIO, Manifest.permission.READ_PHONE_STATE)
        oldLockDisabled = shell("locksettings get-disabled")
        shell("locksettings set-disabled false")
        shell("input keyevent 224")
        shell("wm dismiss-keyguard")
        // Only this disposable test APK is affected; reset at the end of each case.
        if (Build.VERSION.SDK_INT >= 34)
            shell("appops set ${context.packageName} USE_FULL_SCREEN_INTENT ignore")
        activity = instrumentation.startActivitySync(
            Intent(context, RTCServiceFixtureActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        eventually("fixture Activity visible") { activity?.hasWindowFocus() == true }
        main {
            RTCBridge.activeScope = "runtime-account"
            RTCBridge.activeId = "runtime-session"
            RTCBridge.activeCallUUID = uuid
            RTCBridge.phase = "connected"
        }
    }

    @After
    fun cleanup() {
        if (!prepared) return
        try {
            shell("cmd deviceidle unforce")
            shell("dumpsys battery reset")
            shell("input keyevent 224")
            shell("wm dismiss-keyguard")
            oldLockDisabled?.takeIf { it == "true" || it == "false" }?.let { shell("locksettings set-disabled $it") }
            if (Build.VERSION.SDK_INT >= 34)
                shell("appops set ${context.packageName} USE_FULL_SCREEN_INTENT default")
            main {
                RTCIncomingNotification.end(context, RTCBridge.activeCallUUID)
                context.stopService(Intent(context, RTCCallService::class.java))
                context.getSharedPreferences("rtc_system", 0).edit().clear().commit()
                notifications.cancelAll()
                activity?.finish()
            }
            eventually("service and ongoing notification cleaned") { !foreground() && !ongoing() }
        } finally {
            instrumentation.uiAutomation.dropShellPermissionIdentity()
        }
    }

    private fun start() {
        context.startForegroundService(Intent(context, RTCCallService::class.java)
            .putExtra("scope", "runtime-account").putExtra("id", "runtime-session")
            .putExtra("call_uuid", uuid).putExtra("video", false))
        eventually("production foreground service running") { foreground() && ongoing() }
    }

    private fun sleepAndLock() {
        shell("input keyevent 223")
        eventually("screen off and actual keyguard locked") { !power.isInteractive && keyguard.isKeyguardLocked }
    }

    private fun forceIdle() {
        shell("dumpsys battery unplug")
        sleepAndLock()
        val result = shell("cmd deviceidle force-idle deep")
        eventually("forced deep idle: $result") { power.isDeviceIdleMode }
    }

    @Test fun foregroundCallSurvivesBackgroundAndReturnsToActivity() {
        start()
        main { activity!!.moveTaskToBack(true) }
        eventually("Activity backgrounded") { activity?.hasWindowFocus() == false }
        assertTrue(foreground() && ongoing())
        context.startActivity(Intent(context, RTCServiceFixtureActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
        eventually("Activity returned") { activity?.hasWindowFocus() == true }
        assertEquals(uuid, RTCBridge.activeCallUUID)
        assertTrue(foreground() && ongoing())
    }

    @Test fun foregroundCallSurvivesScreenLockAndUnlock() {
        start()
        sleepAndLock()
        assertTrue(foreground() && ongoing())
        assertEquals(uuid, RTCBridge.activeCallUUID)
        shell("input keyevent 224")
        shell("wm dismiss-keyguard")
        eventually("screen awake and keyguard dismissed") { power.isInteractive && !keyguard.isKeyguardLocked }
        assertTrue(foreground() && ongoing())
    }

    @Test fun foregroundCallSurvivesForcedDeepIdleAndRecovery() {
        start()
        forceIdle()
        assertTrue(power.isDeviceIdleMode)
        assertTrue(foreground() && ongoing())
        shell("cmd deviceidle unforce")
        shell("input keyevent 224")
        shell("wm dismiss-keyguard")
        eventually("deep idle exited") { !power.isDeviceIdleMode }
        assertTrue(foreground() && ongoing())
        assertEquals(uuid, RTCBridge.activeCallUUID)
    }

    private fun deliverIncomingInBackground(idle: Boolean) {
        main { RTCIncomingNotification.end(context, uuid); activity!!.moveTaskToBack(true) }
        if (idle) forceIdle() else sleepAndLock()
        val invitation = UUID.randomUUID().toString()
        val payload = JSONObject().put("event", "rtc.invitation.created")
            .put("call_uuid", invitation).put("event_id", UUID.randomUUID().toString())
            .put("grant_id", "runtime-grant").put("route_token", "runtime-opaque-route-with-more-than-32-characters")
            .put("call_expires_at", System.currentTimeMillis() + 10000)
        context.sendBroadcast(Intent(context, RTCIncomingPushReceiver::class.java).putExtra("payload", payload.toString()))
        eventually("same-UID broadcast creates real incoming notification") {
            RTCBridge.activeCallUUID == invitation && notifications.activeNotifications.any { it.id == 49211 }
        }
        assertFalse("incoming push must not start microphone service", foreground())
        if (idle) assertTrue(power.isDeviceIdleMode)
        assertTrue(keyguard.isKeyguardLocked)
        payload.put("event", "rtc.invitation.cancelled")
        context.sendBroadcast(Intent(context, RTCIncomingPushReceiver::class.java).putExtra("payload", payload.toString()))
        eventually("cancel broadcast cleans locked incoming UI") {
            RTCBridge.activeCallUUID.isEmpty() && notifications.activeNotifications.none { it.id == 49211 }
        }
    }

    @Test fun incomingAndCancelBroadcastsWorkWhileLocked() = deliverIncomingInBackground(false)
    @Test fun incomingAndCancelBroadcastsWorkDuringDeepIdle() = deliverIncomingInBackground(true)

    @Test fun fullScreenIncomingWakesDisplayAndCanBeRejectedWithoutUnlocking() {
        if (Build.VERSION.SDK_INT >= 34)
            shell("appops set ${context.packageName} USE_FULL_SCREEN_INTENT allow")
        main { RTCIncomingNotification.end(context, uuid); activity!!.moveTaskToBack(true) }
        sleepAndLock()
        val callUUID = UUID.randomUUID().toString()
        val payload = JSONObject().put("event", "rtc.invitation.created")
            .put("call_uuid", callUUID).put("event_id", UUID.randomUUID().toString())
            .put("grant_id", "runtime-grant").put("route_token", "runtime-opaque-route-with-more-than-32-characters")
            .put("call_expires_at", System.currentTimeMillis() + 30000)
        val monitor = instrumentation.addMonitor(RTCIncomingCallActivity::class.java.name, null, false)
        var incoming: Activity? = null
        try {
            context.sendBroadcast(Intent(context, RTCIncomingPushReceiver::class.java).putExtra("payload", payload.toString()))
            incoming = instrumentation.waitForMonitorWithTimeout(monitor, 10000)
            assertTrue("system full-screen intent must launch production call Activity", incoming is RTCIncomingCallActivity)
            eventually("incoming wakes screen and receives focus above keyguard") {
                power.isInteractive && incoming!!.hasWindowFocus()
            }
            assertTrue("incoming presentation must not unlock device", keyguard.isKeyguardLocked)
            assertFalse("ringing must not start microphone service", foreground())
            fun reject(view: View): Button? {
                if (view is Button && view.text == "拒绝") return view
                if (view is ViewGroup) for (index in 0 until view.childCount) {
                    reject(view.getChildAt(index))?.let { return it }
                }
                return null
            }
            main { checkNotNull(reject(incoming!!.window.decorView)).performClick() }
            eventually("locked rejection closes call and native surface") {
                RTCBridge.activeCallUUID.isEmpty() && (incoming!!.isFinishing || incoming!!.isDestroyed)
            }
            assertTrue("rejecting call must not require unlock", keyguard.isKeyguardLocked)
            val action = JSONObject(context.getSharedPreferences("rtc_system", 0).getString("action", "{}")!!)
            assertEquals("end", action.getString("action"))
            assertEquals(callUUID, action.getString("callUUID"))
        } finally {
            instrumentation.removeMonitor(monitor)
            main { incoming?.finish() }
        }
    }

    @Test fun simulatedCellularCallExercisesTelecomAndServiceLifecycle() {
        start()
        // Telecom validates the application UID against its PhoneAccount.
        // Register as the actual APK, then adopt only for reading phone state.
        instrumentation.uiAutomation.dropShellPermissionIdentity()
        main { RTCTelecom.sync(context, uuid, "Runtime call", "connected", (System.currentTimeMillis() + 30000).toDouble()) }
        val field = RTCTelecom::class.java.getDeclaredField("connection").apply { isAccessible = true }
        eventually("production ConnectionService establishes an actual active Telecom connection") {
            (field.get(RTCTelecom) as? Connection)?.state == Connection.STATE_ACTIVE
        }
        val call = field.get(RTCTelecom) as Connection
        instrumentation.uiAutomation.adoptShellPermissionIdentity(Manifest.permission.RECORD_AUDIO, Manifest.permission.READ_PHONE_STATE)
        val phone = context.getSystemService(TelephonyManager::class.java)
        Log.i("RTCRuntimeTest", "$nonce:RING")
        eventually("emulator cellular call ringing") { phone.callStateForSubscription == TelephonyManager.CALL_STATE_RINGING }
        Log.i("RTCRuntimeTest", "$nonce:ACCEPT")
        eventually("emulator cellular call active") { phone.callStateForSubscription == TelephonyManager.CALL_STATE_OFFHOOK }
        Log.i("RTCRuntimeTest", "$nonce:ACTIVE:${call.state}")
        // Record how this Android version arbitrates the self-managed call.
        // A surviving connection must keep its service; a disconnected one
        // must have dispatched production cleanup, without affecting GSM.
        if (call.state == Connection.STATE_DISCONNECTED) {
            eventually("Telecom interruption cleans native call service") { !foreground() && RTCBridge.activeCallUUID.isEmpty() }
        } else {
            assertTrue(call.state == Connection.STATE_ACTIVE || call.state == Connection.STATE_HOLDING)
            assertTrue(foreground() && ongoing())
        }
        Log.i("RTCRuntimeTest", "$nonce:CANCEL")
        // getCallState() also counts our self-managed VoIP call. Query the
        // SIM subscription so a surviving RTC call cannot mask GSM hangup.
        eventually("emulator cellular call ended") { phone.callStateForSubscription == TelephonyManager.CALL_STATE_IDLE }
        if (call.state != Connection.STATE_DISCONNECTED) {
            assertEquals(uuid, RTCBridge.activeCallUUID)
            assertTrue(foreground() && ongoing())
        }
    }
}
