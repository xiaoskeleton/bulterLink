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
        view.loadFileURL(assets.appendingPathComponent("index.html"), allowingReadAccessTo: assets)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "butler", contentWorld: .page)
        coordinator.node.changed = nil
        coordinator.node.networkChanged = nil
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
                do { result = try await node.command(op, object(Data(body.utf8))) }
                catch { result = ["error": error.localizedDescription] }
                do { replyHandler(String(decoding: try encoded(result), as: UTF8.self), nil) }
                catch { replyHandler(nil, "无法编码终端响应") }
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
