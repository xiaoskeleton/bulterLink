import AVFoundation
import CryptoKit
import UIKit
import Foundation
import Network
import UIKit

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
    private let media: IOSMediaNode
    private let directory: URL
    private let network = MeshNetwork()
    private let port: UInt16
    private let persistSecret: (String) throws -> Void
    private var family: String?
    private var members: Set<String>
    private var peers: [URL: Peer] = [:]
    func householdConnectionAddresses() -> [String] {
        var unique = Set<URL>()
        return Array((Array(peers.keys) + network.discoveredAddresses).filter { unique.insert($0).inserted }.map(\.absoluteString).prefix(16))
    }
    func householdConnectionSubnet() -> String? {
        (networkStatus["current"] as? Fields)?["subnet"] as? String
    }
    private var busy = Set<URL>()
    private var syncJobs: [URL: Task<Void, Never>] = [:]
    private var incomingNonces = Set<Data>()
    private var nonceQueue: [Data] = []
    private var holds: [String: Fields] = [:]
    private var terminalRemovals: [String: (device: String, expiry: Date)] = [:]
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
    private var householdWorkersStarted = false
    private var nightCaptureBusy = false
    private var originalBrightness: CGFloat?
    private var originalIdleTimer: Bool?
    private var nightIlluminated = false
    private func restoreNightScreen() {
        if let originalBrightness { UIScreen.main.brightness = originalBrightness }
        if let originalIdleTimer { UIApplication.shared.isIdleTimerDisabled = originalIdleTimer }
        nightIlluminated = false
        originalBrightness = nil
        originalIdleTimer = nil
    }
    private func nightConfig() throws -> Fields {
        let config = try store.value("config/night_mode") ?? [:]
        return (config["nodes"] as? [String: Fields])?[id] ?? [:]
    }
    private func nightInputs() -> Fields {
        func attach(_ value: Fields?) -> [Fields] {
            guard var value else { return [] }
            value["id"] = id; value["room_id"] = roomID()
            return [value]
        }
        return ["cameras": attach(media.nightCamera), "audio": attach(media.nightAudio)]
    }
    private func nightSignals() throws -> Fields {
        let room = roomID()
        var camera: [Fields] = [], audio: [Fields] = []
        let sources = [nightInputs()] + live.compactMap { $0.1.resources["night_inputs"] as? Fields }
        for source in sources {
            camera += (source["cameras"] as? [Fields] ?? []).filter { !room.isEmpty && $0["room_id"] as? String == room }
            audio += (source["audio"] as? [Fields] ?? []).filter { !room.isEmpty && $0["room_id"] as? String == room }
        }
        var approaches: [Fields] = []
        let config = try nightConfig()
        if !room.isEmpty && config["enabled"] as? Bool == true && config["lighting"] as? Bool == true && config["lightMode"] as? String == "passage" {
            let observations = try store.prefix("observations/latest/", limit: 128)
            for case let observation as Fields in observations.values {
                let at = (observation["time_ms"] as? NSNumber)?.int64Value ?? 0
                guard now() - at < 15000, let analysis = observation["analysis"] as? Fields else { continue }
                for var approach in analysis["room_approaches"] as? [Fields] ?? [] {
                    if approach["destination_room_id"] as? String == room {
                        approach["at"] = at; approaches.append(approach)
                    }
                }
            }
        }
        return ["self_illuminated": nightIlluminated, "config": try nightConfig(), "room_id": room, "cameras": camera, "audio": audio, "approaches": approaches]
    }
    private func nightMinute() -> Int {
        let components = Calendar.current.dateComponents([.hour, .minute], from: Date())
        return (components.hour ?? 0) * 60 + (components.minute ?? 0)
    }
    private func nightTick() {
        guard running, !nightCaptureBusy else { return }
        do {
            let config = try nightConfig()
            let result = try rules.night("step", [config, try nightSignals(), now(), 0, nightMinute()])
            let manual = try store.metadata("capture") ?? ["audio": false, "video": false]
            let desired = try rules.night("capture", [config, result["night"] ?? false, manual, nightMinute()])
            let audio = desired["audio"] as? Bool == true, video = desired["video"] as? Bool == true
            if media.desired["audio"] as? Bool == audio && media.desired["video"] as? Bool == video { return }
            nightCaptureBusy = true
            let current = generation
            Task {
                defer { nightCaptureBusy = false }
                guard running, generation == current else { return }
                do { try await media.apply(video: video, audio: audio) }
                catch { self.error = error.localizedDescription }
            }
        } catch { self.error = error.localizedDescription }
    }
    var changed: (() -> Void)?
    var networkChanged: (() -> Void)?
    var notifyUI: ((Fields) -> Void)?
    var presentationID: String { id }
    var presentationVoice: ((String, Fields) async -> String?)?
    var presentationResource: ((String, String, Fields) throws -> Fields)?
    private var mediaRestore: Task<Void, Never>?

    private var networkBlocked: Bool {
        family != nil && !removed(id) && (networkStatus["phase"] as? String) != "ready"
    }

    init(assets: URL, directory: URL, port: UInt16 = 18880, secret: String? = MeshKeychain.read(),
         persistSecret: @escaping (String) throws -> Void = MeshKeychain.save) throws {
        self.port = port
        self.directory = directory
        media = try IOSMediaNode(assets: assets, directory: directory)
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
        media.changed = { [weak self] in self?.changed?() }
        media.soundEnabled = { [weak self] in self?.soundEnabled() ?? false }
        media.silentCaption = { [weak self] text in
            guard let self else { return }
            let speaker = (try? self.store.value("config/voice"))?["assistantName"] as? String ?? "小云"
            self.notifyUI?(["type":"caption", "speaker":speaker, "text":text, "duration_ms":6500])
        }
        media.gateConfig = { [weak self] in self?.videoConfig() ?? [:] }
        media.onSpeech = { [weak self] pieces, pcm, at in await self?.processSpeech(pieces, pcm: pcm, start: at) }
        media.openEventReviewDue = { [weak self] at in self?.openEventReviewDue(at) ?? false }
        media.onAttentionFrame = { [weak self] frame in await self?.sendClip([frame], from: frame.time - 1, to: frame.time, reason: "attention_quick") ?? false }
        media.onClip = { [weak self] frames, from, to, reason in await self?.sendClip(frames, from: from, to: to, reason: reason) ?? false }
        media.usesHomeVideoBatch = { [weak self] in
            self?.live.contains { $0.1.resources["harness_video_coordinator"] as? Bool == true } ?? false
        }
        media.usesVideoEventCheck = { [weak self] in
            let coordinator = self?.live.first { $0.1.resources["harness_video_coordinator"] as? Bool == true }
            return (coordinator?.1.resources["harness_video_event_check"] as? NSNumber)?.intValue == 1
        }
        media.saveVoice = { [weak self] member, embedding, pcm, at in try self?.saveVoice(member, embedding, pcm: pcm, at: at) }
        media.onRecording = { [weak self] segment in self?.indexRecording(segment) }

    }

    func start() throws {
        try store.put("runtime/attention-foreground/" + id,["foreground":true,"at":now()],node:id)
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
            stopMesh(keepDiscovery: requested && current != nil)
            peers.removeAll()
            if requested, current != nil, !removed(id) { network.browse() }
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
        try network.start(name: "Xiaoyun-" + id.prefix(8), port: port, preview: { [weak self] authorization, data in
            guard let self else { throw MeshError("终端已关闭") }
            return try self.servePreview(authorization, data)
        }) { [weak self] path, auth, data in
            guard let self else { return (400, Data()) }
            return await self.serve(path, authorization: auth, data: data)
        }
        running = true
        network.discoveredAddresses.forEach(addPeer)
        startHouseholdWorkers()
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

    private var setupInProgress: Bool {
        family == nil || joining || ["room", "models", "home"].contains((try? store.metadata("setup"))?["step"] as? String ?? "")
    }

    private func startHouseholdWorkers() {
        guard running, !setupInProgress, !householdWorkersStarted else { return }
        householdWorkersStarted = true
        media.models.activateInstalled()
        mediaRestore?.cancel()
        mediaRestore = Task { [weak self] in
            guard let self, self.running, !Task.isCancelled else { return }
            if let saved = try? self.store.metadata("capture"),
               saved["audio"] as? Bool == true || saved["video"] as? Bool == true {
                try? await self.media.apply(video: saved["video"] as? Bool == true, audio: saved["audio"] as? Bool == true, facing: saved["facing"] as? String)
            } else { await self.media.restore() }
        }
    }

    func stop() {
        requested = false
        stopMesh()
    }

    func suspend() {
        try? store.put("runtime/attention-foreground/" + id,["foreground":false,"at":now()],node:id)
        try? attentionLifecycle(["action":"pause"])
        // Push pause records before suspension so a peer discards in-flight inference results too.
        if let secret = family {
            let requests: [(URL,Fields)] = live.compactMap { url, peer in
                guard let known = peers[url], let page = try? store.page(after:known.sent),
                      let body = try? rules.request(id:id,members:members,page:page,cursor:known.received) else { return nil }
                return (url,body)
            }
            let sender = id
            let background = UIApplication.shared.beginBackgroundTask(withName:"Pause attention")
            Task {
                for (url,body) in requests { _ = try? await MeshTransport.call(url,"/sync",body,family:secret,sender:sender,timeout:3) }
                if background != .invalid { UIApplication.shared.endBackgroundTask(background) }
            }
        }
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

    private func stopMesh(keepDiscovery: Bool = false) {
        restoreNightScreen()
        network.stop(keepDiscovery: keepDiscovery)
        guard running else { return }
        householdWorkersStarted = false
        generation += 1
        mediaRestore?.cancel()
        mediaRestore = nil
        media.stop(preserve: true)
        loop?.cancel()
        loop = nil
        syncJobs.values.forEach { $0.cancel() }
        syncJobs.removeAll()
        busy.removeAll()
        running = false
        changed?()
    }

    private func addPeer(_ url: URL) {
        guard running, peers[url] == nil, peers.count < 64 else { return }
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
        startHouseholdWorkers()
        if !setupInProgress { nightTick() }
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

    func localPreviewFrame() throws -> Fields {
        try media.preview(source:id)
    }

    func viewCamera(_ source: String, selfCamera: Bool, frame: (Fields) async -> Void) async throws {
        if selfCamera || source == id {
            var stamp = ""
            while !Task.isCancelled {
                if let item = try? localPreviewFrame(), let next = item["captured_at"] as? String, next != stamp {
                    stamp = next
                    await frame(item)
                }
                try await Task.sleep(for:.milliseconds(66))
            }
            return
        }
        let config = try store.value("config/inputs")
        let sources = config?["sources"] as? [Fields] ?? []
        let configured = sources.first { $0["id"] as? String == source }
        if configured?["enabled"] as? Bool == false { throw MeshError("音视频来源已暂停") }
        let xiaomi = configured?["xiaomiDid"] is String
        let owner = xiaomi ? rules.xiaomiCameraOwner(configured ?? [:], terminals: xiaomiCameraTerminals())
                           : configured?["processorNode"] as? String ?? source
        guard let family, let peer = live.first(where: {
            $0.1.id == owner || (!xiaomi && ($0.1.resources["external_inputs"] as? [Fields])?.contains(where: {
                $0["id"] as? String == source && $0["online"] as? Bool == true
            }) == true)
        }), peer.1.resources["preview_stream"] as? Int == 1 else { throw MeshError("当前没有在线终端可提供此画面") }
        try await MeshTransport.preview(peer.0,path:"/preview/stream",crypto:MeshCrypto(family),
            selection:["_sender":id,"source":source],familyAuthorization:true,frame:frame)
    }

    private func servePreview(_ authorization: String?, _ data: Data) throws -> MeshPreviewPackets {
        guard running, !networkBlocked, let family else { throw MeshError("家庭网络暂未就绪") }
        let path = "/preview/stream", crypto = MeshCrypto(family)
        guard authorization == "Bearer " + crypto.token else { throw MeshError("来源未授权") }
        let (query, nonce) = try crypto.open(data, at:path)
        guard let sender = query["_sender"] as? String, members.contains(sender), !removed(sender),
              query["source"] as? String == id, incomingNonces.insert(nonce).inserted else { throw MeshError("来源未授权") }
        nonceQueue.append(nonce)
        if nonceQueue.count > 4096 { incomingNonces.remove(nonceQueue.removeFirst()) }
        var stamp = ""
        return { [weak self] in
            guard let self, running, !networkBlocked, self.family == family, !removed(sender)
            else { throw MeshError("家庭连接已结束") }
            guard let frame = try? localPreviewFrame(), let current = frame["captured_at"] as? String, current != stamp else { return nil }
            stamp = current
            return try crypto.seal(frame.merging(["source":id]) { _, selected in selected }, at:path + ":frame")
        }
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
                case "/resource":
                    guard members.contains(sender), let capability = body["capability"] as? String else { throw MeshError("需要已入网的家庭终端") }
                    if capability.hasPrefix("presentation.development."), let presentationResource {
                        try validatePresentationHost(sender)
                        result = try presentationResource(sender, capability, body["payload"] as? Fields ?? [:])
                    } else {
                        result = try await mediaResource(capability, body["payload"] as? Fields ?? [:])
                    }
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
        case "terminal.capture", "member.enroll.voice", "member.enroll.media", "recordings.list",
             "recordings.protect", "member.assets.get", "member.assets.thumbnail", "camera.preview", "camera.snapshot", "schedule.deliver", "attention.deliver", "speak", "speech.status", "speech.cancel", "speech.cue":
            guard members.contains(sender) else { throw MeshError("需要已入网的家庭终端") }
            if let device = data["device"] as? String, device != id { throw MeshError("不是本机操作") }
            return try await command(operation, data)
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

    private func validatePresentationHost(_ host: String) throws {
        guard (try store.value("config/pipeline"))?["allowWebDevelopment"] as? Bool == true,
              members.contains(host), !removed(host),
              peers.values.contains(where: { $0.id == host && $0.resources["presentation_development_host"] as? Bool == true }) else {
            throw MeshError("未允许此网页改造网关")
        }
    }

    func presentationHost(_ host: String, capability: String, data: Fields) async throws -> Fields {
        try validatePresentationHost(host)
        guard let endpoint = peers.first(where: { $0.value.id == host })?.key else { throw MeshError("网页改造网关离线") }
        return try await call(endpoint, "/resource", ["capability": capability, "payload": data], timeout: 25)
    }

    private var name: String {
        (try? store.value("terminal-labels/" + id))?["name"] as? String ?? "iPhone"
    }

    private func soundEnabled() -> Bool {
        let config = (try? store.value("config/terminal_capture")) ?? [:]
        return (config["nodes"] as? [String: Fields])?[id]?["sound"] as? Bool != false
    }

    private func setSound(_ enabled: Bool) throws {
        var config = try store.value("config/terminal_capture") ?? [:]
        var nodes = config["nodes"] as? [String: Fields] ?? [:]
        var own = nodes[id] ?? [:]
        own["sound"] = enabled
        nodes[id] = own
        config["nodes"] = nodes
        try store.put("config/terminal_capture", config, node: id)
        if !enabled {
            _ = media.cancelSpeech(nil)
            _ = media.stopVoice()
        }
        notifyUI?(["type":"terminal_capture_changed", "device":id, "desired":["sound":enabled]])
    }

    func householdClientCapture(_ change: Fields?, restore: Bool, preview: Bool) async throws -> Fields {
        if preview { return try media.preview(source: id) }
        let previous = try store.metadata("capture") ?? [:]
        if let sound = change?["sound"] as? Bool { try setSound(sound) }
        if change?["video"] != nil || change?["audio"] != nil || change?["facing"] != nil || restore && !previous.isEmpty {
            let video = change?["video"] as? Bool ?? previous["video"] as? Bool ?? false
            let audio = change?["audio"] as? Bool ?? previous["audio"] as? Bool ?? false
            let facing = change?["facing"] as? String ?? previous["facing"] as? String
            try await media.apply(video:video,audio:audio,facing:facing)
            if change != nil { try store.save("capture", ["video":video,"audio":audio,"facing":media.desired["facing"] ?? "back"]) }
        }
        let desired = media.desired.merging(["sound":soundEnabled()]) { _, own in own }
        return media.resources.merging(["capture_supported":true,"api_version":4,"sound_control":true,"capture_desired":desired]) { _, own in own }
    }

    private func resources() -> Fields {
        let own: Fields = ["attention_notifications":1,"night_screen": true, "night_inputs": nightInputs(), "node_id": id, "platform": "ios", "preview_stream":1, "name": name, "service_running": running,
                           "capacity": ["score": 0], "agent": false, "room_id": roomID(), "voice_claim_vote": false,
                           "sound_control":true, "sound_enabled":soundEnabled(),
                           "video_enabled": videoConfig()["enabled"] ?? false]
        return own.merging(media.resources) { _, new in new }
    }

    private func roomID() -> String {
        (try? store.value("room-assignments/" + id)?["room_id"] as? String) ?? ""
    }

    private func videoAttention(at: Int64) -> [Fields] {
        let stored = (try? store.prefix("config/attention/", limit: 100)) ?? [:]
        return rules.videoAttention(stored.values.compactMap { $0 as? Fields }, camera: id, at: at)
    }

    private func videoConfig() -> Fields {
        let config = (try? store.value("config/video")) ?? [:]
        let override = (config["cameras"] as? [String: Fields])?[id] ?? [:]
        var result = config.merging(override) { _, new in new }
        let pose = (try? store.value("scene/pose/" + id)) ?? [:]
        let revision = (pose["revision"] as? NSNumber)?.int64Value ?? 0
        let attention = videoAttention(at: now())
        result["quick_attention"] = !attention.isEmpty
        result["temporary_attention"] = false
        result["attention_scale"] = rules.videoAttentionScale(attention)
        result["motion_pose"] = revision
        if pose["pending"] as? Bool == true { return result }
        let map = (try? store.value("scene/household")) ?? [:]
        if let camera = (map["cameras"] as? [String: Fields])?[id],
           (camera["pose"] as? NSNumber)?.int64Value == revision {
            result["motion_regions"] = camera["motion_regions"]
        }
        if let motion = try? store.value("runtime/video-motion/" + id),
           (motion["pose"] as? NSNumber)?.int64Value == revision,
           let tracks = motion["tracks"] as? [Fields] {
            let time = now()
            result["motion_tracks"] = tracks.filter { row in
                guard let at = (row["at"] as? NSNumber)?.int64Value, time - at <= 120_000,
                      let event = row["id"] as? String else { return false }
                return (try? store.value("life/event-ended/" + event)) == nil
            }
        }
        return result
    }

    private func xiaomiCameraTerminals() -> [Fields] {
        live.map { ["id": $0.1.id, "online": true, "resources": $0.1.resources] }
    }

    private func terminals() -> [Fields] {
        let roomTitle: (String) -> String = { key in
            (try? self.store.value("room-labels/" + key)?["name"] as? String) ??
            (try? self.store.value("rooms/" + key)?["name"] as? String) ?? ""
        }
        var terminals: [Fields] = [["id": id, "name": name, "self": true, "online": running,
                                   "trusted": true, "room_id": roomID(), "room":roomTitle(roomID()), "resources": resources()]]
        let online = Dictionary(uniqueKeysWithValues: live.map { ($0.1.id, $0.1) })
        for member in members.sorted() where member != id && !removed(member) {
            let peer = online[member]
            let label = (try? store.value("terminal-labels/" + member))?["name"] as? String
            let room = (try? store.value("room-assignments/" + member)?["room_id"] as? String) ?? ""
            terminals.append(["id": member, "name": label ?? peer?.resources["name"] as? String ?? member,
                              "room_id":room, "room":roomTitle(room),
                              "self": false, "online": peer != nil, "trusted": true, "paired": true,
                              "resources": peer?.resources ?? [:]])
        }
        let sources = (try? store.value("config/inputs"))?["sources"] as? [Fields] ?? []
        let cameraNodes = xiaomiCameraTerminals()
        for source in sources where source["xiaomiDid"] is String {
            guard let sourceID = source["id"] as? String else { continue }
            let owner = rules.xiaomiCameraOwner(source, terminals: cameraNodes)
            let inputs = online[owner]?.resources["external_inputs"] as? [Fields] ?? []
            let remote = inputs.first { $0["id"] as? String == sourceID } ?? [:]
            let enabled = source["enabled"] as? Bool != false
            let room = source["room"] as? String ?? ""
            let resources = remote.merging(["camera": true, "preview": true, "enabled": enabled]) { _, latest in latest }
            terminals.append(["id": sourceID, "external": true, "owner_node_id": owner, "trusted": true,
                              "online": enabled && remote["online"] as? Bool == true, "resources": resources,
                              "name": source["name"] as? String ?? sourceID, "room": room])
        }
        return terminals
    }

    private func dashboardLayout() throws -> Fields {
        if let saved = try store.metadata("dashboard-layout-local") { return saved }
        let initial = try store.value("config/dashboard_layout") ?? ["rooms": Fields()]
        try store.save("dashboard-layout-local", initial)
        return initial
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
        for suffix in ["/profile", "/appearance"] {
            data.merge(try store.prefix("people/", limit: 200, suffix: suffix)) { _, new in new }
        }
        let resource = resources()
        return ["id": id, "name": name, "running": running, "data": data, "resources": resource,
                "microphone": resource["microphone_active"] ?? false, "room_id": roomID(),
                "peers": live.map { url, peer in ["id": peer.id, "name": peer.resources["name"] ?? peer.id,
                                                  "url": url.absoluteString, "resources": peer.resources,
                                                  "trusted": true, "seenAt": peer.seen] },
                "terminals": terminals(), "desktop": false, "membership": ["removed": removed(id)],
                "onboarding": ["required": family == nil, "step": setup?["step"] ?? "complete"],
                "pairing_requests": try pendingInternetTerminals(), "internet_terminals": try internetTerminals(),
                "syncing": !busy.isEmpty]
    }

    private func pendingInternetTerminals() throws -> [Fields] {
        try store.prefix("mesh/join-requests/", limit: 128).values.compactMap { entry in
            guard var row = entry as? Fields, row["access"] as? String == "internet",
                  row["status"] as? String == "pending", let key = row["public_key"] as? String,
                  ((row["expires_at"] as? NSNumber)?.doubleValue ?? 0) > Date().timeIntervalSince1970 * 1000 else { return nil }
            row.removeValue(forKey: "public_key")
            row["code"] = String(digest(key).prefix(6)).uppercased()
            return row
        }
    }

    private func internetTerminals() throws -> [Fields] {
        try store.prefix("mesh/members/", limit: 500).values.compactMap { entry in
            guard let row = entry as? Fields, row["access"] as? String == "internet",
                  row["status"] as? String == "active", let device = row["id"] as? String,
                  let name = row["name"] as? String else { return nil }
            let room = try store.value("room-assignments/" + device)?["room_id"] as? String ?? ""
            let label = try store.value("terminal-labels/" + device)?["name"] as? String ?? name
            return ["id":device,"name":label,"room_id":room]
        }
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
        case "enrollment.decide":
            guard let request = data["id"] as? String,
                  let row = try pendingInternetTerminals().first(where: { $0["id"] as? String == request }),
                  let issuer = row["issuer"] as? String, let peer = live.first(where: { $0.1.id == issuer })
            else { throw MeshError("接收申请的终端暂不可用") }
            return try await call(peer.0, "/command", ["operation":"enrollment.decide.forward","data":data], timeout:15)
        case "terminal.remove.preview":
            guard let device = data["device"] as? String,
                  let row = try internetTerminals().first(where: { $0["id"] as? String == device })
            else { throw MeshError("终端不存在") }
            let token = UUID().uuidString
            terminalRemovals = terminalRemovals.filter { $0.value.expiry > Date() }
            terminalRemovals[token] = (device, Date().addingTimeInterval(120))
            return ["token":token,"id":device,"name":row["name"] as? String ?? device]
        case "terminal.remove":
            guard data["confirmed"] as? Bool == true, let token = data["token"] as? String,
                  let target = terminalRemovals.removeValue(forKey: token), target.expiry > Date(),
                  data["device"] as? String == target.device else { throw MeshError("请确认移除终端") }
            try store.put("mesh/members/" + target.device, ["id":target.device,"status":"removed","actor":id], node:id)
            return ["removed":true,"device":target.device]
        case "night.status": return try nightSignals()
        case "night.screen":
            guard running, let value = data["brightness"] as? Double, value.isFinite, value >= -1, value <= 1 else {
                throw MeshError("无效的屏幕亮度")
            }
            if value < 0 { restoreNightScreen() }
            else {
                if originalBrightness == nil { originalBrightness = UIScreen.main.brightness }
                if originalIdleTimer == nil { originalIdleTimer = UIApplication.shared.isIdleTimerDisabled }
                UIApplication.shared.isIdleTimerDisabled = true
                nightIlluminated = value > 0
                UIScreen.main.brightness = CGFloat(max(0.01, value))
            }
            return ["applied": true]
        case "household.region.initialize":
            if let existing = try store.value("config/household")?["weather_location"] as? Fields,
               let name = existing["name"] as? String, !name.isEmpty { return ["location":existing] }
            guard let url = rules.publicIPRegionEndpoint() else { return [:] }
            let request = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:5)
            let (body,response) = try await URLSession.shared.data(for:request)
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  let location = rules.publicIPRegion(try object(body)) else { return [:] }
            var household = try store.value("config/household") ?? [:]
            if let existing = household["weather_location"] as? Fields,
               let name = existing["name"] as? String, !name.isEmpty { return ["location":existing] }
            household["weather_location"] = location
            try store.put("config/household",household,node:id)
            changed?()
            return ["location":location]
        case "configure" where data["key"] as? String == "household":
            guard let value = data["value"] as? Fields, let weather = value["weather_location"] as? Fields,
                  let name = weather["name"] as? String, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  name.count <= 80, let latitude = weather["latitude"] as? Double, let longitude = weather["longitude"] as? Double,
                  latitude.isFinite, longitude.isFinite, abs(latitude) <= 90, abs(longitude) <= 180 else {
                throw MeshError("请输入地区名称和有效的经纬度")
            }
            var household = try store.value("config/household") ?? [:]
            household["weather_location"] = ["name": name, "latitude": latitude, "longitude": longitude]
            try store.put("config/household", household, node: id)
            changed?()
            return ["saved": true]
        case "configure" where data["key"] as? String == "standby":
            guard let value = data["value"] as? Fields,
                  let mode = value["mode"] as? String,
                  ["black","eyes","thermometer","camera","scenery","none"].contains(mode),
                  let seconds = value["seconds"] as? Double, seconds.isFinite, seconds >= 0,
                  let wake = value["wakeOnAttention"] as? Bool else {
                throw MeshError("待机设置无效")
            }
            try store.put("config/standby", ["mode":mode, "seconds":seconds, "wakeOnAttention":wake], node: id)
            changed?()
            return ["saved":true]
        case "configure" where data["key"] as? String == "night_mode":
            guard let value = data["value"] as? Fields, let nodes = value["nodes"] as? [String: Fields], nodes.count <= 128 else { throw MeshError("夜间配置无效") }
            for config in nodes.values { _ = try rules.night("validate", [config]) }
            var saved = try store.value("config/night_mode") ?? [:]
            var all = saved["nodes"] as? [String: Fields] ?? [:]
            for (key, config) in nodes { all[key] = config }
            saved["nodes"] = all
            try store.put("config/night_mode", saved, node: id)
            changed?()
            return ["saved": true]
        case "state":
            var snapshot = try state()
            if (data["view"] as? String ?? "总览") == "总览" {
                snapshot["dashboard_layout"] = try dashboardLayout()
            }
            return snapshot
        case "dashboard.layout.save":
            let value = try rules.dashboardLayout(dashboardLayout(), data)
            try store.save("dashboard-layout-local", value)
            return ["value": value]
        case "mesh.devices": return ["devices": terminals()]
        case "rooms.list": return try rooms()
        case "system.start": try start(); return ["running": running]
        case "system.stop": stop(); return ["running": false]
        case "onboarding.finish": return try await finish(data)
        case "onboarding.home":
            guard ["models", "home"].contains((try? store.metadata("setup"))?["step"] as? String ?? "") else {
                throw MeshError("当前不在新家庭引导中")
            }
            try store.save("setup", ["step": "home"])
            changed?()
            return ["saved": true]
        case "onboarding.complete":
            try store.save("setup", ["step": "complete"])
            startHouseholdWorkers()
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
        case "terminal.capture" where targetsSelf(data):
            guard running else { throw MeshError("请先启动家庭终端") }
            if let value = data["sound"] {
                guard let enabled = value as? Bool else { throw MeshError("终端开关必须为布尔值") }
                try setSound(enabled)
                if data["audio"] == nil && data["video"] == nil && data["facing"] == nil {
                    let desired = media.desired.merging(["sound":enabled]) { _, new in new }
                    return ["requested":true, "device":id, "desired":desired]
                }
            }
            let previous = try store.metadata("capture") ?? media.desired
            let audio = data["audio"] as? Bool ?? previous["audio"] as? Bool ?? false
            let video = data["video"] as? Bool ?? previous["video"] as? Bool ?? false
            let facing = data["facing"] as? String ?? previous["facing"] as? String
            if setupInProgress {
                var changed: Fields = ["audio": audio, "video": video]
                changed["facing"] = facing
                try store.save("capture", changed)
                return ["requested": true, "device": id, "desired": ["audio": audio, "video": video]]
            }
            let config = try nightConfig()
            let night = try rules.night("step", [config, try nightSignals(), now(), 0, nightMinute()])
            let effective = try rules.night("capture", [config, night["night"] ?? false, ["audio": audio, "video": video], nightMinute()])
            try await media.apply(video: effective["video"] as? Bool == true, audio: effective["audio"] as? Bool == true, facing:facing)
            try store.save("capture", ["audio": audio, "video": video, "facing":media.desired["facing"] ?? "back"])
            return ["requested": true, "device": id, "desired": media.desired, "foreground": true]
        case "microphone.start", "microphone.stop":
            return try await command("terminal.capture", ["device": id, "audio": operation == "microphone.start"])
        case "camera.preview", "camera.snapshot":
            let source = data["device"] as? String ?? data["camera"] as? String ?? id
            if source == id { return try media.preview(source: id) }
            if let peer = live.first(where: { $0.1.id == source }) { return try await call(peer.0,"/resource",["capability":"preview","payload":[:]]) }
            return try await forward(operation, data)
        case "models.list": return ["packs":[]]
        case "models.local.list": return media.models.index()
        case "models.local.install", "models.local.activate":
            return try media.models.request(id: data["id"] as? String ?? "", install: operation == "models.local.install")
        case "models.local.release": return try media.models.release(id: data["id"] as? String ?? "")
        case "member.enroll.voice" where targetsSelf(data):
            try requireMember(data["memberId"] as? String ?? "")
            return try await media.enroll(data)
        case "member.enroll.media" where targetsSelf(data):
            return try await saveMemberMedia(data)
        case "member.assets.get", "member.assets.thumbnail":
            if ownsMemberAsset(data) || data["localOnly"] as? Bool == true { return try memberAsset(data) }
            return try await forward(operation, data)
        case "member.assets.play":
            let asset = try await command("member.assets.get", data)
            guard let source = asset["data"] as? String, let bytes = Data(base64Encoded: source) else {
                throw MeshError("没有可播放的成员录音")
            }
            return try media.playVoice(bytes)
        case "member.assets.stop": return media.stopVoice()
        case "speak": return try media.speak(data["text"] as? String ?? "")
        case "speech.status": return media.speechStatus(data["job_id"] as? String ?? "")
        case "speech.cancel": return media.cancelSpeech(data["job_id"] as? String)
        case "speech.cue": return try media.cue()
        case "attention.foreground":
            guard let foreground = data["foreground"] as? Bool else { throw MeshError("前台状态无效") }
            try store.put("runtime/attention-foreground/" + id,["foreground":foreground,"at":now()],node:id)
            return foreground ? ["changed":0] : try attentionLifecycle(["action":"pause"])
        case "attention.inbox":
            let rows = try store.prefix("attention-delivery/",limit:300).values.compactMap { $0 as? Fields }
            return ["notifications":Array(rows.filter { $0["target"] as? String == id && $0["seen"] as? Bool != true && now() - (($0["at"] as? NSNumber)?.int64Value ?? 0) < 3600000 }.compactMap { $0["notification"] as? Fields }.prefix(8))]
        case "attention.ack":
            guard let token = data["delivery_id"] as? String else { throw MeshError("通知ID无效") }
            if var row = try store.value("attention-delivery/" + token), row["target"] as? String == id { row["seen"] = true; try store.put("attention-delivery/" + token,row,node:id) }
            return ["saved":true]
        case "attention.focus": return try attentionFocus()
        case "attention.lifecycle": return try attentionLifecycle(data)
        case "monitor.view":
            guard let session = data["session"] as? String, validID(session),
                  let cameras = data["cameras"] as? [String], cameras.count <= 16,
                  cameras.allSatisfy({ validID($0) }) else { throw MeshError("监控观看状态无效") }
            try store.put("runtime/monitor-viewers/" + id + "/" + session,
                          ["terminal":id,"cameras":cameras,"at":now(),"expiresAt":now()+12000],node:id)
            return ["saved":true]
        case "attention.deliver": return try deliverAttentionNotification(data)
        case "schedule.deliver": return try deliverReminder(data)
        case "recordings.list" where targetsSelf(data): return try recordingList(data)
        case "recordings.open" where targetsSelf(data):
            _ = try recordingURL(data["file"] as? String ?? "")
            return ["native_playback": true]
        case "recordings.protect" where targetsSelf(data):
            let file = data["file"] as? String ?? ""
            _ = try recordingURL(file)
            let key = "recordings/index/" + id + "/" + file
            guard var item = try store.value(key) else { throw MeshError("录像不存在") }
            item["protected"] = data["protected"] as? Bool == true
            _ = try store.put(key, item, node: id)
            return ["saved": true]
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

    private func targetsSelf(_ body: Fields) -> Bool {
        (body["device"] as? String ?? id) == id
    }

    private func requireMember(_ member: String) throws {
        guard validID(member), try store.value("people/" + member + "/profile") != nil else { throw MeshError("找不到家庭成员") }
    }

    private var samplesDirectory: URL { directory.appendingPathComponent("member-media", isDirectory: true) }

    private func saveVoice(_ member: String, _ embedding: [Float], pcm: Data, at: Int64) throws {
        try requireMember(member)
        let sample = UUID().uuidString.lowercased()
        try FileManager.default.createDirectory(at: samplesDirectory, withIntermediateDirectories: true)
        try wave(pcm).write(to: samplesDirectory.appendingPathComponent(sample + ".wav"), options: .atomic)
        try store.put("people/" + member + "/voice-samples/" + sample,
                      ["sample_id": sample, "model": "eres2netv2-common", "embedding": embedding,
                       "input_device_id": id, "recorded_at": timestamp(at), "duration_ms": pcm.count / 32,
                       "audio_file": sample + ".wav", "audio_owner_id": id], node: id)
        changed?()
    }

    private func saveMemberMedia(_ data: Fields) async throws -> Fields {
        let member = data["memberId"] as? String ?? ""
        try requireMember(member)
        let video = data["video"] as? Bool == true
        let capturedAt: String
        let bytes: Data
        if video {
            let clip = try await media.recordMemberClip()
            defer { try? FileManager.default.removeItem(at: clip.file) }
            guard running else { throw MeshError("家庭终端已停止") }
            bytes = try Data(contentsOf: clip.file)
            capturedAt = timestamp(clip.start)
        } else if let photo = data["photo"] as? String {
            guard let jpeg = Data(base64Encoded: photo), jpeg.starts(with: [0xff, 0xd8, 0xff]) else { throw MeshError("照片不是有效的 JPEG") }
            bytes = jpeg
            capturedAt = timestamp(now())
        } else {
            let frame = try media.preview(source: id)
            guard let source = frame["jpeg"] as? String, let image = Data(base64Encoded: source) else {
                throw MeshError("未取得拍摄画面")
            }
            bytes = image
            capturedAt = frame["captured_at"] as? String ?? timestamp(now())
        }
        guard !bytes.isEmpty, bytes.count <= 600_000 else { throw MeshError("影像过大，请重录") }
        let asset = UUID().uuidString.lowercased()
        let type = video ? "video/mp4" : "image/jpeg"
        let file = asset + (video ? ".mp4" : ".jpg")
        try FileManager.default.createDirectory(at: samplesDirectory, withIntermediateDirectories: true)
        try bytes.write(to: samplesDirectory.appendingPathComponent(file), options: .atomic)
        let metadata: Fields = ["id":asset,"member_id":member,"type":type,"file":file,
                                "asset_owner_id":id,"input_device_id":data["capture_device"] as? String ?? id,"captured_at":capturedAt]
        let stem = "people/" + member + "/"
        try store.put(stem + "media/" + asset, metadata, node: id)
        try store.put(stem + (video ? "video" : "appearance"), metadata.merging(["media_id":asset]){_,new in new}, node:id)
        changed?()
        return ["saved":true,"id":asset,"input_device_id":id,"captured_at":capturedAt]
    }

    private func ownsMemberAsset(_ input: Fields) -> Bool {
        (try? storedMemberAsset(input)) != nil
    }

    private func storedMemberAsset(_ input: Fields) throws -> (URL, String) {
        let member = input["memberId"] as? String ?? "", asset = input["id"] as? String ?? ""
        try requireMember(member)
        guard validID(asset) else { throw MeshError("资料编号无效") }
        let voice = input["kind"] as? String == "voice"
        let key = "people/" + member + (voice ? "/voice-samples/" : "/media/") + asset
        guard let metadata = try store.value(key),
              metadata[voice ? "audio_owner_id" : "asset_owner_id"] as? String == id else { throw MeshError("资料不属于此 iPhone") }
        let type = voice ? "audio/wav" : metadata["type"] as? String ?? "image/jpeg"
        let suffix = voice ? ".wav" : type == "video/mp4" ? ".mp4" : ".jpg"
        let file = samplesDirectory.appendingPathComponent(asset + suffix)
        guard FileManager.default.fileExists(atPath: file.path) else { throw MeshError("资料尚不可用") }
        return (file,type)
    }

    private func memberAsset(_ input: Fields) throws -> Fields {
        let (url,type) = try storedMemberAsset(input)
        let data = try Data(contentsOf: url, options: .mappedIfSafe)
        guard data.count <= 2_000_000 else { throw MeshError("文件过大") }
        return ["data":data.base64EncodedString(),"type":type,"bytes":data.count]
    }

    private func localPcm(_ body: Fields) throws -> Data {
        guard let encoded = body["pcm"] as? String, encoded.count <= 600000,
              let pcm = Data(base64Encoded: encoded), pcm.count >= 1600, pcm.count <= 448000, pcm.count % 2 == 0 else {
            throw MeshError("需要有效的 16kHz 单声道 PCM")
        }
        return pcm
    }

    private func speaker(_ vector: [Float]) -> Fields {
        guard !vector.isEmpty else { return ["name":"未知用户"] }
        let configuration = (try? store.value("config/voice")) ?? [:]
        let requested = configuration["speakerMatchThreshold"] as? Double ?? 0.6
        let threshold = (0.5...0.9).contains(requested) ? requested : 0.6
        let profiles = (try? store.prefix("people/", limit: 2400)) ?? [:]
        func cosine(_ a: [Float], _ b: [Double]) -> Double {
            guard a.count == b.count else { return -1 }
            var dot = 0.0, ax = 0.0, bx = 0.0
            for i in a.indices {
                let u = Double(a[i]), v = b[i]
                dot += u*v
                ax += u*u
                bx += v*v
            }
            return ax > 0 && bx > 0 ? dot / sqrt(ax * bx) : -1
        }
        var candidates: [(id: String, name: String, score: Double)] = []
        for (key, raw) in profiles where key.hasSuffix("/profile") {
            guard let person = raw as? Fields, person["kind"] as? String == "person",
                  !["observed","merged","removed"].contains(person["status"] as? String ?? ""),
                  let member = key.split(separator: "/").dropFirst().first.map(String.init) else { continue }
            let path = "people/" + member
            let values = ((try? store.prefix(path + "/voice-samples/", limit: 64)) ?? [:]).values.compactMap { $0 as? Fields }
            let legacy = (try? store.value(path + "/voiceprints")?["samples"] as? [Fields]) ?? []
            let result = (values+legacy).reduce(-1.0) { best, sample in
                guard sample["enabled"] as? Bool != false,
                      sample["model"] as? String == "eres2netv2-common" || sample["model"] == nil,
                      let embedding = (sample["embedding"] as? [NSNumber])?.map(\.doubleValue) else { return best }
                return max(best,cosine(vector,embedding))
            }
            if result > -1 { candidates.append((member,person["name"] as? String ?? member,result)) }
        }
        candidates.sort { $0.score > $1.score }
        if let first = candidates.first, first.score >= threshold,
           candidates.count < 2 || first.score-candidates[1].score >= 0.05 {
            return ["name":first.name,"member_id":first.id,"similarity":first.score,"threshold":threshold,"model":"eres2netv2-common"]
        }
        return ["name":"未知用户","threshold":threshold,"model":"eres2netv2-common"]
    }

    private func speechRows(_ pieces: [SpeechPiece]) -> [Fields] {
        pieces.map { p in
            let identification = p.overlap ? ["name":"未知用户"] : speaker(p.embedding)
            var row: Fields = ["text":p.text,"speaker":identification,"start":p.offset,"end":p.end,"overlap":p.overlap]
            if !p.embedding.isEmpty { row["voice_reference"] = ["model":"eres2netv2-common","embedding":p.embedding] }
            return row
        }
    }

    private func mediaResource(_ kind: String, _ data: Fields) async throws -> Fields {
        switch kind {
        case "preview", "frame", "camera": return try media.preview(source:id)
        case "household.video.frames":
            return try await frameResult(data)
        case "life.detail.frame":
            let at = milliseconds(data["at_ms"]) ?? now()
            guard let frame = try await singleFrame(at) else { throw MeshError("没有该时间的可读录像") }
            return frame
        case "recordings.chunk":
            let file = try recordingURL(data["file"] as? String ?? "")
            guard let size = try file.resourceValues(forKeys:[.fileSizeKey]).fileSize,
                  let offset = data["offset"] as? Int, offset >= 0, offset <= size else { throw MeshError("录像范围无效") }
            let reader = try FileHandle(forReadingFrom:file)
            defer { try? reader.close() }
            try reader.seek(toOffset:UInt64(offset))
            let bytes = try reader.read(upToCount:min(160000,size-offset)) ?? Data()
            return ["offset":offset,"total":size,"data":bytes.base64EncodedString()]
        case "asr":
            guard media.models.active.contains(.asr) else { throw MeshError("iPhone 转写模型未加载") }
            let pcm = try localPcm(data)
            let rows = speechRows(await media.models.decode(pcm))
            return ["speakers":rows,"text":rows.compactMap{$0["text"] as? String}.joined(),"asr_model":"sensevoice-builtin"]
        default: throw MeshError("该 iPhone 未声明此资源")
        }
    }

    private func rawFrameResult(_ frame: CaptureFrame) -> Fields {
        ["jpeg":frame.jpeg.base64EncodedString(),"captured_at":timestamp(frame.time),"time_ms":frame.time,
         "source_device_id":id,"owner_node_id":id]
    }

    private func singleFrame(_ at: Int64, original: Bool = false) async throws -> Fields? {
        let row = (try recordingList(["from":at-1,"to":at+1])["segments"] as? [Fields])?.first
        if let row, let file = row["file"] as? String, let from = milliseconds(row["started_ms"]),
           let url = try? recordingURL(file) {
            let generator = AVAssetImageGenerator(asset:AVURLAsset(url:url))
            generator.appliesPreferredTrackTransform = true
            if !original { generator.maximumSize = CGSize(width:1280,height:1280) }
            generator.requestedTimeToleranceBefore = .zero
            generator.requestedTimeToleranceAfter = CMTime(seconds:0.3,preferredTimescale:600)
            if let captured = try? await generator.image(at:CMTime(seconds:Double(max(at-from,0))/1000,preferredTimescale:600)),
               let jpeg = UIImage(cgImage:captured.image).jpegData(compressionQuality:0.72) {
                let actual = captured.actualTime.seconds
                let capturedAt = actual.isFinite ? from + Int64((actual * 1000).rounded()) : at
                return rawFrameResult(.init(jpeg:jpeg,time:capturedAt,difference:0)).merging([
                    "original_detail":true, "requested_frame_time":!actual.isFinite
                ]){_,new in new}
            }
        }
        return media.frames(from:at-600,to:at+600,limit:1).first.map(rawFrameResult)
    }

    private func frameResult(_ data: Fields) async throws -> Fields {
        let end = milliseconds(data["to"]) ?? now(), start = milliseconds(data["from"]) ?? end-4000
        let count = min(8,max(1,(data["max_frames"] as? Int) ?? 4))
        guard end >= start, end-start <= 86_400_000 else { throw MeshError("录像时间范围无效") }
        if let detail = data["frame_detail"] as? String, count == 1, start == end {
            let frame = try await singleFrame(end, original:detail == "point")
            return ["frames":frame.map { [$0] } ?? [],"source_device_id":id]
        }
        let current = media.frames(from:start,to:end,limit:count)
        if !current.isEmpty { return ["frames":current.map(rawFrameResult),"source_device_id":id] }
        var images: [Fields] = []
        for index in 0..<count {
            let at = start + (end-start) * Int64(index+1) / Int64(count+1)
            if let frame = try await singleFrame(at) { images.append(frame) }
        }
        return ["frames":images,"source_device_id":id]
    }

    private var speechSession: (id: String, member: String, until: Int64)?
    private var speechBusy = false

    private func processSpeech(_ locallyDecoded: [SpeechPiece], pcm: Data, start: Int64) async {
        guard running else { return }
        var rows = speechRows(locallyDecoded)
        if rows.isEmpty, !media.models.active.contains(.asr),
           let peer = live.first(where: {$0.1.resources["asr"] as? Bool == true}),
           let result = try? await call(peer.0,"/resource",["capability":"asr","payload":["pcm":pcm.base64EncodedString(),"_continuous_asr":true]],timeout:12) {
            rows = result["speakers"] as? [Fields] ?? []
            if rows.isEmpty, let text = result["text"] as? String, !text.isEmpty {
                rows = [["text":text]]
            }
        }
        let tuning = (try? store.value("config/voice")) ?? [:]
        let keyword = tuning["wakeKeyword"] as? String ?? tuning["assistantName"] as? String ?? "小云"
        for row in rows.prefix(10) {
            guard running, let text=row["text"] as? String, !text.isEmpty,
                  text.range(of:#"[\p{L}\p{N}]"#,options:.regularExpression) != nil else { continue }
            var person = row["speaker"] as? Fields ?? ["name":"未知用户"]
            let from = start+Int64(((row["start"] as? NSNumber)?.doubleValue ?? 0)*1000)
            let to = start+Int64(((row["end"] as? NSNumber)?.doubleValue ?? Double(pcm.count)/32000)*1000)
            guard to>from, now()-to<45_000 else { continue }
            let amount = from-start
            let limit = min(Int64(pcm.count), (to-start)*32)
            var voiceText = text
            if row["overlap"] as? Bool != true, let peer = assistHost() {
                var payload: Fields = ["source":id,"start":from,"end":to,"text":text,"audio":person]
                payload["voice"] = row["voice_reference"]
                let frames = media.frames(from:from-100,to:to+100,limit:6)
                let offset = max(0,amount*32)
                if frames.count>=3 && limit-offset>=24000 && limit<=pcm.count {
                    payload["pcm"] = pcm.subdata(in:Int(offset)..<Int(limit)).base64EncodedString()
                    payload["frames"] = frames.map { ["time":$0.time,"jpeg":$0.jpeg.base64EncodedString()] }
                }
                if let response = try? await call(peer,"/resource",["capability":"assist.speech","payload":payload],timeout:15) {
                    if let identity=response["speaker"] as? Fields { person=identity }
                    if response["handled"] as? Bool == true {
                        if let reply=response["reply"] as? String { _ = try? media.speak(reply) }
                        continue
                    }
                    if let ground=response["grounded"] as? Fields, let device=ground["name"] as? String,
                       let target=ground["target_id"] as? String {
                        voiceText += "（手势确认目标：" + device + "；设备 ID " + target + "）"
                    }
                }
            }
            try? writeEvent("transcript",["text":text,"speaker":person,"input_device":id,"start_ms":from,"end_ms":to,
                                          "overlap":row["overlap"] as? Bool ?? false])
            if row["overlap"] as? Bool == true || speechBusy || keyword.isEmpty { continue }
            let wake = text.trimmingCharacters(in:.whitespacesAndNewlines).hasPrefix(keyword)
            let member = person["member_id"] as? String ?? ""
            let continuation = !member.isEmpty && speechSession?.member==member && (speechSession?.until ?? 0)>now()
            guard wake || continuation else { continue }
            guard await claimVoice(text, keyword:keyword, at:from, quality:(member.isEmpty ? 0 : 2) + (wake ? 2 : 0)), running else { continue }
            let session = continuation ? speechSession!.id : UUID().uuidString.lowercased()
            speechBusy = true
            defer { speechBusy = false }
            if let presentationVoice {
                let command = wake ? String(voiceText.dropFirst(keyword.count)).trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)) : voiceText
                if let reply = await presentationVoice(command,person) {
                    _ = try? media.speak(reply)
                    continue
                }
            }
            do {
                let result = try await forward("agent",["text":voiceText,"speaker":person,"inputDevice":id,
                                                       "conversation_id":session,"continuation":continuation])
                if result["ignored"] as? Bool != true {
                    if let reply=result["reply"] as? String, !reply.isEmpty { _ = try media.speak(reply) }
                    speechSession = (session,member,now()+15000)
                }
            } catch {
                if running { _ = try? media.speak("暂时没有可用的家庭助手，请检查在线节点。") }
            }
        }
    }

    private func claimVoice(_ text: String, keyword: String, at: Int64, quality: Int) async -> Bool {
        let voters = live.filter { $0.1.resources["voice_claim_vote"] as? Bool != false }
        guard let coordinator = voters.min(by: { $0.1.id < $1.1.id }) else { return false }
        let value = text.precomposedStringWithCompatibilityMapping.lowercased()
            .replacingOccurrences(of: keyword.lowercased(), with: "")
            .replacingOccurrences(of: #"[\p{P}\p{Z}\s]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"帮我|麻烦|请|给我|一下|吧$"#, with: "", options: .regularExpression)
        let normalized = value.isEmpty ? "__wake__" : String(value.prefix(2000))
        let fingerprint = SHA256.hash(data:Data(normalized.utf8)).map { String(format:"%02x",$0) }.joined()
        let ballot: Fields = ["purpose":"voice.offer","fingerprint":fingerprint,"owner":id,
                              "normalized":String(normalized.prefix(512)),"request_id":UUID().uuidString,
                              "input_device":id,"started_ms":at,"quality":quality]
        let result = try? await call(coordinator.0, "/lease", ballot, timeout:3)
        return result?["granted"] as? Bool == true
    }

    private func writeEvent(_ kind: String, _ fields: Fields) throws {
        let date = timestamp(now())
        let row = fields.merging(["kind":kind,"timestamp":date,"at":date,"node":id]) { old,_ in old }
        try store.put("events/" + date + "/" + UUID().uuidString.lowercased(), row, node:id)
    }

    private func assistHost() -> URL? {
        live.first { $0.1.resources["household_assist_host"] as? String == "desktop" }?.0
            ?? live.first { $0.1.resources["household_assist_host"] as? String == "android" }?.0
    }

    private func openEventReviewDue(_ at: Int64) -> Bool {
        do {
            let current = try store.prefix("life/event-current/", limit: 256)
            var latest: [String: Fields] = [:]
            for case let row as Fields in current.values {
                guard let event = row["id"] as? String, let camera = row["camera"] as? String,
                      let observed = (row["observed_ms"] as? NSNumber)?.int64Value,
                      observed <= at, at - observed <= 86_400_000 else { continue }
                let previous = latest[event]
                let previousAt = (previous?["observed_ms"] as? NSNumber)?.int64Value ?? 0
                if observed > previousAt || (observed == previousAt && camera > (previous?["camera"] as? String ?? "")) {
                    latest[event] = row
                }
            }
            var events: [Fields] = []
            for (event, row) in latest where row["camera"] as? String == id {
                guard try store.value("life/event-ended/" + event) == nil else { continue }
                events.append(row)
            }
            let lastReview = try store.value("life/event-reviewed/" + id)?["at"] as? NSNumber
            return !rules.openVideoEventReview(events, camera: id, at: at, lastReview: lastReview?.int64Value ?? 0,
                                               temporary: false).isEmpty
        } catch { return false }
    }

    private func sendClip(_ frames: [CaptureFrame], from: Int64, to: Int64, reason: String) async -> Bool {
        guard running, let peer = (live.first {
            $0.1.resources["harness_video_coordinator"] as? Bool == true
        } ?? live.first(where: {
            $0.1.resources["ios_capture_analysis"] as? Bool == true && $0.1.resources["vision"] as? Bool == true
        })) else { return false }
        let coordinator = peer.1.resources["harness_video_coordinator"] as? Bool == true
        let quick = coordinator && (peer.1.resources["harness_video_event_check"] as? NSNumber)?.intValue == 1 &&
            ["event_change_check", "open_event_review"].contains(reason)
        if reason == "event_change_check" && !quick { return false }
        let candidates = coordinator && !quick ? Array(frames.suffix(1)) : frames
        var payload: Fields = ["start_ms":from,"end_ms":to,"reason":reason,"frames":candidates.map{
            ["time_ms":$0.time,"jpeg":$0.jpeg.base64EncodedString(),"score":$0.difference]
        }]
        if quick { payload["quick_check"] = true }
        do {
            let reply = try await call(peer.0, "/resource", ["capability":"capture.ios.clip","payload":payload], timeout:6)
            return reply["accepted"] as? Bool == true
        } catch {
            if running { try? writeEvent("ios_video_error",["error":error.localizedDescription,"camera":id]) }
            return false
        }
    }

    private func wave(_ pcm: Data) -> Data {
        var result = Data("RIFF".utf8)
        func append<T: FixedWidthInteger>(_ value: T) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { result.append(contentsOf: $0) }
        }
        append(UInt32(pcm.count + 36))
        result.append(Data("WAVEfmt ".utf8))
        append(UInt32(16)); append(UInt16(1)); append(UInt16(1))
        append(UInt32(16000)); append(UInt32(32000)); append(UInt16(2)); append(UInt16(16))
        result.append(Data("data".utf8)); append(UInt32(pcm.count)); result.append(pcm)
        return result
    }

    private func recordingKey(_ file: String) -> String { "recordings/index/" + id + "/" + file }

    func recordingURL(_ file: String) throws -> URL {
        guard file.range(of: #"^[0-9]{13}-[0-9A-Fa-f]{8}\.mov$"#, options: .regularExpression) != nil,
              try store.value(recordingKey(file)) != nil else { throw MeshError("找不到此 iPhone 录像") }
        let url = media.recordings.appendingPathComponent(file)
        guard FileManager.default.fileExists(atPath: url.path) else { throw MeshError("录像原件已清理") }
        return url
    }

    func playableRecording(_ data: Fields) async throws -> URL {
        let device = data["device"] as? String ?? id
        let file = data["file"] as? String ?? ""
        if device == id || device.isEmpty { return try recordingURL(file) }
        guard file.range(of: #"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,149}\.(mp4|mov|webm)$"#, options: .regularExpression) != nil,
              let peer = live.first(where: { $0.1.id == device })?.0 else { throw MeshError("录像来源离线或文件名无效") }
        let fm = FileManager.default
        let cache = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("MeshPlayback", isDirectory: true)
        try fm.createDirectory(at: cache, withIntermediateDirectories: true)
        for old in (try? fm.contentsOfDirectory(at: cache, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
            let date = (try? old.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if Date().timeIntervalSince(date) > 86400 { try? fm.removeItem(at: old) }
        }
        let local = cache.appendingPathComponent(UUID().uuidString + "." + URL(fileURLWithPath: file).pathExtension)
        guard fm.createFile(atPath: local.path, contents: nil) else { throw MeshError("无法缓存家庭录像") }
        var ready = false
        defer { if !ready { try? fm.removeItem(at: local) } }
        let output = try FileHandle(forWritingTo: local)
        defer { try? output.close() }
        var offset = 0
        var total: Int?
        repeat {
            try Task.checkCancellation()
            let chunk = try await call(peer, "/resource", ["capability":"recordings.chunk",
                                                          "payload":["file":file,"offset":offset]])
            guard let size = (chunk["total"] ?? chunk["bytes"]) as? Int, size > 0, size <= 200_000_000,
                  total == nil || size == total, let code = chunk["data"] as? String,
                  let bytes = Data(base64Encoded: code), !bytes.isEmpty, bytes.count <= min(262144, size-offset),
                  (chunk["offset"] as? Int ?? offset) == offset else { throw MeshError("录像分块无效") }
            total = size
            try output.write(contentsOf: bytes)
            offset += bytes.count
        } while offset < (total ?? 0)
        ready = true
        return local
    }

    private func indexRecording(_ segment: CaptureSegment) {
        guard let size = (try? segment.file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size > 0 else { return }
        let file = segment.file.lastPathComponent
        _ = try? store.put(recordingKey(file), ["file":file,"device":id,"started_ms":segment.start,"ended_ms":segment.end,
                                          "bytes":size,"complete":true,"owner_node_id":id], node:id)
        cleanupRecordings()
        changed?()
    }

    private func cleanupRecordings() {
        let rows = ((try? store.prefix("recordings/index/" + id + "/", limit: 20000)) ?? [:]).values.compactMap { $0 as? Fields }
            .sorted { (milliseconds($0["started_ms"]) ?? 0) < (milliseconds($1["started_ms"]) ?? 0) }
        let maxBytes = min(100, max(1, (videoConfig()["storageGB"] as? NSNumber)?.doubleValue ?? 10)) * 1_000_000_000
        let minAge = now() - Int64(min(30, max(1, (videoConfig()["retentionDays"] as? NSNumber)?.intValue ?? 7))) * 86_400_000
        var bytes = rows.reduce(0) { $0 + (($1["bytes"] as? NSNumber)?.doubleValue ?? 0) }
        for row in rows where row["protected"] as? Bool != true {
            guard (milliseconds(row["ended_ms"]) ?? 0) < minAge || bytes > maxBytes,
                  let file = row["file"] as? String, let url = try? recordingURL(file) else { continue }
            do {
                try FileManager.default.removeItem(at: url)
                _ = try store.put(recordingKey(file), [:], node: id, deleted: true)
                bytes -= (row["bytes"] as? NSNumber)?.doubleValue ?? 0
            } catch { continue }
        }
    }

    private func recordingList(_ data: Fields) throws -> Fields {
        let from = milliseconds(data["from_ms"] ?? data["from"]) ?? 0, to = milliseconds(data["to_ms"] ?? data["to"]) ?? Int64.max
        let rows = try store.prefix("recordings/index/" + id + "/", limit: 10000).values.compactMap { $0 as? Fields }
            .filter { (milliseconds($0["ended_ms"]) ?? 0) > from && (milliseconds($0["started_ms"]) ?? 0) < to }
            .sorted { (milliseconds($0["started_ms"]) ?? 0) > (milliseconds($1["started_ms"]) ?? 0) }
        if let camera = data["camera"] as? String, camera != id { return ["segments":[],"bytes":0] }
        let offset = min(rows.count, max(0, data["offset"] as? Int ?? 0))
        return ["source_device_id":id,"segments":Array(rows.dropFirst(offset).prefix(min(max((data["limit"] as? Int) ?? 200,1),1000))),
                "bytes":rows.reduce(0) { $0 + (($1["bytes"] as? NSNumber)?.int64Value ?? 0) },
                "storage_gb":videoConfig()["storageGB"] ?? 10,"retention_days":videoConfig()["retentionDays"] ?? 7]
    }

    private func attentionFocus() throws -> Fields {
        let at = now()
        let rows = try store.prefix("config/attention/",limit:100)
        let tasks: [Fields] = try rows.compactMap { key, value in
            guard var task = value as? Fields, task["enabled"] as? Bool != false,
                  (task["camera_terminal"] as? String ?? task["camera"] as? String) == id,
                  task["paused"] as? Bool == true || (task["expiresAt"] as? NSNumber)?.int64Value ?? 0 > at else { return nil }
            let taskID = String(key.split(separator:"/").last ?? "")
            task["id"] = taskID
            task["runtime"] = try store.value("runtime/attention/" + taskID) ?? [:]
            return task
        }
        return ["terminal":id,"now":at,"tasks":tasks]
    }

    @discardableResult
    func attentionLifecycle(_ data: Fields) throws -> Fields {
        let at = now(), tasks = try attentionFocus()["tasks"] as? [Fields] ?? []
        if data["action"] as? String == "resume" { try store.put("runtime/attention-foreground/" + id,["foreground":true,"at":at],node:id) }
        var changedCount = 0
        for task in tasks {
            guard let taskID = task["id"] as? String else { continue }
            if let requested = data["attentionId"] as? String, requested != taskID { continue }
            guard var next = try rules.attentionLifecycle(task, action:data["action"] as? String ?? "",at:at) else { continue }
            next.removeValue(forKey:"id"); next.removeValue(forKey:"runtime")
            let revision = UUID().uuidString
            next["revision"] = revision
            try store.put("config/attention/" + taskID,next,node:id)
            var runtime = try store.value("runtime/attention/" + taskID) ?? [:]
            runtime["revision"] = revision; runtime["label"] = ""; runtime["count"] = 0
            runtime["status"] = next["paused"] as? Bool == true ? "paused" : next["enabled"] as? Bool == false ? "stopped" : "watching"
            runtime["next_at"] = at + Int64(((next["plan"] as? Fields)?["intervalSeconds"] as? Int ?? 3) * 1000)
            try store.put("runtime/attention/" + taskID,runtime,node:id)
            changedCount += 1
        }
        changed?()
        return ["changed":changedCount]
    }

    private func deliverAttentionNotification(_ data: Fields) throws -> Fields {
        guard running, let token = data["delivery_id"] as? String, !token.isEmpty, token.count <= 160,
              let text = data["text"] as? String, !text.isEmpty, text.count <= 700,
              let label = data["label"] as? String, !label.isEmpty, label.count <= 12,
              let jpeg = data["jpeg"] as? String, jpeg.hasPrefix("/9j/"), jpeg.count <= 800000,
              let speak = data["speak"] as? Bool else { throw MeshError("关注通知参数无效") }
        if data["monitor_terminal"] as? String == id && data["localReminder"] as? Bool != true { return ["accepted":false,"excluded":true] }
        let key = "attention-delivery/" + token
        if let old = try store.value(key) { return old.merging(["deduplicated":true]) { _,new in new } }
        try store.put(key,["accepted":true,"status":"reserved","target":id,"notification":data,"seen":false,"at":now()],node:id)
        notifyUI?(data.merging(["type":"attention_notification"]) { _,new in new })
        var receipt: Fields = ["accepted":true,"status":"delivered","at":now(),"target":id]
        if speak {
            do { receipt.merge(try media.speak(text)) { _,new in new } }
            catch { receipt["audio_error"] = error.localizedDescription }
        }
        receipt["notification"] = data; receipt["seen"] = (try store.value(key))?["seen"] as? Bool == true
        try store.put(key,receipt,node:id)
        return receipt
    }

    private func deliverReminder(_ data: Fields) throws -> Fields {
        guard running, let token = data["delivery_id"] as? String, !token.isEmpty, token.count <= 160,
              let message = data["message"] as? String, !message.isEmpty, message.count <= 700 else { throw MeshError("提醒参数无效") }
        let key = "schedule-delivery/" + token
        if let previous = try store.value(key) { return previous.merging(["deduplicated":true]) { _,new in new } }
        let queued = try media.speak(message)
        let receipt = queued.merging(["at":now(),"target":id]) { _,new in new }
        try store.put(key,receipt,node:id)
        notifyUI?(["type":"reminder","id":data["id"] ?? "", "kind":data["kind"] ?? "", "text":message])
        return receipt
    }

    private func forward(_ operation: String, _ data: Fields) async throws -> Fields {
        guard running, !removed(id) else { throw MeshError("家庭节点已停止") }
        let candidates = live
        let target: URL?
        if ["wiki.index", "wiki.check", "wiki.maintain"].contains(operation) {
            target = candidates.filter { ($0.1.resources["wiki_api"] as? Int) == 1 }
                .sorted { ($0.1.resources["capacity"] as? Fields)?["score"] as? Double ?? 0 >
                          ($1.1.resources["capacity"] as? Fields)?["score"] as? Double ?? 0 }.first?.0
            if target == nil { throw MeshError("家庭 Wiki 需要在线的电脑或 Android 节点") }
        } else if ["xiaomi.cameras", "xiaomi.camera.set"].contains(operation) {
            target = candidates.filter { ($0.1.resources["xiaomi_camera_ingest"] as? Int) == 1 &&
                $0.1.resources["service_running"] as? Bool != false }.sorted { $0.1.id < $1.1.id }.first?.0
        } else if operation == "agent" {
            target = candidates.first { $0.1.resources["agent"] as? Bool == true }?.0
        } else if operation == "ha" || operation == "miio" {
            let capability = operation == "ha" ? "home" : "miio"
            target = candidates.first { $0.1.resources[capability] as? Bool == true }?.0
                ?? candidates.first { $0.1.resources["platform"] as? String != "ios" }?.0
        } else if let device = data["device"] as? String, device != id,
                  ["terminal.capture","member.enroll.voice","member.enroll.media","recordings.list","recordings.protect"].contains(operation) {
            target = candidates.first { $0.1.id == device }?.0
        } else if operation.hasPrefix("assist.") {
            target = candidates.first { $0.1.resources["household_assist_host"] as? String == "desktop" }?.0
                ?? candidates.first { $0.1.resources["household_assist_host"] as? String == "android" }?.0
        } else {
            target = candidates.first { $0.1.resources["platform"] as? String != "ios" }?.0
        }
        guard let target else { throw MeshError("暂无可执行此操作的在线家庭终端") }
        let payload = operation == "agent" ? data.merging(["inputDevice": id]) { _, value in value } : data
        return try await call(target, "/command", ["operation": operation, "data": payload],
                              timeout: ["agent","device.presentation.adapt"].contains(operation) ? 195 : 30)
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
        let guided = data["mode"] as? String == "create" && data["guided"] as? Bool == true
        if data["mode"] as? String == "create" {
            secret = randomKey()
            let familyName = (data["familyName"] as? String ?? "我的家").trimmingCharacters(in: .whitespacesAndNewlines)
            let assistant = (data["assistantName"] as? String ?? "小云").trimmingCharacters(in: .whitespacesAndNewlines)
            guard (1...40).contains(familyName.count),
                  assistant.range(of: #"^[\p{L}\p{N}]{1,12}$"#, options: .regularExpression) != nil else {
                throw MeshError("请填写有效的家庭和助手名称")
            }
            try store.put("config/household", ["name": familyName], node: id)
            if guided {
                try store.put("config/voice", ["assistantName": assistant, "wakeKeyword": assistant], node: id)
            }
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
            var setup: [Fields] = []
            var lastError: Error?
            for url in addresses {
                do {
                    let reply = try await MeshTransport.call(url, "/join", ["id": id, "token": token],
                                                             family: secret, sender: id, timeout: 15)
                    if reply["joined"] as? Bool == true, let op = reply["op"] as? Fields {
                        accepted = op
                        setup = reply["setup_ops"] as? [Fields] ?? []
                        break
                    }
                } catch { lastError = error }
            }
            guard let accepted, accepted["key"] as? String == "mesh/members/" + id else {
                throw lastError ?? MeshError("无法找到签发邀请的家庭终端")
            }
            try store.merge([accepted] + setup)
        }
        try store.put("terminal-labels/" + id, ["device_id": id, "name": name], node: id)
        try store.save("setup", ["step": guided ? "models" : "room"])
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
