import Foundation
import JavaScriptCore

@MainActor
final class SharedMeshRules {
    private let context: JSContext
    private let rules: JSValue

    init(assets: URL) throws {
        guard let context = JSContext() else { throw MeshError("无法初始化组网逻辑") }
        let source = try String(contentsOf: assets.appendingPathComponent("core/mesh-rules.js"), encoding: .utf8)
        context.evaluateScript(source)
        guard context.exception == nil, let js = context.objectForKeyedSubscript("MeshRules"), js.isObject else {
            throw MeshError("未加载共用组网规则")
        }
        let nightSource = try String(contentsOf: assets.appendingPathComponent("core/night-mode.js"), encoding: .utf8)
        context.evaluateScript(nightSource)
        context.evaluateScript("var nightController = new NightMode.Controller();")
        guard context.exception == nil else { throw MeshError("无法加载夜间模式") }
        self.context = context
        rules = js
    }

    func night(_ method: String, _ arguments: [Any]) throws -> Fields {
        context.exception = nil
        let target = method == "step" ? context.objectForKeyedSubscript("nightController") : context.objectForKeyedSubscript("NightMode")
        guard let value = target?.invokeMethod(method, withArguments: arguments),
              context.exception == nil, let result = value.toDictionary() as? Fields else {
            throw MeshError("夜间模式设置或状态无效")
        }
        return result
    }

    func request(id: String, members: Set<String>, page: Fields, cursor: Int) throws -> Fields {
        guard let result = rules.invokeMethod("syncRequest", withArguments: [id, members.sorted(), page, cursor]),
              let body = result.toDictionary() as? Fields else {
            throw MeshError("无法生成同步请求")
        }
        return body
    }

    func vote(hold: Fields?, ballot: Fields, running: Bool) throws -> Fields {
        guard let result = rules.invokeMethod("lease", withArguments: [hold as Any? ?? NSNull(), ballot, now(), running]),
              let body = result.toDictionary() as? Fields else {
            throw MeshError("无法处理租约")
        }
        return body
    }

    func invitation(_ invite: Fields, device: String, issuer: String) -> String? {
        rules.invokeMethod("invitation", withArguments: [invite, device, device, issuer, now()])?.toString()
    }

    func networkEnvironment(approved: Fields?, current: Fields?, repairing: Bool,
                            decision: String, held: Bool) throws -> Fields {
        let arguments: [Any] = [approved as Any? ?? NSNull(), current as Any? ?? NSNull(), repairing, decision, held]
        guard let result = rules.invokeMethod("networkEnvironment", withArguments: arguments),
              let policy = result.toDictionary() as? Fields else {
            throw MeshError("无法判断家庭网络")
        }
        return policy
    }

    func openVideoEventReview(_ events: [Fields], camera: String, at: Int64, lastReview: Int64, temporary: Bool) -> [String] {
        rules.invokeMethod("openVideoEventReview", withArguments: [events, camera, at, lastReview, temporary])?.toArray() as? [String] ?? []
    }

    func attentionLifecycle(_ task: Fields, action: String, at: Int64) throws -> Fields? {
        context.exception = nil
        let value = rules.invokeMethod("attentionLifecycle", withArguments:[task,action,at])
        if context.exception != nil { throw MeshError("关注生命周期操作无效") }
        return value?.toDictionary() as? Fields
    }

    func videoAttention(_ tasks: [Fields], camera: String, at: Int64) -> [Fields] {
        rules.invokeMethod("activeVideoAttention", withArguments: [tasks, camera, at])?.toArray() as? [Fields] ?? []
    }

    func videoAttentionScale(_ tasks: [Fields]) -> Double {
        rules.invokeMethod("videoAttentionScale", withArguments: [tasks])?.toDouble() ?? 1
    }

    func majority(_ count: Int) -> Int {
        Int(rules.invokeMethod("majority", withArguments: [count]).toInt32())
    }

    func presentationEntry(_ html: String, files: [String]) -> Bool {
        context.exception = nil
        let value = rules.invokeMethod("presentationEntry", withArguments: [html, files])
        return context.exception == nil && value?.toBool() == true
    }

    func presentationManifest(schema: Int, version: String, files: [String]) -> Bool {
        context.exception = nil
        let value = rules.invokeMethod("presentationManifest", withArguments: [schema, version, files])
        return context.exception == nil && value?.toBool() == true
    }

    func xiaomiCameraOwner(_ source: Fields, terminals: [Fields]) -> String {
        rules.invokeMethod("xiaomiCameraOwner", withArguments: [source, terminals])?.toString() ?? ""
    }

    func publicIPRegionEndpoint() -> URL? {
        guard let endpoint = rules.invokeMethod("publicIPRegionEndpoint", withArguments: [])?.toString() else { return nil }
        return URL(string: endpoint)
    }

    func publicIPRegion(_ response: Fields) -> Fields? {
        rules.invokeMethod("publicIPRegion", withArguments: [response])?.toDictionary() as? Fields
    }

    func dashboardLayout(_ current: Fields, _ change: Fields) throws -> Fields {
        context.exception = nil
        guard let result = rules.invokeMethod("dashboardLayout", withArguments: [current, change]),
              context.exception == nil, let value = result.toDictionary() as? Fields else {
            throw MeshError("设备排布无效")
        }
        return value
    }
}
