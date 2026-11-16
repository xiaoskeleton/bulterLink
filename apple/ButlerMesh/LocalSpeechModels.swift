import CryptoKit
import Foundation
import SherpaOnnx

enum SpeechPack: String, CaseIterable {
    case asr = "sensevoice-builtin"
    case speaker = "speakers-builtin"
    case vad = "vad-builtin"
}

struct SpeechPiece: Sendable {
    let text: String
    let offset: Double
    let end: Double
    let embedding: [Float]
    let overlap: Bool
}

private final class SpeechRuntime: @unchecked Sendable {
    let queue = DispatchQueue(label: "ButlerMesh.iOS.speech", qos: .userInitiated)
    let activity = DispatchQueue(label: "ButlerMesh.iOS.vad", qos: .userInitiated)
    var recognizer: SherpaOnnxOfflineRecognizer?
    var extractor: SherpaOnnxSpeakerEmbeddingExtractorWrapper?
    var diarizer: SherpaOnnxOfflineSpeakerDiarizationWrapper?
    var vad: SherpaOnnxVoiceActivityDetectorWrapper?
    var vadTail: [Float] = []

    func embedding(_ samples: [Float]) -> [Float] {
        guard let extractor, samples.count >= 8000 else { return [] }
        let stream = extractor.createStream()
        stream.acceptWaveform(samples: samples, sampleRate: 16000)
        stream.inputFinished()
        return extractor.compute(stream: stream).filter(\.isFinite)
    }

    static func samples(_ pcm: Data) -> [Float] {
        pcm.withUnsafeBytes { bytes in
            (0..<(bytes.count / 2)).map {
                Float(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self))) / 32768
            }
        }
    }
}

@MainActor
final class LocalSpeechModels {
    private struct ModelFile: Decodable {
        let path: String
        let size: Int64
        let sha256: String
        let url: URL
        let mirrors: [URL]?
    }

    private struct ModelEntry: Decodable {
        let id: String
        let files: [ModelFile]?
    }

    private let catalog: [Fields]
    private let entries: [String: ModelEntry]
    private let root: URL
    private let runtime = SpeechRuntime()
    private var jobs: [SpeechPack: String] = [:]
    private var failures: [SpeechPack: String] = [:]
    private(set) var active = Set<SpeechPack>()
    var changed: (() -> Void)?

    init(assets: URL, directory: URL) throws {
        let data = try Data(contentsOf: assets.appendingPathComponent("local-models.json"))
        catalog = try JSONSerialization.jsonObject(with: data) as? [Fields] ?? []
        entries = Dictionary(uniqueKeysWithValues: try JSONDecoder().decode([ModelEntry].self, from: data).map { ($0.id, $0) })
        root = directory.appendingPathComponent("local-models", isDirectory: true)
    }

    func index() -> Fields {
        let rows = catalog.map { source -> Fields in
            var row = source
            row.removeValue(forKey: "files")
            let pack = SpeechPack(rawValue: row["id"] as? String ?? "")
            let installed = pack.map(hasFiles) ?? false
            let running = pack.map(active.contains) ?? false
            row["installed"] = installed
            row["active"] = running
            row["status"] = running ? "运行中" : installed ? "已安装" : pack == nil ? "不可用" : "可安装"
            if let pack {
                row["download_bytes"] = entries[pack.rawValue]?.files?.reduce(Int64(0)) { $0 + $1.size }
                if let progress = jobs[pack] {
                    row["job"] = "安装中"
                    row["phase"] = progress
                }
                if let error = failures[pack] {
                    row["job"] = "失败"
                    row["error"] = error
                }
            } else { row["reason"] = "此模型包尚未适配 iPhone" }
            return row
        }
        return ["platform": "ios", "entries": rows]
    }

    func activateInstalled() {
        for pack in SpeechPack.allCases where hasFiles(pack) && !active.contains(pack) && jobs[pack] == nil {
            _ = try? request(id: pack.rawValue, install: false)
        }
    }

    func request(id: String, install: Bool) throws -> Fields {
        guard let pack = SpeechPack(rawValue: id), let files = entries[id]?.files else { throw MeshError("此模型包尚未适配 iPhone") }
        if jobs[pack] != nil || active.contains(pack) { return ["accepted": true] }
        if !install && !hasFiles(pack) { throw MeshError("请先下载模型包") }
        failures.removeValue(forKey: pack)
        jobs[pack] = install ? "准备下载" : "加载模型"
        changed?()
        Task {
            do {
                if install {
                    for file in files where !validLocal(file) {
                        jobs[pack] = "下载 " + URL(fileURLWithPath: file.path).lastPathComponent
                        changed?()
                        try await Self.download(file, root: root)
                    }
                }
                jobs[pack] = "加载模型"
                changed?()
                try await load(pack, files: files)
                active.insert(pack)
            } catch { failures[pack] = error.localizedDescription }
            jobs.removeValue(forKey: pack)
            changed?()
        }
        return ["accepted": true]
    }

    func release(id: String) throws -> Fields {
        guard let pack = SpeechPack(rawValue: id), jobs[pack] == nil else { throw MeshError("模型正在下载或加载") }
        active.remove(pack)
        if pack == .vad {
            runtime.activity.async { [runtime] in runtime.vad = nil; runtime.vadTail.removeAll() }
        } else {
            runtime.queue.async { [runtime] in
                if pack == .asr { runtime.recognizer = nil }
                else { runtime.extractor = nil; runtime.diarizer = nil }
            }
        }
        changed?()
        return ["released": true]
    }

    private func hasFiles(_ pack: SpeechPack) -> Bool { entries[pack.rawValue]?.files?.allSatisfy(validLocal) == true }

    private func validLocal(_ file: ModelFile) -> Bool {
        let url = root.appendingPathComponent(file.path)
        return ((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).map(Int64.init)) == file.size &&
            (try? String(contentsOf: url.appendingPathExtension("verified"), encoding: .utf8)) == file.sha256
    }

    private nonisolated static func download(_ file: ModelFile, root: URL) async throws {
        var last: Error = MeshError("模型下载失败")
        for address in [file.url] + (file.mirrors ?? []) {
            do {
                let (temporary, response) = try await URLSession.shared.download(from: address)
                defer { try? FileManager.default.removeItem(at: temporary) }
                guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                      let size = try temporary.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                      Int64(size) == file.size else { throw MeshError("下载文件大小与目录不符") }
                let reader = try FileHandle(forReadingFrom: temporary)
                defer { try? reader.close() }
                var digest = SHA256()
                while let chunk = try reader.read(upToCount: 1 << 20), !chunk.isEmpty { digest.update(data: chunk) }
                let actual = digest.finalize().map { String(format: "%02x", $0) }.joined()
                guard actual == file.sha256 else { throw MeshError("模型 SHA-256 校验失败") }
                let target = root.appendingPathComponent(file.path)
                try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                if FileManager.default.fileExists(atPath: target.path) { try FileManager.default.removeItem(at: target) }
                try FileManager.default.moveItem(at: temporary, to: target)
                try file.sha256.write(to: target.appendingPathExtension("verified"), atomically: true, encoding: .utf8)
                return
            } catch { last = error }
        }
        throw last
    }

    private func load(_ pack: SpeechPack, files: [ModelFile]) async throws {
        let paths = files.map { root.appendingPathComponent($0.path).path }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            (pack == .vad ? runtime.activity : runtime.queue).async { [runtime] in
                switch pack {
                case .asr:
                    let sense = sherpaOnnxOfflineSenseVoiceModelConfig(model: paths[0], language: "auto", useInverseTextNormalization: true)
                    let model = sherpaOnnxOfflineModelConfig(tokens: paths[1], numThreads: 2, senseVoice: sense)
                    var config = sherpaOnnxOfflineRecognizerConfig(featConfig: sherpaOnnxFeatureConfig(sampleRate: 16000, featureDim: 80), modelConfig: model)
                    runtime.recognizer = SherpaOnnxOfflineRecognizer(config: &config)
                case .speaker:
                    var embedding = sherpaOnnxSpeakerEmbeddingExtractorConfig(model: paths[0], numThreads: 2)
                    let extractor = SherpaOnnxSpeakerEmbeddingExtractorWrapper(config: &embedding)
                    let pyannote = sherpaOnnxOfflineSpeakerSegmentationPyannoteModelConfig(model: paths[1])
                    let segmentation = sherpaOnnxOfflineSpeakerSegmentationModelConfig(pyannote: pyannote, numThreads: 2)
                    var config = sherpaOnnxOfflineSpeakerDiarizationConfig(segmentation: segmentation, embedding: embedding, clustering: sherpaOnnxFastClusteringConfig())
                    let diarizer = SherpaOnnxOfflineSpeakerDiarizationWrapper(config: &config)
                    guard extractor.impl != nil, diarizer.impl != nil else {
                        continuation.resume(throwing: MeshError("声纹模型初始化失败"))
                        return
                    }
                    runtime.extractor = extractor
                    runtime.diarizer = diarizer
                case .vad:
                    let silero = sherpaOnnxSileroVadModelConfig(model: paths[0], minSilenceDuration: 0.45, minSpeechDuration: 0.25, maxSpeechDuration: 8)
                    var config = sherpaOnnxVadModelConfig(sileroVad: silero)
                    runtime.vad = SherpaOnnxVoiceActivityDetectorWrapper(config: &config, buffer_size_in_seconds: 15)
                }
                continuation.resume()
            }
        }
    }

    nonisolated static func hasVoiceEnergy(_ pcm: Data) -> Bool {
        let samples = SpeechRuntime.samples(pcm)
        let meanSquare = samples.reduce(0.0) { $0 + Double($1 * $1) } / Double(max(samples.count, 1))
        return meanSquare > 0.015 * 0.015
    }

    func voiceActivity(_ pcm: Data) async -> Bool {
        await withCheckedContinuation { continuation in
            runtime.activity.async { [runtime] in
                guard let vad = runtime.vad else {
                    continuation.resume(returning: Self.hasVoiceEnergy(pcm))
                    return
                }
                runtime.vadTail.append(contentsOf: SpeechRuntime.samples(pcm))
                var detected = vad.isSpeechDetected()
                while runtime.vadTail.count >= 512 {
                    vad.acceptWaveform(samples: Array(runtime.vadTail.prefix(512)))
                    runtime.vadTail.removeFirst(512)
                    detected = detected || vad.isSpeechDetected()
                    while !vad.isEmpty() { vad.pop() }
                }
                continuation.resume(returning: detected)
            }
        }
    }

    func resetActivity() {
        runtime.activity.async { [runtime] in runtime.vad?.reset(); runtime.vadTail.removeAll() }
    }

    func decode(_ pcm: Data) async -> [SpeechPiece] {
        await withCheckedContinuation { continuation in
            runtime.queue.async { [runtime] in
                guard let recognizer = runtime.recognizer else { continuation.resume(returning: []); return }
                let samples = SpeechRuntime.samples(pcm)
                let duration = Double(samples.count) / 16000
                let scopes = runtime.diarizer?.process(samples: samples) ?? []
                var pieces: [SpeechPiece] = []
                let bounds = scopes.isEmpty ? [(0.0, duration)] : scopes.map { (Double($0.start), Double($0.end)) }
                for (index, item) in bounds.prefix(12).enumerated() {
                    let (start, end) = item
                    guard start.isFinite, end.isFinite, start >= 0, end <= duration + 1, end > start else { continue }
                    let low = min(samples.count, max(0, Int(start * 16000)))
                    let high = min(samples.count, max(0, Int(end * 16000)))
                    guard high - low > 2400 else { continue }
                    let section = Array(samples[low..<high])
                    let overlap = bounds.enumerated().contains { $0.offset != index && min(end, $0.element.1) - max(start, $0.element.0) > 0.1 }
                    let text = recognizer.decode(samples: section).text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty {
                        pieces.append(.init(text: text, offset: start, end: end,
                                            embedding: overlap ? [] : runtime.embedding(section), overlap: overlap))
                    }
                }
                continuation.resume(returning: pieces)
            }
        }
    }

    func embedding(_ pcm: Data) async -> [Float] {
        await withCheckedContinuation { continuation in
            runtime.queue.async { [runtime] in continuation.resume(returning: runtime.embedding(SpeechRuntime.samples(pcm))) }
        }
    }
}
