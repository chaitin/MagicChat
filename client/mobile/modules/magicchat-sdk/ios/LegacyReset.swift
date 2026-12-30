import Foundation
import Darwin
import CryptoKit
import Security

// 只在旧业务和 SDK 都没有打开时执行。JS 只能传确认状态，不能指定路径或键。
struct LegacyReset {
  enum Failure: Error { case unsafePath, invalidIndex, keychain, interrupted }
  private static let mutex = NSLock()
  private static let keys: Set<String> = [
    "@magicchat/account-index/v2", "@magicchat/auth-session/v1", "@magicchat/account-migration/v2",
    "@magicchat/resource-cache/v1", "@magicchat/push-revocations/v2"
  ]
  private static let services = ["app:no-auth", "app:auth", "app"]
  private let root: URL
  private let bundle: String
  private let secrets: (_ remove: Bool) throws -> Bool

  init(bundle: String, root: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true),
       secrets: @escaping (Bool) throws -> Bool = LegacyReset.keychain) {
    self.bundle = bundle
    self.root = root.resolvingSymlinksInPath()
    self.secrets = secrets
  }

  static func legacyKey(_ name: String) -> Bool {
    name.range(of: #"\Amagicchat\.(?:(?:session|login-account)\.v2\.account_v2_[0-9a-f]+|credentials\.v1\.[0-9a-f]{8}|push\.(?:installation|delegation|pending-route)\.v1)\z"#, options: .regularExpression) != nil
  }

  // Expo SecureStore 的旧服务名及现用后缀。只取属性和持久引用，不读取登录值。
  static func keychain(_ remove: Bool) throws -> Bool {
    var found = false
    for service in services {
      let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
        kSecReturnAttributes as String: true, kSecReturnPersistentRef as String: true,
        kSecMatchLimit as String: kSecMatchLimitAll, kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail
      ]
      var result: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &result)
      if status == errSecItemNotFound { continue }
      guard status == errSecSuccess, let items = result as? [[String: Any]] else { throw Failure.keychain }
      for item in items {
        guard let data = item[kSecAttrGeneric as String] as? Data,
              let key = String(data: data, encoding: .utf8), legacyKey(key) else { continue }
        let account = item[kSecAttrAccount as String]
        guard (account as? Data) == data || (account as? String) == key,
              let ref = item[kSecValuePersistentRef as String] as? Data else { throw Failure.keychain }
        found = true
        if remove {
          let deletion = [kSecValuePersistentRef as String: ref] as CFDictionary
          let code = SecItemDelete(deletion)
          guard code == errSecSuccess || code == errSecItemNotFound else { throw Failure.keychain }
        }
      }
    }
    return found
  }

  // 文件不存在与无法读取必须区分；拒绝父目录或末端路径被符号链接替换。
  private func exists(_ path: URL, directory: Bool = false) throws -> Bool {
    let prefix = root.path + "/"
    guard path.standardizedFileURL.path.hasPrefix(prefix) else { throw Failure.unsafePath }
    var current = root
    let parts = path.path.dropFirst(prefix.count).split(separator: "/")
    for (i, part) in parts.enumerated() {
      guard part != "..", part != "." else { throw Failure.unsafePath }
      current.appendPathComponent(String(part))
      var info = stat()
      if lstat(current.path, &info) != 0 {
        if errno == ENOENT { return false }
        throw Failure.unsafePath
      }
      let folder = i < parts.count - 1 || directory
      guard (info.st_mode & mode_t(S_IFMT)) == mode_t(folder ? S_IFDIR : S_IFREG) else { throw Failure.unsafePath }
    }
    return true
  }

  // AsyncStorage 2.x 的大值存放在以 RCTMD5Hash(key) 命名的文件里。只操作白名单，
  // 不用 clear()，也不让坏清单被当作空存储覆盖。此时尚未挂载任何偏好读写者。
  private func index(_ folder: URL, remove: Bool) throws -> Bool {
    guard try exists(folder, directory: true) else { return false }
    let manifest = folder.appendingPathComponent("manifest.json")
    var values: [String: Any] = [:]
    if try exists(manifest) {
      let raw = try Data(contentsOf: manifest)
      guard let parsed = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
            parsed.values.allSatisfy({ $0 is String || $0 is NSNull }) else { throw Failure.invalidIndex }
      values = parsed
    }
    let matches = Self.keys.intersection(values.keys)
    var found = !matches.isEmpty
    for key in Self.keys {
      let fileName = Insecure.MD5.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
      let file = folder.appendingPathComponent(fileName)
      if try exists(file) {
        found = true
        if remove { try FileManager.default.removeItem(at: file) }
      }
    }
    if remove && !matches.isEmpty {
      for key in matches { values.removeValue(forKey: key) }
      try JSONSerialization.data(withJSONObject: values).write(to: manifest, options: .atomic)
      guard let saved = try JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as? NSDictionary,
            saved.isEqual(values as NSDictionary) else { throw Failure.invalidIndex }
    }
    return found
  }

  private func visit(remove: Bool) throws -> Bool {
    let documents = root.appendingPathComponent("Documents")
    let indices = ["Library/Application Support/" + bundle + "/RCTAsyncLocalStorage_V1",
                   "Documents/RCTAsyncLocalStorage_V1", "Documents/RNCAsyncLocalStorage_V1", "Documents/RCTAsyncLocalStorage"]
    var found = false
    for name in indices {
      if try index(root.appendingPathComponent(name), remove: remove) { found = true }
    }
    if try secrets(remove) { found = true }
    for suffix in ["-wal", "-shm", "-journal", ""] {
      let item = documents.appendingPathComponent("SQLite/magicchat-messages-v1.db" + suffix)
      if try exists(item) {
        found = true
        if remove { try FileManager.default.removeItem(at: item) }
      }
    }
    let cache = root.appendingPathComponent("Library/Caches/magicchat-resources-v1")
    if try exists(cache, directory: true) {
      found = true
      if remove { try FileManager.default.removeItem(at: cache) }
    }
    return found
  }

  func run(confirmed: Bool) throws -> String {
    Self.mutex.lock(); defer { Self.mutex.unlock() }
    var folder = root.appendingPathComponent("Library/Application Support/" + bundle + "/LegacyReset", isDirectory: true)
    let marker = folder.appendingPathComponent("v1")
    let pending = try exists(marker)
    if pending {
      let value = try Data(contentsOf: marker)
      if value == Data([2]) { return "ready" }
      guard value == Data([1]) else { throw Failure.interrupted }
    }
    let old = try visit(remove: false)
    if (pending || old) && !confirmed { return pending ? "interrupted" : "consent" }
    if try !exists(folder, directory: true) {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }
    var flags = URLResourceValues()
    flags.isExcludedFromBackup = true
    try folder.setResourceValues(flags)
    func mark(_ value: UInt8) throws {
      try Data([value]).write(to: marker, options: .atomic)
      guard try Data(contentsOf: marker) == Data([value]) else { throw Failure.interrupted }
    }
    if pending || old {
      if !pending { try mark(1) }
      _ = try visit(remove: true)
      guard try !visit(remove: false) else { throw Failure.interrupted }
    }
    try mark(2)
    return "ready"
  }
}
