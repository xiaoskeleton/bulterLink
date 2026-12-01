import AVFoundation
import AudioToolbox
import Foundation
import JavaScriptCore
import UIKit

@MainActor
final class IOSMediaNode: NSObject, AVSpeechSynthesizerDelegate {
    private struct Enrollment {
        let member: String
        let at: Int64
        let expiry: Int64
        var pcm = Data()
        var voicedBytes = 0
        var lastVoiceAt: Int64 = 0
    }

    let models: LocalSpeechModels
    let recordings: URL
    private let speech = AVSpeechSynthesizer()
    var soundEnabled: () -> Bool = { true }
    var silentCaption: ((String) -> Void)?
    private var speechJobs: [String: (status: String, time: Int64)] = [:]
    private var activeUtterances: [ObjectIdentifier: String] = [:]
    private var voicePlayer: AVAudioPlayer?
    private static let cameraPositions: [(String, AVCaptureDevice.Position)] = [("back", .back), ("front", .front)].filter {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: $0.1) != nil
    }
    private var hasCamera: Bool { !Self.cameraPositions.isEmpty }
    private var facing = IOSMediaNode.cameraPositions.first?.0 ?? "back"
    private let js: JSContext
    private var gate: JSValue!
    private var frameRing: [CaptureFrame] = []
    private var nextClipAt: Int64 = 0
    private var analysing = false
    private var captureRevision = 0
    private var bootstrapped = false
    private var zoneLayout: JSValue?
    private var motionConfig: Fields = [:]
    private var motionKey = Data()
    private var motionConfigAt: Int64 = 0
    private var reviewedFrame: CaptureFrame?
    private var settleCandidate: CaptureFrame?
    private var lastTailReview: Int64 = 0
    private var lastSettleSample: Int64 = 0
    private var audioQueue: [CaptureAudio] = []
    private var audioBusy = false
    private(set) var nightCamera: Fields?
    private(set) var nightAudio: Fields?
    private var buffer = Data()
    private var preRoll = Data()
    private var start: Int64 = 0
    private var quietSamples = 0
    private var enrollment: Enrollment?
    private var lastEnrollment: (member: String, at: Int64)?
    private var video = false
    private var audio = false
    private var recording = false
    private var requestedVideo = false
    private var requestedAudio = false
    private(set) var error: String?
    var changed: (() -> Void)?
    var openEventReviewDue: ((Int64) -> Bool)?
    private var lastOpenEventCheck: Int64 = 0
    var onAttentionFrame: ((CaptureFrame) async -> Bool)?
    private var attentionSending = false
    var onClip: (([CaptureFrame], Int64, Int64, String) async -> Bool)?
    var usesHomeVideoBatch: (() -> Bool)?
    var usesVideoEventCheck: (() -> Bool)?
    var onSpeech: (([SpeechPiece], Data, Int64) async -> Void)?
    var saveVoice: ((String, [Float], Data, Int64) throws -> Void)?
    var onRecording: ((CaptureSegment) -> Void)?
    var gateConfig: (() -> Fields)?
    private(set) var lastUtterance: Int64 = 0
    private var ignoreAudioUntil: Int64 = 0

    private lazy var capture = ForegroundCapture(directory: recordings, frame: { [weak self] frame in
        Task { @MainActor in self?.receive(frame) }
    }, audio: { [weak self] block in
        Task { @MainActor in self?.receive(block) }
    }, segment: { [weak self] segment in
        Task { @MainActor in self?.onRecording?(segment) }
    }, finished: { [weak self] error in
        Task { @MainActor in self?.captureError(error) }
    })

    init(assets: URL, directory: URL) throws {
        models = try LocalSpeechModels(assets: assets, directory: directory)
        recordings = directory.appendingPathComponent("recordings", isDirectory: true)
        guard let js = JSContext() else { throw MeshError("无法启动共用画面检测") }
        self.js = js
        super.init()
        speech.delegate = self
        js.evaluateScript(try String(contentsOf: assets.appendingPathComponent("core/video-clip-gate.js"), encoding: .utf8))
        for name in ["core/mesh-rules.js", "core/visual-gate.js"] {
            js.evaluateScript(try String(contentsOf: assets.appendingPathComponent(name), encoding: .utf8))
        }
        guard js.exception == nil else { throw MeshError("无法加载共用画面检测") }
        resetGate()
        models.changed = { [weak self] in self?.changed?() }
    }

    func apply(video: Bool, audio: Bool, record: Bool = true, facing lens: String? = nil) async throws {
        let selected = lens ?? facing
        if lens != nil && !Self.cameraPositions.contains(where: { $0.0 == selected }) && selected != facing {
            throw MeshError("此终端不支持所选摄像头")
        }
        let position = Self.cameraPositions.first(where: { $0.0 == selected })?.1 ?? .back
        captureRevision += 1
        let revision = captureRevision
        try await ForegroundCapture.authorize(video: video, audio: audio)
        try Task.checkCancellation()
        guard revision == captureRevision else { return }
        clearSamples()
        error = nil
        do {
            if audio {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playAndRecord, mode:.default, options:[.defaultToSpeaker])
                try session.setActive(true)
            } else if self.audio {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
            // Establish desired state so fresh callbacks from the new capture can be accepted.
            self.video = video
            self.audio = audio
            recording = video && record
            try await capture.start(video: video, audio: audio, record: record, facing: position)
            guard revision == captureRevision else { return }
            requestedVideo = video
            requestedAudio = audio
            facing = selected
            UIApplication.shared.isIdleTimerDisabled = video || audio
            changed?()
        } catch {
            if revision == captureRevision { captureError(error.localizedDescription) }
            throw error
        }
    }

    func restore() async {
        guard !video && !audio, requestedVideo || requestedAudio else { return }
        try? await apply(video: requestedVideo, audio: requestedAudio)
    }

    func stop(preserve: Bool) {
        captureRevision += 1
        capture.stop()
        _ = cancelSpeech(nil)
        voicePlayer?.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        video = false
        audio = false
        recording = false
        if !preserve { requestedVideo = false; requestedAudio = false }
        enrollment = nil
        clearSamples()
        UIApplication.shared.isIdleTimerDisabled = false
        changed?()
    }

    private func captureError(_ message: String) {
        error = message
        stop(preserve: true)
    }

    private func resetGate() { gate = js.evaluateScript("new VideoClipGate()") }

    private func clearSamples() {
        frameRing.removeAll()
        motionConfigAt = 0
        motionKey = Data()
        zoneLayout = nil
        reviewedFrame = nil
        settleCandidate = nil
        lastTailReview = 0
        buffer.removeAll()
        preRoll.removeAll()
        audioQueue.removeAll()
        quietSamples = 0
        bootstrapped = false
        nextClipAt = 0
        models.resetActivity()
        resetGate()
    }

    var desired: Fields { ["audio": requestedAudio, "video": requestedVideo, "facing":facing] }

    var resources: Fields {
        let hasFrame = video && (frameRing.last.map { now() - $0.time < 6000 } ?? false)
        var captureStatus: Fields = ["running": hasFrame, "camera": hasFrame, "background": false]
        if let error { captureStatus["error"] = error; captureStatus["state"] = "异常" }
        return [
            "camera": hasFrame, "preview": hasFrame, "video_input": hasCamera, "audio_input": true, "capture_supported": true, "api_version": 3,
            "camera_facings":Self.cameraPositions.map { $0.0 }, "capture": captureStatus, "capture_desired": desired, "microphone_active": audio,
            "recording": hasFrame && recording, "asr": models.active.contains(.asr),
            "model_catalog": models.active.contains(.asr) ? [[
                "id":"sensevoice","model":"sensevoice-builtin","label":"SenseVoice INT8",
                "kind":"local","vendor":"local","stages":["asr"],"inputs":["audio"]
            ]] : [],
            "speaker": models.active.contains(.speaker), "diarization": models.active.contains(.speaker),
            "asr_model": models.active.contains(.asr) ? "sensevoice-builtin" : "",
            "asr_status": models.active.contains(.asr) ? "正常" : "未加载",
            "tts": true, "tts_status": "系统语音", "voice_presence": ["speaking": speech.isSpeaking, "processing": false]
        ]
    }

    func preview(source: String) throws -> Fields {
        guard video, let frame = frameRing.last, now() - frame.time < 6000 else { throw MeshError(error ?? "iPhone 摄像头未开启") }
        return ["source_device_id": source, "captured_at": timestamp(frame.time), "jpeg": frame.jpeg.base64EncodedString()]
    }

    func frames(from: Int64, to: Int64, limit: Int) -> [CaptureFrame] {
        let found = frameRing.filter { $0.time >= from && $0.time <= to }
        let count = min(max(limit, 1), 8, found.count)
        if count < 2 { return Array(found.suffix(count)) }
        return (0..<count).map { found[$0 * (found.count - 1) / (count - 1)] }
    }

    private func receive(_ frame: CaptureFrame) {
        guard video else { return }
        if frame.time - ((nightCamera?["at"] as? Int64) ?? 0) >= 900, !frame.luma.isEmpty {
            let mean = frame.luma.reduce(0.0) { $0 + Double($1) } / Double(frame.luma.count)
            let contrast = sqrt(frame.luma.reduce(0.0) { $0 + pow(Double($1) - mean, 2) } / Double(frame.luma.count))
            let dark = Double(frame.luma.filter { $0 < 12 }.count) / Double(frame.luma.count)
            let oldLight = (nightCamera?["light"] as? Double) ?? 0
            let abrupt = oldLight > mean / 255 * 100 + 25
            let oldUncertain = (nightCamera?["uncertain_at"] as? Int64) ?? 0
            nightCamera = ["at": frame.time, "light": mean / 255 * 100, "contrast": contrast,
                           "motion": frame.difference, "monitoring": true,
                           "uncertain": dark > 0.96 && contrast < 4 || abrupt || frame.time - oldUncertain < 30000,
                           "uncertain_at": abrupt ? frame.time : oldUncertain]
        }
        let first = frameRing.isEmpty
        frameRing.append(frame)
        frameRing.removeAll { frame.time - $0.time > 25000 }
        if first { changed?() }
        if motionConfigAt == 0 || frame.time - motionConfigAt >= 1000 {
            updateMotionConfig(at: frame.time)
        }
        if motionConfig["quick_attention"] as? Bool == true, !attentionSending, let onAttentionFrame {
            attentionSending = true
            Task {
                defer { attentionSending = false }
                _ = await onAttentionFrame(frame)
            }
        }
        var policy = motionConfig
        let base = (policy["changeThreshold"] as? NSNumber)?.doubleValue ?? 0.02
        let sensitivity = (policy["attention_scale"] as? NSNumber)?.doubleValue ?? 1
        let temporary = policy["temporary_attention"] as? Bool == true
        if policy["enabled"] as? Bool != true && !temporary { return }
        policy["changeThreshold"] = base * sensitivity
        let sensors = js.objectForKeyedSubscript("MeshRules")
        var score = frame.difference
        var tailReview = false
        if let layout = zoneLayout {
            if let previous = frameRing.dropLast().last, frame.time - previous.time <= 2000,
               let thresholds = sensors?.invokeMethod("motionZoneThresholds", withArguments: [base, false, sensitivity]) {
                score = zoneScore(previous, frame, layout, thresholds)
                policy["changeThreshold"] = thresholds.forProperty("global")?.toDouble()
            }
        }
        if usesHomeVideoBatch?() != true, let reference = reviewedFrame,
           let thresholds = sensors?.invokeMethod("motionZoneThresholds", withArguments: [base, true, sensitivity]) {
            let threshold = thresholds.forProperty("global")?.toDouble() ?? 0.18
            func unweightedDifference(_ old: CaptureFrame) -> Double {
                js.objectForKeyedSubscript("MotionVision")?.invokeMethod("visualScore",
                    withArguments: [old.luma.map { Int($0) }, frame.luma.map { Int($0) }, 64])?.toDouble() ?? 0
            }
            let distance = zoneLayout.map { zoneScore(reference, frame, $0, thresholds) } ?? unweightedDifference(reference)
            if distance >= threshold {
                if let candidate = settleCandidate, frame.time - lastSettleSample <= 1500,
                   frame.difference < 0.035, unweightedDifference(candidate) < 0.035 {
                    tailReview = frame.time - candidate.time >= 3000 && frame.time - lastTailReview >= 12000
                } else {
                    settleCandidate = frame
                }
                lastSettleSample = frame.time
            } else {
                settleCandidate = nil
            }
        }
        let quickCheck = usesVideoEventCheck?() == true
        policy["quickCheck"] = quickCheck
        let clip = gate.invokeMethod("push", withArguments: [["time": frame.time, "score": score], policy, temporary])?.toDictionary() as? Fields
        let firstObservation = !quickCheck && !bootstrapped && frameRing.count >= 5 && frame.time >= nextClipAt
        guard !analysing, let onClip else { return }
        var openReview = false
        if !tailReview && (!quickCheck || clip == nil) && frame.time - lastOpenEventCheck >= (temporary ? 1_000 : 15_000) {
            lastOpenEventCheck = frame.time
            openReview = openEventReviewDue?(frame.time) == true
        }
        guard tailReview || openReview || clip != nil || firstObservation else { return }
        let to = tailReview || openReview ? frame.time : ((clip?["end"] as? NSNumber)?.int64Value ?? frame.time)
        let from = tailReview || openReview ? to - 4000 : ((clip?["start"] as? NSNumber)?.int64Value ?? to - 2000)
        if tailReview { lastTailReview = frame.time }
        if tailReview || openReview && !quickCheck { resetGate() }
        let candidate: [CaptureFrame]
        if quickCheck, let selected = clip?["frames"] as? [Fields] {
            let times = Set(selected.compactMap { ($0["time"] as? NSNumber)?.int64Value })
            candidate = frameRing.filter { times.contains($0.time) }
        } else {
            candidate = frames(from: from, to: to, limit: quickCheck ? 4 : 6)
        }
        guard !candidate.isEmpty else { return }
        analysing = true
        let revision = captureRevision
        Task {
            defer { analysing = false }
            let reason = tailReview ? "stable_change_since_review" : openReview ? "open_event_review" :
                quickCheck ? "event_change_check" : "visual_change"
            let accepted = await onClip(candidate, quickCheck ? from : max(from, candidate.first?.time ?? from), to, reason)
            guard revision == captureRevision else { return }
            if accepted {
                reviewedFrame = candidate.last
                settleCandidate = nil
            }
            bootstrapped = bootstrapped || accepted
            nextClipAt = frame.time + (accepted ? 60_000 : 5_000)
        }
    }

    private func updateMotionConfig(at: Int64) {
        motionConfigAt = at
        let fresh = gateConfig?() ?? [:]
        let oldPose = (motionConfig["motion_pose"] as? NSNumber)?.int64Value
        let pose = (fresh["motion_pose"] as? NSNumber)?.int64Value
        if oldPose != pose {
            reviewedFrame = nil
            settleCandidate = nil
            bootstrapped = false
            nextClipAt = 0
        }
        motionConfig = fresh
        let regions = fresh["motion_regions"] as? [Fields] ?? []
        let tracks = fresh["motion_tracks"] as? [Fields] ?? []
        let boxes = tracks.compactMap { row in row["bbox_2d"] as? [Int] }
        let layoutInput: [Any] = [regions, boxes]
        let wire = (try? JSONSerialization.data(withJSONObject: layoutInput, options: .sortedKeys)) ?? Data()
        guard wire != motionKey else { return }
        motionKey = wire
        settleCandidate = nil
        zoneLayout = regions.isEmpty && tracks.isEmpty ? nil :
            js.objectForKeyedSubscript("MeshRules")?.invokeMethod("buildMotionLayout", withArguments: [regions, tracks])
    }

    private func zoneScore(_ old: CaptureFrame, _ frame: CaptureFrame, _ layout: JSValue, _ thresholds: JSValue) -> Double {
        let previous = old.luma.map { Int($0) }
        let current = frame.luma.map { Int($0) }
        return js.objectForKeyedSubscript("MotionVision")?
            .invokeMethod("measureMotionZones", withArguments: [previous, current, layout, thresholds])?
            .forProperty("score")?.toDouble() ?? 0
    }

    private func receive(_ block: CaptureAudio) {
        if audio, now() - ((nightAudio?["at"] as? Int64) ?? 0) >= 200, !block.pcm.isEmpty {
            var total = 0.0
            for offset in stride(from: 0, to: block.pcm.count - 1, by: 2) {
                let sample = Int16(bitPattern: UInt16(block.pcm[offset]) | UInt16(block.pcm[offset + 1]) << 8)
                total += pow(Double(sample) / 32768, 2)
            }
            let rms = sqrt(total / Double(block.pcm.count / 2))
            nightAudio = ["at": now(), "dbfs": 20 * log10(max(rms, 0.000001)),
                          "playback": speech.isSpeaking || voicePlayer?.isPlaying == true]
        }
        guard audio, !speech.isSpeaking, voicePlayer?.isPlaying != true, now() > ignoreAudioUntil else { return }
        if var enrollment {
            let current = now()
            if current < enrollment.expiry {
                if enrollment.pcm.count < 30 * 32000 { enrollment.pcm.append(block.pcm) }
                if LocalSpeechModels.hasVoiceEnergy(block.pcm) {
                    enrollment.voicedBytes += block.pcm.count
                    enrollment.lastVoiceAt = current
                }
                self.enrollment = enrollment
                if enrollment.pcm.count >= 96000 && enrollment.voicedBytes >= 40000 &&
                    current - enrollment.lastVoiceAt > 1000 {
                    self.enrollment = nil
                    Task { try? await saveEnrollment(enrollment) }
                }
            } else { self.enrollment = nil }
            return
        }
        if audioQueue.count >= 24 {
            audioQueue.removeAll()
            buffer.removeAll()
            preRoll.removeAll()
            models.resetActivity()
        }
        audioQueue.append(block)
        guard !audioBusy else { return }
        audioBusy = true
        let revision = captureRevision
        Task {
            defer {
                audioBusy = false
                if revision != captureRevision { audioQueue.removeAll() }
            }
            while !audioQueue.isEmpty && revision == captureRevision && audio {
                let part = audioQueue.removeFirst()
                let detection = await models.voiceActivity(part.pcm)
                guard revision == captureRevision, audio else { break }
                if detection {
                    lastUtterance = now()
                    if buffer.isEmpty {
                        buffer = preRoll
                        start = part.start - Int64(preRoll.count / 32)
                        preRoll.removeAll(keepingCapacity: true)
                    }
                    quietSamples = 0
                }
                if buffer.isEmpty && !detection {
                    preRoll.append(part.pcm)
                    if preRoll.count > 20000 { preRoll = preRoll.suffix(20000) }
                    continue
                }
                buffer.append(part.pcm)
                if !detection { quietSamples += part.pcm.count / 2 }
                if quietSamples >= 10000 || buffer.count >= 256000 {
                    let pcm = buffer, at = start
                    buffer.removeAll(keepingCapacity: true)
                    quietSamples = 0
                    if pcm.count >= 16000, let onSpeech, !analysingSpeech {
                        analysingSpeech = true
                        Task {
                            defer { analysingSpeech = false }
                            let decoded = await models.decode(pcm)
                            if revision == captureRevision && audio { await onSpeech(decoded, pcm, at) }
                        }
                    }
                }
            }
        }
    }
    private var analysingSpeech = false

    func speak(_ text: String) throws -> Fields {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= 2000 else { throw MeshError("播报内容无效") }
        if !soundEnabled() {
            let job = UUID().uuidString.lowercased()
            speechJobs = speechJobs.filter { now() - $0.value.time < 300000 }
            speechJobs[job] = ("done", now())
            silentCaption?(text)
            return ["accepted": true, "status": "done", "job_id":job, "caption_only":true]
        }
        try preparePlayback()
        buffer.removeAll()
        preRoll.removeAll()
        audioQueue.removeAll()
        models.resetActivity()
        speechJobs = speechJobs.filter { now() - $0.value.time < 300000 || $0.value.status == "queued" || $0.value.status == "playing" }
        guard activeUtterances.count < 8 else { throw MeshError("播报队列已满") }
        let job = UUID().uuidString.lowercased()
        let utterance = AVSpeechUtterance(string: text)
        activeUtterances[ObjectIdentifier(utterance)] = job
        speechJobs[job] = ("queued", now())
        utterance.voice = AVSpeechSynthesisVoice(language: "zh-CN")
        speech.speak(utterance)
        // Suppress the phone speaker and its echo from entering the listening window.
        ignoreAudioUntil = now() + 900
        return ["accepted": true, "status": "queued", "job_id":job]
    }

    func speechStatus(_ job: String) -> Fields { ["status":speechJobs[job]?.status ?? "missing"] }

    func cancelSpeech(_ job: String?) -> Fields {
        if let job, !activeUtterances.values.contains(job) { return ["cancelled":false] }
        speech.stopSpeaking(at: .immediate)
        for id in activeUtterances.values { speechJobs[id] = ("cancelled", now()) }
        activeUtterances.removeAll()
        return ["cancelled":true]
    }

    func cue() throws -> Fields {
        guard soundEnabled() else { return ["played":false] }
        try preparePlayback()
        ignoreAudioUntil = now() + 750
        AudioServicesPlaySystemSound(1103)
        return ["played":true]
    }

    private func updateSpeech(_ utterance: ObjectIdentifier, status: String) {
        guard let key = activeUtterances[utterance] else { return }
        speechJobs[key] = (status, now())
        if status != "playing" {
            activeUtterances.removeValue(forKey: utterance)
            ignoreAudioUntil = now() + 350
        }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        let identity = ObjectIdentifier(utterance)
        Task { @MainActor in updateSpeech(identity, status: "playing") }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let identity = ObjectIdentifier(utterance)
        Task { @MainActor in updateSpeech(identity, status: "done") }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        let identity = ObjectIdentifier(utterance)
        Task { @MainActor in updateSpeech(identity, status: "cancelled") }
    }

    private func preparePlayback() throws {
        guard !audio else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode:.default)
        try session.setActive(true)
    }

    func recordMemberClip() async throws -> CaptureSegment { try await capture.recordMemberClip() }

    func playVoice(_ data: Data) throws -> Fields {
        guard soundEnabled() else { return ["playing":false] }
        try preparePlayback()
        voicePlayer?.stop()
        let player = try AVAudioPlayer(data: data)
        guard player.play() else { throw MeshError("成员录音播放失败") }
        voicePlayer = player
        return ["playing":true]
    }

    func stopVoice() -> Fields {
        voicePlayer?.stop()
        voicePlayer = nil
        return ["stopped":true]
    }

    func enroll(_ payload: Fields) async throws -> Fields {
        let member = payload["memberId"] as? String ?? ""
        guard member.range(of: #"^[A-Za-z0-9_-]{1,100}$"#, options: .regularExpression) != nil else { throw MeshError("成员编号无效") }
        if payload["cancel"] as? Bool == true { enrollment = nil; return ["cancelled": true] }
        if payload["finish"] as? Bool == true {
            if lastEnrollment?.member == member, let at = lastEnrollment?.at, now() - at < 5000 {
                return ["saved": true]
            }
            guard let enrollment, enrollment.member == member, enrollment.pcm.count >= 96000,
                  enrollment.voicedBytes >= 40000 else { throw MeshError("请清楚朗读至少三秒") }
            self.enrollment = nil
            try await saveEnrollment(enrollment)
            return ["saved": true]
        }
        guard audio else { throw MeshError("请先打开 iPhone 语音监听") }
        guard models.active.contains(.speaker) else { throw MeshError("请先安装并加载声纹模型") }
        lastEnrollment = nil
        enrollment = Enrollment(member: member, at: now(), expiry: now() + 60000)
        return ["recording": true, "minimum_seconds": 3]
    }
    private func saveEnrollment(_ enrollment: Enrollment) async throws {
        let revision = captureRevision
        let embedding = await models.embedding(enrollment.pcm)
        guard revision == captureRevision, audio, !embedding.isEmpty, let saveVoice else {
            throw MeshError("没有取得有效声纹，请检查麦克风和声纹模型")
        }
        try saveVoice(enrollment.member, embedding, enrollment.pcm, enrollment.at)
        lastEnrollment = (enrollment.member, now())
    }

}

func timestamp(_ value: Int64) -> String {
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.string(from: Date(timeIntervalSince1970: Double(value) / 1000))
}

func milliseconds(_ value: Any?) -> Int64? {
    if let value = value as? NSNumber { return value.int64Value }
    guard let value = value as? String else { return nil }
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let time = format.date(from: value) { return Int64(time.timeIntervalSince1970 * 1000) }
    format.formatOptions = [.withInternetDateTime]
    return format.date(from: value).map { Int64($0.timeIntervalSince1970 * 1000) }
}
