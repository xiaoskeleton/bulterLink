import CoreGraphics
import CoreImage
import Foundation
import ScreenCaptureKit

private struct CaptureError: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

private final class WindowFrames: NSObject, SCStreamOutput, SCStreamDelegate {
    private let context = CIContext()
    private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
    private let crop: CGRect

    init(crop: CGRect) {
        self.crop = crop
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let pixels = buffer.imageBuffer,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              attachments.first?[.status] as? Int == SCFrameStatus.complete.rawValue else { return }
        let image = CIImage(cvPixelBuffer: pixels)
        let bounds = image.extent
        let region = CGRect(
            x: bounds.width * crop.minX,
            y: bounds.height * (1 - crop.maxY),
            width: bounds.width * crop.width,
            height: bounds.height * crop.height
        ).integral.intersection(bounds)
        guard !region.isEmpty,
              let jpeg = context.jpegRepresentation(
                of: image.cropped(to: region).transformed(by: .init(translationX: -region.minX, y: -region.minY)),
                colorSpace: colorSpace,
                options: [CIImageRepresentationOption(rawValue: "kCGImageDestinationLossyCompressionQuality"): 0.8]
              ), jpeg.count <= 600_000 else { return }
        var size = UInt32(jpeg.count).bigEndian
        FileHandle.standardOutput.write(Data(bytes: &size, count: 4) + jpeg)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
        exit(1)
    }
}

@main
struct MacWindowCapture {
    static func main() async {
        do {
            try await capture()
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }

    private static func capture() async throws {
        let args = CommandLine.arguments
        guard args.count == 4 else { throw CaptureError("Usage: mac-window-capture BUNDLE_ID WINDOW_TITLE X,Y,W,H") }
        let numbers = args[3].split(separator: ",").compactMap { Double($0) }
        guard numbers.count == 4, numbers.allSatisfy({ (0...1).contains($0) }),
              numbers[2] > 0, numbers[3] > 0,
              numbers[0] + numbers[2] <= 1, numbers[1] + numbers[3] <= 1 else {
            throw CaptureError("Invalid normalized window crop")
        }
        guard CGPreflightScreenCaptureAccess() else {
            throw CaptureError("macOS screen recording permission is required")
        }
        let windows = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true).windows
        let candidates = windows.filter {
            $0.owningApplication?.bundleIdentifier == args[1] && $0.title == args[2] &&
            $0.frame.width >= 240 && $0.frame.height >= 180
        }
        guard candidates.count == 1, let window = candidates.first else {
            throw CaptureError("Open one visible matching window before starting the feed")
        }
        let config = SCStreamConfiguration()
        let scale = min(1, 1280 / window.frame.width)
        config.width = Int(window.frame.width * scale)
        config.height = Int(window.frame.height * scale)
        config.minimumFrameInterval = CMTime(value: 1, timescale: 24)
        config.showsCursor = false
        config.capturesAudio = false
        config.ignoreShadowsSingleWindow = true
        let output = WindowFrames(crop: CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3]))
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let stream = SCStream(filter: filter, configuration: config, delegate: output)
        try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: DispatchQueue(label: "window-frames"))
        try await stream.startCapture()
        defer { withExtendedLifetime((stream, output)) {} }
        while !Task.isCancelled {
            try await Task.sleep(for: .seconds(60))
        }
        try await stream.stopCapture()
    }
}
