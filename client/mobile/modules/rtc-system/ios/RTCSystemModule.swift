import AVFAudio
import AVKit
import CallKit
import ExpoModulesCore
import livekit_react_native_webrtc

extension CallBridge {
  static let shared = CallBridge(
    audioDidActivate: { LKRTCAudioSession.sharedInstance().audioSessionDidActivate($0) },
    audioDidDeactivate: { LKRTCAudioSession.sharedInstance().audioSessionDidDeactivate($0) })
}

public final class RTCSystemModule: Module {
  private var bridge: CallBridge?
  private var pictureInPictureScope = ""
  private var pictureInPictureActive = false
  private var pictureInPictureStarts: [UUID: Promise] = [:]
  private var pictureInPictureObserver: NSObjectProtocol?
  private func finishPictureInPictureStarts(_ started: Bool) {
    let pending = pictureInPictureStarts
    pictureInPictureStarts.removeAll()
    for promise in pending.values { promise.resolve(started) }
  }
  public func definition() -> ModuleDefinition {
    Name("MagicChatRTCSystem")
    Events("onCallAction", "onVoIPToken", "onPictureInPicture")
    // Address the mounted AVKit source directly. Fabric does not guarantee
    // that a legacy UIManager view registry contains its native children.
    AsyncFunction("setIOSPictureInPictureAsync") { (scope: String, start: Bool, promise: Promise) in
      guard !scope.isEmpty, self.pictureInPictureScope == scope else {
        promise.resolve(false)
        return
      }
      if start {
        if self.pictureInPictureActive { promise.resolve(true); return }
        let request = UUID()
        self.pictureInPictureStarts[request] = promise
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
          guard let self, let pending = self.pictureInPictureStarts.removeValue(forKey: request) else { return }
          let started = self.pictureInPictureScope == scope && self.pictureInPictureActive
          if !started && self.pictureInPictureScope == scope {
            NotificationCenter.default.post(name: Notification.Name("MagicChatMeetingPiPCommand"), object: nil,
                                            userInfo: ["scope": scope, "start": false])
          }
          pending.resolve(started)
        }
      } else {
        self.finishPictureInPictureStarts(false)
        promise.resolve(true)
      }
      NotificationCenter.default.post(name: Notification.Name("MagicChatMeetingPiPCommand"), object: nil,
                                      userInfo: ["scope": scope, "start": start])
    }.runOnQueue(.main)
    AsyncFunction("configurePictureInPictureAsync") { (scope: String, enabled: Bool) -> Bool in
      if enabled {
        if self.pictureInPictureScope != scope {
          self.finishPictureInPictureStarts(false)
          self.pictureInPictureActive = false
        }
        self.pictureInPictureScope = scope
      }
      else if self.pictureInPictureScope == scope {
        self.finishPictureInPictureStarts(false)
        self.pictureInPictureActive = false
        self.sendEvent("onPictureInPicture", ["scope": scope, "active": false, "restore": false])
        self.pictureInPictureScope = ""
      }
      return AVPictureInPictureController.isPictureInPictureSupported()
    }.runOnQueue(.main)
    AsyncFunction("isPictureInPictureAsync") { self.pictureInPictureActive }.runOnQueue(.main)
    AsyncFunction("isPictureInPictureSupportedAsync") { AVPictureInPictureController.isPictureInPictureSupported() }
    OnCreate {
      DispatchQueue.main.async {
        self.pictureInPictureObserver = NotificationCenter.default.addObserver(
          forName: NSNotification.Name("MagicChatPictureInPictureChanged"), object: nil, queue: .main
        ) { [weak self] notification in
          guard let self, !self.pictureInPictureScope.isEmpty,
                notification.userInfo?["scope"] as? String == self.pictureInPictureScope,
                let active = notification.userInfo?["active"] as? Bool else { return }
          self.pictureInPictureActive = active
          if active || notification.userInfo?["failed"] as? Bool == true {
            self.finishPictureInPictureStarts(active)
          }
          var event: [String: Any] = [
            "scope": self.pictureInPictureScope, "active": active,
            "restore": notification.userInfo?["restore"] as? Bool ?? false,
          ]
          if notification.userInfo?["starting"] as? Bool == true { event["starting"] = true }
          if let presentation = notification.userInfo?["presentation"] as? String,
             ["compact", "fullScreen"].contains(presentation) { event["presentation"] = presentation }
          self.sendEvent("onPictureInPicture", event)
        }
        let bridge = CallBridge.shared
        bridge.emit = { [weak self] value in self?.sendEvent("onCallAction", value) }
        self.bridge = bridge
        VoIPRegistry.shared.emit = { [weak self] token in
          self?.sendEvent("onVoIPToken", ["token": token])
        }
      }
    }
    AsyncFunction("syncAsync") {
      (
        scope: String, id: String, name: String, phase: String, video: Bool, expires: Double,
        callUUID: String,
        promise: Promise
      ) in
      DispatchQueue.main.async {
        guard let bridge = self.bridge else {
          promise.resolve(false)
          return
        }
        bridge.sync(
          scope: scope, id: id, name: name, phase: phase, video: video, expires: expires,
          callUUID: callUUID,
          done: { promise.resolve($0) })
      }
    }
    AsyncFunction("clearAsync") { (scope: String) in
      DispatchQueue.main.async {
        if self.bridge?.scope == scope { self.bridge?.clear() }
        if UserDefaults.standard.dictionary(forKey: "rtc_system_action")?["scope"] as? String
          == scope
        {
          UserDefaults.standard.removeObject(forKey: "rtc_system_action")
        }
      }
    }
    AsyncFunction("clearGrantAsync") { (grant: String) in
      DispatchQueue.main.async {
        if self.bridge?.pushGrant == grant { self.bridge?.clear() }
        if UserDefaults.standard.dictionary(forKey: "rtc_system_action")?["grantId"] as? String
          == grant
        {
          UserDefaults.standard.removeObject(forKey: "rtc_system_action")
        }
      }
    }
    AsyncFunction("endCallAsync") { (uuid: String) in
      DispatchQueue.main.async {
        if self.bridge?.callID?.uuidString.lowercased() == uuid.lowercased() {
          self.bridge?.clear()
        }
      }
    }
    AsyncFunction("getVoIPTokenAsync") { (promise: Promise) in
      DispatchQueue.main.async {
        VoIPRegistry.shared.enable()
        promise.resolve(VoIPRegistry.shared.token)
      }
    }
    AsyncFunction("disableVoIPAsync") { DispatchQueue.main.async { VoIPRegistry.shared.disable() } }
    AsyncFunction("getPendingActionAsync") {
      UserDefaults.standard.dictionary(forKey: "rtc_system_action")
    }
    AsyncFunction("consumeActionAsync") { (id: String) in
      if UserDefaults.standard.dictionary(forKey: "rtc_system_action")?["eventId"] as? String == id
      {
        UserDefaults.standard.removeObject(forKey: "rtc_system_action")
      }
    }
    OnDestroy {
      DispatchQueue.main.async {
        self.finishPictureInPictureStarts(false)
        if let observer = self.pictureInPictureObserver { NotificationCenter.default.removeObserver(observer) }
        self.pictureInPictureObserver = nil
        self.bridge?.emit = nil
        VoIPRegistry.shared.emit = nil
        self.bridge = nil
      }
    }
  }
}
