import CallKit
import ExpoModulesCore
import PushKit
import UIKit

final class VoIPRegistry: NSObject, PKPushRegistryDelegate {
  static let shared = VoIPRegistry()
  private var registry: PKPushRegistry?
  var emit: ((String) -> Void)?
  var token: String { UserDefaults.standard.string(forKey: "rtc_voip_token") ?? "" }
  func enable() {
    UserDefaults.standard.set(true, forKey: "rtc_voip_enabled")
    guard registry == nil else { return }
    _ = CallBridge.shared
    let value = PKPushRegistry(queue: .main)
    registry = value
    value.delegate = self
    value.desiredPushTypes = [.voIP]
  }
  func disable() {
    UserDefaults.standard.set(false, forKey: "rtc_voip_enabled")
    registry?.desiredPushTypes = []
    registry = nil
    UserDefaults.standard.removeObject(forKey: "rtc_voip_token")
    emit?("")
  }
  func pushRegistry(
    _ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType
  ) {
    guard type == .voIP else { return }
    let value = credentials.token.map { String(format: "%02x", $0) }.joined()
    UserDefaults.standard.set(value, forKey: "rtc_voip_token")
    emit?(value)
  }
  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP else { return }
    UserDefaults.standard.removeObject(forKey: "rtc_voip_token")
    emit?("")
  }
  func pushRegistry(
    _ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType, completion: @escaping () -> Void
  ) {
    CallBridge.shared.receiveIncomingPush(
      payload.dictionaryPayload, isVoIP: type == .voIP, completion: completion)
  }
}

public final class RTCAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    guard userInfo["event"] as? String == "rtc.invitation.cancelled" else {
      completionHandler(.noData)
      return
    }
    RTCRemoteNotificationHandler.receive(
      userInfo, bridge: CallBridge.shared, completion: completionHandler)
  }

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    if UserDefaults.standard.bool(forKey: "rtc_voip_enabled") { VoIPRegistry.shared.enable() }
    return true
  }
}
