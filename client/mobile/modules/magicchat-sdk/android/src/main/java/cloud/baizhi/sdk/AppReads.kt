package cloud.baizhi.sdk

import com.magicchat.sdk.Engine
import java.util.UUID

// App 自己的路由表。JS 只能选择操作和业务参数，不能提供主机、路径、请求头或凭据。
internal object AppReads {
  fun read(engine: Engine, operation: String, value: String?): String = when (operation) {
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
      engine.downloadApplicationDocument(value, operation == "documentOriginal")
    }
    "projectDetail" -> {
      require(value != null && value.length == 36 && UUID.fromString(value).toString().equals(value, true)) { "invalid_id" }
      engine.readApplicationJSON("projects", value, emptyMap())
    }
    else -> error("unsupported_read")
  }
}
