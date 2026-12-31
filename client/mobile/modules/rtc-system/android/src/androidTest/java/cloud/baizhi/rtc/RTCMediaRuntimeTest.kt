package cloud.baizhi.rtc

import android.Manifest
import android.content.Intent
import android.os.Bundle
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.util.Consumer
import androidx.test.platform.app.InstrumentationRegistry
import com.facebook.react.bridge.JavaOnlyMap
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader
import io.livekit.reactnative.webrtc.CameraCaptureController
import livekit.org.webrtc.Camera1Enumerator
import livekit.org.webrtc.Camera2Enumerator
import livekit.org.webrtc.CameraEnumerator
import livekit.org.webrtc.CapturerObserver
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.PeerConnectionFactory
import livekit.org.webrtc.SurfaceTextureHelper
import livekit.org.webrtc.VideoFrame
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test

class RTCMediaFixtureActivity : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContentView(TextView(this).apply { text = "RTC camera and PiP regression" })
    }
}

/** Runs only in the isolated instrumentation APK; no samples are saved or sent. */
class RTCMediaRuntimeTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private fun main(action: () -> Unit) = instrumentation.runOnMainSync(action)
    private fun eventually(label: String, check: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (System.nanoTime() < deadline) {
            if (check()) return
            Thread.sleep(40)
        }
        assertTrue(label, check())
    }
    private fun launch(): RTCMediaFixtureActivity {
        val host = instrumentation.startActivitySync(Intent(context, RTCMediaFixtureActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as RTCMediaFixtureActivity
        eventually("media fixture visible") { host.hasWindowFocus() }
        return host
    }

    @Test fun nativeCameraSwitchKeepsCapturerAndDeliversFramesInBothDirections() {
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.CAMERA)
        val host = launch()
        SoLoader.init(context, OpenSourceMergedSoMapping)
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
        val enumerator: CameraEnumerator = if (Camera2Enumerator.isSupported(context)) Camera2Enumerator(context) else Camera1Enumerator(false)
        val names = enumerator.deviceNames
        val front = names.indexOfFirst { enumerator.isFrontFacing(it) }
        val back = names.indexOfFirst { !enumerator.isFrontFacing(it) }
        assertTrue("test device requires front and back cameras", front >= 0 && back >= 0)
        fun options(index: Int) = JavaOnlyMap.of("width", 640, "height", 360, "frameRate", 15,
            "deviceId", index.toString(), "facingMode", if (index == front) "user" else "environment")
        val controller = CameraCaptureController(context, enumerator, options(front))
        val egl = EglBase.create()
        val helper = SurfaceTextureHelper.create("rtc-camera-regression", egl.eglBaseContext)
        val frames = AtomicInteger()
        try {
            controller.initializeVideoCapturer()
            val capturer = controller.videoCapturer
            assertNotNull(capturer)
            capturer.initialize(helper, context, object : CapturerObserver {
                override fun onCapturerStarted(success: Boolean) {}
                override fun onCapturerStopped() {}
                override fun onFrameCaptured(frame: VideoFrame) { frames.incrementAndGet() }
            })
            controller.startCapture()
            eventually("initial camera delivers frames") { frames.get() >= 3 }
            for (index in listOf(back, front, back, front, back, front)) {
                val before = frames.get()
                val switched = CountDownLatch(1)
                var failure: Exception? = null
                controller.applyConstraints(options(index), Consumer { error -> failure = error; switched.countDown() })
                assertTrue("camera switch completes", switched.await(10, TimeUnit.SECONDS))
                assertNull("camera switch succeeds", failure)
                assertSame("preview source keeps the same capturer", capturer, controller.videoCapturer)
                assertEquals(index.toString(), controller.settings.getString("deviceId"))
                assertEquals(if (index == front) "user" else "environment", controller.settings.getString("facingMode"))
                eventually("new camera resumes frames without toggling capture") { frames.get() >= before + 3 }
            }
            val before = frames.get()
            val rejected = CountDownLatch(1)
            var failure: Exception? = null
            controller.applyConstraints(options(-1), Consumer { error -> failure = error; rejected.countDown() })
            assertTrue(rejected.await(5, TimeUnit.SECONDS))
            assertNotNull("invalid device is rejected", failure)
            assertEquals(front.toString(), controller.settings.getString("deviceId"))
            eventually("rejected switch retains the previous camera") { frames.get() >= before + 3 }
        } finally {
            controller.stopCapture()
            controller.dispose()
            helper.dispose()
            egl.release()
            main { host.finish() }
        }
    }

    @Test fun pictureInPictureCompletesOnlyAfterActivityActuallyEntersAndRejectsObsoleteOwners() {
        val host = launch()
        val entered = CountDownLatch(2)
        val completed = mutableListOf<Boolean>()
        val events = mutableListOf<Map<String, Any>>()
        val pip = RTCPictureInPicture { events.add(it) }
        try {
            main {
                assertTrue(pip.configure(host, "meeting", true))
                repeat(2) {
                    pip.enter("meeting") { started ->
                        completed.add(started && host.isInPictureInPictureMode)
                        entered.countDown()
                    }
                }
            }
            assertTrue("both requests complete", entered.await(10, TimeUnit.SECONDS))
            main {
                assertEquals(listOf(true, true), completed)
                assertTrue(events.any { it["scope"] == "meeting" && it["active"] == true })
                assertFalse(pip.configure(host, "obsolete", false))
                pip.enter("obsolete") { assertFalse(it) }
                assertTrue(pip.active())
            }
            context.startActivity(Intent(context, RTCMediaFixtureActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            eventually("system PiP expands into the actual Activity") { host.hasWindowFocus() && !host.isInPictureInPictureMode }
            main {
                assertTrue("system expansion carries a full-screen intent", events.any {
                    it["active"] == false && it["restore"] == true && it["presentation"] == "fullScreen"
                })
            }
        } finally { main { pip.close(); host.finish() } }
    }
}
