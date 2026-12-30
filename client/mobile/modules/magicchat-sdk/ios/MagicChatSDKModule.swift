import ExpoModulesCore
import Foundation

public final class MagicChatSDKModule: Module {
  private let lock = NSLock()
  private var engines: [String: Engine] = [:]
  private var destroyed = false
  private var resetOffered = false
  private var productReady = false
  private let bundle = Bundle.main.bundleIdentifier ?? ""
  private var productBuild: Bool {
    bundle == "cloud.baizhi.chat" || bundle == "cloud.baizhi.chat.sdkcandidate"
  }
  private enum BridgeError: Error { case unavailable }

  private func prepareProduct(_ confirmed: Bool) throws -> String {
    lock.lock(); defer { lock.unlock() }
    guard productBuild, !destroyed, engines.isEmpty else { throw BridgeError.unavailable }
    if productReady { return "ready" }
    guard !confirmed || resetOffered else { throw BridgeError.unavailable }
    resetOffered = false
    do {
      let state = try LegacyReset(bundle: bundle).run(confirmed: confirmed)
      resetOffered = state == "consent" || state == "interrupted"
      productReady = state == "ready"
      return state
    } catch {
      // 不向 JS 暴露文件路径、索引或钥匙串元数据。
      throw BridgeError.unavailable
    }
  }

  private func lookup(_ id: String) -> Engine? {
    lock.lock(); defer { lock.unlock() }
    return engines[id]
  }

  public func definition() -> ModuleDefinition {
    Name("MagicChatSDK")
    Events("onFrame", "onSpeech")
    AsyncFunction("prepareProduct") { (confirmed: Bool) in
      try self.prepareProduct(confirmed)
    }
    AsyncFunction("openSpeech") { (id: String, stream: String) in
      guard let engine = self.lookup(id) else { throw BridgeError.unavailable }
      engine.openSpeech(stream) { [weak self, weak engine] frame in
        guard let self, let engine, self.lookup(id) === engine else { return }
        self.sendEvent("onSpeech", ["id": id, "stream": stream, "frame": frame])
      }
    }
    AsyncFunction("releaseAppFile") { (uri: String) in try AppReads.releaseFile(uri) }
    AsyncFunction("readAppData") { (id: String, operation: String, value: String?) async throws -> String in
      guard let engine = self.lookup(id) else { throw BridgeError.unavailable }
      do {
        let response = try await AppReads.read(engine, operation: operation, value: value)
        guard self.lookup(id) === engine else {
          if operation == "documentDownload" || operation == "documentOriginal" { try? AppReads.releaseFile(response) }
          throw BridgeError.unavailable
        }
        return response
      } catch { throw BridgeError.unavailable }
    }
    AsyncFunction("writeSpeech") { (id: String, stream: String, pcm: Data) in
      guard let engine = self.lookup(id) else { throw BridgeError.unavailable }
      engine.writeSpeech(stream, pcm: pcm)
    }
    AsyncFunction("closeSpeech") { (id: String, stream: String) -> Void in
      self.lookup(id)?.closeSpeech(stream)
    }
    AsyncFunction("accountKey") { (server: String, url: String, user: String) in
      try AccountStore.accountKey(serverID: server, serverURL: url, userID: user)
    }
    AsyncFunction("listAccounts") { try AccountStore.listAccounts() }
    AsyncFunction("canOpenOffline") { (key: String) in AccountStore.canOpenOffline(key: key) }
    AsyncFunction("loadAccount") { (key: String) in try AccountStore.loadAccount(key: key) }
    AsyncFunction("saveAccount") { (key: String, metadata: String) in
      try AccountStore.saveAccount(key: key, metadata: metadata)
    }
    AsyncFunction("removeAccount") { (key: String, forget: Bool) in
      try AccountStore.removeAccount(key: key, forgetSession: forget)
    }
    AsyncFunction("logoutSaved") { (key: String, lastUsedAt: Int) async throws -> Bool in
      try await AccountStore.logoutSaved(key: key, lastUsedAt: lastUsedAt)
    }
    AsyncFunction("openEngine") { (id: String, server: String, url: String, user: String, session: String?) in
      self.lock.lock(); defer { self.lock.unlock() }
      guard !self.destroyed, self.engines[id] == nil,
            self.productReady || self.bundle == "cloud.baizhi.chat.sdkdebug" else { throw BridgeError.unavailable }
      self.engines[id] = try Engine(serverID: server, serverURL: url, userID: user, sessionJSON: session) { [weak self] frame in
        guard let self, self.lookup(id) != nil else { return }
        self.sendEvent("onFrame", ["id": id, "frame": frame])
      }
    }
    AsyncFunction("post") { (id: String, frame: String) in
      guard let engine = self.lookup(id) else { throw BridgeError.unavailable }
      engine.post(frame)
    }
    AsyncFunction("close") { (id: String) -> Void in self.lookup(id)?.close() }
    AsyncFunction("release") { (id: String) -> Void in
      self.lock.lock()
      let engine = self.engines.removeValue(forKey: id)
      self.lock.unlock()
      engine?.close()
    }
    OnDestroy {
      self.lock.lock()
      self.destroyed = true
      let pending = self.engines
      self.engines.removeAll()
      self.lock.unlock()
      pending.values.forEach { $0.close() }
    }
  }
}
