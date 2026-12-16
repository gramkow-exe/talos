// The computer's own sound (meeting voices, videos…) for audio notes, captured with ScreenCaptureKit (audio only;
// needs the "Screen Recording" permission) and mixed with the mic when the recording stops.
// Talos' own sounds (keyboard clicks) are left out.
import AVFoundation
import ScreenCaptureKit

final class SystemAudio: NSObject, SCStreamOutput {
  private let queue = DispatchQueue(label: "talos.sysaudio")
  private var stream: SCStream?
  private var writer: AVAssetWriter?
  private var input: AVAssetWriterInput?
  private var started = false
  private(set) var url: URL?
  // pause support: samples are dropped while paused and later ones are shifted back by the paused time
  private var paused = false
  private var pausedAt: CMTime?
  private var offset = CMTime.zero
  private var last = CMTime.zero

  /// "" when capturing, otherwise why not (no permission…). Blocks (call off-main).
  func start(to file: URL) -> String {
    if !CGPreflightScreenCaptureAccess() {
      CGRequestScreenCaptureAccess()
      return "Para gravar o som do computador, permita a Gravação de Tela para o Talos em Ajustes do Sistema › Privacidade e Segurança (só o áudio é usado)."
    }
    var err = ""
    let sem = DispatchSemaphore(value: 0)
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, e in
      defer { sem.signal() }
      guard let display = content?.displays.first else { err = e?.localizedDescription ?? "Sem acesso ao áudio do sistema."; return }
      let cfg = SCStreamConfiguration()
      cfg.width = 2; cfg.height = 2
      cfg.minimumFrameInterval = CMTime(value: 1, timescale: 1)
      cfg.capturesAudio = true
      cfg.excludesCurrentProcessAudio = true
      cfg.sampleRate = 48000
      cfg.channelCount = 2
      do {
        let wr = try AVAssetWriter(outputURL: file, fileType: .m4a)
        let inp = AVAssetWriterInput(mediaType: .audio, outputSettings: [
          AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 128_000,
        ])
        inp.expectsMediaDataInRealTime = true
        wr.add(inp)
        let s = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: cfg, delegate: nil)
        try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.queue)
        self.stream = s; self.writer = wr; self.input = inp; self.url = file
        self.started = false; self.paused = false; self.pausedAt = nil; self.offset = .zero
      } catch { err = error.localizedDescription }
    }
    sem.wait()
    guard err.isEmpty, let stream else { reset(); return err.isEmpty ? "Sem acesso ao áudio do sistema." : err }
    let s2 = DispatchSemaphore(value: 0)
    stream.startCapture { e in if let e { err = e.localizedDescription }; s2.signal() }
    s2.wait()
    if !err.isEmpty { reset() }
    return err
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .audio, sb.isValid, let writer, let input else { return }
    let pts = sb.presentationTimeStamp
    last = pts
    if paused { return }
    if let at = pausedAt { offset = offset + (pts - at); pausedAt = nil }
    if !started {
      writer.startWriting()
      writer.startSession(atSourceTime: pts)
      started = true
    }
    guard input.isReadyForMoreMediaData else { return }
    if offset == .zero { input.append(sb); return }
    var timing = CMSampleTimingInfo(duration: sb.duration, presentationTimeStamp: pts - offset, decodeTimeStamp: .invalid)
    var copy: CMSampleBuffer?
    if CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: sb, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &copy) == noErr, let copy {
      input.append(copy)
    }
  }

  func pause(_ on: Bool) {
    queue.async {
      if on, !self.paused { self.paused = true }
      else if !on, self.paused { self.paused = false; self.pausedAt = self.last }
    }
  }

  /// Stops; returns the file if anything was written. Blocks (call off-main).
  func stop() -> URL? {
    guard let stream else { return nil }
    let sem = DispatchSemaphore(value: 0)
    stream.stopCapture { _ in sem.signal() }
    _ = sem.wait(timeout: .now() + 5)
    var out: URL?
    queue.sync {
      if started, let writer, writer.status == .writing {
        input?.markAsFinished()
        let s2 = DispatchSemaphore(value: 0)
        writer.finishWriting { s2.signal() }
        _ = s2.wait(timeout: .now() + 10)
        if writer.status == .completed { out = url }
      } else { writer?.cancelWriting() }
    }
    reset()
    return out
  }

  private func reset() { stream = nil; writer = nil; input = nil; started = false }
}

/// Mixes the mic and the system audio into one m4a (voice a bit louder than the computer).
func mixAudio(mic: URL, system: URL, to out: URL) -> Bool {
  let comp = AVMutableComposition()
  var params: [AVMutableAudioMixInputParameters] = []
  for (url, vol) in [(mic, Float(1.0)), (system, Float(0.8))] {
    let asset = AVURLAsset(url: url)
    guard let src = asset.tracks(withMediaType: .audio).first,
          let t = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else { continue }
    try? t.insertTimeRange(CMTimeRange(start: .zero, duration: asset.duration), of: src, at: .zero)
    let p = AVMutableAudioMixInputParameters(track: t); p.setVolume(vol, at: .zero)
    params.append(p)
  }
  guard params.count == 2, let ex = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetAppleM4A) else { return false }
  let mix = AVMutableAudioMix(); mix.inputParameters = params
  ex.audioMix = mix
  ex.outputURL = out
  ex.outputFileType = .m4a
  let sem = DispatchSemaphore(value: 0)
  ex.exportAsynchronously { sem.signal() }
  _ = sem.wait(timeout: .now() + 120)
  return ex.status == .completed
}
