import AVKit
import CoreBluetooth
import SwiftUI
import WebKit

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
                ContentUnavailableView("小云启动失败", systemImage: "wifi.exclamationmark",
                                       description: Text(startupError))
            } else {
                ProgressView("正在准备家庭终端")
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
        context.coordinator.load(view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "butler", contentWorld: .page)
        coordinator.node.changed = nil
        coordinator.node.networkChanged = nil
        coordinator.node.notifyUI = nil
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
        let node: MeshNode
        private var entry: URL
        private let builtin: URL
        private let presentation: IOSPresentationBundle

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
                    if ["presentation.status", "presentation.install", "presentation.rollback"].contains(op) {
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

    init(assets: URL) { self.assets = assets }

    func active() -> (version: String, directory: URL)? {
        guard let version = try? String(contentsOf: pointer, encoding: .utf8),
              version.range(of: "^[A-Za-z0-9_-]{1,48}$", options: .regularExpression) != nil else { return nil }
        let dir = root.appendingPathComponent("v-" + version, isDirectory: true)
        return manager.fileExists(atPath: dir.appendingPathComponent("index.html").path) ? (version, dir) : nil
    }

    func run(_ operation: String, _ bundle: Fields) throws -> Fields {
        if operation == "presentation.status" { return ["version": active()?.version ?? "builtin"] }
        if operation == "presentation.rollback" {
            if manager.fileExists(atPath: pointer.path) { try manager.removeItem(at: pointer) }
            return ["version": "builtin"]
        }
        let rules = try SharedMeshRules(assets: assets)
        guard let schema = bundle["schema"] as? Int, let version = bundle["version"] as? String,
              let files = bundle["files"] as? [String: String],
              rules.presentationManifest(schema: schema, version: version, files: Array(files.keys)) else {
            throw MeshError("网页包格式或版本无效")
        }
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
        try Data(version.utf8).write(to: pointer, options: .atomic)
        return ["version": version]
    }
}
