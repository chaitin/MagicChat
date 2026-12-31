package cloud.baizhi.sdk

import com.magicchat.sdk.Engine
import java.util.UUID

// App 自己的路由表。JS 只能选择操作和业务参数，不能提供主机、路径、请求头或凭据。
internal object AppReads {
  fun releaseFile(raw: String, cache: java.io.File) {
    val uri = android.net.Uri.parse(raw)
    require(uri.scheme == "file")
    val file = java.io.File(requireNotNull(uri.path))
    require(file.canonicalFile.parentFile == java.io.File(cache, "magicchat-application-files").canonicalFile && file.extension == "download" && UUID.fromString(file.nameWithoutExtension).toString() == file.nameWithoutExtension)
    if (file.exists() && !file.delete()) error("storage")
  }
  fun read(engine: Engine, operation: String, value: String?, cache: java.io.File): String = when (operation) {
    "integrationRequest" -> {
      require(value != null && value.toByteArray().size <= 65536)
      val request = org.json.JSONObject(value)
      val method = request.getString("method")
      val path = request.getString("path")
      val allowed = (method == "GET" && path in listOf("/info", "/documents/workspace", "/rtc/launch")) ||
        (method == "POST" && path in listOf("/auth/oidc-bootstrap", "/push/routes/resolve")) ||
        (method == "PUT" && path == "/push/grants") ||
        (method == "POST" && Regex("^/push/grants/[A-Za-z0-9_.:-]{1,256}/revoke$", RegexOption.IGNORE_CASE).matches(path))
      require(allowed && path.split("/").none { it == "." || it == ".." } && request.keys().asSequence().all { it in listOf("method", "path", "body") })
      require(if (method == "GET") !request.has("body") else request.opt("body") is org.json.JSONObject)
      engine.requestApplicationJSON(path, method, request.optJSONObject("body"))
    }
    "projectList" -> {
      val query = mutableMapOf("limit" to "100")
      if (value != null) {
        require(value.isNotEmpty() && value.toByteArray().size <= 4096) { "invalid_cursor" }
        query["cursor"] = value
      }
      engine.readApplicationJSON("projects", null, query)
    }
    "documentMetadata" -> {
      require(value != null && value.length == 36 && UUID.fromString(value).toString().equals(value, true))
      engine.readApplicationJSON("documents", value, emptyMap())
    }
    "documentDownload", "documentOriginal" -> {
      require(value != null && value.length == 36 && UUID.fromString(value).toString().equals(value, true))
      val directory = java.io.File(cache, "magicchat-application-files").apply { mkdirs() }
      val file = java.io.File(directory, UUID.randomUUID().toString() + ".download")
      engine.downloadApplicationFile("documents", value, if (operation == "documentOriginal") "original" else "download", file, 50L * 1024 * 1024)
      android.net.Uri.fromFile(file).toString()
    }
    "projectDetail" -> {
      require(value != null && value.length == 36 && UUID.fromString(value).toString().equals(value, true)) { "invalid_id" }
      engine.readApplicationJSON("projects", value, emptyMap())
    }
    else -> error("unsupported_read")
  }
}
