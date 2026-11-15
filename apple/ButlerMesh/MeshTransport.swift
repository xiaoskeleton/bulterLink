import CryptoKit
import Foundation
import Security

struct MeshError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

typealias Fields = [String: Any]

func object(_ data: Data) throws -> Fields {
    guard let body = try JSONSerialization.jsonObject(with: data) as? Fields else {
        throw MeshError("报文必须是 JSON 对象")
    }
    return body
}

func encoded(_ body: Fields) throws -> Data {
    try JSONSerialization.data(withJSONObject: body)
}

func hex(_ bytes: some Sequence<UInt8>) -> String {
    bytes.map { String(format: "%02x", $0) }.joined()
}

func digest(_ text: String) -> String {
    hex(SHA256.hash(data: Data(text.utf8)))
}

func randomKey() -> String {
    SymmetricKey(size: .bits256).withUnsafeBytes { hex($0) }
}

func now() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000)
}

struct MeshCrypto {
    let key: SymmetricKey
    let token: String

    init(_ secret: String) {
        key = SymmetricKey(data: SHA256.hash(data: Data(secret.utf8)))
        token = digest("mesh-auth:" + secret)
    }

    func seal(_ value: Fields, at path: String) throws -> Data {
        let box = try AES.GCM.seal(encoded(value), using: key, authenticating: Data(path.utf8))
        guard let combined = box.combined else { throw MeshError("无法加密") }
        return try encoded(["sealed": combined.base64EncodedString()])
    }

    func open(_ value: Data, at path: String) throws -> (Fields, Data) {
        let envelope = try object(value)
        guard let seal = envelope["sealed"] as? String,
              let data = Data(base64Encoded: seal), data.count >= 28 else {
            throw MeshError("加密请求无效")
        }
        let opened = try AES.GCM.open(AES.GCM.SealedBox(combined: data),
                                      using: key, authenticating: Data(path.utf8))
        return (try object(opened), Data(data.prefix(12)))
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

struct MeshTransport {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForResource = 200
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()

    static func call(_ peer: URL, _ path: String, _ fields: Fields, family: String? = nil,
                     sender: String = "", timeout: TimeInterval = 7) async throws -> Fields {
        let url = peer.appendingPathComponent(String(path.dropFirst()))
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let crypto = family.map(MeshCrypto.init)
        if let crypto {
            request.setValue("Bearer " + crypto.token, forHTTPHeaderField: "Authorization")
            request.httpBody = try crypto.seal(fields.merging(["_sender": sender]) { _, id in id }, at: path)
        } else {
            request.httpBody = try encoded(fields)
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw MeshError("无法认证或连接家庭终端")
        }
        let body = try crypto?.open(data, at: path).0 ?? object(data)
        if let error = body["error"] as? String { throw MeshError(error) }
        return body
    }
}

enum MeshKeychain {
    private static let label = "com.xiaoyun.butlermesh.household"
    private static let query: Fields = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: label,
        kSecAttrAccount as String: "mesh"
    ]

    static func read() -> String? {
        var result: CFTypeRef?
        let attributes = query.merging([kSecReturnData as String: true]) { _, new in new }
        guard SecItemCopyMatching(attributes as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ secret: String) throws {
        let attributes: Fields = [
            kSecValueData as String: Data(secret.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let result = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if result == errSecSuccess { return }
        guard result == errSecItemNotFound,
              SecItemAdd(query.merging(attributes) { _, value in value } as CFDictionary, nil) == errSecSuccess else {
            throw MeshError("无法保存家庭凭据")
        }
    }
}
