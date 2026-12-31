package cloud.baizhi.rtccold

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.os.Process
import androidx.test.platform.app.InstrumentationRegistry
import cloud.baizhi.rtc.RTCBridge
import cloud.baizhi.rtc.RTCIncomingNotification
import cloud.baizhi.rtc.RTCIncomingPushReceiver
import java.util.UUID
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Two separate instrumentation processes coordinated by rtc-cold-start.mjs.
 * Deliberately outside the normal cloud.baizhi.rtc package test selection. */
class RTCColdStartTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val preferences get() = context.getSharedPreferences("rtc_system", 0)
    private val fixture get() = context.getSharedPreferences("rtc_cold_fixture", 0)
    private val notifications get() = context.getSystemService(NotificationManager::class.java)
    private val nonce get() = InstrumentationRegistry.getArguments().getString("rtcColdNonce", "")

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

    @Test fun persistSystemAnswer() {
        assertTrue("run through the cold-start runner", nonce.isNotEmpty())
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        preferences.edit().clear().commit()
        fixture.edit().clear().commit()
        val uuid = UUID.randomUUID().toString()
        val expiry = System.currentTimeMillis() + 30000
        val payload = JSONObject().put("event", "rtc.invitation.created")
            .put("call_uuid", uuid).put("event_id", UUID.randomUUID().toString())
            .put("grant_id", nonce).put("route_token", "cold-start-opaque-route-with-at-least-32-characters")
            .put("call_expires_at", expiry)
        main { RTCIncomingPushReceiver().onReceive(context, Intent().putExtra("payload", payload.toString())) }
        eventually("production incoming notification posted") { notifications.activeNotifications.any { it.id == 49211 } }
        val notification = notifications.activeNotifications.single { it.id == 49211 }.notification
        val answer = notification.actions.single { it.actionIntent.isActivity }.actionIntent
        answer.send()
        eventually("system PendingIntent persisted answer through launcher Activity") {
            JSONObject(preferences.getString("action", "{}")!!).optString("action") == "answer"
        }
        val action = preferences.getString("action", null)!!
        assertEquals(uuid, JSONObject(action).getString("callUUID"))
        // A synchronous commit also flushes preceding apply() writes before
        // the host force-stops this process.
        assertTrue(preferences.edit().putString("cold_barrier", nonce).commit())
        assertTrue(fixture.edit().putString("nonce", nonce).putString("uuid", uuid)
            .putString("action", action).putLong("expiry", expiry).putInt("pid", Process.myPid()).commit())
    }

    @Test fun restoreSystemAnswerInNewProcess() {
        assertTrue(nonce.isNotEmpty())
        assertEquals(nonce, fixture.getString("nonce", null))
        assertNotEquals("the bridge must be restored by another actual process", fixture.getInt("pid", -1), Process.myPid())
        assertEquals("no static bridge memory survived process death", "", RTCBridge.activeCallUUID)
        val uuid = fixture.getString("uuid", null)!!
        val originalAction = fixture.getString("action", null)!!
        val expiry = fixture.getLong("expiry", 0)
        assertTrue("process restart did not extend incoming deadline", expiry > System.currentTimeMillis())
        main { RTCBridge.restore(context) }
        assertEquals(uuid, RTCBridge.activeCallUUID)
        assertEquals(nonce, RTCBridge.pushGrant)
        assertEquals(expiry, RTCBridge.pushExpires)
        assertEquals(originalAction, preferences.getString("action", null))
        assertTrue("restoration must not acquire media foreground capability", notifications.activeNotifications.none { it.id == 49210 })
        main {
            // JS acknowledgement of another event cannot consume this answer.
            RTCBridge.consumeAction(context, UUID.randomUUID().toString())
            assertEquals(originalAction, preferences.getString("action", null))
            RTCBridge.consumeAction(context, JSONObject(originalAction).getString("eventId"))
            assertNull(preferences.getString("action", null))
            RTCIncomingNotification.end(context, uuid)
        }
        assertEquals("", RTCBridge.activeCallUUID)
        assertNull(preferences.getString("incoming", null))
        fixture.edit().clear().commit()
        preferences.edit().clear().commit()
    }
}
