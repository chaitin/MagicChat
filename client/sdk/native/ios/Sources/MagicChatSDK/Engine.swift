import Foundation
import MagicChatCore

/// 所有 WASM 调用和 SQLite 操作都在账号的串行后台队列中运行。
public final class Engine: @unchecked Sendable {
    private let queue = DispatchQueue(label:"com.magicchat.engine",qos:.userInitiated)
    private let output: (String)->Void
    private let user: String
    private let serverBase: URL
    private var handle: Int64 = 0
    private var claimedKey: String?
    private var transport: Transport?
    private var closed = false
    private var socket: URLSessionWebSocketTask?
    private var heartbeat: DispatchWorkItem?
    private var speech: URLSessionWebSocketTask?
    private var speechId: String?
    private var speechOutput: ((String) -> Void)?
    private var speechBytes = 0
    private var generation = 0
    private var folder: URL?
    private var transfers: [String:Task<Void,Never>] = [:]
    private typealias Object = [String:Any]

    public init(serverID:String,serverURL:String,userID:String,sessionJSON:String?=nil,receive:@escaping(String)->Void) throws {
        guard let url = URL(string:serverURL),url.scheme=="https",url.host != nil,url.user==nil,url.password==nil,
              url.query==nil,url.fragment==nil,let id=UUID(uuidString:userID) else { throw TransportError("invalid_target") }
        let server = serverURL.hasSuffix("/") ? String(serverURL.dropLast()) : serverURL
        guard let origin = URL(string:server+"/") else {throw TransportError("invalid_target")}
        serverBase=origin
        output = receive
        user = id.uuidString.lowercased()
        queue.async { [self] in
            do {
                let key = try AccountStore.accountKey(serverID: serverID, serverURL: serverURL, userID: user)
                guard AccountStore.claim(key) else {
                    output(#"{"t":"fatal","error":"account_busy"}"#)
                    shutdown()
                    return
                }
                claimedKey = key
                let fm = FileManager.default
                var dir = try fm.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
                    .appendingPathComponent("MagicChat").appendingPathComponent(key)
                try fm.createDirectory(at:dir,withIntermediateDirectories:true)
                var values = URLResourceValues(); values.isExcludedFromBackup = true
                try dir.setResourceValues(values)
                folder=dir.appendingPathComponent("attachments",isDirectory:true)
                transport = try Transport(key:key,server:server,user:user,sessionJSON:sessionJSON)
                handle = dir.appendingPathComponent("client.db").path.withCString { dbsdk_open($0) }
                guard handle != 0 else { throw TransportError("storage") }
                output(#"{"t":"ready","value":{"closeAck":true}}"#)
            } catch { fail() }
        }
    }
    public func post(_ raw:String) {
        queue.async { [self] in
            guard !closed else {return}
            guard let f = try? JSONSerialization.jsonObject(with:Data(raw.utf8)) as? Object,
                  let type=f["t"] as? String,["call","cancel"].contains(type) else { fail(); return }
            if let op=f["op"] as? String, ["start","migration.start"].contains(op),
               (f["args"] as? Object)?["userId"] as? String != user {fail();return}
            pump(f)
        }
    }
    /// 仅供可信原生宿主读取同源 JSON，资源名由宿主固定；不暴露凭据、任意路径或写入。
    public func readApplicationJSON(resource: String, itemID: UUID?, query: [String: String]) async throws -> String {
        guard resource.range(of: #"^[a-z][a-z0-9_-]{0,63}$"#, options: .regularExpression) != nil,
              let net = queue.sync(execute: { closed || handle == 0 ? nil : transport })
        else { throw TransportError("unavailable") }
        var components = URLComponents()
        components.path = "/" + resource + (itemID.map { "/" + $0.uuidString.lowercased() } ?? "")
        if !query.isEmpty {
            components.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        guard let path = components.string else { throw TransportError("invalid_request") }
        do {
            let result = try await net.request(path: path, method: "GET", body: nil)
            guard queue.sync(execute: { !closed }) else { throw TransportError("closed") }
            return result
        } catch let error as TransportError {
            if error.code == "unauthorized" || error.code == "account_mismatch" {
                enqueue(["t":"disconnect", "error":error.code])
            }
            throw error
        }
    }

    /// Trusted application host only; the app owns the operation whitelist.
    public func requestApplicationJSON(path: String, method: String, body: Data?) async throws -> String {
        guard path.range(of: #"^(?:/[a-zA-Z0-9_.:-]+)+$"#, options: .regularExpression) != nil,
              !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }),
              ["GET", "POST", "PUT", "PATCH", "DELETE"].contains(method),
              let net = queue.sync(execute: { closed || handle == 0 ? nil : transport }) else { throw TransportError("unavailable") }
        do {
            let result = try await net.request(path: path, method: method, body: body)
            guard queue.sync(execute: { !closed }) else { throw TransportError("closed") }
            return result
        } catch let error as TransportError {
            if error.code == "unauthorized" || error.code == "account_mismatch" { enqueue(["t":"disconnect", "error":error.code]) }
            throw error
        }
    }

    public func downloadApplicationFile(resource: String, itemID: UUID, variant: String, destination: URL, maxBytes: Int64) async throws {
        guard resource.range(of: #"^[a-z][a-z0-9_-]{0,63}$"#, options: .regularExpression) != nil,
              variant.range(of: #"^[a-z][a-z0-9_-]{0,63}$"#, options: .regularExpression) != nil,
              let net = queue.sync(execute: { closed || handle == 0 ? nil : transport }) else { throw TransportError("closed") }
        do {
            try await net.downloadApplicationFile(path: "/" + resource + "/" + itemID.uuidString.lowercased() + "/" + variant, destination: destination, maxBytes: maxBytes)
            guard queue.sync(execute: { !closed }) else { try? FileManager.default.removeItem(at: destination); throw TransportError("closed") }
        } catch let error as TransportError {
            if error.code == "unauthorized" || error.code == "account_mismatch" { enqueue(["t":"disconnect", "error":error.code]) }
            throw error
        }
    }
    public func setForeground(_ active:Bool){
        enqueue(["t":"call","id":0,"op":"device.lifecycle","args":["foreground":active]])
    }
    public func close(){queue.async{[self] in shutdown()}}
    private func shutdown(){
        guard !closed else{return};closed=true;stopSocket()
        transfers.values.forEach{$0.cancel()};transfers.removeAll()
        let current=handle, net=transport, send=output, key=claimedKey
        handle=0
        Task {
            await net?.close()
            if current != 0 { dbsdk_close(current) }
            if let key { AccountStore.release(key) }
            send(#"{"t":"closed"}"#)
        }
    }
    deinit { if !closed { shutdown() } }
    private func fail(){output(#"{"t":"fatal","error":"mobile_failure"}"#);shutdown()}
    private func enqueue(_ f:Object){queue.async{[weak self] in self?.pump(f)}}
    private func pump(_ f:Object){
        guard !closed,handle != 0 else{return}
        do{
            let input = String(decoding:try JSONSerialization.data(withJSONObject:f),as:UTF8.self)
            guard let buffer=input.withCString({dbsdk_dispatch(handle,$0)}) else {fail();return}
            defer {dbsdk_free(buffer)}
            guard let frames=try JSONSerialization.jsonObject(with:Data(String(cString:buffer).utf8)) as? [Object] else {fail();return}
            for frame in frames{
                if frame["t"] as? String == "io" {try perform(frame)}
                else {
                    output(String(decoding:try JSONSerialization.data(withJSONObject:frame),as:UTF8.self))
                    if frame["t"] as? String == "fatal" {shutdown();return}
                }
            }
        }catch{fail()}
    }
    private func progress(_ key:String,_ direction:String,_ total:Int64)->FileProgress {
        FileProgress(total:total){[weak self] count,size in
            self?.enqueue(["t":"transfer","value":["transferId":key,"direction":direction,"bytes":count,"totalBytes":size]])
        }
    }
    private func transfer(_ key:String,_ id:Int,operation:@escaping @Sendable ()async throws -> Any){
        transfers[key]=Task.detached(priority:.utility){[weak self] in
            let frame:Object
            do {
                let value=try await operation()
                frame=["t":"done","id":id,"value":value]
            }catch{
                frame=["t":"done","id":id,"error":Task.isCancelled ? "cancelled" : (error as? TransportError)?.code ?? "network"]
            }
            self?.queue.async{[weak self] in
                self?.transfers.removeValue(forKey:key); self?.pump(frame)
            }
        }
    }

    private func perform(_ frame: Object) throws {
        guard let id = frame["id"] as? Int, let net = transport else {
            throw TransportError("invalid_frame")
        }
        let done: Object = ["t": "done", "id": id]
        switch frame["op"] as? String {
        case "uuid":
            enqueue(["t": "done", "id": id, "value": UUID().uuidString.lowercased()])
        case "delay":
            guard let ms = frame["args"] as? Int else { throw TransportError("delay") }
            queue.asyncAfter(deadline: .now() + .milliseconds(ms)) { [weak self] in self?.pump(done) }
        case "files":
            try performFile(frame, id: id)
        case "http":
            try performHTTP(frame, id: id, net: net)
        case "connect":
            connect(net)
            enqueue(done)
        case "socket_send":
            guard let ws = socket, let raw = frame["args"] as? String else {
                enqueue(["t": "done", "id": id, "error": "realtime_unavailable"])
                return
            }
            ws.send(.string(raw)) { [weak self] error in
                self?.enqueue(error == nil ? done : ["t": "done", "id": id, "error": "realtime_unavailable"])
            }
        case "disconnect":
            stopSocket()
            enqueue(done)
        case "forget_session":
            Task { [weak self] in
                await net.clearCredentials()
                self?.enqueue(done)
            }
        default:
            throw TransportError("unsupported_io")
        }
    }

    private func performFile(_ frame: Object, id: Int) throws {
        guard let args = frame["args"] as? Object, let folder else { throw TransportError("files") }
        let data = try JSONSerialization.data(withJSONObject: args)
        let file = try JSONDecoder().decode(AttachmentOperation.self, from: data)
        guard UUID(uuidString: file.fileId) != nil else { throw TransportError("invalid_file_id") }
        if file.action == "cancel" {
            transfers[file.fileId]?.cancel()
            enqueue(["t": "done", "id": id])
            return
        }
        let observer = file.action == "avatar"
            ? FileProgress(total: file.limit ?? 0, report: { _, _ in })
            : progress(file.fileId, "download", file.sizeBytes ?? 0)
        let base = serverBase
        transfer(file.fileId, id) {
            if file.action == "stage" { return try file.stage(in: folder) }
            #if canImport(UIKit) && canImport(SDWebImageWebPCoder)
            if file.action == "avatarThumbnail" { return try file.avatarThumbnail(in: folder) }
            #endif
            return try await file.download(in: folder, progress: observer, base: base)
        }
    }

    private func performHTTP(_ frame: Object, id: Int, net: Transport) throws {
        guard let args = frame["args"] as? Object, let path = args["path"] as? String,
              let method = args["method"] as? String else { throw TransportError("request") }
        if let raw = args["upload"] as? Object, let folder {
            let data = try JSONSerialization.data(withJSONObject: raw)
            let upload = try JSONDecoder().decode(AttachmentUpload.self, from: data)
            let observer = progress(upload.key, "upload", upload.sizeBytes)
            transfer(upload.key, id) {
                let boundary = "sdk-" + UUID().uuidString
                let form = try upload.prepare(in: folder, boundary: boundary)
                defer { try? FileManager.default.removeItem(at: form) }
                return try await net.upload(path: path, file: form, boundary: boundary, progress: observer)
            }
            return
        }
        let payload: Data?
        if let body = args["body"], !(body is NSNull) {
            payload = try JSONSerialization.data(withJSONObject: body)
        } else {
            payload = nil
        }
        Task { [weak self] in
            do {
                let raw = try await net.request(path: path, method: method, body: payload)
                self?.enqueue(["t": "done", "id": id, "value": raw])
            } catch {
                let code = (error as? TransportError)?.code ?? "network"
                self?.enqueue(["t": "done", "id": id, "error": code])
            }
        }
    }

    private func connect(_ net: Transport) {
        stopSocket()
        let epoch = generation
        Task { [weak self] in
            do {
                let ws = try await net.openSocket()
                self?.queue.async { [weak self] in
                    guard let owner = self, owner.generation == epoch else {
                        ws.cancel()
                        return
                    }
                    owner.socket = ws
                    ws.resume()
                    owner.read(ws, epoch)
                    owner.schedulePing(ws, epoch)
                }
            } catch {
                self?.lost(epoch, error)
            }
        }
    }

    // URLSession 不暴露对端的 Ping。串行队列只保留一次探测或它的超时，旧连接回调不得操作新连接。
    private func schedulePing(_ ws: URLSessionWebSocketTask, _ epoch: Int) {
        let ping = DispatchWorkItem { [weak self, weak ws] in
            guard let self, let ws, self.generation == epoch else { return }
            let deadline = DispatchWorkItem { [weak self] in
                self?.lost(epoch, TransportError("timeout"))
            }
            self.heartbeat = deadline
            self.queue.asyncAfter(deadline: .now() + 15, execute: deadline)
            ws.sendPing { [weak self, weak ws] error in
                self?.queue.async { [weak self, weak ws] in
                    guard let self, let ws, self.generation == epoch else { return }
                    self.heartbeat?.cancel()
                    if let error { self.lost(epoch, error) }
                    else { self.schedulePing(ws, epoch) }
                }
            }
        }
        heartbeat = ping
        queue.asyncAfter(deadline: .now() + 10, execute: ping)
    }

    private func read(_ ws:URLSessionWebSocketTask,_ epoch:Int){
        ws.receive{[weak self] result in
            self?.queue.async{[weak self] in
                guard let owner=self,epoch==owner.generation else{return}
                switch result{
                case .success(.string(let raw)):owner.pump(["t":"socket","value":raw]);owner.read(ws,epoch)
                case .failure(let error):owner.lost(epoch,error)
                default:owner.lost(epoch,TransportError("invalid_frame"))
                }
            }
        }
    }
    private func lost(_ epoch:Int,_ error:Error){
        queue.async{[weak self] in
            guard let owner=self,owner.generation==epoch else{return}
            owner.stopSocket();owner.pump(["t":"disconnect","error":(error as? TransportError)?.code ?? "network"])
        }
    }
    public func openSpeech(_ id: String, receive: @escaping (String) -> Void) {
        queue.async { [self] in
            finishSpeech()
            guard !closed, socket != nil, let net = transport else { receive(""); return }
            speechId = id
            speechOutput = receive
            Task { [weak self] in
                do {
                    let ws = try await net.openSocket(speech: true)
                    self?.queue.async { [weak self] in
                        guard let self, self.speechId == id else { ws.cancel(); return }
                        self.speech = ws
                        ws.resume()
                        self.readSpeech(ws)
                    }
                } catch { self?.closeSpeech(id) }
            }
        }
    }
    private func readSpeech(_ ws: URLSessionWebSocketTask) {
        ws.receive { [weak self] result in
            self?.queue.async { [weak self] in
                guard let self, self.speech === ws else { return }
                guard case .success(.string(let value)) = result else { self.finishSpeech(); return }
                self.speechOutput?(value)
                self.readSpeech(ws)
            }
        }
    }
    public func writeSpeech(_ id: String, pcm: Data) {
        queue.async { [self] in
            guard speechId == id else { return }
            guard let ws = speech, pcm.count <= 65536, pcm.count % 2 == 0, speechBytes <= 262144 else { finishSpeech(); return }
            speechBytes += pcm.count
            let frame: URLSessionWebSocketTask.Message = pcm.isEmpty ? .string(#"{"type":"commit"}"#) : .data(pcm)
            ws.send(frame) { [weak self] error in
                self?.queue.async { [weak self] in
                    guard let self, self.speech === ws else { return }
                    self.speechBytes -= pcm.count
                    if error != nil { self.finishSpeech() }
                }
            }
        }
    }
    public func closeSpeech(_ id: String) {
        queue.async { [self] in if speechId == id { finishSpeech() } }
    }
    private func finishSpeech() {
        speech?.cancel(with: .goingAway, reason: nil)
        speech = nil; speechId = nil; speechBytes = 0
        speechOutput?(""); speechOutput = nil
    }
    private func stopSocket() {
        heartbeat?.cancel()
        heartbeat = nil
        finishSpeech()
        generation += 1
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
    }
}
