import CryptoKit
import Foundation
import Network

@MainActor
final class MeshNode {
    private struct Peer {
        var id = ""
        var resources: Fields = [:]
        var seen: Int64 = 0
        var sent = 0
        var received = 0
    }

    private let id: String
    private let store: MeshStore
    private let rules: SharedMeshRules
    private let network = MeshNetwork()
    private let port: UInt16
    private let persistSecret: (String) throws -> Void
    private var family: String?
    private var members: Set<String>
    private var peers: [URL: Peer] = [:]
    private var busy = Set<URL>()
    private var syncJobs: [URL: Task<Void, Never>] = [:]
    private var incomingNonces = Set<Data>()
    private var nonceQueue: [Data] = []
    private var holds: [String: Fields] = [:]
    private var loop: Task<Void, Never>?
    private var generation = 0
    private var joining = false
    private(set) var running = false
    private(set) var error: String?
    private var enrollmentBusy = false
    private var networkMonitor: NWPathMonitor?
    private var networkLoop: Task<Void, Never>?
    private var networkPath: NWPath?
    private var networkStatus: Fields = ["phase": "checking", "revision": 0]
    private var requested = false
    var changed: (() -> Void)?
    var networkChanged: (() -> Void)?

    private var networkBlocked: Bool {
        family != nil && !removed(id) && (networkStatus["phase"] as? String) != "ready"
    }

    init(assets: URL, directory: URL, port: UInt16 = 18880, secret: String? = MeshKeychain.read(),
         persistSecret: @escaping (String) throws -> Void = MeshKeychain.save) throws {
        self.port = port
        self.persistSecret = persistSecret
        store = try MeshStore(directory: directory)
        rules = try SharedMeshRules(assets: assets)
        let saved = try store.metadata("terminal")
        id = saved?["id"] as? String ?? UUID().uuidString.lowercased()
        try store.save("terminal", ["id": id])
        family = secret
        let known = try store.metadata("members")?["ids"] as? [String] ?? []
        members = Set(known).union([id])
        network.onPeer = { [weak self] url in self?.addPeer(url) }
        network.onFailure = { [weak self] error in self?.error = error; self?.changed?() }
    }

    func start() throws {
        requested = true
        watchNetwork()
        if let networkPath { try applyNetwork(MeshNetwork.lanIdentity(networkPath)) }
        else if family == nil { try startMesh() }
    }

    private func watchNetwork() {
        guard networkMonitor == nil else { return }
        let monitor = NWPathMonitor()
        networkMonitor = monitor
        monitor.pathUpdateHandler = { [weak self, weak monitor] path in
            Task { @MainActor in
                guard let self, let monitor, self.networkMonitor === monitor else { return }
                self.networkPath = path
                self.refreshNetwork()
            }
        }
        monitor.start(queue: DispatchQueue(label: "ButlerMesh.household-network"))
        networkLoop = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                if !Task.isCancelled { self?.refreshNetwork() }
            }
        }
    }

    private func refreshNetwork() {
        guard let networkPath else { return }
        do { try applyNetwork(MeshNetwork.lanIdentity(networkPath)) }
        catch { self.error = error.localizedDescription; changed?() }
    }

    private func equalNetwork(_ left: Fields?, _ right: Fields?) -> Bool {
        (left as? [String: String]) == (right as? [String: String])
    }

    private func applyNetwork(_ current: Fields?, decision: String = "") throws {
        let saved = try store.metadata("approved-household-network") ?? [:]
        let approved = saved["approved"] as? Fields
        let repairing = saved["repairing"] as? Bool ?? false
        let held = saved["held"] as? Bool ?? false
        let established = family != nil && !removed(id)
        let policy: Fields
        if established {
            policy = try rules.networkEnvironment(approved: approved, current: current,
                                                  repairing: repairing, decision: decision, held: held)
        } else {
            policy = ["phase": "ready"]
        }
        let phase = policy["phase"] as? String ?? "confirm"
        let updated = policy["approved"] as? Fields
        let repair = policy["repairing"] as? Bool ?? false
        if established && (!equalNetwork(updated, approved) || repair != repairing || (phase != "ready") != held) {
            try store.save("approved-household-network", ["approved": updated as Any? ?? NSNull(),
                                                            "repairing": repair, "held": phase != "ready"])
        }
        let changed = phase != (networkStatus["phase"] as? String) ||
            !equalNetwork(current, networkStatus["current"] as? Fields) ||
            !equalNetwork(updated, networkStatus["approved"] as? Fields)
        if changed {
            networkStatus = ["phase": phase, "current": current as Any? ?? NSNull(),
                             "approved": updated as Any? ?? NSNull(),
                             "revision": (networkStatus["revision"] as? Int ?? 0) + 1]
        }
        if phase != "ready" {
            stopMesh()
            peers.removeAll()
        } else if requested {
            try startMesh()
        }
        if changed { networkChanged?() }
    }

    private func confirmNetwork(_ input: Fields) throws -> Fields {
        let current = networkPath.flatMap { MeshNetwork.lanIdentity($0) }
        guard let decision = input["decision"] as? String, ["repair","change"].contains(decision),
              let phase = networkStatus["phase"] as? String, ["confirm","repair"].contains(phase),
              let revision = input["revision"] as? Int, revision == (networkStatus["revision"] as? Int),
              equalNetwork(current, networkStatus["current"] as? Fields) else {
            refreshNetwork()
            throw MeshError("网络又发生了变化，请重新确认。")
        }
        guard decision != "change" || current != nil else { throw MeshError("当前网络没有可用的局域网 IPv4 地址。") }
        try applyNetwork(current, decision: decision)
        return ["running": running]
    }

    private func startMesh() throws {
        guard !running, !removed(id) else { return }
        try network.start(name: "Xiaoyun-" + id.prefix(8), port: port) { [weak self] path, auth, data in
            guard let self else { return (400, Data()) }
            return await self.serve(path, authorization: auth, data: data)
        }
        running = true
        if let value = ProcessInfo.processInfo.environment["BUTLERMESH_PEER"], let url = MeshNetwork.lanURL(value) {
            addPeer(url)
        }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                self?.tick()
                try? await Task.sleep(for: .seconds(1))
            }
        }
        changed?()
    }

    func stop() {
        requested = false
        stopMesh()
    }

    func suspend() {
        stop()
        networkMonitor?.cancel()
        networkMonitor = nil
        networkLoop?.cancel()
        networkLoop = nil
        networkPath = nil
        if family != nil {
            networkStatus = ["phase": "checking", "revision": (networkStatus["revision"] as? Int ?? 0) + 1]
            networkChanged?()
        }
    }

    private func stopMesh() {
        guard running else { return }
        generation += 1
        loop?.cancel()
        loop = nil
        network.stop()
        syncJobs.values.forEach { $0.cancel() }
        syncJobs.removeAll()
        busy.removeAll()
        running = false
        changed?()
    }

    private func addPeer(_ url: URL) {
        guard peers[url] == nil, peers.count < 64 else { return }
        peers[url] = Peer()
    }

    private func removed(_ member: String) -> Bool {
        (try? store.value("mesh/members/" + member))?["status"] as? String == "removed"
    }

    private func remember(_ ids: [String]) throws {
        let previous = members
        members.formUnion(ids.filter {
            $0.range(of: #"^[A-Za-z0-9_-]{1,100}$"#, options: .regularExpression) != nil
        })
        members = Set(members.filter { !removed($0) })
        if previous != members { try store.save("members", ["ids": members.sorted()]) }
        if removed(id) { stop() }
    }

    private var live: [(URL, Peer)] {
        var seen = Set<String>()
        return peers.sorted { $0.value.seen > $1.value.seen }.filter { _, peer in
            peer.id != id && !peer.id.isEmpty && members.contains(peer.id) && !removed(peer.id)
                && now() - peer.seen < 8000 && seen.insert(peer.id).inserted
        }
    }

    private func tick() {
        guard let family else { return }
        let current = generation
        for url in peers.keys where busy.count < 12 && !busy.contains(url) {
            busy.insert(url)
            syncJobs[url] = Task { [weak self] in
                guard let self else { return }
                defer {
                    if generation == current {
                        busy.remove(url)
                        syncJobs.removeValue(forKey: url)
                    }
                }
                do { try await sync(url, family: family, generation: current) }
                catch {
                    if generation == current, let peer = peers[url], peer.seen > 0, now() - peer.seen >= 8000 {
                        peers[url]?.seen = 0
                        changed?()
                    }
                }
            }
        }
    }

    private func sync(_ url: URL, family secret: String, generation current: Int) async throws {
        for _ in 0..<8 {
            guard let peer = peers[url], generation == current, running else { return }
            let outgoing = try store.page(after: peer.sent)
            let body = try rules.request(id: id, members: members, page: outgoing, cursor: peer.received)
            let reply = try await MeshTransport.call(url, "/sync", body, family: secret, sender: id)
            guard running, generation == current, family == secret else { return }
            if reply["removed"] as? Bool == true, let op = reply["membership_op"] as? Fields {
                try acceptRemoval(op)
                return
            }
            guard let peerID = reply["id"] as? String, peerID != id, !removed(peerID),
                  let ops = reply["ops"] as? [Fields], let cursor = reply["cursor"] as? Int,
                  let ack = reply["ack"] as? Int else { return }
            if !peer.id.isEmpty, peer.id != peerID {
                peers[url] = Peer()
                continue
            }
            try store.merge(ops)
            try remember((reply["members"] as? [String] ?? []) + [peerID])
            peers[url] = Peer(id: peerID, resources: reply["resources"] as? Fields ?? [:],
                              seen: now(), sent: ack, received: cursor)
            if peer.id != peerID || peer.seen < now() - 8000 || !ops.isEmpty { changed?() }
            if reply["has_more"] as? Bool != true && outgoing["has_more"] as? Bool != true { return }
        }
    }

    private func receiveSync(_ body: Fields) throws -> Fields {
        guard let member = body["id"] as? String, member != id, member == body["_sender"] as? String,
              let known = body["members"] as? [String], known.count <= 2000 else {
            throw MeshError("同步身份无效")
        }
        if removed(member) {
            return ["removed": true, "id": id, "membership_op": try store.operation("mesh/members/" + member) ?? [:],
                    "ops": [], "cursor": 0, "ack": 0]
        }
        if body["phase"] as? String == "hello" {
            return ["id": id, "ops": [], "cursor": 0, "ack": 0, "resources": resources()]
        }
        guard let ops = body["ops"] as? [Fields], let cursor = body["cursor"] as? Int,
              let sent = body["sentCursor"] as? Int, sent >= 0 else { throw MeshError("同步数据无效") }
        try store.merge(ops)
        try remember(known + [member])
        let page = try store.page(after: cursor)
        if !ops.isEmpty { changed?() }
        return page.merging(["id": id, "ack": sent, "resources": resources(), "members": members.sorted()]) { _, new in new }
    }

    private func serve(_ path: String, authorization: String?, data: Data) async -> (Int, Data) {
        guard running, let family, !removed(id) else { return (401, Data()) }
        let crypto = MeshCrypto(family)
        guard authorization == "Bearer " + crypto.token else { return (401, Data()) }
        do {
            let (body, nonce) = try crypto.open(data, at: path)
            guard incomingNonces.insert(nonce).inserted else { throw MeshError("重放请求") }
            nonceQueue.append(nonce)
            if nonceQueue.count > 4096 { incomingNonces.remove(nonceQueue.removeFirst()) }
            let result: Fields
            do {
                let sender = body["_sender"] as? String ?? ""
                if path != "/sync" && path != "/join", removed(sender) { throw MeshError("终端已被移出家庭") }
                switch path {
                case "/sync": result = try receiveSync(body)
                case "/state": result = try state()
                case "/lease": result = try lease(body)
                case "/join": result = try await joinPeer(body)
                case "/command":
                    guard let op = body["operation"] as? String else { throw MeshError("缺少操作") }
                    result = try await incoming(op, data: body["data"] as? Fields ?? [:], sender: sender)
                case "/resource": throw MeshError("该终端未声明此资源")
                default: throw MeshError("接口不存在")
                }
            } catch {
                result = ["error": error.localizedDescription]
            }
            return (200, try crypto.seal(result, at: path))
        } catch { return (400, Data()) }
    }

    private func incoming(_ operation: String, data: Fields, sender: String) async throws -> Fields {
        switch operation {
        case "action.vote":
            guard data["owner"] as? String == sender else { throw MeshError("操作来源无效") }
            return try actionVote(data)
        case "terminal.removed":
            guard members.contains(sender), let op = data["op"] as? Fields else { throw MeshError("移出记录无效") }
            try acceptRemoval(op)
            return ["removed": true]
        case "mesh.devices": return ["devices": terminals()]
        case "rooms.list": return try rooms()
        default: throw MeshError("该操作请从本机界面或能力终端调用")
        }
    }

    private func acceptRemoval(_ op: Fields) throws {
        guard op["key"] as? String == "mesh/members/" + id,
              (op["value"] as? Fields)?["status"] as? String == "removed" else { throw MeshError("移出记录无效") }
        try store.merge([op])
        try remember([])
    }

    private func lease(_ ballot: Fields) throws -> Fields {
        guard let key = ballot["key"] as? String, key.count <= 512, !key.isEmpty,
              let owner = ballot["owner"] as? String, owner == ballot["_sender"] as? String,
              members.contains(owner), let _ = ballot["token"] as? String else { throw MeshError("租约请求无效") }
        let purpose = ballot["purpose"] as? String
        if purpose == "voice.offer" || purpose == "voice" { return ["granted": false] }
        let result = try rules.vote(hold: holds[key], ballot: ballot, running: running)
        holds[key] = result["hold"] as? Fields
        return result["reply"] as? Fields ?? [:]
    }

    private func actionVote(_ ballot: Fields) throws -> Fields {
        guard let owner = ballot["owner"] as? String, members.contains(owner),
              let key = ballot["id"] as? String, (1...160).contains(key.count),
              let request = ballot["request"] as? String, request.count <= 100_000,
              let token = ballot["token"] as? String else { throw MeshError("操作预留无效") }
        let meta = "action-vote:" + key
        let finish = ballot["finish"] as? Bool == true
        var previous = try store.metadata(meta)
        if previous == nil, !finish {
            let vote: Fields = ["owner": owner, "token": token, "request": request, "status": "pending"]
            try store.save(meta, vote)
            previous = vote
        }
        guard var vote = previous else { return ["granted": false] }
        guard vote["request"] as? String == request else { throw MeshError("操作 ID 已用于另一请求") }
        if vote["status"] as? String == "done" { return ["done": true, "result": vote["result"] ?? [:]] }
        let owned = owner == vote["owner"] as? String && token == vote["token"] as? String
        if finish && owned {
            vote["status"] = "done"
            vote["result"] = ballot["result"] ?? [:]
            try store.save(meta, vote)
            return ["done": true, "result": vote["result"] ?? [:]]
        }
        return ["granted": owned]
    }

    private func withLease(_ key: String, work: () throws -> Fields) async throws -> Fields {
        guard let family else { throw MeshError("请先加入家庭") }
        var ballot: Fields = ["key": key, "owner": id, "token": UUID().uuidString, "_sender": id]
        var granted = try lease(ballot)["granted"] as? Bool == true ? 1 : 0
        var accepted: [URL] = []
        for (url, _) in live {
            if let reply = try? await call(url, "/lease", ballot, timeout: 4), reply["granted"] as? Bool == true {
                granted += 1
                accepted.append(url)
            }
        }
        let answer: Result<Fields, Error> = Result {
            guard running, self.family == family, granted >= rules.majority(members.count) else {
                throw MeshError("未取得家庭多数执行租约")
            }
            return try work()
        }
        ballot["release"] = true
        _ = try? lease(ballot)
        for url in accepted { _ = try? await call(url, "/lease", ballot, timeout: 2) }
        return try answer.get()
    }

    private func joinPeer(_ body: Fields) async throws -> Fields {
        guard let device = body["id"] as? String, device == body["_sender"] as? String, device != id,
              device.range(of: #"^[A-Za-z0-9_-]{1,100}$"#, options: .regularExpression) != nil,
              let token = body["token"] as? String, (1...160).contains(token.count) else {
            throw MeshError("入网请求无效")
        }
        let hashed = digest(token)
        let key = "mesh/invitations/" + hashed
        func readInvite() throws -> (Fields, String) {
            guard let invite = try store.value(key),
                  let approval = rules.invitation(invite, device: device, issuer: id),
                  approval == "issuer" || approval == "quorum" else {
                throw MeshError("邀请已失效，或接收申请的终端与当前终端不同")
            }
            return (invite, approval)
        }

        func consume() throws -> Fields {
            var (invite, _) = try readInvite()
            if invite["used_by"] != nil {
                guard !removed(device), let op = try store.operation("mesh/members/" + device),
                      (op["value"] as? Fields)?["status"] as? String == "active" else {
                    throw MeshError("邀请已失效")
                }
                return ["joined": true, "op": op]
            }
            let op = try store.put("mesh/members/" + device, [
                "id": device, "status": "active", "joined_at": ISO8601DateFormatter().string(from: Date()), "actor": id
            ], node: id)
            invite["used_by"] = device
            try store.put(key, invite, node: id)
            try remember([device])
            return ["joined": true, "op": op]
        }

        if try readInvite().1 == "issuer" { return try consume() }
        return try await withLease("join:" + hashed, work: consume)
    }

    private func call(_ url: URL, _ path: String, _ body: Fields, timeout: TimeInterval = 7) async throws -> Fields {
        guard let family else { throw MeshError("请先加入家庭") }
        return try await MeshTransport.call(url, path, body, family: family, sender: id, timeout: timeout)
    }

    private var name: String {
        (try? store.value("terminal-labels/" + id))?["name"] as? String ?? "iPhone"
    }

    private func resources() -> Fields {
        ["node_id": id, "platform": "ios", "name": name, "service_running": running,
         "capacity": ["score": 0], "agent": false, "camera": false, "microphone_active": false,
         "capture_supported": false]
    }

    private func terminals() -> [Fields] {
        var terminals: [Fields] = [["id": id, "name": name, "self": true, "online": running,
                                   "trusted": true, "resources": resources()]]
        let online = Dictionary(uniqueKeysWithValues: live.map { ($0.1.id, $0.1) })
        for member in members.sorted() where member != id && !removed(member) {
            let peer = online[member]
            let label = (try? store.value("terminal-labels/" + member))?["name"] as? String
            terminals.append(["id": member, "name": label ?? peer?.resources["name"] as? String ?? member,
                              "self": false, "online": peer != nil, "trusted": true, "paired": true,
                              "resources": peer?.resources ?? [:]])
        }
        return terminals
    }

    private func state() throws -> Fields {
        if networkBlocked {
            return ["id": id, "running": false, "data": [:], "peers": [], "resources": [:],
                    "network_environment": networkStatus]
        }
        let setup = try store.metadata("setup")
        var data = try store.prefix("config/", limit: 1500)
        for prefix in ["terminal-labels/", "devices/", "room-assignments/", "rooms/"] {
            data.merge(try store.prefix(prefix, limit: 300)) { _, new in new }
        }
        let resource = resources()
        return ["id": id, "name": name, "running": running, "data": data, "resources": resource,
                "peers": live.map { url, peer in ["id": peer.id, "name": peer.resources["name"] ?? peer.id,
                                                  "url": url.absoluteString, "resources": peer.resources,
                                                  "trusted": true, "seenAt": peer.seen] },
                "terminals": terminals(), "desktop": false, "membership": ["removed": removed(id)],
                "onboarding": ["required": family == nil, "step": setup?["step"] ?? "complete"], "pairing_requests": [], "syncing": !busy.isEmpty]
    }

    private func rooms() throws -> Fields {
        let rows = try store.prefix("rooms/", limit: 300).values.compactMap { value -> Fields? in
            guard var row = value as? Fields, let id = row["id"] as? String else { return nil }
            if let label = try store.value("room-labels/" + id)?["name"] as? String { row["name"] = label }
            return row
        }
        return ["rooms": rows.sorted { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") },
                "assignments": try store.prefix("room-assignments/", limit: 500), "terminals": terminals(),
                "current_room_id": try store.value("room-assignments/" + id)?["room_id"] ?? ""]
    }

    private func validID(_ value: String) -> Bool {
        value.range(of: #"^[A-Za-z0-9_-]{1,100}$"#, options: .regularExpression) != nil
    }

    func command(_ operation: String, _ data: Fields) async throws -> Fields {
        if operation == "network.environment.confirm" { return try confirmNetwork(data) }
        if networkBlocked && !["state","system.start","system.stop"].contains(operation) {
            throw MeshError("家庭服务已暂停，请先确认网络。")
        }
        switch operation {
        case "state": return try state()
        case "mesh.devices": return ["devices": terminals()]
        case "rooms.list": return try rooms()
        case "system.start": try start(); return ["running": running]
        case "system.stop": stop(); return ["running": false]
        case "onboarding.finish": return try await finish(data)
        case "onboarding.complete":
            try store.save("setup", ["step": "complete"])
            changed?()
            return ["saved": true]
        case "config.read":
            guard let key = data["key"] as? String else { throw MeshError("缺少配置名称") }
            return ["key": key, "value": try store.value("config/" + key) ?? [:],
                    "clock": try store.operation("config/" + key)?["clock"] ?? ""]
        case "rooms.save":
            let key = data["id"] as? String ?? UUID().uuidString.lowercased()
            guard validID(key), let raw = data["name"] as? String else { throw MeshError("房间无效") }
            let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (1...40).contains(name.count) else { throw MeshError("房间名称需 1–40 字") }
            if try store.value("rooms/" + key)?["origin"] as? String == "xiaomi" {
                try store.put("room-labels/" + key, ["name": name], node: id)
            } else {
                try store.put("rooms/" + key, ["id": key, "name": name, "origin": "local"], node: id)
            }
            changed?()
            return try rooms()
        case "rooms.assign":
            guard let target = data["target"] as? String, !target.contains("/"), (1...150).contains(target.count) else {
                throw MeshError("设备 ID 无效")
            }
            let room = data["room_id"] as? String ?? ""
            if !room.isEmpty {
                guard validID(room), try store.value("rooms/" + room) != nil else { throw MeshError("房间不存在") }
            }
            try store.put("room-assignments/" + target, ["room_id": room, "automatic": false], node: id)
            changed?()
            return ["saved": true]
        case "terminal.capture" where data["device"] as? String == id:
            guard data["audio"] as? Bool != true, data["video"] as? Bool != true else {
                throw MeshError("此版本暂未接入 iPhone 音视频采集")
            }
            return ["requested": true, "device": id, "desired": ["audio": false, "video": false]]
        case "devices" where live.isEmpty:
            return ["devices": terminals().map { row in
                ["id": row["id"] ?? "", "name": row["name"] ?? "", "source": "mesh-terminal",
                 "connectivity": row["online"] as? Bool == true ? "online" : "offline", "terminal": row]
            }]
        case "onboarding.lan.discover": return await discoverFamilies()
        case "onboarding.lan.request": return try await requestEnrollment(data)
        case "onboarding.lan.status": return try enrollmentStatus()
        case "onboarding.lan.poll": return try await pollEnrollment()
        case "onboarding.apple.peer":
            guard let address = data["address"] as? String, let url = MeshNetwork.lanURL(address) else {
                throw MeshError("请输入带端口的局域网 IPv4 地址")
            }
            addPeer(url)
            return ["added": true]
        case "invitation":
            guard let family, running else { throw MeshError("终端尚未入网") }
            let token = randomKey()
            let expiry = now() + 86_400_000
            try store.put("mesh/invitations/" + digest(token), ["expires_at": expiry, "issued_by": id], node: id)
            return ["familyKey": String(decoding: try encoded(["familyKey": family, "token": token]), as: UTF8.self),
                    "expires_at": expiry]
        default: return try await forward(operation, data)
        }
    }

    private func forward(_ operation: String, _ data: Fields) async throws -> Fields {
        guard running, !removed(id) else { throw MeshError("家庭节点已停止") }
        let candidates = live
        let target: URL?
        if operation == "agent" {
            target = candidates.first { $0.1.resources["agent"] as? Bool == true }?.0
        } else if operation.hasPrefix("assist.") {
            target = candidates.first { $0.1.resources["household_assist_host"] as? String == "desktop" }?.0
                ?? candidates.first { $0.1.resources["household_assist_host"] as? String == "android" }?.0
        } else {
            target = candidates.first { $0.1.resources["platform"] as? String != "ios" }?.0
        }
        guard let target else { throw MeshError("暂无可执行此操作的在线家庭终端") }
        let payload = operation == "agent" ? data.merging(["inputDevice": id]) { _, value in value } : data
        return try await call(target, "/command", ["operation": operation, "data": payload],
                              timeout: operation == "agent" ? 195 : 30)
    }

    private func finish(_ data: Fields, preferred: URL? = nil) async throws -> Fields {
        guard family == nil, !joining, let rawName = data["name"] as? String else {
            throw MeshError("此终端无法继续入网")
        }
        let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...40).contains(name.count) else { throw MeshError("请填写有效的终端名称") }
        joining = true
        defer { joining = false }
        let secret: String
        if data["mode"] as? String == "create" {
            secret = randomKey()
            try store.put("config/household", ["name": data["familyName"] as? String ?? "我的家"], node: id)
            try store.put("mesh/members/" + id, ["id": id, "status": "active"], node: id)
        } else {
            let raw = (data["invitation"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let invite = try? object(Data(raw.utf8))
            secret = invite?["familyKey"] as? String ?? raw
            guard (32...4000).contains(secret.count), let token = invite?["token"] as? String, !token.isEmpty else {
                throw MeshError("请粘贴已有终端生成的完整家庭邀请")
            }
            let addresses = preferred.map { [$0] } ?? Array(peers.keys.prefix(16))
            var accepted: Fields?
            var lastError: Error?
            for url in addresses {
                do {
                    let reply = try await MeshTransport.call(url, "/join", ["id": id, "token": token],
                                                             family: secret, sender: id, timeout: 15)
                    if reply["joined"] as? Bool == true, let op = reply["op"] as? Fields {
                        accepted = op
                        break
                    }
                } catch { lastError = error }
            }
            guard let accepted, accepted["key"] as? String == "mesh/members/" + id else {
                throw lastError ?? MeshError("无法找到签发邀请的家庭终端")
            }
            try store.merge([accepted])
        }
        try store.put("terminal-labels/" + id, ["device_id": id, "name": name], node: id)
        try store.save("setup", ["step": "room"])
        try persistSecret(secret)
        family = secret
        tick()
        changed?()
        return ["saved": true]
    }

    private func discoverFamilies() async -> Fields {
        var families: [Fields] = []
        var identifiers = Set<String>()
        for url in Array(peers.keys.prefix(16)) {
            guard var row = try? await MeshTransport.call(url, "/enrollment/info", [:], timeout: 2.2),
                  let family = row["family_id"] as? String, identifiers.insert(family).inserted else { continue }
            row["url"] = url.absoluteString
            families.append(row)
        }
        return ["families": families]
    }

    private func requestEnrollment(_ data: Fields) async throws -> Fields {
        guard family == nil, !enrollmentBusy, let raw = data["url"] as? String, let url = MeshNetwork.lanURL(raw),
              peers[url] != nil, let familyID = data["family_id"] as? String, let requested = data["name"] as? String,
              (1...40).contains(requested.trimmingCharacters(in: .whitespacesAndNewlines).count) else {
            throw MeshError("请选择家庭并填写终端名称")
        }
        enrollmentBusy = true
        defer { enrollmentBusy = false }
        let info = try await MeshTransport.call(url, "/enrollment/info", [:], timeout: 2.2)
        guard info["family_id"] as? String == familyID else { throw MeshError("家庭标识已变化") }
        let key = P256.KeyAgreement.PrivateKey()
        let publicKey = key.publicKey.derRepresentation.base64EncodedString()
        let proof = randomKey()
        let request = digest("enrollment-request:" + proof)
        let entry: Fields = ["request": request, "proof": proof, "family": familyID, "url": url.absoluteString,
                            "name": requested, "private": key.rawRepresentation.base64EncodedString(),
                            "code": String(digest(publicKey).prefix(6)).uppercased(), "expires_at": now() + 900_000]
        try store.save("enrollment-outgoing", entry)
        _ = try await MeshTransport.call(url, "/enrollment/request", [
            "device": id, "name": requested, "public_key": publicKey, "request_id": request, "family_id": familyID
        ], timeout: 2.2)
        return ["status": "pending", "code": entry["code"] ?? ""]
    }

    private func enrollmentStatus() throws -> Fields {
        guard family == nil else { return ["status": "joined"] }
        guard let entry = try store.metadata("enrollment-outgoing"), let expiry = entry["expires_at"] as? Int64,
              expiry > now() else { return ["status": "expired"] }
        return ["status": "pending", "code": entry["code"] ?? ""]
    }

    private func pollEnrollment() async throws -> Fields {
        let status = try enrollmentStatus()
        guard !enrollmentBusy, status["status"] as? String == "pending",
              let row = try store.metadata("enrollment-outgoing"),
              let urlText = row["url"] as? String, let url = MeshNetwork.lanURL(urlText),
              let proof = row["proof"] as? String, let familyID = row["family"] as? String,
              let request = row["request"] as? String else { return status }
        enrollmentBusy = true
        defer { enrollmentBusy = false }
        let result = try await MeshTransport.call(url, "/enrollment/status", ["proof": proof, "family_id": familyID], timeout: 2.2)
        let state = result["status"] as? String
        if state == "expired" || state == "rejected" { try store.save("enrollment-outgoing", [:]) }
        guard state == "approved" else { return result.merging(status) { old, _ in old } }
        guard let privateData = (row["private"] as? String).flatMap({ Data(base64Encoded: $0) }),
              let peerData = (result["public_key"] as? String).flatMap({ Data(base64Encoded: $0) }),
              let grant = result["grant"] as? Fields else { throw MeshError("家庭授权响应无效") }
        let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: privateData)
        let peer = try P256.KeyAgreement.PublicKey(derRepresentation: peerData)
        let shared = try key.sharedSecretFromKeyAgreement(with: peer)
        let transport = MeshCrypto(digest(shared.withUnsafeBytes { hex($0) } + ":" + request))
        let (invitation, _) = try transport.open(encoded(grant), at: "enrollment:" + request)
        guard let secret = invitation["familyKey"] as? String,
              String(digest("enrollment-public-id:" + secret).prefix(24)) == familyID else {
            throw MeshError("家庭授权校验失败")
        }
        _ = try await finish(["mode": "join", "name": row["name"] ?? "iPhone",
                              "invitation": String(decoding: try encoded(invitation), as: UTF8.self)], preferred: url)
        try store.save("enrollment-outgoing", [:])
        return ["status": "joined"]
    }
}
