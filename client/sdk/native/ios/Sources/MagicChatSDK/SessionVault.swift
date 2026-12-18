import Foundation
import Security

// 服务名和账号键属于已有 Keychain 存储契约，不能随模块名变化。
struct SessionVault {
    let key: String
    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key,
         kSecAttrService as String: "com.magicchat.sdk"]
    }
    func read() throws -> Data {
        var q = query
        q[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess, let data = result as? Data
        else { throw TransportError("session_required") }
        return data
    }
    func save(_ data: Data) throws {
        let values: [String: Any] = [kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(values) { _, v in v } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw TransportError("secure_storage") }
    }
    func exists() throws -> Bool {
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        if status == errSecItemNotFound { return false }
        guard status == errSecSuccess else { throw TransportError("secure_storage") }
        return true
    }
    func clear() { SecItemDelete(query as CFDictionary) }
}
