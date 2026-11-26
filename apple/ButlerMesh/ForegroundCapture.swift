import AVFoundation
import CoreImage
import Foundation
import ImageIO

struct CaptureFrame: Sendable {
    let jpeg: Data
    let time: Int64
    let difference: Double
    var luma: [UInt8] = []
}

struct CaptureAudio: Sendable {
    let pcm: Data
    let start: Int64
}

struct CaptureSegment: Sendable {
    let file: URL
    let start: Int64
    let end: Int64
}

final class ForegroundCapture: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate,
                              AVCaptureAudioDataOutputSampleBufferDelegate, AVCaptureFileOutputRecordingDelegate, @unchecked Sendable {
    private struct MemberClip {
        let writer: AVAssetWriter
        let input: AVAssetWriterInput
        let continuation: CheckedContinuation<CaptureSegment, Error>
        var first: CMTime?
        var at: Int64?
    }

    private var memberClip: MemberClip?
    private let queue = DispatchQueue(label: "ButlerMesh.iOS.capture")
    private let session = AVCaptureSession()
    private let videoOutput = AVCaptureVideoDataOutput()
    private let audioOutput = AVCaptureAudioDataOutput()
    private let movie = AVCaptureMovieFileOutput()
    private let context = CIContext()
    private let directory: URL
    private let frame: @Sendable (CaptureFrame) -> Void
    private let audio: @Sendable (CaptureAudio) -> Void
    private let segment: @Sendable (CaptureSegment) -> Void
    private let finished: @Sendable (String) -> Void
    private var wantsRecording = false
    private var movieStart: Int64 = 0
    private var nextFrame: Int64 = 0
    private var previousLuma: [UInt8] = []
    private var converter: AVAudioConverter?
    private var inputFormat: AVAudioFormat?
    private let pcmFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var notifications: [NSObjectProtocol] = []

    init(directory: URL, frame: @escaping @Sendable (CaptureFrame) -> Void,
         audio: @escaping @Sendable (CaptureAudio) -> Void, segment: @escaping @Sendable (CaptureSegment) -> Void,
         finished: @escaping @Sendable (String) -> Void) {
        self.directory = directory
        self.frame = frame
        self.audio = audio
        self.segment = segment
        self.finished = finished
        super.init()
        session.automaticallyConfiguresApplicationAudioSession = false
        for name in [AVCaptureSession.runtimeErrorNotification, AVCaptureSession.wasInterruptedNotification] {
            notifications.append(NotificationCenter.default.addObserver(forName: name, object: session, queue: nil) { [weak self] note in
                guard let self else { return }
                let message = (note.userInfo?[AVCaptureSessionErrorKey] as? Error)?.localizedDescription ?? "iPhone 音视频采集被系统中断"
                self.finished(message)
            })
        }
    }

    deinit { notifications.forEach(NotificationCenter.default.removeObserver) }

    static func authorize(video: Bool, audio: Bool) async throws {
        #if targetEnvironment(simulator)
        if video { throw MeshError("iPhone 模拟器不提供摄像头，请在真机验证前台视频采集") }
        #endif
        for kind in [video ? AVMediaType.video : nil, audio ? AVMediaType.audio : nil].compactMap({ $0 }) {
            switch AVCaptureDevice.authorizationStatus(for: kind) {
            case .authorized: break
            case .notDetermined:
                guard await AVCaptureDevice.requestAccess(for: kind) else { throw MeshError("音视频权限未开启") }
            default: throw MeshError("请在 iPhone 设置中为小云开启相机或麦克风权限")
            }
        }
    }

    func start(video: Bool, audio: Bool, record: Bool, facing: AVCaptureDevice.Position) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                do { try self.configure(video: video, audio: audio, record: record, facing: facing); continuation.resume() }
                catch { self.tearDown(); continuation.resume(throwing: error) }
            }
        }
    }

    func stop() { queue.async { self.tearDown() } }

    private func configure(video: Bool, audio: Bool, record: Bool, facing: AVCaptureDevice.Position) throws {
        tearDown()
        guard video || audio else { return }
        #if targetEnvironment(simulator)
        if !video && audio {
            try startSimulatorAudio()
            return
        }
        #endif
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        session.beginConfiguration()
        do {
            if video {
                if session.canSetSessionPreset(.hd1280x720) { session.sessionPreset = .hd1280x720 }
                let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: facing)
                try addInput(camera, "此终端没有可用的所选摄像头")
                videoOutput.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
                videoOutput.alwaysDiscardsLateVideoFrames = true
                guard session.canAddOutput(videoOutput) else { throw MeshError("无法建立摄像头输出") }
                session.addOutput(videoOutput)
                videoOutput.setSampleBufferDelegate(self, queue: queue)
            }
            if audio {
                try addInput(AVCaptureDevice.default(for: .audio), "此设备没有可用麦克风")
                guard session.canAddOutput(audioOutput) else { throw MeshError("无法建立麦克风输出") }
                session.addOutput(audioOutput)
                audioOutput.setSampleBufferDelegate(self, queue: queue)
            }
            wantsRecording = video && record
            if wantsRecording {
                guard session.canAddOutput(movie) else { throw MeshError("摄像头不支持同时录制和分析") }
                session.addOutput(movie)
                if let connection = movie.connection(with: .video), movie.availableVideoCodecTypes.contains(.h264) {
                    movie.setOutputSettings([AVVideoCodecKey: AVVideoCodecType.h264], for: connection)
                }
                movie.maxRecordedDuration = CMTime(seconds: 60, preferredTimescale: 600)
            }
            for output in [videoOutput, movie] as [AVCaptureOutput] {
                if let connection = output.connection(with: .video), connection.isVideoRotationAngleSupported(90) {
                    connection.videoRotationAngle = 90
                }
            }
            session.commitConfiguration()
        } catch { session.commitConfiguration(); throw error }
        session.startRunning()
        guard session.isRunning else { throw MeshError("iPhone 音视频采集未能启动") }
        startMovie()
    }

    private func addInput(_ device: AVCaptureDevice?, _ unavailable: String) throws {
        guard let device else { throw MeshError(unavailable) }
        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { throw MeshError(unavailable) }
        session.addInput(input)
    }

    private func tearDown() {
        wantsRecording = false
        cancelMemberClip("摄像头已停止")
        if movie.isRecording { movie.stopRecording() }
        #if targetEnvironment(simulator)
        if let engine = simulatorEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            simulatorEngine = nil
        }
        #endif
        if session.isRunning { session.stopRunning() }
        session.beginConfiguration()
        session.inputs.forEach(session.removeInput)
        session.outputs.forEach(session.removeOutput)
        session.commitConfiguration()
        converter = nil
        inputFormat = nil
        previousLuma = []
        nextFrame = 0
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        if output === audioOutput {
            guard let description = CMSampleBufferGetFormatDescription(sample),
                  let stream = CMAudioFormatDescriptionGetStreamBasicDescription(description),
                  let format = AVAudioFormat(streamDescription: stream),
                  let buffer = AVAudioPCMBuffer(pcmFormat: format,
                                                frameCapacity: AVAudioFrameCount(CMSampleBufferGetNumSamples(sample))) else { return }
            buffer.frameLength = buffer.frameCapacity
            guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(buffer.frameLength),
                                                               into: buffer.mutableAudioBufferList) == noErr else { return }
            convert(buffer, ended: now)
            return
        }
        if memberClip != nil { writeMemberFrame(sample, at: now) }
        guard now >= nextFrame, let pixels = CMSampleBufferGetImageBuffer(sample) else { return }
        nextFrame = now + 240
        let original = CIImage(cvPixelBuffer: pixels)
        let scale = min(1, 640 / max(original.extent.width, original.extent.height))
        let image = original.transformed(by: .init(scaleX: scale, y: scale))
        guard let jpeg = context.jpegRepresentation(of: image, colorSpace: CGColorSpaceCreateDeviceRGB(),
                                                   options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.7]) else { return }
        let small = original.transformed(by: .init(scaleX: 64 / original.extent.width, y: 36 / original.extent.height))
        var luma = [UInt8](repeating: 0, count: 2304)
        context.render(small, toBitmap: &luma, rowBytes: 64, bounds: CGRect(x: 0, y: 0, width: 64, height: 36),
                       format: .L8, colorSpace: CGColorSpaceCreateDeviceGray())
        let delta = previousLuma.count == luma.count ?
            Double(zip(previousLuma, luma).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }) / (2304 * 255) : 0
        previousLuma = luma
        frame(.init(jpeg: jpeg, time: now, difference: delta, luma: luma))
    }

    private func convert(_ input: AVAudioPCMBuffer, ended: Int64) {
        if inputFormat != input.format {
            inputFormat = input.format
            converter = AVAudioConverter(from: input.format, to: pcmFormat)
        }
        let duration = Double(input.frameLength) / input.format.sampleRate
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: pcmFormat,
                                                           frameCapacity: AVAudioFrameCount(duration * 16000 + 256)) else { return }
        var consumed = false
        var failure: NSError?
        converter.convert(to: output, error: &failure) { _, status in
            guard !consumed else { status.pointee = .noDataNow; return nil }
            consumed = true
            status.pointee = .haveData
            return input
        }
        guard failure == nil, output.frameLength > 0, let pcm = output.int16ChannelData?[0] else { return }
        audio(.init(pcm: Data(bytes: pcm, count: Int(output.frameLength) * 2), start: ended - Int64(duration * 1000)))
    }

    #if targetEnvironment(simulator)
    private var simulatorEngine: AVAudioEngine?
    private func startSimulatorAudio() throws {
        let engine = AVAudioEngine()
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw MeshError("模拟器没有可用麦克风") }
        engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            guard let self, let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else { return }
            copy.frameLength = buffer.frameLength
            let source = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
            let target = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
            for index in source.indices {
                guard let from = source[index].mData, let to = target[index].mData else { continue }
                memcpy(to, from, Int(min(source[index].mDataByteSize, target[index].mDataByteSize)))
            }
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            self.queue.async { self.convert(copy, ended: now) }
        }
        simulatorEngine = engine
        try engine.start()
    }
    #endif

    func recordMemberClip() async throws -> CaptureSegment {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                do {
                    guard self.session.isRunning, self.videoOutput.connection(with: .video) != nil else {
                        throw MeshError("请先打开 iPhone 摄像头")
                    }
                    guard self.memberClip == nil else { throw MeshError("正在录制另一位成员") }
                    let url = self.directory.appendingPathComponent(UUID().uuidString + ".mp4")
                    let writer = try AVAssetWriter(url: url, fileType: .mp4)
                    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
                        AVVideoCodecKey: AVVideoCodecType.h264,
                        AVVideoWidthKey: 360, AVVideoHeightKey: 640,
                        AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 600_000]
                    ])
                    input.expectsMediaDataInRealTime = true
                    guard writer.canAdd(input) else { throw MeshError("摄像头不支持录制成员视频") }
                    writer.add(input)
                    self.memberClip = .init(writer: writer, input: input, continuation: continuation)
                    self.queue.asyncAfter(deadline: .now() + 10) {
                        if self.memberClip?.writer === writer { self.cancelMemberClip("成员录像超时") }
                    }
                } catch { continuation.resume(throwing: error) }
            }
        }
    }

    private func writeMemberFrame(_ sample: CMSampleBuffer, at: Int64) {
        guard var pending = memberClip else { return }
        let time = CMSampleBufferGetPresentationTimeStamp(sample)
        if pending.first == nil {
            guard pending.writer.startWriting() else {
                cancelMemberClip(pending.writer.error?.localizedDescription ?? "无法开始录制")
                return
            }
            pending.writer.startSession(atSourceTime: time)
            pending.first = time
            pending.at = at
            memberClip = pending
        }
        if let first = pending.first, time.seconds - first.seconds >= 4 {
            memberClip = nil
            pending.input.markAsFinished()
            pending.writer.finishWriting { [pending] in
                if pending.writer.status == .completed {
                    pending.continuation.resume(returning: .init(file: pending.writer.outputURL, start: pending.at ?? at, end: at))
                } else {
                    try? FileManager.default.removeItem(at: pending.writer.outputURL)
                    pending.continuation.resume(throwing: pending.writer.error ?? MeshError("成员录像保存失败"))
                }
            }
        } else if pending.input.isReadyForMoreMediaData && !pending.input.append(sample) {
            cancelMemberClip(pending.writer.error?.localizedDescription ?? "成员录像失败")
        }
    }

    private func cancelMemberClip(_ error: String) {
        guard let pending = memberClip else { return }
        memberClip = nil
        pending.writer.cancelWriting()
        try? FileManager.default.removeItem(at: pending.writer.outputURL)
        pending.continuation.resume(throwing: MeshError(error))
    }

    private func startMovie() {
        guard wantsRecording, session.isRunning, !movie.isRecording else { return }
        movieStart = Int64(Date().timeIntervalSince1970 * 1000)
        let file = directory.appendingPathComponent("\(movieStart)-\(UUID().uuidString.prefix(8)).mov")
        movie.startRecording(to: file, recordingDelegate: self)
    }

    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo url: URL,
                    from connections: [AVCaptureConnection], error: Error?) {
        queue.async {
            let start = Int64(url.deletingPathExtension().lastPathComponent.split(separator: "-").first ?? "") ?? 0
            let successful = error == nil || (error as NSError?)?.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool == true
            if successful && start > 0 {
                self.segment(.init(file: url, start: start, end: Int64(Date().timeIntervalSince1970 * 1000)))
                self.startMovie()
            } else {
                try? FileManager.default.removeItem(at: url)
                if self.wantsRecording && start == self.movieStart {
                    self.wantsRecording = false
                    self.finished(error?.localizedDescription ?? "iPhone 录像失败")
                }
            }
        }
    }
}
