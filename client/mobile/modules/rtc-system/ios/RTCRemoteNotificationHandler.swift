import UIKit

// Runs before JS starts, on the ordinary APNs background notification path.
enum RTCRemoteNotificationHandler {
  static func receive(
    _ userInfo: [AnyHashable: Any], bridge: CallBridge,
    completion: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    DispatchQueue.main.async {
      completion(bridge.receiveCancellation(userInfo) ? .newData : .noData)
    }
  }
}
