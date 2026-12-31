import UIKit
import WebKit

@main
final class DocumentSessionRecoveryTests: UIResponder, UIApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
  var window: UIWindow?
  var web: WKWebView!
  var fixture = ""
  var requestID = ""
  var finished = false
  var loads = 0
  var live = false
  var config: [String: String] = [:]
  var interceptedAuthorizations = Set<String>()
  let bridge = "native-document-smoke"

  func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    fixture = ProcessInfo.processInfo.environment["DOC_RECOVERY_FIXTURE"]!
    live = ProcessInfo.processInfo.environment["DOC_RECOVERY_LIVE"] == "1"
    if live {
      URLSession.shared.dataTask(with: URL(string: fixture + "/host/config")!) { data, _, _ in
        guard let data = data, let value = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return }
        DispatchQueue.main.async { self.config = value; self.openWebView() }
      }.resume()
    } else { openWebView() }
    DispatchQueue.main.asyncAfter(deadline: .now() + (live ? 150 : 40)) { self.finish(false, "WKWebView recovery timed out") }
    return true
  }

  func openWebView() {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.userContentController.add(self, name: "recovery")
    configuration.userContentController.addUserScript(WKUserScript(source: "window.ReactNativeWebView={postMessage(raw){window.webkit.messageHandlers.recovery.postMessage(JSON.parse(raw))}}", injectionTime: .atDocumentStart, forMainFrameOnly: true))
    if live { configuration.userContentController.addUserScript(WKUserScript(source: config["script"]!, injectionTime: .atDocumentEnd, forMainFrameOnly: true)) }
    web = WKWebView(frame: .zero, configuration: configuration)
    web.navigationDelegate = self
    let controller = UIViewController()
    controller.view = web
    window = UIWindow(frame: UIScreen.main.bounds)
    window?.rootViewController = controller
    window?.makeKeyAndVisible()
    web.load(URLRequest(url: URL(string: live ? config["documentURL"]! : fixture + "/studio/auth/login?next=%2Fstudio%2F")!))
  }

  func command(_ action: String, _ extra: [String: String] = [:]) {
    var detail = extra
    detail["bridgeId"] = bridge
    detail["requestId"] = requestID
    detail["action"] = action
    let data = try! JSONSerialization.data(withJSONObject: detail)
    let json = String(data: data, encoding: .utf8)!
    web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('magicchat-document-recovery',{detail:\(json)}))") { _, error in
      if let error = error { self.finish(false, "Native recovery command failed: \(error.localizedDescription)") }
    }
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let data = message.body as? [String: Any], message.frameInfo.isMainFrame else { return }
    if live, data["testAction"] as? String == "prepared" {
      web.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
        let group = DispatchGroup()
        for cookie in cookies where cookie.name == "__Host-magicdoc" || cookie.name.hasPrefix("magicdoc-lan-") {
          group.enter(); self.web.configuration.websiteDataStore.httpCookieStore.delete(cookie) { group.leave() }
        }
        group.notify(queue: .main) { self.web.evaluateJavaScript("window.__liveExpire()", completionHandler: nil) }
      }
      return
    }
    if live, let passed = data["testComplete"] as? Bool {
      finish(passed, data["message"] as? String ?? "Live document recovery"); return
    }
    if data["state"] as? String == "ready" {
      if live { return }
      web.evaluateJavaScript("fetch('/host/expire',{method:'POST'}).then(()=>window.dispatchEvent(new CustomEvent('magicchat-document-recovery',{detail:{bridgeId:'\(bridge)',action:'check'}})))", completionHandler: nil)
    } else if data["state"] as? String == "expired" {
      requestID = data["requestId"] as! String
      command("start")
    } else if data["state"] as? String == "recovered" {
      if live { web.evaluateJavaScript("window.__liveRecovered()", completionHandler: nil); return }
      web.evaluateJavaScript("window.loadMarker==='original-editor' && document.querySelector('#draft').value==='unsaved native draft'") { value, error in
        guard error == nil, value as? Bool == true, self.loads == 1 else {
          self.finish(false, "Original WKWebView editor or draft changed"); return
        }
        self.web.evaluateJavaScript("fetch('/studio/save',{method:'POST',body:document.querySelector('#draft').value}).then(r=>{if(!r.ok)throw Error('save');return fetch('/studio/save')}).then(r=>r.text()).then(text=>window.ReactNativeWebView.postMessage(JSON.stringify({testSaved:text==='unsaved native draft'}))).catch(()=>window.ReactNativeWebView.postMessage(JSON.stringify({testSaved:false})))", completionHandler: nil)
      }
    } else if let saved = data["testSaved"] as? Bool {
      finish(saved, saved ? "WKWebView iframe OIDC recovered, original editor retained, draft saved and reread" : "Save after native reauthentication failed")
    } else if data["state"] as? String == "failed" {
      finish(false, "In-page authentication iframe failed")
    }
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = navigationAction.request.url, url.path == "/oidc/authorize" else {
      decisionHandler(.allow); return
    }
    interceptedAuthorizations.insert(url.absoluteString)
    decisionHandler(.cancel)
    let initial = navigationAction.targetFrame?.isMainFrame != false
    guard initial || (!requestID.isEmpty && navigationAction.targetFrame?.isMainFrame == false) else {
      finish(false, "Recovery did not remain in the temporary iframe"); return
    }
    var request = URLRequest(url: URL(string: fixture + "/host/authorize")!)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try! JSONSerialization.data(withJSONObject: ["authorizeUrl": url.absoluteString, "transaction": initial ? "initial-" + UUID().uuidString : requestID])
    URLSession.shared.dataTask(with: request) { body, response, error in
      guard error == nil, (response as? HTTPURLResponse)?.statusCode == 200,
            let body = body, let result = try? JSONSerialization.jsonObject(with: body) as? [String: String],
            let callback = result["callbackUrl"] else {
        DispatchQueue.main.async { self.finish(false, "Native SDK code exchange failed") }; return
      }
      DispatchQueue.main.async {
        if initial { self.web.load(URLRequest(url: URL(string: callback)!)) }
        else { self.command("callback", ["callbackUrl": callback]) }
      }
    }.resume()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if webView.url?.path == "/studio/docs/native" { loads += 1 }
  }
  func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    // Test-only trust for the explicitly configured LAN provider certificate.
    if live, challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
       challenge.protectionSpace.host == URL(string: config["documentURL"] ?? "")?.host,
       let trust = challenge.protectionSpace.serverTrust {
      completionHandler(.useCredential, URLCredential(trust: trust))
    } else { completionHandler(.performDefaultHandling, nil) }
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    let value = error as NSError
    let raw = value.userInfo[NSURLErrorFailingURLStringErrorKey] as? String ?? ""
    // WebKit reports policy interruption after our intentional OIDC handoff.
    if value.domain == "WebKitErrorDomain", value.code == 102,
       interceptedAuthorizations.remove(raw) != nil { return }
    if value.code != NSURLErrorCancelled {
      let url = URL(string: raw)
      finish(false, "WKWebView navigation failed \(value.code): \(value.localizedDescription); path=\(url?.path ?? "")")
    }
  }
  func finish(_ passed: Bool, _ message: String) {
    if finished { return }
    finished = true
    var request = URLRequest(url: URL(string: fixture + "/host/result")!)
    request.httpMethod = "POST"
    request.httpBody = try! JSONSerialization.data(withJSONObject: ["passed": passed, "message": message])
    URLSession.shared.dataTask(with: request) { _, _, _ in exit(passed ? 0 : 1) }.resume()
  }
}
