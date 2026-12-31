package cloud.baizhi.rtc

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewFeature
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.JavaScriptModule
import com.facebook.react.uimanager.ThemedReactContext
import com.reactnativecommunity.webview.RNCWebView
import org.junit.Assert.*
import org.junit.Test
import java.lang.reflect.Proxy
import java.io.ByteArrayInputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Uses Chromium's actual WebMessage listener, rather than a fabricated JS event. */
class MeetingWebViewMessageTest {
    @Test
    fun messagesPreserveTheDocumentPathWithoutPromotingSubframes() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val received = CopyOnWriteArrayList<Pair<String, String>>()
        val complete = CountDownLatch(1)
        val url = "https://meet.example/embed/native?settings=1"
        lateinit var view: RNCWebView
        instrumentation.runOnMainSync {
            assertTrue(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
            val context = instrumentation.targetContext
            val react = object : BridgeReactContext(context) {
                override fun <T : JavaScriptModule> getJSModule(type: Class<T>): T =
                    type.cast(Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, _, _ -> null })
            }
            view = object : RNCWebView(ThemedReactContext(react, context)) {
                override fun onMessage(message: String, sourceUrl: String) {
                    received.add(message to sourceUrl)
                    if (message == "main") complete.countDown()
                }
            }
            view.settings.javaScriptEnabled = true
            view.setMessagingEnabled(true)
            val html = """
                <script>
                window.addEventListener('message', function () {
                  ReactNativeWebView.postMessage('main');
                });
                </script>
                <iframe srcdoc="<script>ReactNativeWebView.postMessage('iframe');parent.postMessage('done','*');</script>"></iframe>
            """.trimIndent()
            view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(webView: WebView, request: WebResourceRequest): WebResourceResponse? =
                    if (request.url.toString() == url)
                        WebResourceResponse("text/html", "UTF-8", ByteArrayInputStream(html.toByteArray()))
                    else null
            }
            view.loadUrl(url)
        }
        try {
            assertTrue("main frame message must arrive", complete.await(20, TimeUnit.SECONDS))
            assertEquals(listOf("iframe" to "https://meet.example", "main" to url), received.toList())
        } finally {
            instrumentation.runOnMainSync { view.destroy() }
        }
    }
}
