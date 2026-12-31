import AVFAudio
import CallKit
import Foundation

func rtcIncomingRingDelay(expires: Double, now: Double) -> TimeInterval {
  max(0, min(30, (expires - now) / 1000))
}

final class CallBridge: NSObject, CXProviderDelegate {
  var businessID = ""
  var pushGrant = ""
  var pushRoute = ""
  var pushExpires: Double = 0
  let provider: CXProvider
  let controller: CXCallController
  private let defaults: UserDefaults
  private let audioDidActivate: (AVAudioSession) -> Void
  private let audioDidDeactivate: (AVAudioSession) -> Void
  var scope = ""
  var callID: UUID?
  var incoming = false
  private var ringing = false
  private var answered = false
  private var answering = false
  private var answerCompletions: [(Bool) -> Void] = []
  var reportedConnected = false
  var deadline: DispatchWorkItem?
  private var generation = UUID()
  private var actionRevision: UInt64 = 0
  var emit: (([String: String]) -> Void)?
  init(
    provider: CXProvider? = nil, controller: CXCallController = CXCallController(),
    defaults: UserDefaults = .standard,
    audioDidActivate: @escaping (AVAudioSession) -> Void = { _ in },
    audioDidDeactivate: @escaping (AVAudioSession) -> Void = { _ in }
  ) {
    let config = CXProviderConfiguration()
    config.supportsVideo = true
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false
    self.provider = provider ?? CXProvider(configuration: config)
    self.controller = controller
    self.defaults = defaults
    self.audioDidActivate = audioDidActivate
    self.audioDidDeactivate = audioDidDeactivate
    super.init()
    self.provider.setDelegate(self, queue: .main)
  }
  func action(_ name: String) {
    guard let id = callID else { return }
    actionRevision &+= 1
    var event = [
      "scope": scope, "id": businessID.isEmpty ? id.uuidString.lowercased() : businessID,
      "callUUID": id.uuidString.lowercased(), "action": name,
      "eventId": UUID().uuidString,
    ]
    if !pushGrant.isEmpty {
      event["grantId"] = pushGrant
      event["routeToken"] = pushRoute
      event["expiresAt"] = String(pushExpires)
    }
    defaults.set(event, forKey: "rtc_system_action")
    emit?(event)
  }
  func clear() {
    if let id = callID { provider.reportCall(with: id, endedAt: Date(), reason: .remoteEnded) }
    reset()
  }
  private func reset() {
    if let id = callID { rememberEnded(id) }
    generation = UUID()
    deadline?.cancel()
    deadline = nil
    callID = nil
    businessID = ""
    scope = ""
    pushGrant = ""
    pushRoute = ""
    pushExpires = 0
    incoming = false
    ringing = false
    answered = false
    answering = false
    reportedConnected = false
    completeAnswer(false)
  }
  func sync(
    scope: String, id: String, name: String, phase: String, video: Bool, expires: Double,
    callUUID: String,
    done: @escaping (Bool) -> Void
  ) {
    guard let uuid = UUID(uuidString: callUUID) else {
      done(false)
      return
    }
    if phase == "ended" {
      if businessID == id && self.scope == scope && callID == uuid { clear() }
      done(true)
      return
    }
    if callID != nil && (callID != uuid || (!self.scope.isEmpty && self.scope != scope)) { clear() }
    self.scope = scope
    businessID = id
    if !scope.isEmpty {
      pushGrant = ""
      pushRoute = ""
      pushExpires = 0
    }
    if callID == nil {
      self.scope = scope
      callID = uuid
      generation = UUID()
      let currentGeneration = generation
      incoming = phase == "ringing"
      ringing = incoming
      let update = CXCallUpdate()
      update.localizedCallerName = name
      update.remoteHandle = CXHandle(type: .generic, value: name)
      update.hasVideo = video
      update.supportsHolding = false
      update.supportsGrouping = false
      update.supportsUngrouping = false
      update.supportsDTMF = false
      if incoming {
        provider.reportNewIncomingCall(with: uuid, update: update) { error in
          DispatchQueue.main.async {
            guard self.callID == uuid && self.generation == currentGeneration else {
              done(false)
              return
            }
            if error != nil { self.clear() }
            done(error == nil)
          }
        }
        let expire = DispatchWorkItem { [weak self] in
          guard let self, self.callID == uuid && self.generation == currentGeneration else {
            return
          }
          self.provider.reportCall(with: uuid, endedAt: Date(), reason: .unanswered)
          self.reset()
        }
        deadline = expire
        DispatchQueue.main.asyncAfter(
          deadline: .now() + rtcIncomingRingDelay(
            expires: expires, now: Date().timeIntervalSince1970 * 1000),
          execute: expire)
      } else {
        let start = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: name))
        start.isVideo = video
        controller.request(CXTransaction(action: start)) { error in
          DispatchQueue.main.async {
            guard self.callID == uuid && self.generation == currentGeneration else {
              done(false)
              return
            }
            if error != nil {
              self.clear()
            } else if phase == "connected" && !self.reportedConnected {
              self.provider.reportOutgoingCall(with: uuid, connectedAt: Date())
              self.reportedConnected = true
            }
            done(error == nil)
          }
        }
      }
      return
    }
    if phase != "ringing" {
      ringing = false
      deadline?.cancel()
      deadline = nil
    }
    if phase == "connected" {
      deadline?.cancel()
      deadline = nil
      if !incoming && !reportedConnected {
        provider.reportOutgoingCall(with: uuid, connectedAt: Date())
      }
      reportedConnected = true
    }
    if incoming && (phase == "connecting" || phase == "connected") {
      answerIncomingCall(uuid, done: done)
    } else {
      done(true)
    }
  }
  private func completeAnswer(_ success: Bool) {
    let completions = answerCompletions
    answerCompletions.removeAll()
    completions.forEach { $0(success) }
  }
  private func answerIncomingCall(_ uuid: UUID, done: @escaping (Bool) -> Void) {
    if answered {
      done(true)
      return
    }
    if answering {
      if answerCompletions.isEmpty { done(true) }
      else { answerCompletions.append(done) }
      return
    }
    answering = true
    answerCompletions.append(done)
    let currentGeneration = generation
    controller.request(CXTransaction(action: CXAnswerCallAction(call: uuid))) { error in
      DispatchQueue.main.async {
        guard self.callID == uuid && self.generation == currentGeneration && !self.answered else {
          return
        }
        if error != nil { self.answering = false }
        self.completeAnswer(error == nil)
      }
    }
  }
  func providerDidReset(_ provider: CXProvider) {
    action("end")
    clear()
  }
  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard action.callUUID == callID else {
      action.fail()
      return
    }
    if !answered { self.action("answer") }
    answered = true
    answering = false
    ringing = false
    deadline?.cancel()
    deadline = nil
    action.fulfill()
    completeAnswer(true)
  }
  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    guard action.callUUID == callID else {
      action.fulfill()
      return
    }
    self.action("end")
    reset()
    action.fulfill()
  }
  func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    guard action.callUUID == callID else {
      action.fail()
      return
    }
    provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: Date())
    action.fulfill()
  }
  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    guard action.callUUID == callID else {
      action.fail()
      return
    }
    self.action(action.isMuted ? "mute" : "unmute")
    action.fulfill()
  }
  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    audioDidActivate(audioSession)
  }
  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    audioDidDeactivate(audioSession)
  }
}

// The PushKit delegate forwards its payload here before starting JS or making
// authenticated network requests. CallKit remains the first external action.
extension CallBridge {
  @discardableResult
  func receiveCancellation(_ data: [AnyHashable: Any]) -> Bool {
    guard data["event"] as? String == "rtc.invitation.cancelled",
      let rawUUID = data["call_uuid"] as? String, let uuid = UUID(uuidString: rawUUID),
      let grant = data["grant_id"] as? String, !grant.isEmpty
    else { return false }
    rememberEnded(uuid)
    if callID == uuid && ringing { clear() }
    if let action = defaults.dictionary(forKey: "rtc_system_action"),
      (action["callUUID"] as? String)?.lowercased() == uuid.uuidString.lowercased(),
      action["action"] as? String == "incoming"
    {
      defaults.removeObject(forKey: "rtc_system_action")
    }
    return true
  }

  private func completedCalls() -> [String: Double] {
    let now = Date().timeIntervalSince1970
    let retained =
      (defaults.dictionary(forKey: "rtc_system_completed_calls") as? [String: Double] ?? [:])
      .filter { $0.value > now }
    defaults.set(retained, forKey: "rtc_system_completed_calls")
    return retained
  }

  private func rememberEnded(_ uuid: UUID) {
    var completed = completedCalls()
    completed[uuid.uuidString.lowercased()] = Date().timeIntervalSince1970 + 30
    defaults.set(completed, forKey: "rtc_system_completed_calls")
  }

  func receiveIncomingPush(
    _ data: [AnyHashable: Any], isVoIP: Bool, completion: @escaping () -> Void
  ) {
    // Every VoIP callback reports to CallKit, including duplicates and expired
    // payloads. No JS startup or authenticated network request precedes report.
    let payloadUUID = (data["call_uuid"] as? String).flatMap(UUID.init(uuidString:))
    let uuid = payloadUUID ?? UUID()
    let grant = data["grant_id"] as? String ?? ""
    let route = data["route_token"] as? String ?? ""
    let expires = (data["call_expires_at"] as? NSNumber)?.doubleValue ?? 0
    let now = Date().timeIntervalSince1970 * 1000
    let completed = completedCalls()[uuid.uuidString.lowercased()] != nil
    let valid =
      isVoIP && payloadUUID != nil && !completed
      && data["event"] as? String == "rtc.invitation.created" && !grant.isEmpty
      // Accept up to five seconds of server/device clock offset. sync still
      // caps the local ringing timer at thirty seconds without extending it.
      && route.count >= 32 && expires.isFinite && expires > now && expires <= now + 35000
    let bridge = self
    let update = CXCallUpdate()
    update.localizedCallerName = "即应来电"
    update.remoteHandle = CXHandle(type: .generic, value: "即应来电")
    if bridge.callID != nil || !valid {
      if bridge.callID != uuid && !completed { rememberEnded(uuid) }
      bridge.provider.reportNewIncomingCall(with: uuid, update: update) { error in
        DispatchQueue.main.async {
          // The current call may have changed while CallKit was reporting.
          // Preserve a new authenticated call with this UUID; clean up an old
          // duplicate report if its original call has already ended.
          if error == nil && bridge.callID != uuid {
            bridge.provider.reportCall(with: uuid, endedAt: Date(), reason: .unanswered)
          }
          completion()
        }
      }
      return
    }
    let revision = actionRevision
    bridge.sync(
      scope: "", id: uuid.uuidString.lowercased(), name: "即应来电", phase: "ringing", video: false,
      expires: expires, callUUID: uuid.uuidString
    ) { success in
      // A user may answer before the initial report completion. Its persisted
      // intent must survive until JS consumes it.
      if success && bridge.actionRevision == revision && bridge.scope.isEmpty {
        bridge.action("incoming")
      }
      completion()
    }
    bridge.businessID = ""
    bridge.pushGrant = grant
    bridge.pushRoute = route
    bridge.pushExpires = expires
  }
}
