import Darwin
import Foundation
import Network
typealias MeshPreviewPackets = @MainActor () throws -> Data?

@MainActor
final class MeshNetwork: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
    static let service = "_xiaoyun._tcp."

    static func lanIdentity(_ path: NWPath) -> Fields? {
        guard path.status == .satisfied else { return nil }
        let candidates = path.availableInterfaces.filter {
            ($0.type == .wifi || $0.type == .wiredEthernet) && path.usesInterfaceType($0.type)
        }
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let head else { return nil }
        defer { freeifaddrs(head) }
        for candidate in candidates {
            var entry: UnsafeMutablePointer<ifaddrs>? = head
            while let pointer = entry {
                entry = pointer.pointee.ifa_next
                let item = pointer.pointee
                guard String(cString: item.ifa_name) == candidate.name,
                      let address = item.ifa_addr, let mask = item.ifa_netmask,
                      address.pointee.sa_family == UInt8(AF_INET) else { continue }
                let host = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
                    UInt32(bigEndian: $0.pointee.sin_addr.s_addr)
                }
                let netmask = mask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
                    UInt32(bigEndian: $0.pointee.sin_addr.s_addr)
                }
                guard host != 0, host >> 24 != 127, host >> 16 != 0xa9fe, netmask != 0 else { continue }
                let subnet = host & netmask
                let network = [24, 16, 8, 0].map { String((subnet >> $0) & 255) }.joined(separator: ".")
                return ["transport": candidate.type == .wifi ? "wifi" : "ethernet",
                        "subnet": network + "/" + String(netmask.nonzeroBitCount), "gateway": "", "ssid": ""]
            }
        }
        return nil
    }
    private var browser: NetServiceBrowser?
    private var services: [String: NetService] = [:]
    private var discovered: [String: URL] = [:]
    var discoveredAddresses: [URL] { Array(discovered.values) }
    private var listener: NWListener?
    private var clients: [ObjectIdentifier: HTTPPeer] = [:]
    var onPeer: ((URL) -> Void)?
    var onFailure: ((String) -> Void)?

    func start(name: String, port: UInt16,
               preview: @escaping (String?, Data) throws -> MeshPreviewPackets,
               handler: @escaping (String, String?, Data) async -> (Int, Data)) throws {
        guard listener == nil else { return }
        guard let networkPort = NWEndpoint.Port(rawValue: port) else { throw MeshError("组网端口无效") }
        let incoming = try NWListener(using: .tcp, on: networkPort)
        incoming.service = NWListener.Service(name: name, type: Self.service, domain: "local.")
        incoming.stateUpdateHandler = { [weak self] state in
            if case .failed(let error) = state {
                Task { @MainActor in self?.onFailure?(error.localizedDescription) }
            }
        }
        incoming.newConnectionHandler = { [weak self] connection in
            Task { @MainActor in
                guard let self, self.listener != nil, self.clients.count < 16 else {
                    connection.cancel()
                    return
                }
                let key = ObjectIdentifier(connection)
                let peer = HTTPPeer(connection: connection, preview: preview, handler: handler) { [weak self] in
                    self?.clients.removeValue(forKey: key)
                }
                self.clients[key] = peer
                peer.start()
            }
        }
        listener = incoming
        incoming.start(queue: .main)
        browse()
    }

    func browse() {
        guard browser == nil else { return }
        let discovery = NetServiceBrowser()
        discovery.delegate = self
        browser = discovery
        discovery.searchForServices(ofType: Self.service, inDomain: "local.")
    }

    func stop(keepDiscovery: Bool = false) {
        if !keepDiscovery {
            browser?.stop()
            browser = nil
            services.values.forEach { $0.stop() }
            services.removeAll()
            discovered.removeAll()
        }
        listener?.cancel()
        listener = nil
        let active = Array(clients.values)
        clients.removeAll()
        active.forEach { $0.cancel() }
    }

    nonisolated func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        MainActor.assumeIsolated {
            guard self.browser === browser, services[service.name] == nil else { return }
            services[service.name] = service
            service.delegate = self
            service.resolve(withTimeout: 5)
        }
    }

    nonisolated func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        MainActor.assumeIsolated {
            guard self.browser === browser else { return }
            services.removeValue(forKey: service.name)?.stop()
            discovered.removeValue(forKey: service.name)
        }
    }

    nonisolated func netService(_ service: NetService, didNotResolve errorDict: [String: NSNumber]) {
        MainActor.assumeIsolated {
            guard services[service.name] === service else { return }
            services.removeValue(forKey: service.name)?.stop()
            discovered.removeValue(forKey: service.name)
        }
    }

    nonisolated func netServiceDidResolveAddress(_ service: NetService) {
        MainActor.assumeIsolated {
            guard services[service.name] === service, service.port > 0 else { return }
            for bytes in service.addresses ?? [] {
                let host: String? = bytes.withUnsafeBytes { raw in
                    guard raw.count >= MemoryLayout<sockaddr_in>.size, let address = raw.baseAddress else { return nil }
                    let socket = address.assumingMemoryBound(to: sockaddr.self)
                    guard socket.pointee.sa_family == sa_family_t(AF_INET) else { return nil }
                    var ip = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                    guard getnameinfo(socket, socklen_t(raw.count), &ip, socklen_t(ip.count),
                                      nil, 0, NI_NUMERICHOST) == 0 else { return nil }
                    return String(cString: ip)
                }
                guard let host, let url = Self.lanURL("http://\(host):\(service.port)") else { continue }
                discovered[service.name] = url
                onPeer?(url)
                return
            }
        }
    }

    static func lanURL(_ raw: String) -> URL? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = text.contains("://") ? text : "http://" + text
        guard let parts = URLComponents(string: input), parts.scheme == "http",
              let host = parts.host, let port = parts.port, (1...65535).contains(port),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.path) else { return nil }
        let pieces = host.split(separator: ".", omittingEmptySubsequences: false)
        let ip = pieces.compactMap { UInt8($0) }
        guard ip.count == 4, pieces.count == 4 else { return nil }
        guard ip[0] == 10 || ip[0] == 127 || ip[0] == 192 && ip[1] == 168 ||
                ip[0] == 172 && (16...31).contains(ip[1]) || ip[0] == 169 && ip[1] == 254 else { return nil }
        var url = parts
        url.path = ""
        return url.url
    }
}

@MainActor
private final class HTTPPeer {
    private let connection: NWConnection
    private let preview: (String?, Data) throws -> MeshPreviewPackets
    private var streaming: Task<Void, Never>?
    private let handler: (String, String?, Data) async -> (Int, Data)
    private let onClose: () -> Void
    private var buffer = Data()
    private var timer: Task<Void, Never>?
    private var closed = false

    init(connection: NWConnection, preview: @escaping (String?, Data) throws -> MeshPreviewPackets,
         handler: @escaping (String, String?, Data) async -> (Int, Data),
         onClose: @escaping () -> Void) {
        self.connection = connection
        self.handler = handler
        self.preview = preview
        self.onClose = onClose
    }

    func start() {
        connection.start(queue: .main)
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { self?.cancel() }
        }
        receive()
    }

    func cancel() {
        guard !closed else { return }
        closed = true
        timer?.cancel()
        streaming?.cancel()
        connection.cancel()
        onClose()
    }

    private func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] bytes, _, completed, error in
            Task { @MainActor in
                guard let self, !self.closed else { return }
                if error != nil { self.cancel(); return }
                if let bytes { self.buffer.append(bytes) }
                if self.process() { return }
                if completed { self.cancel() } else { self.receive() }
            }
        }
    }

    private func process() -> Bool {
        guard let separator = buffer.range(of: Data([13, 10, 13, 10])) else {
            if buffer.count <= 8192 { return false }
            send(400, Data())
            return true
        }
        guard separator.lowerBound <= 8192,
              let header = String(data: buffer[..<separator.lowerBound], encoding: .utf8) else {
            send(400, Data())
            return true
        }
        let lines = header.components(separatedBy: "\r\n")
        let request = lines.first?.split(separator: " ") ?? []
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            let pair = line.split(separator: ":", maxSplits: 1)
            if pair.count == 2 { headers[pair[0].lowercased()] = pair[1].trimmingCharacters(in: .whitespaces) }
        }
        guard request.count == 3, request[0] == "POST", request[1].hasPrefix("/"),
              headers["transfer-encoding"] == nil,
              let length = Int(headers["content-length"] ?? ""), (0...4_000_000).contains(length) else {
            send(400, Data())
            return true
        }
        let end = separator.upperBound + length
        guard buffer.count >= end else { return false }
        timer?.cancel()
        let body = Data(buffer[separator.upperBound..<end])
        let path = String(request[1])
        let authorization = headers["authorization"]
        if path == "/preview/stream" {
            do { startPreview(try preview(authorization, body)) }
            catch { send(401, Data()) }
            return true
        }
        Task { [weak self] in
            guard let self else { return }
            let result = await handler(path, authorization, body)
            send(result.0, result.1)
        }
        return true
    }

    private func startPreview(_ packets: @escaping MeshPreviewPackets) {
        streaming = Task { [weak self] in
            guard let self else { return }
            defer { cancel() }
            let head = "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
            guard await write(Data(head.utf8)) else { return }
            var sent = Date()
            while !Task.isCancelled && Date().timeIntervalSince(sent) < 7 {
                do {
                    if let packet = try packets() {
                        guard await write(packet + Data([10])) else { return }
                        sent = Date()
                    }
                    try await Task.sleep(for:.milliseconds(66))
                } catch { return }
            }
        }
    }

    private func write(_ data: Data) async -> Bool {
        if closed { return false }
        return await withCheckedContinuation { result in
            connection.send(content:data,completion:.contentProcessed { error in result.resume(returning:error == nil) })
        }
    }
    private func send(_ status: Int, _ body: Data) {
        guard !closed else { return }
        let reason = status == 200 ? "OK" : status == 401 ? "Unauthorized" : "Bad Request"
        let head = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(head.utf8) + body, completion: .contentProcessed { [weak self] _ in
            Task { @MainActor in self?.cancel() }
        })
    }
}
