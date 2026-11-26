import AVKit
import CoreBluetooth
import CryptoKit
import SwiftUI
import UIKit
import WebKit

@MainActor
private final class IOSInternetClient {
    private let profileKey = "internet-client-profile"
    private let proofKey = "internet-client-proof"
    private let approvedKey = "internet-client-approved"
    private let localURL = URL(string: "http://127.0.0.1:18968")!
    private let path = "/household-client/v1"
    private var running = false
    private var captureRestored = false
    private var viewerGateway: URL?
    private(set) var gatewayDeviceId: String?
    private var previewPublisher: Task<Void, Never>?
    private var publishUntil = Date.distantPast
    private var gatewayLAN: [String] = []

    func request(_ operation: String, _ data: Fields, view: WKWebView?, addresses: [String], subnet: String?) async throws -> Fields {
        var saved = UserDefaults.standard.dictionary(forKey: profileKey) ?? [:]
        var unique = Set<String>()
        let candidates = (gatewayLAN.filter { onSubnet($0, subnet) } + addresses).filter { unique.insert($0).inserted }
        switch operation {
        case "status":
            saved["hasSecret"] = !(saved.removeValue(forKey: "networkSecret") as? String ?? "").isEmpty
            return saved
        case "secret":
            return ["networkSecret":saved["networkSecret"] as? String ?? ""]
        case "save":
            guard let next = data["profile"] as? Fields else { throw MeshError("家庭连接资料无效") }
            if ["address", "networkName", "networkSecret"].contains(where: { (next[$0] as? String) != (saved[$0] as? String) }) {
                stop()
                gatewayLAN.removeAll()
                UserDefaults.standard.removeObject(forKey:proofKey)
                UserDefaults.standard.removeObject(forKey:approvedKey)
            }
            UserDefaults.standard.set(next,forKey:profileKey)
            return ["saved":true]
        case "approved":
            UserDefaults.standard.set(true,forKey:approvedKey)
            return [:]
        case "remembered":
            let legacy = await oldProof(view)
            return ["approved":UserDefaults.standard.bool(forKey:approvedKey) || legacy != nil]
        case "lan": return ["addresses":candidates]
        case "stop":
            stop()
            return [:]
        case "exchange":
            do { return try await exchange(data, saved, view, candidates) }
            catch { return ["error":error.localizedDescription,"transport_error":true] }
        default: throw MeshError("未知的互联网接入操作")
        }
    }

    private func onSubnet(_ raw: String, _ subnet: String?) -> Bool {
        guard let host = MeshNetwork.lanURL(raw)?.host, let subnet else { return false }
        let parts = subnet.split(separator: "/")
        guard parts.count == 2, let prefix = Int(parts[1]), (1...32).contains(prefix) else { return false }
        func ipv4(_ address: String) -> UInt32? {
            let pieces = address.split(separator: ".", omittingEmptySubsequences: false)
            let bytes = pieces.compactMap { UInt8($0) }
            guard pieces.count == 4, bytes.count == 4 else { return nil }
            return bytes.reduce(0) { ($0 << 8) | UInt32($1) }
        }
        guard let target = ipv4(host), let local = ipv4(String(parts[0])) else { return false }
        return target >> (32 - prefix) == local >> (32 - prefix)
    }

    func camera(_ operation: String, _ data: Fields, node: MeshNode) async throws -> Fields {
        guard UserDefaults.standard.bool(forKey: approvedKey) else { throw MeshError("家庭终端尚未通过授权") }
        let change = operation == "device.capture.set" ? data : nil
        let restore = !captureRestored && operation != "device.capture.preview"
        let result = try await node.householdClientCapture(change, restore: restore,
            preview: operation == "device.capture.preview")
        if operation != "device.capture.preview" { captureRestored = true }
        return result
    }
    private func oldProof(_ view: WKWebView?) async -> String? {
        guard let view else { return nil }
        return await view.configuration.websiteDataStore.httpCookieStore.allCookies()
            .first(where: { $0.name == "butler_internet" && $0.domain == "127.0.0.1" })?.value
    }

    private func exchange(_ data: Fields, _ saved: Fields, _ view: WKWebView?, _ addresses: [String]) async throws -> Fields {
        let address = data["address"] as? String ?? ""
        let base: URL
        if address.isEmpty {
            try open(data["configuration"] as? String ?? "")
            base = localURL
        } else {
            guard addresses.contains(address), let direct = URL(string:address) else { throw MeshError("局域网地址已失效") }
            base = direct
        }
        guard let name = saved["networkName"] as? String, let secret = saved["networkSecret"] as? String,
              let operation = data["operation"] as? String else { throw MeshError("家庭连接资料无效") }
        let legacy = await oldProof(view)
        let proof = UserDefaults.standard.string(forKey:proofKey) ?? legacy ?? randomKey()
        UserDefaults.standard.set(proof,forKey:proofKey)
        let crypto = MeshCrypto(digest(["butlermesh-household-client-v1",name,secret].joined(separator:"\n")))
        let nonce = randomKey()
        let payload: Fields = ["nonce":nonce,"at":now(),"proof":proof,"platform":"ios",
                               "operation":operation,"data":data["data"] as? Fields ?? [:]]
        let packet = try object(crypto.seal(payload,at:path))
        let reply = try await MeshTransport.call(base,path,packet,timeout:["connect.status", "device.capture.poll", "state"].contains(operation) ? 4 : 110)
        var response = try crypto.open(encoded(reply),at:path+":reply").0
        guard response.removeValue(forKey:"nonce") as? String == nonce else { throw MeshError("家庭连接响应无效") }
        if operation == "connect.status", address.isEmpty {
            gatewayLAN = response["status"] as? String == "joined"
                ? Array((response["lan_endpoints"] as? [String] ?? []).prefix(8)) : []
        }
        if operation == "state", response["error"] == nil {
            viewerGateway = base
            gatewayDeviceId = (response["membership"] as? Fields)?["removed"] as? Bool == true ? nil : response["id"] as? String
        }
        return response
    }

    private func cameraConnection() throws -> (URL, MeshCrypto, String) {
        let saved = UserDefaults.standard.dictionary(forKey:profileKey) ?? [:]
        guard let viewerGateway, let name = saved["networkName"] as? String, let secret = saved["networkSecret"] as? String,
              let proof = UserDefaults.standard.string(forKey:proofKey),
              UserDefaults.standard.bool(forKey:approvedKey) else { throw MeshError("家庭画面接入尚未就绪") }
        return (viewerGateway,MeshCrypto(digest(["butlermesh-household-client-v1",name,secret].joined(separator:"\n"))),proof)
    }

    func viewCamera(_ source: String, frame: (Fields) async -> Void) async throws {
        let (gateway,crypto,proof) = try cameraConnection()
        try await MeshTransport.preview(gateway,path:path+"/preview",crypto:crypto,
            selection:["source":source,"proof":proof,"at":now()],familyAuthorization:false,frame:frame)
    }

    func publishCamera(_ enabled: Bool, node: MeshNode) throws -> Fields {
        if !enabled { publishUntil = .distantPast; return ["stream":true] }
        let (gateway,crypto,proof) = try cameraConnection()
        publishUntil = Date().addingTimeInterval(1.7)
        if previewPublisher == nil {
            previewPublisher = Task { [weak self, weak node] in
                guard let self, let node else { return }
                defer { previewPublisher = nil }
                try? await MeshTransport.uploadPreview(gateway,path:path+"/camera",crypto:crypto,
                    first:["proof":proof,"at":now()],next:{ try? node.localPreviewFrame() },
                    active:{ Date() < self.publishUntil })
            }
        }
        return ["stream":true]
    }
    private func open(_ configuration: String) throws {
        if running { return }
        #if EASYTIER_EMBEDDED
        guard !configuration.isEmpty, configuration.utf8.count < 16000,
              configuration.withCString({ run_network_instance($0) }) == 0 else {
            throw MeshError("家庭连接未能启动，请检查网络配置")
        }
        running = true
        #else
        throw MeshError("本安装包缺少内置 EasyTier 内核")
        #endif
    }

    private func stop() {
        guard running else { return }
        #if EASYTIER_EMBEDDED
        _ = retain_network_instance(nil,0)
        #endif
        running = false
    }
}

private enum InterfaceLanguage {
    static let key = "butlerlink.interface-language"

    static var saved: String {
        UserDefaults.standard.string(forKey: key) ?? ""
    }

    static func text(_ chinese: String, _ english: String) -> String {
        let useChinese = saved == "zh-CN" || (saved.isEmpty && Locale.current.region?.identifier == "CN")
        return useChinese ? chinese : english
    }

    static func script() -> String {
        let region = Locale.current.region?.identifier
        let values = [region.map { "und-\($0)" } ?? "", saved]
        guard let encoded = try? JSONEncoder().encode(values) else { return "" }
        let payload = String(decoding: encoded, as: UTF8.self)
        return """
        (() => {
          const [locale, saved] = \(payload);
          window.InterfaceLanguageHost = {
            locale: () => locale,
            get: () => saved,
            set: value => window.webkit.messageHandlers.butler.postMessage({
              operation: 'interface.language', data: JSON.stringify({value})
            }).catch(() => {})
          };
        })();
        """
    }
}

@main
struct ButlerMeshApp: App {
    var body: some Scene {
        WindowGroup { HouseholdView() }
    }
}

private struct HouseholdView: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var node: MeshNode?
    @State private var assets: URL?
    @State private var startupError: String?
    @State private var hardwarePermissions = HardwarePermissions()

    var body: some View {
        Group {
            if let assets, let node {
                HouseholdWeb(node: node, assets: assets)
            } else if let startupError {
                ContentUnavailableView(InterfaceLanguage.text("小云启动失败", "ButlerLink could not start"), systemImage: "wifi.exclamationmark",
                                       description: Text(startupError))
            } else {
                ProgressView(InterfaceLanguage.text("正在准备家庭终端", "Preparing your terminal…"))
            }
        }
        .task {
            do {
                guard node == nil else { return }
                guard let assets = Bundle.main.url(forResource: "assets", withExtension: nil) else {
                    throw MeshError("缺少共用界面资源")
                }
                let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                            appropriateFor: nil, create: true)
                    .appendingPathComponent("ButlerMesh", isDirectory: true)
                let node = try MeshNode(assets: assets, directory: directory)
                try node.start()
                self.assets = assets
                self.node = node
                hardwarePermissions.prepare()
            } catch { startupError = error.localizedDescription }
        }
        .onChange(of: scenePhase) { _, phase in
            guard let node else { return }
            if phase == .active {
                do { try node.start() } catch { startupError = error.localizedDescription }
            } else if phase == .background {
                node.suspend()
            }
        }
    }
}

private struct HouseholdWeb: UIViewRepresentable {
    let node: MeshNode
    let assets: URL

    func makeCoordinator() -> Coordinator { Coordinator(node: node, assets: assets) }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "butler")
        controller.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true))
        controller.addUserScript(WKUserScript(source: InterfaceLanguage.script(), injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true))
        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        node.changed = { [weak view] in
            view?.evaluateJavaScript("window.homeEvent?.({type:'changed'})", completionHandler: nil)
        }
        node.networkChanged = { [weak view] in
            view?.evaluateJavaScript("window.homeEvent?.({type:'network_environment'})", completionHandler: nil)
        }
        node.notifyUI = { [weak view] event in
            guard let data = try? encoded(event) else { return }
            let json = String(decoding: data, as: UTF8.self)
            view?.callAsyncJavaScript("window.homeEvent?.(JSON.parse(event))", arguments: ["event":json], in: nil, in: .page, completionHandler: nil)
        }
        node.presentationResource = { [weak coordinator = context.coordinator] sender, capability, payload in
            guard let coordinator else { throw MeshError("终端网页还未就绪") }
            return try coordinator.receivePresentation(sender, capability, payload)
        }
        node.presentationVoice = { [weak coordinator = context.coordinator, weak view] text, speaker in
            guard let coordinator, let view else { return nil }
            return await coordinator.confirmPresentationVoice(text, speaker, view)
        }
        context.coordinator.load(view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "butler", contentWorld: .page)
        coordinator.node.changed = nil
        coordinator.node.networkChanged = nil
        coordinator.node.notifyUI = nil
        coordinator.node.presentationResource = nil
        coordinator.node.presentationVoice = nil
    }

    private static let bridge = """
        (() => {
          let next = 0;
          const jobs = new Map();
          window.Native = {
            submit(operation, data) {
              const id = String(++next);
              window.webkit.messageHandlers.butler.postMessage({operation, data}).then(
                reply => jobs.set(id, reply),
                error => jobs.set(id, JSON.stringify({error: String(error)}))
              );
              return id;
            },
            result(id) {
              const response = jobs.get(id);
              if (response) jobs.delete(id);
              return response || '';
            }
          };
        })();
        """

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
        private let internetClient = IOSInternetClient()
        let node: MeshNode
        private var entry: URL
        private let builtin: URL
        private let presentation: IOSPresentationBundle
        private var pendingPreview: (sender: String, payload: Fields)?
        private var streamingPreviews: [String: Task<Void,Never>] = [:]

        init(node: MeshNode, assets: URL) {
            self.node = node
            builtin = assets
            presentation = IOSPresentationBundle(assets: assets)
            entry = assets.appendingPathComponent("index.html").standardizedFileURL
        }

        func load(_ webView: WKWebView) {
            let root = presentation.active()?.directory ?? builtin
            entry = root.appendingPathComponent("index.html").standardizedFileURL
            webView.loadFileURL(entry, allowingReadAccessTo: root)
        }

        private func beginCameraPreview(_ data: Fields, web: WKWebView?) throws -> Fields {
            guard let web, let session = data["session"] as? String, session.count <= 100,
                  let source = data["device"] as? String, source.count <= 100 else { throw MeshError("机位参数无效") }
            if let active = streamingPreviews.removeValue(forKey:session) { active.cancel() }
            guard streamingPreviews.count < 8 else { throw MeshError("同时打开的预览过多") }
            streamingPreviews[session] = Task { [weak self, weak web] in
                guard let self else { return }
                defer { streamingPreviews.removeValue(forKey:session) }
                let emit: (Fields) async -> Void = { packet in
                    guard let web, !Task.isCancelled,
                          let payload = try? encoded(packet) else { return }
                    _ = try? await web.callAsyncJavaScript("window.nativeCameraFrame?.(id,JSON.parse(frame))",
                        arguments:["id":session,"frame":String(decoding:payload,as:UTF8.self)],in:nil,in:.page)
                }
                do {
                    if data["gateway"] as? Bool == true { try await internetClient.viewCamera(source,frame:emit) }
                    else { try await node.viewCamera(source,selfCamera:data["self"] as? Bool == true && internetClient.gatewayDeviceId == source,frame:emit) }
                    if !Task.isCancelled { await emit(["ended":true]) }
                } catch { if !Task.isCancelled { await emit(["error":error.localizedDescription]) } }
            }
            return ["opened":true]
        }
        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
            guard message.frameInfo.isMainFrame, allowed(message.frameInfo.request.url),
                  let payload = message.body as? Fields, let op = payload["operation"] as? String, op.count <= 160,
                  let body = payload["data"] as? String, body.utf8.count <= 6_000_000 else {
                replyHandler(nil, "无效的本机操作")
                return
            }
            Task {
                let result: Fields
                do {
                    let data = try object(Data(body.utf8))
                    if op == "interface.language",
                       let value = data["value"] as? String, ["zh-CN", "en"].contains(value) {
                        UserDefaults.standard.set(value, forKey: InterfaceLanguage.key)
                        result = ["ok":true]
                    } else if op == "preview.open" {
                        result = try beginCameraPreview(data,web:message.webView)
                    } else if op == "preview.close" {
                        if let session = data["session"] as? String { streamingPreviews.removeValue(forKey:session)?.cancel() }
                        result = ["closed":true]
                    } else if op == "internet.client.exchange", data["operation"] as? String == "device.capture.uplink" {
                        let enabled = (data["data"] as? Fields)?["enabled"] as? Bool == true
                        result = try internetClient.publishCamera(enabled,node:node)
                    } else if op == "internet.client.exchange",
                       let capture = data["operation"] as? String,
                       ["device.capture.status", "device.capture.set", "device.capture.preview"].contains(capture) {
                        result = try await self.internetClient.camera(capture, data["data"] as? Fields ?? [:], node:node)
                    } else if op.hasPrefix("internet.client.") {
                        result = try await self.internetClient.request(String(op.dropFirst("internet.client.".count)), data,
                            view: message.webView, addresses: node.householdConnectionAddresses(),
                            subnet: node.householdConnectionSubnet())
                    } else if op == "presentation.development.pending" {
                        result = ["preview":pendingPreview?.payload as Any? ?? NSNull()]
                    } else if op == "presentation.development.decide" {
                        result = try await decidePresentation(data)
                        if data["approved"] as? Bool == true, let view = message.webView { scheduleReload(view) }
                    } else if ["presentation.status", "presentation.install", "presentation.rollback"].contains(op) {
                        result = try presentation.run(op, data)
                        if op != "presentation.status", let view = message.webView {
                            Task { @MainActor [weak self, weak view] in
                                try? await Task.sleep(for: .milliseconds(250))
                                if let view { self?.load(view) }
                            }
                        }
                    } else if op == "recordings.open" {
                        guard node.running else { throw MeshError("家庭服务没有运行") }
                        let url = try await node.playableRecording(data)
                        try play(url, offset: (data["offset_seconds"] as? NSNumber)?.doubleValue ?? 0,
                                 from: message.webView)
                        result = ["native_playback": true]
                    } else {
                        result = try await node.command(op, data)
                    }
                }
                catch { result = ["error": error.localizedDescription] }
                do { replyHandler(String(decoding: try encoded(result), as: UTF8.self), nil) }
                catch { replyHandler(nil, "无法编码终端响应") }
            }
        }

        func receivePresentation(_ sender: String, _ capability: String, _ payload: Fields) throws -> Fields {
            if capability == "presentation.development.source" { return try presentation.snapshot() }
            guard capability == "presentation.development.preview", payload["target"] as? String == node.presentationID,
                  let expiry = payload["expires"] as? NSNumber, expiry.doubleValue > Date().timeIntervalSince1970 * 1000,
                  let image = payload["image"] as? String, image.count <= 1_200_000,
                  let current = (try presentation.snapshot())["hash"] as? String,
                  current == payload["base_hash"] as? String else { throw MeshError("网页预览已过期或版本不匹配") }
            if let pendingPreview, let oldExpiry = pendingPreview.payload["expires"] as? NSNumber,
               oldExpiry.doubleValue > Date().timeIntervalSince1970 * 1000,
               pendingPreview.payload["id"] as? String != payload["id"] as? String { throw MeshError("本机已有一份待确认的预览") }
            pendingPreview = (sender, payload)
            node.notifyUI?(payload.merging(["type":"presentation_preview"]) { _, new in new })
            return ["received":true]
        }

        func confirmPresentationVoice(_ text: String, _ speaker: Fields, _ view: WKWebView) async -> String? {
            guard text.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)) == "确认发布网页",
                  let pendingPreview, let expiry = pendingPreview.payload["expires"] as? NSNumber,
                  expiry.doubleValue > Date().timeIntervalSince1970 * 1000 else { return nil }
            guard let expected = pendingPreview.payload["speaker"] as? String, !expected.isEmpty,
                  speaker["member_id"] as? String == expected else { return "请在这台终端点开网页预览，再确认发布。" }
            do {
                _ = try await decidePresentation(["id":pendingPreview.payload["id"] ?? "", "hash":pendingPreview.payload["hash"] ?? "", "approved":true])
                scheduleReload(view)
                return "网页已更新。"
            } catch { return error.localizedDescription }
        }

        private func decidePresentation(_ data: Fields) async throws -> Fields {
            guard let preview = pendingPreview, let expected = preview.payload["hash"] as? String,
                  let baseHash = preview.payload["base_hash"] as? String,
                  data["hash"] as? String == expected,
                  data["id"] as? String == preview.payload["id"] as? String else { throw MeshError("网页确认与预览不匹配") }
            let result = try await node.presentationHost(preview.sender, capability: "presentation.development.approve", data: data)
            if data["approved"] as? Bool != true {
                pendingPreview = nil
                return result
            }
            guard let bundle = result["bundle"] as? Fields,
                  let files = bundle["files"] as? [String:String],
                  (try presentation.snapshot())["hash"] as? String == baseHash,
                  presentation.hash(files) == expected,
                  bundle["version"] as? String == preview.payload["version"] as? String else { throw MeshError("待安装网页与确认结果不匹配") }
            let applied = try presentation.run("presentation.install", bundle)
            pendingPreview = nil
            _ = try? await node.presentationHost(preview.sender, capability: "presentation.development.applied", data: data)
            return applied
        }

        private func scheduleReload(_ view: WKWebView) {
            Task { @MainActor [weak self, weak view] in
                try? await Task.sleep(for: .milliseconds(250))
                if let view { self?.load(view) }
            }
        }

        private func play(_ url: URL, offset: Double, from view: WKWebView?) throws {
            guard var presenter = view?.window?.rootViewController else { throw MeshError("请在前台播放录像") }
            while let child = presenter.presentedViewController { presenter = child }
            let controller = AVPlayerViewController()
            let player = AVPlayer(url: url)
            controller.player = player
            presenter.present(controller, animated: true) {
                if offset.isFinite && offset > 0 {
                    player.seek(to: CMTime(seconds: offset, preferredTimescale: 600)) { _ in player.play() }
                } else { player.play() }
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(allowed(action.request.url) ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let version = presentation.active()?.version else { return }
            webView.evaluateJavaScript("typeof render === 'function' && !!document.querySelector('main')") { [weak self, weak webView] result, _ in
                guard let self, let webView, self.presentation.active()?.version == version,
                      (result as? Bool) != true else { return }
                _ = try? self.presentation.run("presentation.rollback", [:])
                self.load(webView)
            }
        }

        private func allowed(_ url: URL?) -> Bool {
            url?.isFileURL == true && url?.standardizedFileURL.path == entry.path
        }
    }
}

@MainActor
private final class HardwarePermissions: NSObject, CBCentralManagerDelegate {
    private var bluetooth: CBCentralManager?
    private var prepared = false

    func prepare() {
        guard !prepared else { return }
        prepared = true
        Task {
            if AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) != nil,
               AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
                _ = await AVCaptureDevice.requestAccess(for: .video)
            }
            if CBManager.authorization == .notDetermined {
                bluetooth = CBCentralManager(delegate: self, queue: nil, options: [CBCentralManagerOptionShowPowerAlertKey: false])
            }
        }
    }

    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {}
}

@MainActor
private final class IOSPresentationBundle {
    private let assets: URL
    private let manager = FileManager.default
    private var root: URL {
        manager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ButlerMesh", isDirectory: true)
            .appendingPathComponent("presentation", isDirectory: true)
    }

    private var pointer: URL { root.appendingPathComponent("active") }

    init(assets: URL) {
        self.assets = assets
        prune(versions())
    }

    private func versionName(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9_-]{1,48}$", options: .regularExpression) != nil
    }

    private func versions() -> [String] {
        guard let state = try? String(contentsOf: pointer, encoding: .utf8) else { return [] }
        var found: [String] = []
        for line in state.split(whereSeparator: \.isNewline).prefix(2) {
            let id = String(line)
            if versionName(id), !found.contains(id),
               manager.fileExists(atPath: root.appendingPathComponent("v-" + id + "/index.html").path) {
                found.append(id)
            }
        }
        return found
    }

    private func status(_ versions: [String]) -> Fields {
        ["version": versions.first ?? "builtin", "previous": versions.dropFirst().first ?? "builtin"]
    }

    func active() -> (version: String, directory: URL)? {
        versions().first.map { ($0, root.appendingPathComponent("v-" + $0, isDirectory: true)) }
    }

    private func prune(_ versions: [String]) {
        let keep = Set(versions.map { "v-" + $0 })
        let properties: [URLResourceKey] = [.isDirectoryKey, .isSymbolicLinkKey]
        guard let contents = try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: properties) else { return }
        for entry in contents {
            let name = entry.lastPathComponent
            guard name.hasPrefix("v-"), versionName(String(name.dropFirst(2))), !keep.contains(name),
                  let values = try? entry.resourceValues(forKeys: Set(properties)),
                  values.isDirectory == true, values.isSymbolicLink == false else { continue }
            try? manager.removeItem(at: entry)
        }
    }

    private func select(_ versions: [String]) throws -> Fields {
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        try Data(versions.joined(separator: "\n").utf8).write(to: pointer, options: .atomic)
        prune(versions)
        return status(versions)
    }

    func hash(_ files: [String:String]) -> String {
        var digest = SHA256()
        for name in files.keys.sorted() {
            if let content = files[name] {
                digest.update(data: Data((name + "\u{0}" + content + "\n").utf8))
            }
        }
        return digest.finalize().map { String(format: "%02x", $0) }.joined()
    }

    func snapshot() throws -> Fields {
        let active = active()
        let source = active?.directory ?? assets
        let allowed = try NSRegularExpression(pattern: "^(?:[A-Za-z0-9_-]+/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*\\.(html|js|css|svg|png|jpg|jpeg|webp|woff2)$")
        var files: [String:String] = [:]
        for folder in ["","art","core"] {
            let directory = folder.isEmpty ? source : source.appendingPathComponent(folder,isDirectory:true)
            for item in (try? manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey])) ?? [] {
                let name = folder.isEmpty ? item.lastPathComponent : folder + "/" + item.lastPathComponent
                if folder == "core", !["core/device-presentation.js","core/night-mode.js","core/mesh-rules.js"].contains(name) { continue }
                if ["desktop-ui.js","desktop.css"].contains(name) { continue }
                guard allowed.firstMatch(in: name, range: NSRange(name.startIndex..<name.endIndex, in: name)) != nil,
                      (try? item.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
                files[name] = try Data(contentsOf: item).base64EncodedString()
            }
        }
        return ["bundle":["schema":1,"version":active?.version ?? "builtin","files":files],
                "hash":hash(files),"platform":"ios"]
    }

    func run(_ operation: String, _ bundle: Fields) throws -> Fields {
        if operation == "presentation.status" { return status(versions()) }
        if operation == "presentation.rollback" { return try select(Array(versions().dropFirst())) }
        let rules = try SharedMeshRules(assets: assets)
        guard let schema = bundle["schema"] as? Int, let version = bundle["version"] as? String,
              let files = bundle["files"] as? [String: String],
              rules.presentationManifest(schema: schema, version: version, files: Array(files.keys)) else {
            throw MeshError("网页包格式或版本无效")
        }
        let current = versions().first
        let target = root.appendingPathComponent("v-" + version, isDirectory: true)
        guard !manager.fileExists(atPath: target.path) else { throw MeshError("此版本已导入，请使用新的网页包版本号") }
        let stage = root.appendingPathComponent("stage-" + UUID().uuidString, isDirectory: true)
        try manager.createDirectory(at: stage, withIntermediateDirectories: true)
        defer { if manager.fileExists(atPath: stage.path) { try? manager.removeItem(at: stage) } }
        var total = 0
        for (name, contents) in files {
            guard contents.utf8.count <= 3_200_000, let bytes = Data(base64Encoded: contents),
                  bytes.base64EncodedString() == contents else { throw MeshError("网页文件编码无效") }
            total += bytes.count
            guard total <= 4_000_000 else { throw MeshError("网页包过大") }
            let file = stage.appendingPathComponent(name)
            try manager.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try bytes.write(to: file)
        }
        let html = try String(contentsOf: stage.appendingPathComponent("index.html"), encoding: .utf8)
        guard rules.presentationEntry(html, files: Array(files.keys)) else {
            throw MeshError("网页包缺少启动入口")
        }
        try manager.moveItem(at: stage, to: target)
        return try select([version] + (current.map { [$0] } ?? []))
    }
}
