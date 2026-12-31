import AVFAudio
import CallKit
import UIKit

// CallKit boundary responses are controlled; the production bridge, Swift
// timers, action objects, event persistence and SDK types run in iOS Simulator.
private final class RecordingProvider: CXProvider {
  var incoming: [(UUID, (Error?) -> Void)] = []
  var ended: [UUID] = []
  var connected: [UUID] = []
  override func reportNewIncomingCall(
    with UUID: UUID, update: CXCallUpdate, completion: @escaping (Error?) -> Void
  ) { incoming.append((UUID, completion)) }
  override func reportCall(with UUID: UUID, endedAt: Date?, reason: CXCallEndedReason) {
    ended.append(UUID)
  }
  override func reportOutgoingCall(with UUID: UUID, connectedAt: Date?) {
    connected.append(UUID)
  }
  override func reportOutgoingCall(with UUID: UUID, startedConnectingAt: Date?) {}
}

private final class RecordingController: CXCallController {
  var transactions: [CXTransaction] = []
  var completions: [(Error?) -> Void] = []
  override func request(_ transaction: CXTransaction, completion: @escaping (Error?) -> Void) {
    transactions.append(transaction)
    completions.append(completion)
  }
}

private final class RecordingAnswerAction: CXAnswerCallAction {
  var fulfilled = false
  override func fulfill() {
    fulfilled = true
    super.fulfill()
  }
}
private final class RecordingEndAction: CXEndCallAction {
  var fulfilled = false
  override func fulfill() {
    fulfilled = true
    super.fulfill()
  }
}

private struct Failure: Error, CustomStringConvertible {
  let description: String
}
private func check(_ value: @autoclosure () -> Bool, _ message: String) throws {
  if !value() { throw Failure(description: message) }
}
private func until(_ label: String, _ predicate: () -> Bool) async throws {
  let end = Date().addingTimeInterval(1)
  while !predicate() && Date() < end {
    try await Task.sleep(nanoseconds: 5_000_000)
  }
  try check(predicate(), label)
}

private final class Harness {
  let provider = RecordingProvider(configuration: CXProviderConfiguration())
  let controller = RecordingController()
  let suite = "rtc-bridge-test-" + UUID().uuidString
  let defaults: UserDefaults
  let bridge: CallBridge
  let uuid = UUID()
  init() {
    defaults = UserDefaults(suiteName: suite)!
    bridge = CallBridge(provider: provider, controller: controller, defaults: defaults)
  }
  func sync(
    _ phase: String = "ringing", uuid: UUID? = nil, scope: String = "account",
    id: String = "session", expires: Double? = nil, done: @escaping (Bool) -> Void = { _ in }
  ) {
    bridge.sync(
      scope: scope, id: id, name: "Test caller", phase: phase, video: false,
      expires: expires ?? Date().addingTimeInterval(30).timeIntervalSince1970 * 1000,
      callUUID: (uuid ?? self.uuid).uuidString, done: done)
  }
  func seedRoute() {
    bridge.pushGrant = "grant"
    bridge.pushRoute = "opaque-route"
    bridge.pushExpires = Date().addingTimeInterval(30).timeIntervalSince1970 * 1000
  }
  func push(uuid: UUID? = nil, expires: Double? = nil) -> [AnyHashable: Any] {
    [
      "call_uuid": (uuid ?? self.uuid).uuidString,
      "event": "rtc.invitation.created", "grant_id": "test-grant",
      "route_token": "opaque-test-route-with-at-least-32-characters",
      "call_expires_at": expires ?? Date().addingTimeInterval(20).timeIntervalSince1970 * 1000,
    ]
  }
  var event: [String: String] {
    defaults.dictionary(forKey: "rtc_system_action") as? [String: String] ?? [:]
  }
  func checkCleared() throws {
    try check(bridge.callID == nil, "call UUID retained")
    try check(bridge.businessID.isEmpty && bridge.scope.isEmpty, "account or business ID retained")
    try check(
      bridge.pushGrant.isEmpty && bridge.pushRoute.isEmpty && bridge.pushExpires == 0,
      "push route retained")
    try check(!bridge.incoming && !bridge.reportedConnected, "call flags retained")
    try check(bridge.deadline == nil, "deadline retained")
  }
  func close() {
    bridge.clear()
    provider.setDelegate(nil, queue: nil)
    provider.incoming.removeAll()
    controller.completions.removeAll()
    provider.invalidate()
    defaults.removePersistentDomain(forName: suite)
  }
}

private let pushCases: [(String, (Harness) async throws -> Void)] = [
  (
    "push reports before emitting route and completes after report",
    { h in
      var completed = 0
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) { completed += 1 }
      try check(h.provider.incoming.count == 1 && completed == 0, "push completion preceded report")
      try check(h.event.isEmpty, "event emitted before CallKit result")
      h.provider.incoming[0].1(nil)
      try await until("push completion", { completed == 1 })
      try check(
        h.event["action"] == "incoming" && h.event["grantId"] == "test-grant",
        "opaque route not emitted")
      try check(h.event["callUUID"] == h.uuid.uuidString.lowercased(), "wrong push UUID")
    }
  ),
  (
    "expired push is reported then ended without becoming current",
    { h in
      var completed = 0
      h.bridge.receiveIncomingPush(h.push(expires: 1), isVoIP: true) { completed += 1 }
      try check(
        h.bridge.callID == nil && h.provider.incoming.count == 1, "expired push became current")
      h.provider.incoming[0].1(nil)
      try await until("expired completion", { completed == 1 })
      try check(h.provider.ended == [h.uuid] && h.event.isEmpty, "expired reported call not ended")
    }
  ),
  (
    "malformed UUID cannot become a routed incoming call",
    { h in
      var payload = h.push()
      payload["call_uuid"] = "invalid"
      h.bridge.receiveIncomingPush(payload, isVoIP: true) {}
      try check(h.provider.incoming.count == 1, "invalid push not reported")
      try check(h.bridge.callID == nil && h.bridge.pushRoute.isEmpty, "malformed UUID accepted")
    }
  ),
  (
    "incoming deadline tolerates a slow device clock while ringing stays bounded",
    { h in
      // Server deadline 30s away, device 2s behind, delivery taking 200ms.
      let payload = h.push(expires: Date().addingTimeInterval(31.8).timeIntervalSince1970 * 1000)
      var completed = 0
      h.bridge.receiveIncomingPush(payload, isVoIP: true) { completed += 1 }
      try check(h.bridge.callID == h.uuid, "valid skewed incoming call rejected")
      h.provider.incoming[0].1(nil)
      try await until("skewed report completed", { completed == 1 })
      try check(h.event["action"] == "incoming", "skewed invitation route missing")
      try check(h.bridge.pushExpires == payload["call_expires_at"] as? Double,
        "server deadline was rewritten")
      try check(rtcIncomingRingDelay(expires: h.bridge.pushExpires,
        now: Date().timeIntervalSince1970 * 1000) == 30,
        "clock tolerance extended local ringing timer beyond thirty seconds")
      try check(h.bridge.deadline != nil, "skewed incoming call has no expiry timer")
    }
  ),
  (
    "push expiry beyond invitation budget cannot become current",
    { h in
      h.bridge.receiveIncomingPush(
        h.push(expires: Date().addingTimeInterval(60).timeIntervalSince1970 * 1000), isVoIP: true
      ) {}
      try check(h.provider.incoming.count == 1, "long expiry not reported")
      try check(h.bridge.callID == nil, "push extended invitation beyond 30 seconds")
    }
  ),
  (
    "duplicate push preserves original route and absolute deadline",
    { h in
      let original = h.push()
      h.bridge.receiveIncomingPush(original, isVoIP: true) {}
      let expires = h.bridge.pushExpires
      var duplicate = h.push()
      duplicate["grant_id"] = "replacement-grant"
      h.bridge.receiveIncomingPush(duplicate, isVoIP: true) {}
      try check(h.provider.incoming.count == 2, "duplicate callback not reported")
      try check(
        h.bridge.pushExpires == expires && h.bridge.pushGrant == "test-grant",
        "duplicate replaced route or deadline")
      h.provider.incoming[1].1(nil)
      try check(h.provider.ended.isEmpty, "duplicate ended active invitation")
    }
  ),
  (
    "busy push is reported and ended without replacing current call",
    { h in
      h.sync("connected")
      let other = UUID()
      var completed = 0
      h.bridge.receiveIncomingPush(h.push(uuid: other), isVoIP: true) { completed += 1 }
      h.provider.incoming[0].1(nil)
      try await until("busy completion", { completed == 1 })
      try check(
        h.bridge.callID == h.uuid && h.bridge.scope == "account", "busy push replaced current call")
      try check(h.provider.ended == [other], "busy reported call not ended")
    }
  ),
  (
    "late busy report cannot end newly authenticated call with that UUID",
    { h in
      h.sync("connected")
      let other = UUID()
      h.bridge.receiveIncomingPush(h.push(uuid: other), isVoIP: true) {}
      h.sync("connected", uuid: other)
      let ended = h.provider.ended
      h.provider.incoming[0].1(nil)
      try await Task.sleep(nanoseconds: 10_000_000)
      try check(
        h.provider.ended == ended && h.bridge.callID == other, "late busy report ended new call")
    }
  ),
  (
    "duplicate report after original call ends is cleaned up",
    { h in
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) {}
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) {}
      h.bridge.clear()
      let ended = h.provider.ended.count
      h.provider.incoming[1].1(nil)
      try await until("duplicate cleanup", { h.provider.ended.count > ended })
      try check(h.provider.ended.last == h.uuid, "late duplicate remained registered")
    }
  ),
  (
    "declined invitation replay reports but does not revive route",
    { h in
      let payload = h.push()
      h.bridge.receiveIncomingPush(payload, isVoIP: true) {}
      h.bridge.provider(h.provider, perform: CXEndCallAction(call: h.uuid))
      let rejection = h.event["eventId"]
      h.bridge.receiveIncomingPush(payload, isVoIP: true) {}
      try check(h.provider.incoming.count == 2, "replayed push not reported")
      try check(
        h.bridge.callID == nil && h.event["eventId"] == rejection, "declined push revived call")
    }
  ),
  (
    "late initial report cannot overwrite a pending user answer",
    { h in
      var completed = 0
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) { completed += 1 }
      h.bridge.provider(h.provider, perform: CXAnswerCallAction(call: h.uuid))
      let answer = h.event["eventId"]
      h.provider.incoming[0].1(nil)
      try await until("initial report after answer", { completed == 1 })
      try check(
        h.event["action"] == "answer" && h.event["eventId"] == answer,
        "incoming report overwrote answer")
    }
  ),
  (
    "failed push report completes and clears all route data",
    { h in
      var completed = 0
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) { completed += 1 }
      h.provider.incoming[0].1(Failure(description: "CallKit denied"))
      try await until("failed push report", { completed == 1 })
      try h.checkCleared()
      try check(h.event.isEmpty, "failed push emitted incoming")
    }
  ),
  (
    "invalid push never emits a business event",
    { h in
      var payload = h.push()
      payload["route_token"] = "short"
      var completed = 0
      h.bridge.receiveIncomingPush(payload, isVoIP: true) { completed += 1 }
      h.provider.incoming[0].1(nil)
      try await until("invalid completion", { completed == 1 })
      try check(h.event.isEmpty && h.bridge.callID == nil, "invalid route accepted")
    }
  ),
]

private let replayCases: [(String, (Harness) async throws -> Void)] = [
  (
    "completed invitation stays suppressed after bridge recreation",
    { h in
      let payload = h.push()
      h.bridge.receiveIncomingPush(payload, isVoIP: true) {}
      h.bridge.provider(h.provider, perform: CXEndCallAction(call: h.uuid))
      let replacement = CallBridge(
        provider: h.provider, controller: h.controller, defaults: h.defaults)
      replacement.receiveIncomingPush(payload, isVoIP: true) {}
      try check(
        replacement.callID == nil && replacement.pushRoute.isEmpty,
        "recreated bridge revived completed invitation")
      try check(h.provider.incoming.count == 2, "replay was not reported")
    }
  ),
  (
    "completed call does not suppress a new invitation UUID",
    { h in
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) {}
      h.bridge.provider(h.provider, perform: CXEndCallAction(call: h.uuid))
      let next = UUID()
      h.bridge.receiveIncomingPush(h.push(uuid: next), isVoIP: true) {}
      try check(
        h.bridge.callID == next && h.bridge.pushGrant == "test-grant",
        "new invitation incorrectly suppressed")
    }
  ),
  (
    "expired completion markers are purged before valid incoming",
    { h in
      h.defaults.set(
        [h.uuid.uuidString.lowercased(): Date().timeIntervalSince1970 - 1],
        forKey: "rtc_system_completed_calls")
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) {}
      try check(h.bridge.callID == h.uuid, "expired completion marker blocked valid invitation")
      try check(
        h.defaults.dictionary(forKey: "rtc_system_completed_calls")?.isEmpty == true,
        "expired marker retained")
    }
  ),
  (
    "busy invitation replay cannot become a later incoming call",
    { h in
      h.sync("connected")
      let other = UUID()
      let payload = h.push(uuid: other)
      var completed = false
      h.bridge.receiveIncomingPush(payload, isVoIP: true) { completed = true }
      h.provider.incoming[0].1(nil)
      try await until("busy report completion", { completed })
      h.bridge.clear()
      h.bridge.receiveIncomingPush(payload, isVoIP: true) {}
      try check(h.bridge.callID == nil, "busy invitation replay created later call")
      try check(h.provider.incoming.count == 2, "busy replay not reported")
    }
  ),
]

private let cancellationCases: [(String, (Harness) async throws -> Void)] = [
  (
    "background cancellation ends matching incoming call without JS",
    { h in
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) {}
      h.provider.incoming[0].1(nil)
      try await until("incoming action", { h.event["action"] == "incoming" })
      var payload = h.push()
      payload["event"] = "rtc.invitation.cancelled"
      var results: [UIBackgroundFetchResult] = []
      RTCRemoteNotificationHandler.receive(payload, bridge: h.bridge) { results.append($0) }
      try await until("background completion", { results.count == 1 })
      try check(results == [.newData], "background result lost")
      try check(
        h.provider.ended == [h.uuid] && h.event.isEmpty, "cancel retained ring or incoming action")
      try h.checkCleared()
    }
  ),
  (
    "cancellation before initial CallKit report completion cannot revive ring",
    { h in
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) {}
      var payload = h.push()
      payload["event"] = "rtc.invitation.cancelled"
      try check(h.bridge.receiveCancellation(payload), "cancel ignored")
      h.provider.incoming[0].1(nil)
      try await Task.sleep(nanoseconds: 10_000_000)
      try check(h.bridge.callID == nil && h.event.isEmpty, "late report revived incoming")
    }
  ),
  (
    "cancellation before invitation survives bridge recreation",
    { h in
      var payload = h.push()
      payload["event"] = "rtc.invitation.cancelled"
      h.bridge.receiveCancellation(payload)
      let replacement = CallBridge(
        provider: h.provider, controller: h.controller, defaults: h.defaults)
      replacement.receiveIncomingPush(h.push(), isVoIP: true) {}
      try check(replacement.callID == nil, "late invitation revived cancelled call")
      h.provider.incoming[0].1(nil)
    }
  ),
  (
    "cancellation does not end another invitation",
    { h in
      h.sync()
      var payload = h.push(uuid: UUID())
      payload["event"] = "rtc.invitation.cancelled"
      h.bridge.receiveCancellation(payload)
      try check(
        h.bridge.callID == h.uuid && h.provider.ended.isEmpty, "cancel ended unrelated call")
    }
  ),
  (
    "cancellation preserves locally answered call and pending answer",
    { h in
      h.bridge.receiveIncomingPush(h.push(), isVoIP: true) {}
      h.bridge.provider(h.provider, perform: CXAnswerCallAction(call: h.uuid))
      let eventID = h.event["eventId"]
      var payload = h.push()
      payload["event"] = "rtc.invitation.cancelled"
      h.bridge.receiveCancellation(payload)
      try check(h.bridge.callID == h.uuid && h.provider.ended.isEmpty, "cancel ended local answer")
      try check(
        h.event["eventId"] == eventID && h.event["action"] == "answer", "cancel lost answer")
    }
  ),
  (
    "cancellation preserves connected call",
    { h in
      h.sync()
      h.sync("connected")
      var payload = h.push()
      payload["event"] = "rtc.invitation.cancelled"
      h.bridge.receiveCancellation(payload)
      try check(
        h.bridge.callID == h.uuid && h.provider.ended.isEmpty, "cancel ended connected call")
    }
  ),
  (
    "ordinary unrelated and malformed notifications finish without affecting call",
    { h in
      h.sync()
      for change in ["event", "call_uuid", "grant_id"] {
        var payload = h.push()
        payload["event"] = "rtc.invitation.cancelled"
        payload[change] = ""
        var result: UIBackgroundFetchResult?
        RTCRemoteNotificationHandler.receive(payload, bridge: h.bridge) { result = $0 }
        try await until("unrelated completion", { result != nil })
        try check(
          result == .noData && h.bridge.callID == h.uuid, "invalid cancellation affected call")
      }
    }
  ),
]

private let answerCases: [(String, (Harness) async throws -> Void)] = [
  (
    "in-app acceptance submits one matching CallKit answer transaction",
    { h in
      h.sync()
      var results: [Bool] = []
      h.sync("connecting", done: { results.append($0) })
      h.sync("connected", done: { results.append($0) })
      try check(h.controller.transactions.count == 1, "answer transaction duplicated or missing")
      let action = h.controller.transactions[0].actions.first as? CXAnswerCallAction
      try check(action?.callUUID == h.uuid, "wrong CallKit answer action")
      try check(results.isEmpty, "answer acknowledged before transaction result")
      h.controller.completions[0](nil)
      try await until("answer accepted", { results.count == 2 })
      try check(results == [true, true], "overlapping sync results lost")
      h.sync("connected")
      try check(h.controller.transactions.count == 1, "pending answer submitted again")
      h.bridge.provider(h.provider, perform: action!)
      h.sync("connected")
      try check(h.controller.transactions.count == 1, "completed answer submitted again")
      try check(h.event["action"] == "answer" && h.bridge.deadline == nil, "answer not completed")
      try check(h.provider.connected.isEmpty, "incoming call reported as outgoing")
    }
  ),
  (
    "system acceptance needs no additional answer transaction",
    { h in
      h.sync()
      let action = RecordingAnswerAction(call: h.uuid)
      h.bridge.provider(h.provider, perform: action)
      let eventID = h.event["eventId"]
      h.sync("connecting")
      h.sync("connected")
      h.bridge.provider(h.provider, perform: RecordingAnswerAction(call: h.uuid))
      try check(action.fulfilled && h.bridge.deadline == nil, "system answer incomplete")
      try check(h.controller.transactions.isEmpty, "system answer submitted twice")
      try check(h.event["eventId"] == eventID, "duplicate answer emitted another intent")
    }
  ),
  (
    "failed in-app answer is retryable for all overlapping syncs",
    { h in
      h.sync()
      var results: [Bool] = []
      h.sync("connecting", done: { results.append($0) })
      h.sync("connected", done: { results.append($0) })
      h.controller.completions[0](Failure(description: "answer denied"))
      try await until("answer rejected", { results.count == 2 })
      try check(results == [false, false], "failed transaction acknowledged")
      try check(h.bridge.callID == h.uuid, "failed answer discarded accepted call")
      h.sync("connected", done: { results.append($0) })
      try check(h.controller.transactions.count == 2, "failed answer was not retried")
      h.controller.completions[1](nil)
      try await until("answer retry", { results.count == 3 })
      try check(results.last == true, "answer retry failed")
    }
  ),
  (
    "system answer resolves pending transaction before its completion callback",
    { h in
      h.sync()
      var result: Bool?
      h.sync("connecting", done: { result = $0 })
      h.bridge.provider(h.provider, perform: RecordingAnswerAction(call: h.uuid))
      try check(result == true, "performed answer did not finish sync")
      h.controller.completions[0](Failure(description: "late failure"))
      await Task.yield()
      h.sync("connected")
      try check(h.controller.transactions.count == 1, "late error retried performed answer")
    }
  ),
  (
    "late answer callback cannot mutate a replacement using the same UUID",
    { h in
      h.sync()
      var previous: Bool?
      h.sync("connecting", done: { previous = $0 })
      h.bridge.clear()
      try check(previous == false, "ended call retained pending sync")
      h.sync()
      var replacement: Bool?
      h.sync("connecting", done: { replacement = $0 })
      h.controller.completions[0](Failure(description: "old answer failed"))
      h.controller.completions[1](nil)
      try await until("replacement answer", { replacement != nil })
      try check(replacement == true && h.bridge.callID == h.uuid, "old callback changed replacement")
      h.sync("connected")
      try check(h.controller.transactions.count == 2, "replacement answer state lost")
    }
  ),
]

private let cases: [(String, (Harness) async throws -> Void)] =
  pushCases + replayCases + cancellationCases + answerCases + [
    (
      "audio interruption and reactivation preserve current call and user mute intent",
      { h in
        var events: [String] = []
        let bridge = CallBridge(
          provider: h.provider, controller: h.controller, defaults: h.defaults,
          audioDidActivate: { _ in events.append("activate") },
          audioDidDeactivate: { _ in events.append("deactivate") })
        bridge.sync(
          scope: "account", id: "session", name: "Test", phase: "connected",
          video: false, expires: Date().addingTimeInterval(30).timeIntervalSince1970 * 1000,
          callUUID: h.uuid.uuidString, done: { _ in })
        bridge.provider(h.provider, perform: CXSetMutedCallAction(call: h.uuid, muted: true))
        let mute = h.event["eventId"]
        let session = AVAudioSession.sharedInstance()
        bridge.provider(h.provider, didActivate: session)
        bridge.provider(h.provider, didDeactivate: session)
        bridge.provider(h.provider, didActivate: session)
        try check(events == ["activate", "deactivate", "activate"], "audio callback order changed")
        try check(
          bridge.callID == h.uuid && bridge.scope == "account", "interruption lost current call")
        try check(
          h.event["action"] == "mute" && h.event["eventId"] == mute,
          "reactivation changed user mute intent")
        bridge.clear()
      }
    ),
    (
      "late audio deactivation after system hangup cannot restore the ended call",
      { h in
        var deactivated = 0
        let bridge = CallBridge(
          provider: h.provider, controller: h.controller, defaults: h.defaults,
          audioDidDeactivate: { _ in deactivated += 1 })
        bridge.sync(
          scope: "account", id: "session", name: "Test", phase: "connected",
          video: false, expires: Date().addingTimeInterval(30).timeIntervalSince1970 * 1000,
          callUUID: h.uuid.uuidString, done: { _ in })
        bridge.provider(h.provider, perform: CXEndCallAction(call: h.uuid))
        let end = h.event["eventId"]
        bridge.provider(h.provider, didDeactivate: AVAudioSession.sharedInstance())
        try check(
          deactivated == 1 && bridge.callID == nil, "late audio callback restored ended call")
        try check(
          h.event["action"] == "end" && h.event["eventId"] == end,
          "late audio callback replaced end intent")
      }
    ),
    (
      "clear removes all routing and deadline state",
      { h in
        h.sync()
        h.seedRoute()
        h.bridge.clear()
        try h.checkCleared()
        try check(h.provider.ended == [h.uuid], "current CallKit call not ended once")
      }
    ),
    (
      "system end persists scoped event and clears bridge",
      { h in
        h.sync()
        h.seedRoute()
        let action = RecordingEndAction(call: h.uuid)
        h.bridge.provider(h.provider, perform: action)
        try check(action.fulfilled, "system action not fulfilled")
        try check(h.event["scope"] == "account" && h.event["id"] == "session", "wrong event scope")
        try check(h.event["action"] == "end", "end intent missing")
        try h.checkCleared()
      }
    ),
    (
      "incoming report failure clears pending route",
      { h in
        var result: Bool?
        h.sync(scope: "", done: { result = $0 })
        h.seedRoute()
        h.provider.incoming[0].1(Failure(description: "denied"))
        try await until("failure callback", { result != nil })
        try check(result == false, "denied report succeeded")
        try h.checkCleared()
      }
    ),
    (
      "late incoming success cannot acknowledge replacement call",
      { h in
        var result: Bool?
        h.sync(done: { result = $0 })
        let replacement = UUID()
        h.sync(uuid: replacement, scope: "another-account")
        h.provider.incoming[0].1(nil)
        try await until("late callback", { result != nil })
        try check(result == false, "obsolete report acknowledged success")
        try check(
          h.bridge.callID == replacement && h.bridge.scope == "another-account",
          "replacement changed"
        )
      }
    ),
    (
      "old ended snapshot cannot end replacement UUID in same session",
      { h in
        h.sync()
        let replacement = UUID()
        h.sync(uuid: replacement)
        h.sync("ended")
        try check(h.bridge.callID == replacement, "old ended snapshot cleared replacement")
      }
    ),
    (
      "same UUID reuse rejects previous report generation",
      { h in
        var result: Bool?
        h.sync(done: { result = $0 })
        h.bridge.clear()
        h.sync()
        h.provider.incoming[0].1(nil)
        try await until("reused UUID callback", { result != nil })
        try check(
          result == false && h.bridge.callID == h.uuid, "old generation affected reused UUID")
      }
    ),
    (
      "authenticated promotion preserves successful incoming report",
      { h in
        var result: Bool?
        h.sync(scope: "", done: { result = $0 })
        h.seedRoute()
        h.sync(scope: "authenticated-account")
        h.provider.incoming[0].1(nil)
        try await until("successful promotion", { result != nil })
        try check(
          result == true && h.bridge.scope == "authenticated-account",
          "promotion rejected original generation")
        try check(
          h.bridge.pushGrant.isEmpty && h.bridge.pushExpires == 0,
          "authenticated call kept obsolete push route")
      }
    ),
    (
      "connected snapshot cancels incoming timeout",
      { h in
        h.sync(expires: Date().addingTimeInterval(0.05).timeIntervalSince1970 * 1000)
        h.sync("connected")
        try await Task.sleep(nanoseconds: 80_000_000)
        try check(
          h.bridge.callID == h.uuid && h.bridge.deadline == nil, "old timeout ended connected call")
        try check(h.bridge.reportedConnected, "connected state missing")
      }
    ),
    (
      "outgoing connected report only emitted once",
      { h in
        var result: Bool?
        h.sync("connecting", done: { result = $0 })
        h.controller.completions[0](nil)
        try await until("outgoing success", { result != nil })
        try check(result == true, "outgoing success rejected")
        h.sync("connected")
        h.sync("connected")
        try check(h.provider.connected == [h.uuid], "outgoing connected report repeated")
      }
    ),
    (
      "incoming failure after authenticated promotion still clears original call",
      { h in
        var result: Bool?
        h.sync(scope: "", done: { result = $0 })
        h.seedRoute()
        h.sync(scope: "authenticated-account")
        h.provider.incoming[0].1(Failure(description: "denied"))
        try await until("promoted callback", { result != nil })
        try check(result == false, "denied promoted call succeeded")
        try h.checkCleared()
      }
    ),
    (
      "late outgoing success does not repeat newer connected snapshot",
      { h in
        var result: Bool?
        h.sync("connected", done: { result = $0 })
        h.sync("connected")
        h.controller.completions[0](nil)
        try await until("late outgoing success", { result != nil })
        try check(result == true, "valid outgoing callback rejected")
        try check(h.provider.connected == [h.uuid], "late callback repeated connected report")
      }
    ),
    (
      "outgoing failure releases all state",
      { h in
        var result: Bool?
        h.sync("connecting", done: { result = $0 })
        h.controller.completions[0](Failure(description: "start failed"))
        try await until("outgoing failure", { result != nil })
        try check(result == false, "failed start succeeded")
        try h.checkCleared()
      }
    ),
    (
      "late outgoing failure cannot clear replacement",
      { h in
        var result: Bool?
        h.sync("connecting", done: { result = $0 })
        let replacement = UUID()
        h.sync("connecting", uuid: replacement, scope: "new-account")
        h.controller.completions[0](Failure(description: "old failure"))
        try await until("late outgoing callback", { result != nil })
        try check(
          result == false && h.bridge.callID == replacement,
          "old outgoing callback changed replacement")
      }
    ),
    (
      "answer persists opaque route and ignores stale action",
      { h in
        h.sync(scope: "")
        h.seedRoute()
        let answer = RecordingAnswerAction(call: h.uuid)
        h.bridge.provider(h.provider, perform: answer)
        try check(answer.fulfilled, "answer action not completed")
        try check(
          h.event["action"] == "answer" && h.event["grantId"] == "grant", "answer route missing")
        let event = h.event["eventId"]
        h.bridge.provider(h.provider, perform: CXAnswerCallAction(call: UUID()))
        try check(h.event["eventId"] == event, "stale answer overwrote intent")
      }
    ),
    (
      "mute and unmute stay scoped to current call",
      { h in
        h.sync()
        h.bridge.provider(h.provider, perform: CXSetMutedCallAction(call: h.uuid, muted: true))
        try check(h.event["action"] == "mute", "mute missing")
        let event = h.event["eventId"]
        h.bridge.provider(h.provider, perform: CXSetMutedCallAction(call: UUID(), muted: false))
        try check(h.event["eventId"] == event, "stale mute changed call")
        h.bridge.provider(h.provider, perform: CXSetMutedCallAction(call: h.uuid, muted: false))
        try check(h.event["action"] == "unmute", "unmute missing")
      }
    ),
    (
      "provider reset emits end and clears state",
      { h in
        h.sync()
        h.bridge.providerDidReset(h.provider)
        try check(h.event["action"] == "end", "reset end missing")
        try h.checkCleared()
      }
    ),
    (
      "absolute incoming deadline clears route without JS",
      { h in
        h.sync(scope: "", expires: Date().addingTimeInterval(0.05).timeIntervalSince1970 * 1000)
        h.seedRoute()
        try await until("incoming expiry", { h.bridge.callID == nil })
        try h.checkCleared()
      }
    ),
    (
      "duplicate incoming snapshot does not extend deadline",
      { h in
        h.sync(expires: Date().addingTimeInterval(0.05).timeIntervalSince1970 * 1000)
        h.sync()
        try await until("original deadline", { h.bridge.callID == nil })
      }
    ),
    (
      "audio activation and interruption forward the same session",
      { h in
        var events: [String] = []
        let session = AVAudioSession.sharedInstance()
        let bridge = CallBridge(
          provider: h.provider, controller: h.controller, defaults: h.defaults,
          audioDidActivate: { if $0 === session { events.append("activate") } },
          audioDidDeactivate: { if $0 === session { events.append("deactivate") } })
        bridge.provider(h.provider, didActivate: session)
        bridge.provider(h.provider, didDeactivate: session)
        try check(events == ["activate", "deactivate"], "audio events lost or reordered")
      }
    ),
  ]

@main
private final class TestApp: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    window = UIWindow(frame: UIScreen.main.bounds)
    window?.rootViewController = UIViewController()
    window?.makeKeyAndVisible()
    Task { @MainActor in
      var failures = 0
      for (name, run) in cases {
        let harness = Harness()
        do {
          try await run(harness)
          print("PASS \(name)")
        } catch {
          failures += 1
          print("FAIL \(name): \(error)")
        }
        harness.close()
      }
      print("RTC_IOS_RESULT {\"tests\":\(cases.count),\"failures\":\(failures)}")
      fflush(stdout)
      exit(failures == 0 ? 0 : 1)
    }
    return true
  }
}
