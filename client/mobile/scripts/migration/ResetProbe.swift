import Foundation

// 仅在临时目录使用合成数据，永不访问真实钥匙串。
@main struct ResetProbe {
  enum Fault: Error { case interrupted }

  static func main() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try fm.createDirectory(at: root, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: root) }
    func file(_ name: String, _ bytes: Data = Data([42])) throws -> URL {
      let path = root.appendingPathComponent(name)
      try fm.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
      try bytes.write(to: path)
      return path
    }
    let sdk = try file("Library/Application Support/MagicChat/account/client.db")
    let db = try file("Documents/SQLite/magicchat-messages-v1.db")
    let wal = try file("Documents/SQLite/magicchat-messages-v1.db-wal")
    let other = try file("Documents/SQLite/magicchat-messages-v1.db.other")
    let cache = try file("Library/Caches/magicchat-resources-v1/files/sample")
    let keep = ["@magicchat/servers/v1": "servers", "@magicchat/theme-preference/v1": "dark", "@magicchat/sdk/auto-account/v1": "new"]
    var entries = keep
    entries["@magicchat/account-index/v2"] = "old"
    let manifest = try file("Library/Application Support/fixture/RCTAsyncLocalStorage_V1/manifest.json", JSONSerialization.data(withJSONObject: entries))
    var calls = 0
    var pending = true
    func run(_ confirmed: Bool) throws -> String {
      try LegacyReset(bundle: "fixture", root: root) { remove in
        if remove {
          calls += 1
          if calls == 1 { throw Fault.interrupted }
          pending = false
        }
        return pending
      }.run(confirmed: confirmed)
    }
    func expect(_ value: Bool) { precondition(value) }
    expect(LegacyReset.legacyKey("magicchat.session.v2.account_v2_ab12"))
    expect(!LegacyReset.legacyKey("magicchat.push.reminder.v1"))
    expect(!LegacyReset.legacyKey("other-magicchat.credentials.v1.abcdef12"))
    try expect(run(false) == "consent" && run(false) == "consent" && calls == 0)
    try expect((JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as? [String: String]) == entries)
    do { _ = try run(true); preconditionFailure() } catch Fault.interrupted {}
    try expect(run(false) == "interrupted" && calls == 1)
    try expect(run(true) == "ready" && calls == 2)
    for path in [db, wal, cache] { expect(!fm.fileExists(atPath: path.path)) }
    for path in [sdk, other] { try expect(Data(contentsOf: path) == Data([42])) }
    try expect((JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as? [String: String]) == keep)
    try Data([7]).write(to: db)
    try expect(run(false) == "ready" && Data(contentsOf: db) == Data([7]) && calls == 2)
    print("已验证 iOS 取消、中断、重试、保留项和完成防重。")
  }
}
