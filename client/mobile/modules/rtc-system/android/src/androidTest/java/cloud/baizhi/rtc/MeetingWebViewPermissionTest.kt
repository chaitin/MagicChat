package cloud.baizhi.rtc

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.PermissionRequest
import androidx.test.platform.app.InstrumentationRegistry
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.JavaScriptModule
import com.facebook.react.uimanager.ThemedReactContext
import com.reactnativecommunity.webview.RNCWebChromeClient
import com.reactnativecommunity.webview.RNCWebView
import com.reactnativecommunity.webview.RNCWebViewManager
import com.reactnativecommunity.webview.RNCWebViewWrapper
import org.junit.Assert.*
import org.junit.Test
import java.lang.reflect.Proxy

/** Exercises the actual Android callback, including permissions already granted to the app. */
class MeetingWebViewPermissionTest {
    private class Request(private val requested: Array<String>) : PermissionRequest() {
        var denied = false
        var granted: Array<out String>? = null
        override fun getOrigin(): Uri = Uri.parse("https://meet.example")
        override fun getResources(): Array<String> = requested
        override fun deny() { denied = true }
        override fun grant(resources: Array<out String>) { granted = resources }
    }

    @Test
    fun deniedViewCannotCaptureEvenWithAppPermissions() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val permissions = arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
        // These grants belong to the disposable instrumentation APK.
        permissions.forEach { instrumentation.uiAutomation.grantRuntimePermission(context.packageName, it) }
        permissions.forEach { assertEquals(PackageManager.PERMISSION_GRANTED, context.checkSelfPermission(it)) }
        instrumentation.runOnMainSync {
            val react = object : BridgeReactContext(context) {
                override fun <T : JavaScriptModule> getJSModule(type: Class<T>): T =
                    type.cast(Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, _, _ -> null })
            }
            val themed = ThemedReactContext(react, context)
            val meeting = RNCWebView(themed)
            val other = RNCWebView(themed)
            try {
                val manager = RNCWebViewManager()
                val wrapper = RNCWebViewWrapper(themed, meeting)
                manager.setMediaCapturePermissionGrantType(wrapper, "deny")
                for (resources in listOf(
                    arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE),
                    arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE),
                    arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE, PermissionRequest.RESOURCE_VIDEO_CAPTURE),
                )) {
                    val request = Request(resources)
                    RNCWebChromeClient(meeting).onPermissionRequest(request)
                    assertTrue("capture must be denied", request.denied)
                    assertNull("capture must never be granted", request.granted)
                }
                val normal = Request(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                RNCWebChromeClient(other).onPermissionRequest(normal)
                assertFalse(normal.denied)
                assertArrayEquals(normal.resources, normal.granted)

                manager.setMediaCapturePermissionGrantType(wrapper, "prompt")
                val reset = Request(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                RNCWebChromeClient(meeting).onPermissionRequest(reset)
                assertFalse(reset.denied)
                assertArrayEquals(reset.resources, reset.granted)
            } finally {
                meeting.destroy()
                other.destroy()
            }
        }
    }
}
