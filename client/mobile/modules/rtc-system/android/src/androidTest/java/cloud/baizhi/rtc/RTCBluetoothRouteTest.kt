package cloud.baizhi.rtc

import android.os.Build
import android.os.ParcelUuid
import android.telecom.CallEndpoint
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Bluetooth endpoints and platform route results are injected. Production
 * route selection, generations, deadlines and endpoint callbacks run natively. */
private class BluetoothRouteScenarios {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val uuid = UUID.randomUUID().toString()
    private val speaker get() = CallEndpoint("Speaker", CallEndpoint.TYPE_SPEAKER, ParcelUuid(UUID.randomUUID()))
    private val earpiece get() = CallEndpoint("Earpiece", CallEndpoint.TYPE_EARPIECE, ParcelUuid(UUID.randomUUID()))
    private val bluetooth get() = CallEndpoint("Bluetooth headset", CallEndpoint.TYPE_BLUETOOTH, ParcelUuid(UUID.randomUUID()))
    private fun main(block: () -> Unit) = instrumentation.runOnMainSync {
        synchronized(RTCBridge.stateLock) { block() }
    }
    fun prepare() {
        main { RTCBridge.activeCallUUID = uuid; RTCBridge.phase = "connected" }
    }
    fun cleanup() { main { RTCIncomingNotification.end(context, uuid) } }

    fun speakerAndEarpieceRemainSelectableWhenBluetoothConnects() {
        val selected = mutableListOf<Int>()
        val results = mutableListOf<Boolean>()
        main {
            val call = RTCConnection(context, uuid) { endpoint, done -> selected.add(endpoint.endpointType); done(true) }
            call.onAvailableCallEndpointsChanged(listOf(bluetooth, speaker, earpiece))
            call.selectSpeaker(true) { results.add(it) }
            call.selectSpeaker(false) { results.add(it) }
        }
        assertEquals(listOf(CallEndpoint.TYPE_SPEAKER, CallEndpoint.TYPE_EARPIECE), selected)
        assertEquals(listOf(true, true), results)
    }

    fun unavailableRouteReportsFailureForSDKFallback() {
        var requested = false
        var result: Boolean? = null
        main {
            val call = RTCConnection(context, uuid) { _, _ -> requested = true }
            call.onAvailableCallEndpointsChanged(listOf(bluetooth))
            call.selectSpeaker(true) { result = it }
        }
        assertFalse(requested)
        assertEquals(false, result)
    }

    fun bluetoothDisconnectDoesNotReportSuccessForRemovedEndpoint() {
        var finish: ((Boolean) -> Unit)? = null
        var result: Boolean? = null
        main {
            val call = RTCConnection(context, uuid) { _, done -> finish = done }
            call.onAvailableCallEndpointsChanged(listOf(speaker, bluetooth))
            call.selectSpeaker(true) { result = it }
            call.onAvailableCallEndpointsChanged(listOf(earpiece))
            finish!!(true)
        }
        assertEquals(false, result)
    }

    fun platformRouteFailureIsReturnedToCaller() {
        var result: Boolean? = null
        main {
            val call = RTCConnection(context, uuid) { _, done -> done(false) }
            call.onAvailableCallEndpointsChanged(listOf(speaker))
            call.selectSpeaker(true) { result = it }
        }
        assertEquals(false, result)
    }

    fun oldRouteCallbackCannotConfirmReplacementCall() {
        var result: Boolean? = null
        main {
            var finish: ((Boolean) -> Unit)? = null
            val call = RTCConnection(context, uuid) { _, done -> finish = done }
            call.onAvailableCallEndpointsChanged(listOf(speaker))
            call.selectSpeaker(true) { result = it }
            RTCBridge.activeCallUUID = UUID.randomUUID().toString()
            finish!!(true)
            RTCBridge.activeCallUUID = uuid
        }
        assertEquals(false, result)
    }

    fun delayedRouteResultCannotOverrideNewerRouteRequest() {
        val finishes = mutableListOf<(Boolean) -> Unit>()
        val results = mutableListOf<Boolean>()
        main {
            val call = RTCConnection(context, uuid) { _, done -> finishes.add(done) }
            call.onAvailableCallEndpointsChanged(listOf(speaker, earpiece, bluetooth))
            call.selectSpeaker(true) { results.add(it) }
            call.selectSpeaker(false) { results.add(it) }
            finishes[1](true)
            finishes[0](true)
        }
        assertEquals(listOf(true, false), results)
    }

    fun missingPlatformCallbackTimesOutOnce() {
        val results = mutableListOf<Boolean>()
        main {
            val call = RTCConnection(context, uuid) { _, _ -> }
            call.onAvailableCallEndpointsChanged(listOf(speaker))
            call.selectSpeaker(true) { results.add(it) }
        }
        val deadline = System.nanoTime() + 5_000_000_000L
        while (System.nanoTime() < deadline) {
            var ready = false
            main { ready = results.isNotEmpty() }
            if (ready) break
            Thread.sleep(25)
        }
        main { assertEquals(listOf(false), results) }
    }
}

// Keep API 34 types and generated lambda signatures out of the JUnit class.
// JUnit reflects all its methods before it can run @Before's SDK assumption.
class RTCBluetoothRouteTest {
    private var scenarios: BluetoothRouteScenarios? = null
    @Before fun prepare() {
        assumeTrue(Build.VERSION.SDK_INT >= 34)
        scenarios = BluetoothRouteScenarios().also { it.prepare() }
    }
    @After fun cleanup() { scenarios?.cleanup() }
    @Test fun speakerAndEarpieceRemainSelectableWhenBluetoothConnects() = scenarios!!.speakerAndEarpieceRemainSelectableWhenBluetoothConnects()
    @Test fun unavailableRouteReportsFailureForSDKFallback() = scenarios!!.unavailableRouteReportsFailureForSDKFallback()
    @Test fun bluetoothDisconnectDoesNotReportSuccessForRemovedEndpoint() = scenarios!!.bluetoothDisconnectDoesNotReportSuccessForRemovedEndpoint()
    @Test fun platformRouteFailureIsReturnedToCaller() = scenarios!!.platformRouteFailureIsReturnedToCaller()
    @Test fun oldRouteCallbackCannotConfirmReplacementCall() = scenarios!!.oldRouteCallbackCannotConfirmReplacementCall()
    @Test fun delayedRouteResultCannotOverrideNewerRouteRequest() = scenarios!!.delayedRouteResultCannotOverrideNewerRouteRequest()
    @Test fun missingPlatformCallbackTimesOutOnce() = scenarios!!.missingPlatformCallbackTimesOutOnce()
}
