import Foundation

// 仅在应用内定义操作与参数，不把通用路径、凭据或请求配置暴露给 JS。
enum AppReads {
  private enum ReadError: Error { case invalid }

  static func read(_ engine: Engine, operation: String, value: String?) async throws -> String {
    switch operation {
    case "projectList":
      var query = ["limit": "100"]
      if let cursor = value {
        guard !cursor.isEmpty, cursor.utf8.count <= 4096 else { throw ReadError.invalid }
        query["cursor"] = cursor
      }
      return try await engine.readApplicationJSON(resource: "projects", itemID: nil, query: query)
    case "documentMetadata":
      guard let value, let id = UUID(uuidString: value) else { throw ReadError.invalid }
      return try await engine.readApplicationJSON(resource: "documents", itemID: id, query: [:])
    case "documentDownload", "documentOriginal":
      guard let value, let id = UUID(uuidString: value) else { throw ReadError.invalid }
      return try await engine.downloadApplicationDocument(id, original: operation == "documentOriginal")
    case "projectDetail":
      guard let value, let id = UUID(uuidString: value) else { throw ReadError.invalid }
      return try await engine.readApplicationJSON(resource: "projects", itemID: id, query: [:])
    default: throw ReadError.invalid
    }
  }
}
