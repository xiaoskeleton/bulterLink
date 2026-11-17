import Foundation
import SQLite3

@MainActor
final class MeshStore {
    private let db: OpaquePointer
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    init(directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var handle: OpaquePointer?
        guard sqlite3_open(directory.appendingPathComponent("mesh.sqlite3").path, &handle) == SQLITE_OK,
              let handle else {
            sqlite3_close(handle)
            throw MeshError("无法打开家庭数据库")
        }
        db = handle
        do {
            try execute("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS ops(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, json TEXT);
                CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, clock TEXT, json TEXT);
                CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, json TEXT);
                """)
        } catch {
            sqlite3_close(handle)
            throw error
        }
    }

    deinit { sqlite3_close(db) }

    func merge(_ operations: [Fields]) throws {
        guard operations.count <= 128 else { throw MeshError("同步批次过大") }
        try execute("BEGIN IMMEDIATE")
        do {
            for op in operations {
                guard let id = op["id"] as? String, !id.isEmpty, id.count <= 160,
                      let _ = op["node"] as? String,
                      let key = op["key"] as? String, !key.isEmpty,
                      let clock = op["clock"] as? String, !clock.isEmpty else {
                    throw MeshError("无效同步记录")
                }
                let json = try serialized(op)
                try update("INSERT OR IGNORE INTO ops(id,json) VALUES(?,?)", [id, json])
                if sqlite3_changes(db) == 0 { continue }
                try update("""
                    INSERT INTO kv(key,clock,json) VALUES(?,?,?)
                    ON CONFLICT(key) DO UPDATE SET clock=excluded.clock,json=excluded.json
                    WHERE excluded.clock>kv.clock
                    """, [key, clock, json])
            }
            try execute("COMMIT")
        } catch {
            try? execute("ROLLBACK")
            throw error
        }
    }

    @discardableResult
    func put(_ key: String, _ value: Fields, node: String, deleted: Bool = false) throws -> Fields {
        let id = UUID().uuidString.lowercased()
        let latest = try query("SELECT clock FROM kv ORDER BY clock DESC LIMIT 1") { statement in
            sqlite3_step(statement) == SQLITE_ROW ? Int64(string(statement, 0).prefix(16)) ?? 0 : 0
        }
        let clock = String(format: "%016lld", max(now(), latest + 1)) + ":" + node + ":" + id
        let op: Fields = ["id": id, "node": node, "key": key, "clock": clock, "value": value, "deleted": deleted]
        try merge([op])
        return op
    }

    func page(after cursor: Int) throws -> Fields {
        guard cursor >= 0 else { throw MeshError("同步游标无效") }
        return try query("SELECT seq,json FROM ops WHERE seq>? ORDER BY seq LIMIT 129", [String(cursor)]) { statement in
            var ops: [Fields] = []
            var next = cursor
            var bytes = 0
            var more = false
            while sqlite3_step(statement) == SQLITE_ROW {
                let data = Data(string(statement, 1).utf8)
                if ops.count == 128 || (!ops.isEmpty && bytes + data.count > 1_000_000) {
                    more = true
                    break
                }
                ops.append(try object(data))
                bytes += data.count
                next = Int(sqlite3_column_int64(statement, 0))
            }
            return ["ops": ops, "cursor": next, "has_more": more]
        }
    }

    func operation(_ key: String) throws -> Fields? {
        try first("SELECT json FROM kv WHERE key=?", [key])
    }

    func value(_ key: String) throws -> Fields? {
        guard let op = try operation(key), op["deleted"] as? Bool != true else { return nil }
        return op["value"] as? Fields
    }

    func prefix(_ prefix: String, limit: Int = 128, suffix: String = "") throws -> Fields {
        try query("SELECT key,json FROM kv WHERE substr(key,1,?)=? AND (?='' OR substr(key,-length(?))=?) ORDER BY clock DESC LIMIT ?",
                  [String(prefix.count), prefix, suffix, suffix, suffix, String(limit)]) { statement in
            var result: Fields = [:]
            while sqlite3_step(statement) == SQLITE_ROW {
                let row = try object(Data(string(statement, 1).utf8))
                if row["deleted"] as? Bool != true { result[string(statement, 0)] = row["value"] }
            }
            return result
        }
    }

    func metadata(_ key: String) throws -> Fields? {
        try first("SELECT json FROM meta WHERE key=?", [key])
    }

    func save(_ key: String, _ value: Fields) throws {
        try update("INSERT OR REPLACE INTO meta(key,json) VALUES(?,?)", [key, serialized(value)])
    }

    private func first(_ sql: String, _ parameters: [String]) throws -> Fields? {
        try query(sql, parameters) {
            guard sqlite3_step($0) == SQLITE_ROW else { return nil }
            return try object(Data(string($0, 0).utf8))
        }
    }

    private func serialized(_ fields: Fields) throws -> String {
        String(decoding: try encoded(fields), as: UTF8.self)
    }

    private func string(_ statement: OpaquePointer, _ column: Int32) -> String {
        String(cString: sqlite3_column_text(statement, column))
    }

    private func update(_ sql: String, _ parameters: [String]) throws {
        try query(sql, parameters) {
            guard sqlite3_step($0) == SQLITE_DONE else { throw dbError }
        }
    }

    private func execute(_ sql: String) throws {
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw dbError }
    }

    private func query<Result>(_ sql: String, _ parameters: [String] = [],
                               _ run: (OpaquePointer) throws -> Result) throws -> Result {
        var pointer: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &pointer, nil) == SQLITE_OK, let statement = pointer else {
            throw dbError
        }
        defer { sqlite3_finalize(statement) }
        for (index, value) in parameters.enumerated() {
            guard sqlite3_bind_text(statement, Int32(index + 1), value, -1, Self.transient) == SQLITE_OK else {
                throw dbError
            }
        }
        return try run(statement)
    }

    private var dbError: MeshError { MeshError("家庭数据库操作失败") }
}
