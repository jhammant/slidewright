import AVFoundation
import Foundation
import Speech

struct Failure: Error {
    let code: String
    let message: String
    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }
}

// Results, model progress and capture callbacks can arrive on different queues.
private let outputLock = NSLock()
func emit(_ object: [String: Any]) {
    outputLock.withLock {
        do {
            var line = try JSONSerialization.data(withJSONObject: object)
            line.append(10)
            try FileHandle.standardOutput.write(contentsOf: line)
        } catch {
            // The parent may already have closed the pipe.
            FileHandle.standardError.write(Data("Could not write speech output.\n".utf8))
            exit(1)
        }
    }
}

struct Options {
    let audio: AVAudioFile?
    var locale: String?
    /// The uniqueID of the microphone to listen with. `file` ignores it.
    var device: String?

    init(command: String, arguments: ArraySlice<String>) throws {
        var args = arguments
        if command == "file" {
            guard let path = args.popFirst() else { throw Failure("bad-file", "Expected an audio file.") }
            do { audio = try AVAudioFile(forReading: URL(fileURLWithPath: path)) }
            catch { throw Failure("bad-file", "Could not open the audio file.") }
        } else {
            audio = nil
        }
        while let option = args.popFirst() {
            guard let value = args.popFirst(), !value.isEmpty else { throw Failure("failed", "Missing option value.") }
            switch option {
            case "--locale": locale = value
            case "--device": device = value
            default: throw Failure("failed", "Unknown option.")
            }
        }
    }
}

@available(macOS 26, *)
func defaultLocale() async -> Locale {
    await SpeechTranscriber.supportedLocale(equivalentTo: .current) ?? Locale(identifier: "en-US")
}

@available(macOS 26, *)
func install(_ module: SpeechTranscriber, locale: Locale) async throws {
    func attempt() async throws {
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
            let observation = request.progress.observe(\.fractionCompleted, options: [.initial, .new]) { progress, _ in
                emit(["type": "preparing", "progress": min(1, max(0, progress.fractionCompleted))])
            }
            defer { observation.invalidate() }
            try await request.downloadAndInstall()
        }
        guard await AssetInventory.status(forModules: [module]) == .installed else {
            throw Failure("model-unavailable", "The language model is unavailable.")
        }
    }

    do {
        do { try await attempt() }
        catch let error as SFSpeechError where error.code == .tooManyAssetLocalesAllocated {
            for reserved in await AssetInventory.reservedLocales where reserved.identifier(.bcp47) != locale.identifier(.bcp47) {
                await AssetInventory.release(reservedLocale: reserved)
            }
            try await attempt()
        }
    } catch { throw Failure("model-unavailable", "Could not install the on-device language model.") }
}

private func seconds(_ time: CMTime) -> Double {
    (time.seconds * 1000).rounded() / 1000
}

@available(macOS 26, *)
func publish(_ text: AttributedString, range: CMTimeRange, isFinal: Bool, lastFinalEnd: CMTime, tailEnd: CMTime? = nil) {
    var event: [String: Any] = ["type": isFinal ? "final" : "partial",
                                "text": String(text.characters).trimmingCharacters(in: .whitespacesAndNewlines)]
    var words: [[String: Any]] = []
    var firstStart: CMTime?
    var lastEnd: CMTime?
    for (time, range) in text.runs[\.audioTimeRange] {
        let word = String(text[range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !word.isEmpty else { continue }
        lastEnd = nil
        guard let time, time.start.isNumeric, time.end.isNumeric else { continue }
        if firstStart == nil { firstStart = time.start }
        lastEnd = time.end
        if isFinal {
            words.append(["text": word, "start": seconds(time.start), "end": seconds(time.end)])
        }
    }
    if let tailEnd {
        // A promoted partial keeps its own start, even if its framework range spans the file.
        let start = firstStart ?? max(lastFinalEnd, range.start)
        event["start"] = seconds(start)
        event["end"] = seconds(max(start, lastEnd ?? tailEnd))
        event["words"] = words
    } else if isFinal {
        event["start"] = seconds(range.start)
        event["end"] = seconds(range.end)
        event["words"] = words
    } else {
        // File-mode volatile ranges can cover the entire recording.
        event["start"] = seconds(firstStart ?? max(lastFinalEnd, range.start))
        if let lastEnd { event["end"] = seconds(lastEnd) }
    }
    emit(event)
}

@available(macOS 26, *)
@MainActor
func transcribe(_ options: Options, controls: Controls) async throws {
    defer { controls.onStop = nil }
    let locale: Locale
    if let tag = options.locale {
        guard let match = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: tag)) else {
            throw Failure("unsupported-locale", "No on-device transcriber supports the requested locale.")
        }
        locale = match
    } else {
        locale = await defaultLocale()
    }
    guard SpeechTranscriber.isAvailable else { throw Failure("model-unavailable", "On-device transcription is unavailable.") }
    let module = SpeechTranscriber(locale: locale, preset: .timeIndexedProgressiveTranscription)
    let analyzer = SpeechAnalyzer(modules: [module])
    try await install(module, locale: locale)

    let mic: Microphone?
    if options.audio == nil {
        guard await AVCaptureDevice.requestAccess(for: .audio) else {
            throw Failure("microphone-denied", "Microphone access was denied.")
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
            throw Failure("failed", "No compatible audio format.")
        }
        mic = try Microphone(format: format, preferring: options.device)
        try await analyzer.prepareToAnalyze(in: format)
    } else {
        mic = nil
    }
    var ready: [String: Any] = ["type": "ready", "locale": locale.identifier(.bcp47)]
    if let mic { ready["device"] = mic.name }
    emit(ready)
    let results = Task {
        do {
            var lastFinalEnd = CMTime.zero
            var pending: SpeechTranscriber.Result?
            for try await result in module.results {
                publish(result.text, range: result.range, isFinal: result.isFinal, lastFinalEnd: lastFinalEnd)
                pending = result.isFinal ? nil : result
                if result.isFinal { lastFinalEnd = result.range.end }
            }
            return (pending, lastFinalEnd)
        } catch {
            mic?.finish(throwing: error)
            throw error
        }
    }
    defer { mic?.close() }
    do {
        let end: CMTime?
        if let audio = options.audio {
            emit(["type": "started", "at": Int64(Date().timeIntervalSince1970 * 1000)])
            let read = Task { try await analyzer.analyzeSequence(from: audio) }
            controls.onStop = { read.cancel() }
            end = try await read.value
        } else if let mic {
            controls.activate(mic)
            try mic.start()
            end = try await analyzer.analyzeSequence(mic.stream)
            mic.close()
        } else {
            throw Failure("no-input", "No input source.")
        }
        guard let end else {
            // An empty file, or a stop before the first sample reached the analyzer.
            await analyzer.cancelAndFinishNow()
            _ = await results.result
            return
        }
        try await analyzer.finalizeAndFinish(through: end)
        let (pending, lastFinalEnd) = try await results.value
        if let pending {
            publish(pending.text, range: pending.range, isFinal: true, lastFinalEnd: lastFinalEnd, tailEnd: end)
        }
    } catch {
        await analyzer.cancelAndFinishNow()
        _ = await results.result
        throw error
    }
}

private let usage = "Expected check, locales, devices, listen or file."

@main
struct SpeechCLI {
    @MainActor static func main() async {
        let args = CommandLine.arguments.dropFirst()
        do {
            guard let command = args.first else { throw Failure("failed", usage) }
            if command == "devices" {
                // Listing devices needs neither macOS 26 nor microphone permission.
                emit(["devices": microphones().map { ["id": $0.uniqueID, "name": $0.localizedName] },
                      "default": AVCaptureDevice.default(for: .audio)?.uniqueID ?? ""])
                return
            }
            if command == "check" {
                if #available(macOS 26, *) {
                    if SpeechTranscriber.isAvailable { emit(["available": true]) }
                    else { emit(["available": false, "reason": "unsupported-device"]) }
                }
                else { emit(["available": false, "reason": "needs-macos-26"]) }
                return
            }
            guard #available(macOS 26, *) else {
                if command == "locales" {
                    emit(["supported": [String](), "installed": [String](), "default": "en-US"])
                    return
                }
                throw Failure("unsupported-os", "Speech analysis requires macOS 26.")
            }
            switch command {
            case "locales":
                let supported = await SpeechTranscriber.supportedLocales
                let installed = await SpeechTranscriber.installedLocales
                emit(["supported": supported.map { $0.identifier(.bcp47) }.sorted(),
                      "installed": installed.map { $0.identifier(.bcp47) }.sorted(),
                      "default": await defaultLocale().identifier(.bcp47)])
            case "listen", "file":
                let controls = Controls(readStdin: command == "listen")
                try await transcribe(Options(command: command, arguments: args.dropFirst()), controls: controls)
                emit(["type": "stopped"])
            default: throw Failure("failed", usage)
            }
        } catch {
            let failure = error as? Failure ?? Failure("failed", error.localizedDescription)
            emit(["type": "error", "code": failure.code, "message": failure.message])
            exit(1)
        }
    }
}
