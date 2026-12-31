import UIKit

// The iOS 18 simulator image has no FaceTime executable. Without a URL host,
// callservicesd immediately ends real CXProvider calls. This test-only app
// supplies that UI host; it does not implement or replace the RTC/CallKit bridge.
@main
class SimulatorCallUI: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(
    _ app: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    let view = UIViewController()
    view.view.backgroundColor = .systemBackground
    let label = UILabel(frame: CGRect(x: 20, y: 100, width: 350, height: 100))
    label.text = "Simulator CallKit UI host"
    view.view.addSubview(label)
    window = UIWindow(frame: UIScreen.main.bounds)
    window?.rootViewController = view
    window?.makeKeyAndVisible()
    return true
  }
  func application(
    _ app: UIApplication, open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool { true }
}
