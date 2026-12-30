import Foundation
import CryptoKit

/// 原生桥在后台队列调用。资料和会话分开保存，不将原生轮换后的凭据送到 JS。
public enum AccountStore {
    private static let lock = NSLock()
    private static var active = Set<String>()

    public static func accountKey(serverID: String, serverURL: String, userID: String) throws -> String {
        guard let id = UUID(uuidString: userID) else { throw TransportError("invalid_target") }
        let server = serverURL.hasSuffix("/") ? String(serverURL.dropLast()) : serverURL
        let identity = serverID + "\n" + server + "/api/client\n" + id.uuidString.lowercased()
        return SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    static func claim(_ key: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return active.insert(key).inserted
    }
    static func release(_ key: String) {
        lock.lock(); defer { lock.unlock() }
        active.remove(key)
    }
    private static func valid(_ key: String) -> Bool {
        key.utf8.count == 64 && key.allSatisfy { "0123456789abcdef".contains($0) }
    }
    private static func index(_ key: String) -> SessionVault { SessionVault(key: "account." + key) }
    private static func readAccount(_ key: String) throws -> [String:Any]? {
        guard valid(key) else { throw TransportError("invalid_account") }
        guard try index(key).exists(), try SessionVault(key: key).exists() else { return nil }
        let data = try index(key).read()
        guard let record = try? JSONSerialization.jsonObject(with: data) as? [String:Any],
              record["key"] as? String == key else { throw TransportError("account_mismatch") }
        return record
    }
    public static func loadAccount(key: String) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        guard let record = try readAccount(key) else { return nil }
        return String(decoding: try JSONSerialization.data(withJSONObject: record), as: UTF8.self)
    }
    public static func canOpenOffline(key: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard valid(key), !active.contains(key), (try? readAccount(key)) != nil,
              let data = try? SessionVault(key: key).read(),
              let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let token = value["token"] as? String, !token.isEmpty,
              let refresh = value["refresh_token"] as? String, !refresh.isEmpty else { return false }
        let now = Date()
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return ["refresh_expires_at", "refresh_absolute_expires_at"].allSatisfy { field in
            guard let raw = value[field] as? String,
                  let expiry = fractional.date(from: raw) ?? ISO8601DateFormatter().date(from: raw) else { return false }
            return expiry > now
        }
    }
    public static func listAccounts() throws -> String {
        lock.lock(); defer { lock.unlock() }
        let fm = FileManager.default
        let root = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("MagicChat")
        guard fm.fileExists(atPath: root.path) else { return "[]" }
        var records = [[String:Any]]()
        for key in try fm.contentsOfDirectory(atPath: root.path) where valid(key) {
            do {
                if let record = try readAccount(key) { records.append(record) }
            } catch let error as TransportError where error.code == "account_mismatch" { continue }
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: records), as: UTF8.self)
    }
    public static func saveAccount(key: String, metadata: String) throws {
        lock.lock(); defer { lock.unlock() }
        let data = Data(metadata.utf8)
        guard active.contains(key), try SessionVault(key: key).exists(),
              let record = try JSONSerialization.jsonObject(with: data) as? [String:Any],
              record["key"] as? String == key else { throw TransportError("account_changed") }
        try index(key).save(data)
    }
    // 只使用原生传输撤销指定登录。全程占用账号锁，不打开该账号的业务引擎。
    public static func logoutSaved(key: String, lastUsedAt: Int) async throws -> Bool {
        guard valid(key), claim(key) else { throw TransportError("account_busy") }
        defer { release(key) }
        guard let raw = try loadAccount(key: key),
              let row = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
              let id = row["serverId"] as? String, let server = row["serverUrl"] as? String,
              let user = row["userId"] as? String, (row["user"] as? [String: Any])?["id"] as? String == user,
              row["lastUsedAt"] as? Int == lastUsedAt,
              let url = URL(string: server), url.scheme == "https", url.host != nil, url.user == nil,
              url.password == nil, url.query == nil, url.fragment == nil,
              try accountKey(serverID: id, serverURL: server, userID: user) == key else {
            throw TransportError("account_changed")
        }
        let base = server.hasSuffix("/") ? String(server.dropLast()) : server
        let transport = try Transport(key: key, server: base, user: user, sessionJSON: nil)
        let revoked = (try? await transport.request(path: "/auth/logout", method: "POST", body: nil)) != nil
        await transport.close()
        if try SessionVault(key: key).exists() { throw TransportError("secure_storage") }
        try removeAccount(key: key, forgetSession: false)
        return revoked
    }
    public static func removeAccount(key: String, forgetSession: Bool) throws {
        lock.lock(); defer { lock.unlock() }
        guard valid(key) else { throw TransportError("invalid_account") }
        if forgetSession {
            guard !active.contains(key) else { throw TransportError("account_busy") }
            let session = SessionVault(key: key)
            session.clear()
            if try session.exists() { throw TransportError("secure_storage") }
        }
        index(key).clear()
        if try index(key).exists() { throw TransportError("secure_storage") }
    }
}
