import Foundation

// 仅在应用内定义操作与参数，不把通用路径、凭据或请求配置暴露给 JS。
enum AppReads {
  private enum ReadError: Error { case invalid }

  static func releaseFile(_ raw: String) throws {
    guard let file = URL(string: raw), file.isFileURL,
          file.deletingLastPathComponent().standardizedFileURL == FileManager.default.temporaryDirectory.appendingPathComponent("magicchat-application-files", isDirectory: true).standardizedFileURL,
          UUID(uuidString: file.deletingPathExtension().lastPathComponent) != nil, file.pathExtension == "download" else { throw ReadError.invalid }
    if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
  }
  static func read(_ engine: Engine, operation: String, value: String?) async throws -> String {
    switch operation {
    case "integrationRequest":
      guard let value, value.utf8.count <= 65536,
            let request = try JSONSerialization.jsonObject(with: Data(value.utf8)) as? [String: Any],
            let method = request["method"] as? String, let path = request["path"] as? String else { throw ReadError.invalid }
      let allowed = (method == "GET" && ["/info", "/documents/workspace", "/rtc/launch"].contains(path))
        || (method == "POST" && ["/auth/oidc-bootstrap", "/push/routes/resolve"].contains(path))
        || (method == "PUT" && path == "/push/grants")
        || (method == "POST" && path.range(of: #"^/push/grants/[A-Za-z0-9_.:-]{1,256}/revoke$"#, options: [.regularExpression, .caseInsensitive]) != nil)
      guard allowed, Set(request.keys).isSubset(of: ["method", "path", "body"]),
            method == "GET" ? request["body"] == nil : request["body"] is [String: Any] else { throw ReadError.invalid }
      let body = try request["body"].map { try JSONSerialization.data(withJSONObject: $0) }
      return try await engine.requestApplicationJSON(path: path, method: method, body: body)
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
      let directory = FileManager.default.temporaryDirectory.appendingPathComponent("magicchat-application-files", isDirectory: true)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let file = directory.appendingPathComponent(UUID().uuidString.lowercased() + ".download")
      try await engine.downloadApplicationFile(resource: "documents", itemID: id, variant: operation == "documentOriginal" ? "original" : "download", destination: file, maxBytes: 50 * 1024 * 1024)
      return file.absoluteString
    case "projectDetail":
      guard let value, let id = UUID(uuidString: value) else { throw ReadError.invalid }
      return try await engine.readApplicationJSON(resource: "projects", itemID: id, query: [:])
    default: throw ReadError.invalid
    }
  }
}
