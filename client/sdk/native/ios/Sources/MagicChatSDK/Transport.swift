import Foundation

struct TransportError: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// 每个账号独立 URLSession；并发 401 共享一次令牌轮换。
actor Transport {
    private struct Credentials: Codable {
        let token: String
        let refresh_token: String?
        let expires_at: String?
        let refresh_expires_at: String?
        let refresh_absolute_expires_at: String?
    }
    private struct SessionEnvelope: Decodable { let data: Credentials }
    private struct Me: Decodable {
        struct User: Decodable { let id: String }
        struct Account: Decodable { let user: User }
        let data: Account
    }
    private let vault: SessionVault
    private let base: String
    private let user: String
    private let session: URLSession
    private var credentials: Credentials
    private var verified = false
    private var draining = false
    private var stopped = false
    private var signedOut = false
    private var refresh: Task<Credentials, Error>?
    init(key: String, server: String, user: String, sessionJSON: String?) throws {
        let vault = SessionVault(key: key)
        self.vault = vault
        self.base = server + "/api/client"
        self.user = user
        let input: Data
        if let raw = sessionJSON { input = Data(raw.utf8) } else { input = try vault.read() }
        self.credentials = try JSONDecoder().decode(Credentials.self,from:input)
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 30
        session = URLSession(configuration:config,delegate:NoRedirect(),delegateQueue:nil)
    }
    func close() async {
        draining = true
        if let task = refresh { _ = try? await task.value }
        stopped = true
        session.invalidateAndCancel()
    }
    func clearCredentials() {
        guard !stopped else { return }
        signedOut = true; refresh?.cancel(); vault.clear(); verified = false
    }
    private func refreshIfNeeded() async throws {
        guard !draining else { throw TransportError("closed") }
        guard !signedOut else { throw TransportError("unauthorized") }
        if let task = refresh { _ = try await task.value; return }
        guard credentials.refresh_token != nil, let raw = credentials.expires_at else { return }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let expiry = fractional.date(from:raw) ?? ISO8601DateFormatter().date(from:raw) else { throw TransportError("invalid_session") }
        if expiry.timeIntervalSinceNow <= 300 { try await rotate(credentials.token) }
    }
    private func build(_ path:String,_ method:String,_ body:Data?,_ token:String) throws -> URLRequest {
        guard !stopped, !signedOut, let url = URL(string:base + path) else { throw TransportError("closed") }
        var r = URLRequest(url:url)
        r.httpMethod = method
        r.setValue("Bearer " + token,forHTTPHeaderField:"Authorization")
        r.setValue("2",forHTTPHeaderField:"X-MagicChat-Native-Session")
        r.setValue("1",forHTTPHeaderField:"X-MagicChat-UI-Version")
        r.setValue("application/json",forHTTPHeaderField:"Content-Type")
        r.httpBody = body
        return r
    }
    private func rotate(_ token:String) async throws {
        guard !draining else { throw TransportError("closed") }
        if let task = refresh { _ = try await task.value; return }
        if credentials.token != token { return }
        guard let raw = credentials.refresh_token else { throw TransportError("unauthorized") }
        let body = try JSONEncoder().encode(["refresh_token":raw])
        let req = try build("/auth/native/refresh","POST",body,token)
        let connection = session
        let task = Task<Credentials,Error> {
            let (data,res) = try await connection.data(for:req)
            if (res as? HTTPURLResponse)?.statusCode == 401 { throw TransportError("unauthorized") }
            guard let status = (res as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else { throw TransportError("network") }
            let fresh = try JSONDecoder().decode(SessionEnvelope.self,from:data).data
            let (profile,reply) = try await connection.data(for:build("/me","GET",nil,fresh.token))
            guard (reply as? HTTPURLResponse)?.statusCode == 200, try JSONDecoder().decode(Me.self,from:profile).data.user.id == user else { throw TransportError("account_mismatch") }
            guard !stopped, !signedOut else { throw TransportError("closed") }
            try vault.save(JSONEncoder().encode(fresh))
            credentials = fresh
            verified = true
            return fresh
        }
        refresh = task
        defer { refresh = nil }
        _ = try await task.value
    }
    private func fetch(_ path:String,_ method:String,_ body:Data?) async throws -> Data {
        func invalidCode(_ data: Data, _ response: URLResponse) -> Bool {
            guard path == "/me/deactivation", (response as? HTTPURLResponse)?.statusCode == 401,
                  let envelope = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  envelope["success"] as? Bool == false,
                  let error = envelope["error"] as? [String: Any] else { return false }
            return error["code"] as? String == "invalid_code"
        }
        try await refreshIfNeeded()
        let token = credentials.token
        var (data,res) = try await session.data(for:build(path,method,body,token))
        if invalidCode(data, res) { return data }
        if (res as? HTTPURLResponse)?.statusCode == 401 && path != "/auth/logout" {
            try await rotate(token)
            (data,res) = try await session.data(for:build(path,method,body,credentials.token))
            if invalidCode(data, res) { return data }
        }
        guard !stopped, let status = (res as? HTTPURLResponse)?.statusCode else { throw TransportError("network") }
        if status == 401 { throw TransportError("unauthorized") }
        if status == 429 || status >= 500 { throw TransportError("network") }
        return data
    }
    private func verify() async throws {
        let data = try await fetch("/me","GET",nil)
        guard try JSONDecoder().decode(Me.self,from:data).data.user.id == user else {throw TransportError("account_mismatch")}
        guard !signedOut, !stopped else { throw TransportError("closed") }
        try vault.save(JSONEncoder().encode(credentials))
        verified = true
    }
    private func downloadFile(path: String, token: String, maxBytes: Int64) async throws -> (URL?, URLResponse) {
        // Stream through the account session: headers are available before the
        // body, and cancellation never needs a second authentication owner.
        let (bytes, response) = try await session.bytes(for: build(path, "GET", nil, token))
        defer { bytes.task.cancel() }
        guard let status = (response as? HTTPURLResponse)?.statusCode else { throw TransportError("network") }
        if !(200..<300).contains(status) { return (nil, response) }
        guard response.expectedContentLength <= maxBytes else { throw TransportError("request_too_large") }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".download")
        guard FileManager.default.createFile(atPath: file.path, contents: nil) else { throw TransportError("storage") }
        do {
            let output = try FileHandle(forWritingTo: file)
            defer { try? output.close() }
            var buffer = Data()
            buffer.reserveCapacity(65536)
            var count: Int64 = 0
            for try await byte in bytes {
                guard count < maxBytes else { throw TransportError("request_too_large") }
                count += 1
                buffer.append(byte)
                if buffer.count == 65536 {
                    try output.write(contentsOf: buffer)
                    buffer.removeAll(keepingCapacity: true)
                }
            }
            if !buffer.isEmpty { try output.write(contentsOf: buffer) }
            return (file, response)
        } catch {
            try? FileManager.default.removeItem(at: file)
            throw error
        }
    }
    func downloadApplicationFile(path: String, destination: URL, maxBytes: Int64) async throws {
        do {
            guard maxBytes >= 0 else { throw TransportError("invalid_size") }
            if !verified { try await verify() }
            try await refreshIfNeeded()
            let token = credentials.token
            var (temporary, response) = try await downloadFile(path: path, token: token, maxBytes: maxBytes)
            if (response as? HTTPURLResponse)?.statusCode == 401 {
                if let temporary { try? FileManager.default.removeItem(at: temporary) }
                try await rotate(token)
                (temporary, response) = try await downloadFile(path: path, token: credentials.token, maxBytes: maxBytes)
            }
            defer { if let temporary { try? FileManager.default.removeItem(at: temporary) } }
            guard !stopped, !signedOut else { throw TransportError("closed") }
            guard let status = (response as? HTTPURLResponse)?.statusCode else { throw TransportError("network") }
            if status == 401 { throw TransportError("unauthorized") }
            guard (200..<300).contains(status) else { throw TransportError(status == 403 ? "forbidden" : status == 404 ? "not_found" : "network") }
            guard let temporary else { throw TransportError("network") }
            let size = (try FileManager.default.attributesOfItem(atPath: temporary.path)[.size] as? NSNumber)?.int64Value ?? -1
            guard size >= 0, size <= maxBytes else { throw TransportError("request_too_large") }
            try FileManager.default.moveItem(at: temporary, to: destination)
        } catch let error as TransportError {
            if error.code == "unauthorized" || error.code == "account_mismatch" { clearCredentials() }
            throw error
        }
    }
    func request(path:String, method:String, body:Data?) async throws -> String {
        if path == "/auth/logout" {
            defer { clearCredentials() }
            if let task = refresh { _ = try await task.value }
            let token=credentials.refresh_token
            let payload=try token.map { try JSONEncoder().encode(["refresh_token":$0]) }
            let req=try build(token == nil ? path : "/auth/native/revoke","POST",payload,credentials.token)
            signedOut=true
            let (_,res)=try await session.data(for:req)
            guard let status=(res as? HTTPURLResponse)?.statusCode, status==401 || (200..<300).contains(status) else {throw TransportError("network")}
            return #"{"success":true,"data":{}}"#
        }
        do {
            if !verified { try await verify() }
            let data = try await fetch(path,method,body)
            return String(decoding:data,as:UTF8.self)
        } catch let e as TransportError {
            if e.code == "unauthorized" || e.code == "account_mismatch" { clearCredentials() }
            throw e
        }
    }
    func upload(path:String,file:URL,boundary:String,progress:FileProgress) async throws -> String {
        try await refreshIfNeeded()
        if !verified {try await verify()}
        let config=URLSessionConfiguration.ephemeral
        config.httpCookieStorage=nil;config.urlCredentialStorage=nil;config.timeoutIntervalForResource=1800
        let net=URLSession(configuration:config)
        defer {net.invalidateAndCancel()}
        for attempt in 0...1 {
            let token=credentials.token
            var request=try build(path,"POST",nil,token)
            request.setValue("multipart/form-data; boundary="+boundary,forHTTPHeaderField:"Content-Type")
            let (data,res)=try await net.upload(for:request,fromFile:file,delegate:progress)
            guard !stopped,let status=(res as? HTTPURLResponse)?.statusCode else {throw TransportError("network")}
            if status==401 {
                if attempt==0 {try await rotate(token);continue}
                clearCredentials();throw TransportError("unauthorized")
            }
            if status>=500||status==429 {throw TransportError("network")}
            return String(decoding:data,as:UTF8.self)
        }
        throw TransportError("network")
    }
    func openSocket(speech: Bool = false) async throws -> URLSessionWebSocketTask {
        do { try await verify() } catch let e as TransportError {
            if e.code == "unauthorized" || e.code == "account_mismatch" { clearCredentials() }; throw e
        }
        let path = speech ? "/asr/realtime" : "/v2/ws"
        var r = try build(path,"GET",nil,credentials.token)
        guard var parts=URLComponents(string:base+path) else {throw TransportError("invalid_server")}
        parts.scheme="wss"
        guard let socketURL=parts.url else {throw TransportError("invalid_server")}
        r.url = socketURL
        return session.webSocketTask(with:r)
    }
}
