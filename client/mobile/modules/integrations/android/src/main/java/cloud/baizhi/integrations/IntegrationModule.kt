package cloud.baizhi.integrations

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal object Core {
  init { System.loadLibrary("magicchat_integrations_native") }
  external fun open(path: String): Long
  external fun dispatch(handle: Long, frame: ByteArray): ByteArray
  external fun close(handle: Long)
}

class IntegrationModule: Module() {
  private val loop = ScheduledThreadPoolExecutor(1)
  private val handles = mutableMapOf<String, Long>()
  override fun definition() = ModuleDefinition {
    Name("MagicChatIntegrations")
    Events("onFrame")
    AsyncFunction("openAsync") { scope: String, promise: Promise ->
      loop.execute {
        try {
          check(!handles.containsKey(scope))
          val handle = Core.open(scope)
          check(handle != 0L)
          handles[scope] = handle
          promise.resolve(null)
        } catch (error: Exception) { promise.reject("sdk_open_failed", "Cannot open account core", error) }
      }
    }
    AsyncFunction("postAsync") { scope: String, raw: String -> loop.execute { pump(scope, raw) }; Unit }
    AsyncFunction("closeAsync") { scope: String, promise: Promise ->
      loop.execute { handles.remove(scope)?.let { Core.close(it) }; promise.resolve(null) }
    }
    OnDestroy {
      loop.execute { handles.values.forEach { Core.close(it) }; handles.clear() }
      loop.shutdown()
    }
  }
  private fun pump(scope: String, raw: String) {
    val handle = handles[scope] ?: return
    val frames = JSONArray(String(Core.dispatch(handle, raw.toByteArray()), Charsets.UTF_8))
    for (index in 0 until frames.length()) {
      val frame = frames.getJSONObject(index)
      if (frame.optString("t") == "io" && frame.optString("op") == "uuid") {
        pump(scope, JSONObject().put("t", "done").put("id", frame.getLong("id")).put("value", java.util.UUID.randomUUID().toString()).toString())
      } else if (frame.optString("t") == "io" && frame.optString("op") == "delay") {
        loop.schedule({ pump(scope, JSONObject().put("t", "done").put("id", frame.getLong("id")).put("value", JSONObject.NULL).toString()) }, frame.getLong("args"), TimeUnit.MILLISECONDS)
      } else sendEvent("onFrame", mapOf("scope" to scope, "frame" to frame.toString()))
    }
  }
}
