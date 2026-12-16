// Screen recording alongside an audio note: one display (picked in the recorder or the island), with the cursor,
// written as an H.264 .mov in ~/Movies/Talos. The sound comes from the audio recorder: when both stop, the
// mic + computer mix is put into the video (see AudioRecorder.stop).
// Needs "Screen Recording" permission (System Settings › Privacy & Security).
import AppKit
import AVFoundation
import ScreenCaptureKit

final class ScreenRecorder: NSObject, SCStreamOutput, SCStreamDelegate {
  static let shared = ScreenRecorder()
  private let lock = NSLock()
  private let queue = DispatchQueue(label: "talos.screen")
  private var stream: SCStream?
  private var writer: AVAssetWriter?
  private var video: AVAssetWriterInput?
  private var audio: AVAssetWriterInput?
  private var started = false
  private var url: URL?
  private(set) var startedAt: Date?
  /// path of the last finished video, handed to the next `stop()` caller when the audio recorder already stopped it
  var lastPath = ""
  var isActive: Bool { stream != nil }

  func list() -> String {
    let screens = onMain { NSScreen.screens.map { s -> [String: Any] in
      let id = (s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
      return ["id": id, "name": s.localizedName, "main": s == NSScreen.screens.first]
    } }
    let data = (try? JSONSerialization.data(withJSONObject: screens)) ?? Data("[]".utf8)
    return String(data: data, encoding: .utf8) ?? "[]"
  }

  /// "" when recording started, otherwise a message for the user. Blocks until the stream is up (call off-main).
  func start(_ displayID: UInt32) -> String {
    lock.lock(); defer { lock.unlock() }
    if stream != nil { return "Já existe uma gravação de tela em andamento." }
    if !CGPreflightScreenCaptureAccess() {
      CGRequestScreenCaptureAccess()
      return "Permita a Gravação de Tela para o Talos em Ajustes do Sistema › Privacidade e Segurança e tente de novo."
    }
    let sem = DispatchSemaphore(value: 0)
    var err = ""
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, e in
      defer { sem.signal() }
      guard let content, let display = content.displays.first(where: { $0.displayID == displayID }) else {
        err = e?.localizedDescription ?? "Monitor não encontrado."
        return
      }
      do { try self.begin(display) } catch { err = error.localizedDescription; self.reset() }
    }
    sem.wait()
    guard err.isEmpty, let stream else { return err.isEmpty ? "Não consegui iniciar a gravação de tela." : err }
    let s2 = DispatchSemaphore(value: 0)
    stream.startCapture { e in if let e { err = e.localizedDescription }; s2.signal() }
    s2.wait()
    if !err.isEmpty { reset() }
    return err
  }

  private func begin(_ display: SCDisplay) throws {
    let scale: CGFloat = onMain {
      NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display.displayID }?.backingScaleFactor ?? 2
    }
    // full resolution, capped at 4K wide; even sizes for H.264
    var w = Int(CGFloat(display.width) * scale), h = Int(CGFloat(display.height) * scale)
    if w > 3840 { h = h * 3840 / w; w = 3840 }
    w -= w % 2; h -= h % 2

    let cfg = SCStreamConfiguration()
    cfg.width = w
    cfg.height = h
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
    cfg.pixelFormat = kCVPixelFormatType_32BGRA
    cfg.showsCursor = true
    cfg.queueDepth = 6
    cfg.capturesAudio = false // the audio recorder captures mic + computer and it is muxed in at the end

    let dir = FileManager.default.urls(for: .moviesDirectory, in: .userDomainMask)[0].appendingPathComponent("Talos")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd HH.mm.ss"
    let out = dir.appendingPathComponent("Tela \(f.string(from: Date())).mov")
    let wr = try AVAssetWriter(outputURL: out, fileType: .mov)
    let v = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h,
      AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: max(4_000_000, w * h * 2), AVVideoExpectedSourceFrameRateKey: 30],
    ])
    v.expectsMediaDataInRealTime = true
    if wr.canAdd(v) { wr.add(v) }

    let s = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: cfg, delegate: self)
    try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    stream = s; writer = wr; video = v; audio = nil; url = out; started = false; startedAt = Date()
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard sb.isValid, let writer, writer.status != .failed else { return }
    switch type {
    case .screen:
      // skip idle/blank frames: only complete ones carry an image
      guard let att = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
            let raw = att.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete else { return }
      if !started {
        writer.startWriting()
        writer.startSession(atSourceTime: sb.presentationTimeStamp)
        started = true
      }
      if let video, video.isReadyForMoreMediaData { video.append(sb) }
    case .audio:
      if started, let audio, audio.isReadyForMoreMediaData { audio.append(sb) }
    default: break
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    NSLog("Talos screen recording stopped: \(error.localizedDescription)")
  }

  /// Stops and finishes the file. Returns its path ("" if nothing was recorded). Blocks (call off-main).
  func stop() -> String {
    lock.lock(); defer { lock.unlock() }
    guard let stream, let writer else { let p = lastPath; lastPath = ""; return p }
    let sem = DispatchSemaphore(value: 0)
    stream.stopCapture { _ in sem.signal() }
    sem.wait()
    var path = ""
    queue.sync {
      if started && writer.status == .writing {
        video?.markAsFinished(); audio?.markAsFinished()
        let s2 = DispatchSemaphore(value: 0)
        writer.finishWriting { s2.signal() }
        s2.wait()
        if writer.status == .completed { path = url?.path ?? "" }
      } else {
        writer.cancelWriting()
      }
    }
    reset()
    return path
  }

  private func reset() { stream = nil; writer = nil; video = nil; audio = nil; url = nil; started = false; startedAt = nil }

  func recordings() -> String {
    let dir = FileManager.default.urls(for: .moviesDirectory, in: .userDomainMask)[0].appendingPathComponent("Talos")
    let keys: [URLResourceKey] = [.creationDateKey, .fileSizeKey]
    let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys)) ?? []
    let list: [[String: Any]] = files.filter { ["mov", "mp4"].contains($0.pathExtension.lowercased()) }.compactMap { u in
      let v = try? u.resourceValues(forKeys: Set(keys))
      let dur = CMTimeGetSeconds(AVURLAsset(url: u).duration)
      return ["path": u.path, "name": u.deletingPathExtension().lastPathComponent, "created": (v?.creationDate ?? Date()).timeIntervalSince1970 * 1000,
              "size": v?.fileSize ?? 0, "duration": dur.isFinite ? dur : 0]
    }.sorted { ($0["created"] as! Double) > ($1["created"] as! Double) }
    let data = (try? JSONSerialization.data(withJSONObject: list)) ?? Data("[]".utf8)
    return String(data: data, encoding: .utf8) ?? "[]"
  }
}

/// Puts the audio file into the video (video passthrough, audio starting `skip` seconds in), replacing the video file.
func muxAudio(video: URL, audio: URL, skip: Double) -> Bool {
  let comp = AVMutableComposition()
  let va = AVURLAsset(url: video), aa = AVURLAsset(url: audio)
  guard let vsrc = va.tracks(withMediaType: .video).first, let asrc = aa.tracks(withMediaType: .audio).first,
        let vt = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
        let at = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else { return false }
  let dur = va.duration
  try? vt.insertTimeRange(CMTimeRange(start: .zero, duration: dur), of: vsrc, at: .zero)
  vt.preferredTransform = vsrc.preferredTransform
  let start = CMTime(seconds: max(0, skip), preferredTimescale: 48000)
  let alen = CMTimeMinimum(aa.duration - start, dur)
  if alen > .zero { try? at.insertTimeRange(CMTimeRange(start: start, duration: alen), of: asrc, at: .zero) }
  let tmp = video.deletingPathExtension().appendingPathExtension("tmp.mov")
  try? FileManager.default.removeItem(at: tmp)
  guard let ex = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetPassthrough) else { return false }
  ex.outputURL = tmp
  ex.outputFileType = .mov
  let sem = DispatchSemaphore(value: 0)
  ex.exportAsynchronously { sem.signal() }
  _ = sem.wait(timeout: .now() + 600)
  guard ex.status == .completed else { try? FileManager.default.removeItem(at: tmp); return false }
  _ = try? FileManager.default.replaceItemAt(video, withItemAt: tmp)
  return true
}

@_cdecl("talos_screen_list")
public func talosScreenList() -> UnsafeMutablePointer<CChar> { cString(ScreenRecorder.shared.list()) }

@_cdecl("talos_screen_start")
public func talosScreenStart(_ id: UInt32) -> UnsafeMutablePointer<CChar> { cString(ScreenRecorder.shared.start(id)) }

@_cdecl("talos_screen_recordings")
public func talosScreenRecordings() -> UnsafeMutablePointer<CChar> { cString(ScreenRecorder.shared.recordings()) }

@_cdecl("talos_screen_stop")
public func talosScreenStop() -> UnsafeMutablePointer<CChar> { cString(ScreenRecorder.shared.stop()) }

private func recordingsDir() -> URL {
  FileManager.default.urls(for: .moviesDirectory, in: .userDomainMask)[0].appendingPathComponent("Talos").standardizedFileURL
}
/// Only files inside ~/Movies/Talos may be thumbnailed, revealed or trashed from the app.
private func inRecordings(_ path: String) -> URL? {
  let u = URL(fileURLWithPath: path).standardizedFileURL
  return u.path.hasPrefix(recordingsDir().path + "/") ? u : nil
}

@_cdecl("talos_screen_thumb")
public func talosScreenThumb(_ path: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar> {
  guard let u = inRecordings(String(cString: path)) else { return cString("") }
  let gen = AVAssetImageGenerator(asset: AVURLAsset(url: u))
  gen.appliesPreferredTrackTransform = true
  gen.maximumSize = CGSize(width: 640, height: 400)
  guard let cg = try? gen.copyCGImage(at: CMTime(seconds: 1, preferredTimescale: 600), actualTime: nil)
    ?? (try? gen.copyCGImage(at: .zero, actualTime: nil)) else { return cString("") }
  let rep = NSBitmapImageRep(cgImage: cg)
  guard let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.72]) else { return cString("") }
  return cString("data:image/jpeg;base64," + jpg.base64EncodedString())
}

@_cdecl("talos_screen_reveal")
public func talosScreenReveal(_ path: UnsafePointer<CChar>) {
  let p = String(cString: path)
  onMain {
    if let u = inRecordings(p) { NSWorkspace.shared.activateFileViewerSelecting([u]) }
    else { NSWorkspace.shared.open(recordingsDir()) }
  }
}

@_cdecl("talos_screen_trash")
public func talosScreenTrash(_ path: UnsafePointer<CChar>) -> Bool {
  guard let u = inRecordings(String(cString: path)) else { return false }
  return (try? FileManager.default.trashItem(at: u, resultingItemURL: nil)) != nil
}
