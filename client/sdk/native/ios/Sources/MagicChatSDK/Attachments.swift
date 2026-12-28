import Foundation
#if canImport(UIKit) && canImport(SDWebImageWebPCoder)
import ImageIO
import UIKit
import SDWebImageWebPCoder
#endif

// 只把元数据交给 WASM。文件内容直接在 URLSession 和应用沙箱之间传输。
struct AttachmentUpload: Decodable, Sendable {
    let key: String
    let field: String
    let name: String
    let contentType: String
    let sizeBytes: Int64
    let fields: [String: String]

    func prepare(in folder: URL, boundary: String) throws -> URL {
        guard UUID(uuidString: key) != nil else { throw TransportError("invalid_source") }
        let source = folder.appendingPathComponent(key + ".upload")
        let temp = folder.appendingPathComponent(key + ".multipart")
        try Data().write(to: temp)
        do {
            let out = try FileHandle(forWritingTo: temp)
            defer { try? out.close() }
            func append(_ s: String) throws { try out.write(contentsOf: Data(s.utf8)) }
            for (k,v) in fields {
                try append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(k)\"\r\n\r\n\(v)\r\n")
            }
            try append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(field)\"; filename=\"\(name)\"\r\nContent-Type: \(contentType)\r\n\r\n")
            let input = try FileHandle(forReadingFrom: source)
            defer { try? input.close() }
            var count: Int64 = 0
            while let block = try input.read(upToCount: 65536), !block.isEmpty {
                try Task.checkCancellation()
                count += Int64(block.count)
                try out.write(contentsOf: block)
            }
            guard count == sizeBytes else { throw TransportError("upload_missing") }
            try append("\r\n--\(boundary)--\r\n")
            try out.synchronize()
            return temp
        } catch {
            try? FileManager.default.removeItem(at: temp)
            throw error
        }
    }
}

final class FileProgress: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let total: Int64
    private var previous: TimeInterval = 0
    private let report: @Sendable (Int64,Int64)->Void
    init(total: Int64, report: @escaping @Sendable (Int64,Int64)->Void) {
        self.total = total
        self.report = report
    }
    private func update(_ value: Int64) {
        let now = ProcessInfo.processInfo.systemUptime
        if now - previous >= 0.12 || value >= total { previous = now; report(min(value,total), total) }
    }
    func urlSession(_ session:URLSession, task:URLSessionTask, willPerformHTTPRedirection response:HTTPURLResponse,
                    newRequest request:URLRequest, completionHandler:@escaping (URLRequest?)->Void){completionHandler(nil)}
    func urlSession(_ session:URLSession, downloadTask:URLSessionDownloadTask, didWriteData bytesWritten:Int64,
                    totalBytesWritten:Int64, totalBytesExpectedToWrite:Int64){
        if totalBytesWritten > total { downloadTask.cancel() }
        else { update(totalBytesWritten) }
    }
    func urlSession(_ session:URLSession, downloadTask:URLSessionDownloadTask, didFinishDownloadingTo location:URL) {}
    func urlSession(_ session:URLSession, task:URLSessionTask, didSendBodyData bytesSent:Int64,
                    totalBytesSent:Int64, totalBytesExpectedToSend:Int64){
        if totalBytesExpectedToSend > 0 { update(totalBytesSent * total / totalBytesExpectedToSend) }
    }
}

struct AttachmentOperation: Decodable, Sendable {
    let action: String
    let fileId: String
    let source: String?
    let limit: Int64?
    let url: URL?
    let sizeBytes: Int64?
    let maxEdge: Int?
    let quality: Int?

    #if canImport(UIKit) && canImport(SDWebImageWebPCoder)
    private static let canResize = true

    func avatarThumbnail(in folder: URL) throws -> Int {
        let path = folder.appendingPathComponent(fileId + ".part")
        guard let maxEdge, let quality, let sizeBytes,
              let source = CGImageSourceCreateWithURL(path as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(source) == 1,
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = info[kCGImagePropertyPixelWidth] as? Int,
              let height = info[kCGImagePropertyPixelHeight] as? Int,
              max(width, height) > maxEdge else { return 0 }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              max(thumb.width, thumb.height) <= maxEdge,
              let data = SDImageWebPCoder.shared.encodedData(with: UIImage(cgImage: thumb), format: .webP,
                  options: [.encodeCompressionQuality: Double(quality) / 100]),
              data.count >= 12, Int64(data.count) < sizeBytes,
              data.starts(with: "RIFF".utf8), data[8..<12].elementsEqual("WEBP".utf8) else { return 0 }
        try Task.checkCancellation()
        try data.write(to: path, options: .atomic)
        return data.count
    }
    #else
    // 无 UIKit 或 WebP 编码器的独立宿主保持原来的缓存契约。
    private static let canResize = false
    #endif

    func stage(in folder:URL) throws -> Int64 {
        guard let source, let limit else {throw TransportError("invalid_source")}
        let file = source.hasPrefix("/") ? URL(fileURLWithPath:source) : URL(string:source)
        guard let file, file.isFileURL else {throw TransportError("invalid_source")}
        let scoped=file.startAccessingSecurityScopedResource()
        defer { if scoped {file.stopAccessingSecurityScopedResource()} }
        let info=try file.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey])
        guard info.isRegularFile==true,let size=info.fileSize,size>0,Int64(size)<=limit else {throw TransportError("invalid_size")}
        let copy=folder.appendingPathComponent(fileId+".upload")
        try FileManager.default.copyItem(at:file,to:copy)
        guard try copy.resourceValues(forKeys:[.fileSizeKey]).fileSize==size else {throw TransportError("size_mismatch")}
        return Int64(size)
    }
    func download(in folder:URL,progress:FileProgress,base:URL) async throws -> Any {
        let avatar = action == "avatar"
        guard let raw=url else {throw TransportError("invalid_url")}
        let endpoint:URL? = avatar ? URL(string:raw.relativeString,relativeTo:base)?.absoluteURL : raw
        guard let url=endpoint,let bound=(avatar ? limit : sizeBytes),url.scheme=="https",url.user==nil,url.password==nil,(!avatar || url.fragment==nil) else {throw TransportError("invalid_url")}
        let config=URLSessionConfiguration.ephemeral
        config.httpCookieStorage=nil
        config.urlCredentialStorage=nil
        config.timeoutIntervalForResource=avatar ? 20 : 1800
        if avatar {config.urlCache=nil;config.requestCachePolicy = .reloadIgnoringLocalCacheData}
        let net=URLSession(configuration:config)
        defer {net.invalidateAndCancel()}
        let (temp,res)=try await net.download(for:URLRequest(url:url),delegate:progress)
        defer {try? FileManager.default.removeItem(at:temp)}
        guard let status = (res as? HTTPURLResponse)?.statusCode else { throw TransportError("network") }
        guard status == 200 else {
            throw TransportError([401, 403, 404, 410].contains(status) ? "url_expired" : "network")
        }
        let actual=try temp.resourceValues(forKeys:[.fileSizeKey]).fileSize
        guard let actual,(avatar ? Int64(actual)<=bound : Int64(actual)==bound) else {throw TransportError("size_mismatch")}
        try Task.checkCancellation()
        let path=folder.appendingPathComponent(fileId+".part")
        if FileManager.default.fileExists(atPath:path.path){try FileManager.default.removeItem(at:path)}
        try FileManager.default.moveItem(at:temp,to:path)
        if avatar {
            let handle=try FileHandle(forReadingFrom:path)
            defer { try? handle.close() }
            let header=try handle.read(upToCount:16) ?? Data()
            return ["header":header.map { Int($0) },"sizeBytes":actual,"contentType":res.mimeType?.lowercased() ?? "",
                    "canResize": Self.canResize] as [String:Any]
        }
        return NSNull()
    }
}
