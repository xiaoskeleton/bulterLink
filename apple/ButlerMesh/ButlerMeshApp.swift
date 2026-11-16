import AVKit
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
        view.loadFileURL(assets.appendingPathComponent("index.html"), allowingReadAccessTo: assets)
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
        private let entry: URL

        init(node: MeshNode, assets: URL) {
            self.node = node
            entry = assets.appendingPathComponent("index.html").standardizedFileURL
        }

        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
            guard message.frameInfo.isMainFrame, allowed(message.frameInfo.request.url),
                  let payload = message.body as? Fields, let op = payload["operation"] as? String, op.count <= 160,
                  let body = payload["data"] as? String, body.utf8.count <= 4_000_000 else {
                replyHandler(nil, "无效的本机操作")
                return
            }
            Task {
                let result: Fields
                do {
                    let data = try object(Data(body.utf8))
                    if op == "recordings.open" {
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

        private func allowed(_ url: URL?) -> Bool {
            url?.isFileURL == true && url?.standardizedFileURL.path == entry.path
        }
    }
}
