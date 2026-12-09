import AVFoundation
import Foundation
import Speech

@available(macOS 26, *)
@MainActor
final class Controls {
    private var mic: Microphone?
    var onStop: (() -> Void)?
    private var paused = false
    private var stopping = false
    private var signals: [DispatchSourceSignal] = []

    init(readStdin: Bool) {
        for number in [SIGTERM, SIGINT] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { [weak self] in self?.receive("stop") }
            source.resume()
            signals.append(source)
        }
        guard readStdin else { return }
        DispatchQueue.global().async { [weak self] in
            while let line = readLine() {
                DispatchQueue.main.async { [weak self] in self?.receive(line) }
                if line == "stop" { return }
            }
            DispatchQueue.main.async { [weak self] in self?.receive("stop") }
        }
    }

    func activate(_ mic: Microphone) {
        self.mic = mic
        onStop = { mic.close() }
        if paused { mic.setPaused(true) }
    }

    private func receive(_ command: String) {
        guard !stopping else { return }
        switch command {
        case "stop":
            stopping = true
            guard let onStop else {
                // Permission dialogs and asset installation can wait indefinitely.
                // No audio has been submitted, so there are no finals to drain.
                emit(["type": "stopped"])
                exit(0)
            }
            onStop()
        case "pause", "resume":
            let desired = command == "pause"
            guard paused != desired else { return }
            paused = desired
            mic?.setPaused(paused)
            emit(["type": paused ? "paused" : "resumed"])
        default: break
        }
    }
}

/// Every audio input macOS offers: built-in, USB, Bluetooth, virtual and Continuity microphones.
func microphones() -> [AVCaptureDevice] {
    let types: [AVCaptureDevice.DeviceType]
    if #available(macOS 14, *) { types = [.microphone, .external] }
    else { types = [.builtInMicrophone, .externalUnknown] }
    return AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .audio, position: .unspecified).devices
}

@available(macOS 26, *)
// Capture callbacks and changes to the input timeline are serialized on queue.
// The main actor owns the session lifecycle.
final class Microphone: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "slidewright.speech.samples")
    private let input: AsyncThrowingStream<AnalyzerInput, Error>.Continuation
    let stream: AsyncThrowingStream<AnalyzerInput, Error>
    private let format: AVAudioFormat
    private var origin: CMTime?
    private var paused = false
    private var finished = false
    private var nextLevel = 0.0
    private var nextSample = CMTime.zero
    private var observer: NSObjectProtocol?
    /// The localized name of the microphone in use.
    let name: String

    /// Listens with the microphone whose uniqueID is `id` when it is connected, otherwise the system default.
    init(format: AVAudioFormat, preferring id: String?) throws {
        self.format = format
        (stream, input) = AsyncThrowingStream.makeStream(bufferingPolicy: .bufferingOldest(256))
        let chosen = id.flatMap { AVCaptureDevice(uniqueID: $0) }.flatMap { $0.isConnected && $0.hasMediaType(.audio) ? $0 : nil }
        guard let device = chosen ?? AVCaptureDevice.default(for: .audio) else {
            throw Failure("no-input", "No microphone is available.")
        }
        name = device.localizedName
        super.init()
        guard let deviceInput = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(deviceInput) else { throw Failure("no-input", "No microphone is available.") }
        session.addInput(deviceInput)
        let output = AVCaptureAudioDataOutput()
        guard session.canAddOutput(output) else { throw Failure("no-input", "Cannot capture microphone audio.") }
        session.addOutput(output)
        output.audioSettings = format.settings
        output.setSampleBufferDelegate(self, queue: queue)
    }

    @MainActor func start() throws {
        observer = NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification,
                                                          object: session, queue: nil) { [weak self] _ in
            self?.finish(throwing: Failure("no-input", "Microphone capture was interrupted."))
        }
        session.startRunning()
        guard session.isRunning else { throw Failure("no-input", "Could not start the microphone.") }
        queue.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self, !finished, origin == nil else { return }
            finished = true
            finish(throwing: Failure("no-input", "No microphone audio arrived within three seconds."))
        }
    }

    func setPaused(_ value: Bool) {
        queue.sync { paused = value }
    }

    func finish(throwing error: Error) {
        input.finish(throwing: error)
    }

    @MainActor func close() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        queue.sync {
            finished = true
            input.finish()
        }
        if session.isRunning { session.stopRunning() }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard !finished else { return }
        let pts = sample.presentationTimeStamp
        guard pts.isNumeric else { return }
        if origin == nil {
            origin = pts
            let latency = session.synchronizationClock.map { ($0.time - pts).seconds } ?? 0
            let epoch = Date().timeIntervalSince1970 - (latency.isFinite ? latency : 0)
            emit(["type": "started", "at": Int64(epoch * 1000)])
        }
        guard !paused, let origin else { return }
        let count = sample.numSamples
        guard let description = sample.formatDescription else {
            finish(throwing: Failure("failed", "Missing microphone format."))
            return
        }
        let captured = AVAudioFormat(cmAudioFormatDescription: description)
        guard captured.sampleRate == format.sampleRate, captured.channelCount == format.channelCount,
              captured.commonFormat == format.commonFormat, captured.isInterleaved == format.isInterleaved,
              count > 0, let capacity = AVAudioFrameCount(exactly: count),
              let pcm = AVAudioPCMBuffer(pcmFormat: captured, frameCapacity: capacity) else {
            finish(throwing: Failure("failed", "Unexpected microphone format."))
            return
        }

        pcm.frameLength = capacity
        do { try sample.copyPCMData(fromRange: 0..<count, into: pcm.mutableAudioBufferList) }
        catch { finish(throwing: error); return }
        // Rounding between device and analysis sample rates can otherwise produce
        // a fractional sample of overlap. Preserve any actual gap after a pause.
        let offset = max(nextSample, pts - origin)
        nextSample = offset + CMTime(value: Int64(count), timescale: CMTimeScale(captured.sampleRate))
        if offset.seconds >= nextLevel {
            emit(["type": "level", "rms": rms(pcm)])
            nextLevel = offset.seconds + 0.2
        }
        if case .dropped = input.yield(AnalyzerInput(buffer: pcm, bufferStartTime: offset)) {
            finish(throwing: Failure("failed", "Transcription could not keep up with the microphone."))
        }
    }

    private func rms(_ buffer: AVAudioPCMBuffer) -> Double {
        let count = Int(buffer.frameLength)
        let stride = buffer.stride
        var sum = 0.0
        for frame in 0..<count {
            let index = frame * stride
            let value: Double
            if let floats = buffer.floatChannelData { value = Double(floats[0][index]) }
            else if let ints = buffer.int16ChannelData { value = Double(ints[0][index]) / 32768 }
            else if let ints = buffer.int32ChannelData { value = Double(ints[0][index]) / 2147483648 }
            else { return 0 }
            sum += value * value
        }
        return min(1, sqrt(sum / Double(count)))
    }
}
