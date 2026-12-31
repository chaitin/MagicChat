package cloud.baizhi.rtc

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.ComponentName
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.telecom.CallAudioState
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

// This launcher exists only in the library instrumentation APK. No test route,
// exported receiver or simulated push entry is added to the production app.
class RTCFixtureActivity : Activity() {
    override fun onCreate(state: android.os.Bundle?) {
        super.onCreate(state)
        RTCBridge.handleAnswerIntent(applicationContext, intent)
        finish()
    }
}

class RTCIncomingTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val preferences get() = context.getSharedPreferences("rtc_system", 0)
    private val notifications get() = context.getSystemService(NotificationManager::class.java)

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

    @Test fun legacyAudioStateMuteUsesCurrentCallAndDoesNotDuplicateModernCallbacks() {
        val uuid = UUID.randomUUID().toString()
        main {
            RTCBridge.activeScope = "legacy-account"
            RTCBridge.activeId = "legacy-session"
            RTCBridge.activeCallUUID = uuid
            RTCBridge.phase = "connected"
            val call = RTCConnection(context, uuid)
            fun audio(muted: Boolean) = CallAudioState(muted,
                CallAudioState.ROUTE_EARPIECE, CallAudioState.ROUTE_EARPIECE or CallAudioState.ROUTE_SPEAKER)
            call.onCallAudioStateChanged(audio(false))
            assertNull("initial audio state must not toggle user mute", preferences.getString("action", null))
            call.onCallAudioStateChanged(audio(true))
            if (Build.VERSION.SDK_INT >= 34) {
                assertNull("modern platform uses onMuteStateChanged only", preferences.getString("action", null))
            } else {
                val muted = pendingAction()
                assertEquals("mute", muted.getString("action"))
                assertEquals("legacy-account", muted.getString("scope"))
                assertEquals("legacy-session", muted.getString("id"))
                call.onCallAudioStateChanged(audio(true))
                assertEquals(muted.getString("eventId"), pendingAction().getString("eventId"))
                call.onCallAudioStateChanged(audio(false))
                assertEquals("unmute", pendingAction().getString("action"))
                val unmuted = pendingAction().getString("eventId")
                RTCBridge.activeCallUUID = UUID.randomUUID().toString()
                call.onCallAudioStateChanged(audio(true))
                assertEquals("old call cannot mute replacement", unmuted, pendingAction().getString("eventId"))
            }
        }
    }

    @Before
    fun prepare() {
        assumeTrue("notification runtime permission tests require API 33+", Build.VERSION.SDK_INT >= 33)
        instrumentation.uiAutomation.grantRuntimePermission(
            context.packageName, Manifest.permission.POST_NOTIFICATIONS,
        )
        reset()
    }

    @After
    fun reset() {
        main {
            RTCIncomingNotification.end(context, RTCBridge.activeCallUUID)
            RTCBridge.listener = null
            RTCBridge.phase = ""
            RTCBridge.pushExpires = 0
            preferences.edit().clear().commit()
            notifications.cancelAll()
        }
    }

    private fun invitation(uuid: String = UUID.randomUUID().toString(), duration: Long = 30000) =
        JSONObject()
            .put("event", "rtc.invitation.created")
            .put("call_uuid", uuid)
            .put("event_id", UUID.randomUUID().toString())
            .put("grant_id", "instrumentation-grant")
            .put("route_token", "instrumentation-opaque-route-token-123456789")
            .put("call_expires_at", System.currentTimeMillis() + duration)

    private fun deliver(payload: JSONObject) = main {
        RTCIncomingPushReceiver().onReceive(
            context, Intent().putExtra("payload", payload.toString()),
        )
    }

    private fun notification(): Notification {
        eventually("incoming CallStyle notification posted") {
            notifications.activeNotifications.any { it.id == 49211 }
        }
        return notifications.activeNotifications.single { it.id == 49211 }.notification
    }

    private fun pendingAction() = JSONObject(preferences.getString("action", null)!!)

    private fun eraseBridgeMemory() {
        RTCBridge.activeScope = ""
        RTCBridge.activeId = ""
        RTCBridge.activeCallUUID = ""
        RTCBridge.phase = ""
        RTCBridge.pushGrant = ""
        RTCBridge.pushRoute = ""
        RTCBridge.pushExpires = 0
    }

    @Test
    fun expiredColdRecordIsRemovedOnRestore() {
        val payload = invitation(duration = -1)
        main {
            preferences.edit().putString("incoming", payload.toString()).commit()
            RTCBridge.restore(context)
        }
        assertClosed()
    }

    @Test
    fun malformedColdRecordIsRemovedOnRestore() {
        main {
            preferences.edit().putString("incoming", "{invalid").commit()
            RTCBridge.restore(context)
        }
        assertClosed()
    }

    @Test
    fun slowDeviceClockAcceptsIncomingWithoutExtendingLocalRinging() {
        val now = System.currentTimeMillis()
        val payload = invitation().put("call_expires_at", now + 31800)
        assertTrue(RTCBridge.validIncoming(payload, now))
        assertTrue(RTCBridge.validIncoming(payload.put("call_expires_at", now + 35000), now))
        assertFalse(RTCBridge.validIncoming(payload.put("call_expires_at", now + 35001), now))
        payload.put("call_expires_at", System.currentTimeMillis() + 31800)
        deliver(payload)
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals(payload.getLong("call_expires_at"), RTCBridge.pushExpires)
        assertTrue("notification timeout exceeded thirty seconds", notification().timeoutAfter <= 30000)
        Thread.sleep(30200)
        eventually("local deadline remains capped despite clock tolerance") { RTCBridge.activeCallUUID.isEmpty() }
        assertClosed()
    }

    @Test
    fun invalidColdRouteCannotRestoreRinging() {
        for (payload in listOf(
            invitation("not-a-uuid"), invitation(duration = 60000),
            invitation().put("grant_id", ""), invitation().put("route_token", "short"),
            invitation().put("event", "rtc.invitation.cancelled"),
        )) {
            main {
                eraseBridgeMemory()
                preferences.edit().putString("incoming", payload.toString()).commit()
                RTCBridge.restore(context)
            }
            assertClosed()
        }
    }

    @Test
    fun restoreArmsOriginalAbsoluteDeadlineWithoutPushOrJS() {
        val payload = invitation(duration = 1500)
        main {
            preferences.edit().putString("incoming", payload.toString()).commit()
            RTCBridge.restore(context)
        }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        eventually("restored deadline clears cold call") { RTCBridge.activeCallUUID.isEmpty() }
        assertClosed()
    }

    @Test
    fun revokedGrantClearsColdRecordBeforeJSRestarts() {
        val payload = invitation()
        deliver(payload)
        main {
            eraseBridgeMemory()
            RTCBridge.clearGrant(context, payload.getString("grant_id"))
        }
        assertClosed()
        assertFalse(preferences.contains("action"))
        main { RTCBridge.restore(context) }
        assertEquals("", RTCBridge.activeCallUUID)
    }

    @Test
    fun unrelatedGrantCannotClearRestoredCallOrItsAction() {
        val payload = invitation()
        deliver(payload)
        val original = pendingAction().getString("eventId")
        main {
            eraseBridgeMemory()
            RTCBridge.clearGrant(context, "another-account-grant")
        }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals(original, pendingAction().getString("eventId"))
        notification()
    }

    @Test
    fun emptyGrantCannotEndAuthenticatedCall() {
        val payload = invitation()
        deliver(payload)
        main {
            RTCBridge.activeScope = "authenticated-account"
            RTCBridge.pushGrant = ""
            RTCBridge.phase = "connected"
            RTCBridge.clearGrant(context, "")
        }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals("connected", RTCBridge.phase)
    }

    @Test
    fun grantRevocationRemovesPendingRejectAfterNativeCallAlreadyEnded() {
        val payload = invitation()
        deliver(payload)
        send(notification().actions.single { it.actionIntent.isBroadcast }.actionIntent)
        assertClosed()
        assertEquals("end", pendingAction().getString("action"))
        main { RTCBridge.clearGrant(context, payload.getString("grant_id")) }
        assertFalse(preferences.contains("action"))
    }

    @Test
    fun nativeConsumptionPreservesNewerActionAndConsumesMatchingEvent() {
        val payload = invitation()
        deliver(payload)
        val original = pendingAction().getString("eventId")
        main { RTCBridge.answer(context, payload.getString("call_uuid")) }
        val answer = pendingAction().getString("eventId")
        main { RTCBridge.consumeAction(context, original) }
        assertEquals(answer, pendingAction().getString("eventId"))
        main { RTCBridge.consumeAction(context, answer) }
        assertFalse(preferences.contains("action"))
    }

    @Test
    fun expiredAnswerIsRejectedEvenBeforeMainThreadExpiryCallbackRuns() {
        val payload = invitation()
        deliver(payload)
        val original = pendingAction().getString("eventId")
        main {
            RTCBridge.armIncomingDeadline(context, payload.getString("call_uuid"), System.currentTimeMillis() - 1)
            assertFalse(RTCBridge.answer(context, payload.getString("call_uuid")))
        }
        assertClosed()
        assertEquals(original, pendingAction().getString("eventId"))
    }

    @Test
    fun authenticatedRingingAnswerStillHonorsOriginalNativeDeadline() {
        val payload = invitation()
        deliver(payload)
        main {
            RTCBridge.activeScope = "authenticated-account"
            RTCBridge.activeId = "session"
            RTCBridge.pushGrant = ""
            RTCBridge.pushRoute = ""
            RTCBridge.pushExpires = 0
            RTCBridge.armIncomingDeadline(context, payload.getString("call_uuid"), System.currentTimeMillis() - 1)
            assertFalse(RTCBridge.answer(context, payload.getString("call_uuid")))
        }
        assertClosed()
    }

    @Test
    fun restoredDeadlineCannotBeExtendedByRepeatedNotificationDisplay() {
        val payload = invitation(duration = 1500)
        main {
            preferences.edit().putString("incoming", payload.toString()).commit()
            RTCBridge.restore(context)
            RTCIncomingNotification.show(context, "Restored call", (System.currentTimeMillis() + 30000).toDouble())
        }
        notification()
        eventually("original restored expiry remains effective") { RTCBridge.activeCallUUID.isEmpty() }
        assertClosed()
    }

    @Test
    fun acceptedCallDoesNotRestoreOrRingFromOldPushAfterRestart() {
        val payload = invitation()
        deliver(payload)
        main {
            RTCBridge.phase = "connecting"
            RTCBridge.discardIncomingRecovery(context, payload.getString("call_uuid"))
            eraseBridgeMemory()
            RTCBridge.restore(context)
        }
        assertEquals("", RTCBridge.activeCallUUID)
        assertFalse(preferences.contains("incoming"))
        deliver(payload)
        assertEquals("", RTCBridge.activeCallUUID)
    }

    @Test
    fun authenticatedCallRecoveryCleanupPreservesPendingAnswer() {
        val payload = invitation()
        deliver(payload)
        main { RTCBridge.answer(context, payload.getString("call_uuid")) }
        val answer = preferences.getString("action", null)
        main {
            RTCBridge.phase = "connected"
            RTCBridge.discardIncomingRecovery(context, payload.getString("call_uuid"))
        }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertFalse(preferences.contains("incoming"))
        assertEquals(answer, preferences.getString("action", null))
    }

    @Test
    fun grantRevocationClosesAuthenticatedRingingWithRetainedColdRoute() {
        val payload = invitation()
        deliver(payload)
        main {
            RTCBridge.activeScope = "authenticated-account"
            RTCBridge.activeId = "session"
            RTCBridge.pushGrant = ""
            RTCBridge.pushRoute = ""
            RTCBridge.clearGrant(context, payload.getString("grant_id"))
        }
        assertClosed()
        assertFalse(preferences.contains("action"))
    }

    @Test
    fun grantRevocationPreservesConnectedMediaButRemovesOldRecoveryRoute() {
        val payload = invitation()
        deliver(payload)
        main {
            RTCBridge.phase = "connected"
            RTCBridge.activeScope = "authenticated-account"
            RTCBridge.activeId = "session"
            RTCBridge.pushGrant = ""
            RTCBridge.pushRoute = ""
            RTCBridge.clearGrant(context, payload.getString("grant_id"))
        }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals("connected", RTCBridge.phase)
        assertFalse(preferences.contains("incoming"))
        assertFalse(preferences.contains("action"))
    }

    private fun send(action: PendingIntent) {
        val delivered = CountDownLatch(1)
        action.send(context, 0, null, { _, _, _, _, _ -> delivered.countDown() }, Handler(Looper.getMainLooper()))
        assertTrue("notification broadcast completed", delivered.await(5, TimeUnit.SECONDS))
    }

    private fun assertClosed() {
        eventually("incoming state and notification cleared") {
            synchronized(RTCBridge.stateLock) {
                RTCBridge.activeCallUUID.isEmpty() &&
                    !preferences.contains("incoming") &&
                    notifications.activeNotifications.none { it.id == 49211 }
            }
        }
    }

    @Test
    fun oldEndedSnapshotCannotCloseReplacementUUIDInSameBusinessSession() {
        val payload = invitation()
        deliver(payload)
        main {
            RTCBridge.activeScope = "account"
            RTCBridge.activeId = "meeting-session"
            RTCBridge.endScopedCall(context, "account", "meeting-session", java.util.UUID.randomUUID().toString())
        }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        notification()
    }

    @Test
    fun endedSnapshotRequiresCurrentAccountAndBusinessSession() {
        val payload = invitation()
        deliver(payload)
        val uuid = payload.getString("call_uuid")
        main {
            RTCBridge.activeScope = "account"
            RTCBridge.activeId = "meeting-session"
            RTCBridge.endScopedCall(context, "other-account", "meeting-session", uuid)
            RTCBridge.endScopedCall(context, "account", "old-session", uuid)
        }
        assertEquals(uuid, RTCBridge.activeCallUUID)
        notification()
    }

    @Test
    fun matchingEndedSnapshotClearsNativeCallWithoutGeneratingUserAction() {
        val payload = invitation()
        deliver(payload)
        val event = pendingAction().getString("eventId")
        main {
            RTCBridge.activeScope = "account"
            RTCBridge.activeId = "meeting-session"
            RTCBridge.endScopedCall(context, "account", "meeting-session", payload.getString("call_uuid"))
        }
        assertClosed()
        assertEquals(event, pendingAction().getString("eventId"))
    }

    @Test
    fun coldIncomingPersistsRouteAndDoesNotRequestMicrophone() {
        val payload = invitation()
        deliver(payload)
        val notice = notification()
        assertEquals(Notification.CATEGORY_CALL, notice.category)
        assertEquals(Notification.CallStyle::class.java.name, notice.extras.getString(Notification.EXTRA_TEMPLATE))
        assertTrue(notice.timeoutAfter in 1..30000)
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.RECORD_AUDIO))
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        val event = pendingAction()
        assertEquals("incoming", event.getString("action"))
        assertEquals(payload.getString("grant_id"), event.getString("grantId"))
        assertEquals(payload.getString("route_token"), event.getString("routeToken"))
        assertEquals(payload.getLong("call_expires_at").toString(), event.getString("expiresAt"))
        assertEquals(payload.getString("call_uuid"), event.getString("callUUID"))
        assertFalse(event.has("token"))
        assertFalse(event.has("livekit_url"))
    }

    @Test
    fun duplicateIncomingKeepsOriginalDeadlineAndAction() {
        val payload = invitation(duration = 10000)
        deliver(payload)
        val originalAction = pendingAction().getString("eventId")
        val original = preferences.getString("incoming", null)
        deliver(invitation(payload.getString("call_uuid")))
        assertEquals(original, preferences.getString("incoming", null))
        assertEquals(originalAction, pendingAction().getString("eventId"))
        assertEquals(payload.getLong("call_expires_at"), RTCBridge.pushExpires)
    }

    @Test
    fun notificationRejectClearsColdStateAndAllowsImmediateNextCall() {
        deliver(invitation())
        val reject = notification().actions.single { it.actionIntent.isBroadcast }
        send(reject.actionIntent)
        eventually("native rejection action persisted") { pendingAction().optString("action") == "end" }
        assertClosed()
        val next = invitation()
        deliver(next)
        notification()
        assertEquals(next.getString("call_uuid"), RTCBridge.activeCallUUID)
    }

    @Test
    fun declinedInvitationDoesNotRingAgainFromDuplicatePush() {
        val payload = invitation()
        deliver(payload)
        send(notification().actions.single { it.actionIntent.isBroadcast }.actionIntent)
        assertClosed()
        val rejection = pendingAction().getString("eventId")
        deliver(payload)
        assertClosed()
        assertEquals(rejection, pendingAction().getString("eventId"))
    }

    @Test
    fun coldRestoreKeepsOriginalRouteAndDeadline() {
        val payload = invitation(duration = 10000)
        deliver(payload)
        main {
            RTCBridge.activeScope = ""
            RTCBridge.activeId = ""
            RTCBridge.activeCallUUID = ""
            RTCBridge.pushGrant = ""
            RTCBridge.pushRoute = ""
            RTCBridge.pushExpires = 0
            RTCBridge.phase = ""
            RTCBridge.restore(context)
        }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals(payload.getString("grant_id"), RTCBridge.pushGrant)
        assertEquals(payload.getString("route_token"), RTCBridge.pushRoute)
        assertEquals(payload.getLong("call_expires_at"), RTCBridge.pushExpires)
        assertEquals("ringing", RTCBridge.phase)
    }

    @Test
    fun cancellationBeforeInvitationSuppressesLateRing() {
        val payload = invitation()
        deliver(JSONObject(payload.toString()).put("event", "rtc.invitation.cancelled"))
        deliver(payload)
        assertClosed()
        assertFalse(preferences.contains("action"))
    }

    @Test
    fun cancellationClosesRingingButDoesNotEndConnectedCall() {
        val payload = invitation()
        deliver(payload)
        notification()
        val cancel = JSONObject(payload.toString()).put("event", "rtc.invitation.cancelled")
        deliver(cancel)
        assertClosed()
        val next = invitation()
        deliver(next)
        main { RTCBridge.phase = "connected" }
        deliver(JSONObject(next.toString()).put("event", "rtc.invitation.cancelled"))
        assertEquals(next.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals("connected", RTCBridge.phase)
    }

    @Test
    fun absoluteDeadlineClosesWithoutJS() {
        deliver(invitation(duration = 1500))
        notification()
        eventually("native expiry clears persisted and in-memory call") { RTCBridge.activeCallUUID.isEmpty() }
        assertClosed()
    }

    @Test
    fun expiredOrMalformedPushDoesNotCreateSystemCall() {
        for (payload in listOf(
            invitation(duration = -1),
            invitation(duration = 60000),
            invitation("invalid-uuid"),
            invitation().put("route_token", "short"),
            invitation().put("grant_id", ""),
            invitation().put("event", "message.created"),
        )) deliver(payload)
        assertClosed()
        assertFalse(preferences.contains("action"))
    }

    @Test
    fun staleNotificationActionCannotRejectNewInvitation() {
        deliver(invitation())
        val old = notification().actions.single { it.actionIntent.isBroadcast }.actionIntent
        main { RTCIncomingNotification.end(context, RTCBridge.activeCallUUID) }
        val next = invitation()
        deliver(next)
        val originalAction = pendingAction().getString("eventId")
        send(old)
        instrumentation.waitForIdleSync()
        assertEquals(next.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals(originalAction, pendingAction().getString("eventId"))
        notification()
    }

    @Test
    fun notificationAnswerLaunchesActivityAndRetainsAuthenticatedRoute() {
        val payload = invitation()
        deliver(payload)
        val answer = notification().actions.single { it.actionIntent.isActivity }.actionIntent
        send(answer)
        eventually("launched Activity persists answer") { pendingAction().optString("action") == "answer" }
        assertEquals(payload.getString("call_uuid"), pendingAction().getString("callUUID"))
        assertEquals(payload.getString("grant_id"), pendingAction().getString("grantId"))
        assertEquals(payload.getString("route_token"), pendingAction().getString("routeToken"))
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        eventually("answer removes ringing notification") { notifications.activeNotifications.none { it.id == 49211 } }
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.RECORD_AUDIO))
    }

    @Test
    fun fullScreenIntentOpensNativeIncomingSurfaceAndClosesOnCancellation() {
        val info = context.packageManager.getActivityInfo(
            ComponentName(context, RTCIncomingCallActivity::class.java), 0,
        )
        assertFalse("call Activity must remain private", info.exported)
        val monitor = instrumentation.addMonitor(RTCIncomingCallActivity::class.java.name, null, false)
        var callActivity: Activity? = null
        try {
            val payload = invitation()
            deliver(payload)
            val notice = notification()
            assertNotNull("full-screen target required when permitted", notice.fullScreenIntent)
            send(notice.fullScreenIntent)
            callActivity = instrumentation.waitForMonitorWithTimeout(monitor, 5000)
            assertTrue("notification must open production call Activity", callActivity is RTCIncomingCallActivity)
            assertEquals("opening incoming surface must not accept", "incoming", pendingAction().getString("action"))
            deliver(JSONObject(payload.toString()).put("event", "rtc.invitation.cancelled"))
            eventually("cancel closes native surface") { callActivity!!.isFinishing || callActivity!!.isDestroyed }
        } finally {
            instrumentation.removeMonitor(monitor)
            main { callActivity?.finish() }
        }
    }

    @Test
    fun answerBeforeReactContextReadyCanBeRetried() {
        val payload = invitation()
        deliver(payload)
        val intent = Intent()
            .putExtra("rtcAction", "answer")
            .putExtra("rtcCallUUID", payload.getString("call_uuid"))
        main { RTCBridge.handleAnswerIntent(null, intent) }
        assertEquals("answer", intent.getStringExtra("rtcAction"))
        assertEquals("incoming", pendingAction().getString("action"))
        main { RTCBridge.handleAnswerIntent(context, intent) }
        assertEquals("answer", pendingAction().getString("action"))
        assertFalse(intent.hasExtra("rtcAction"))
    }

    @Test
    fun staleNotificationAnswerCannotChangeNewAccountCall() {
        deliver(invitation())
        val old = notification().actions.single { it.actionIntent.isActivity }.actionIntent
        main { RTCIncomingNotification.end(context, RTCBridge.activeCallUUID) }
        val next = invitation()
        deliver(next)
        val originalAction = pendingAction().getString("eventId")
        send(old)
        instrumentation.waitForIdleSync()
        assertEquals(next.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals(originalAction, pendingAction().getString("eventId"))
        notification()
    }

    @Test
    fun telecomAnswerStopsRingingAndKeepsRouteUntilBusinessResponse() {
        val payload = invitation()
        deliver(payload)
        notification()
        main { RTCConnection(context, payload.getString("call_uuid")).onAnswer() }
        assertEquals("answer", pendingAction().getString("action"))
        assertEquals(payload.getString("route_token"), pendingAction().getString("routeToken"))
        eventually("Telecom answer removes ringing notification") { notifications.activeNotifications.none { it.id == 49211 } }
        assertEquals(payload.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.RECORD_AUDIO))
    }

    @Test
    fun telecomRejectClearsCallAndKeepsBusinessRejection() {
        val payload = invitation()
        deliver(payload)
        main { RTCConnection(context, payload.getString("call_uuid")).onReject() }
        assertClosed()
        assertEquals("end", pendingAction().getString("action"))
        assertEquals(payload.getString("route_token"), pendingAction().getString("routeToken"))
    }

    @Test
    fun telecomDisconnectPersistsCurrentAccountAndSession() {
        val payload = invitation()
        deliver(payload)
        main {
            RTCBridge.activeScope = "authenticated-account"
            RTCBridge.activeId = "business-session"
            RTCBridge.phase = "connected"
            RTCConnection(context, payload.getString("call_uuid")).onDisconnect()
        }
        assertClosed()
        val event = pendingAction()
        assertEquals("end", event.getString("action"))
        assertEquals("authenticated-account", event.getString("scope"))
        assertEquals("business-session", event.getString("id"))
        assertFalse(event.has("routeToken"))
    }

    @Test
    fun oldTelecomCallbacksCannotAffectNewAccountCall() {
        val first = invitation()
        deliver(first)
        val old = RTCConnection(context, first.getString("call_uuid"))
        main { RTCIncomingNotification.end(context, RTCBridge.activeCallUUID) }
        val next = invitation()
        deliver(next)
        main {
            RTCBridge.activeScope = "another-authenticated-account"
            RTCBridge.activeId = "another-business-session"
            old.onReject()
            old.onDisconnect()
            old.onMuteStateChanged(false)
            old.onMuteStateChanged(true)
        }
        assertEquals(next.getString("call_uuid"), RTCBridge.activeCallUUID)
        assertEquals("another-authenticated-account", RTCBridge.activeScope)
        assertEquals("incoming", pendingAction().getString("action"))
        notification()
    }

    @Test
    fun telecomMuteEmitsOnlyChangesForCurrentAccount() {
        val payload = invitation()
        deliver(payload)
        val call = RTCConnection(context, payload.getString("call_uuid"))
        main {
            RTCBridge.activeScope = "authenticated-account"
            RTCBridge.activeId = "business-session"
            call.onMuteStateChanged(false)
        }
        assertEquals("incoming", pendingAction().getString("action"))
        main { call.onMuteStateChanged(true) }
        val mute = pendingAction()
        assertEquals("mute", mute.getString("action"))
        assertEquals("authenticated-account", mute.getString("scope"))
        main { call.onMuteStateChanged(true) }
        assertEquals(mute.getString("eventId"), pendingAction().getString("eventId"))
        main { call.onMuteStateChanged(false) }
        assertEquals("unmute", pendingAction().getString("action"))
    }
}
