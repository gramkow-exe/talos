// Native audio recorder for audio notes. WebKit's getUserMedia always opens the system default input first
// (to learn device names), and when that is a Bluetooth headset macOS flips the headset into call mode:
// the recording turns muffled and everything else you hear goes quiet and thin. Here we open exactly one
// device, the Mac's own mic by default, and never touch a Bluetooth mic unless the user picks it.
import AVFoundation
import CoreAudio

final class AudioRecorder: NSObject, AVCaptureFileOutputRecordingDelegate {
  static let shared = AudioRecorder()
  private let lock = NSLock()
  private var session: AVCaptureSession?
  private var output: AVCaptureAudioFileOutput?
  private var url: URL?
  private var finished: DispatchSemaphore?
  private var system: SystemAudio?
  /// why the computer's sound isn't being recorded ("" when it is, or wasn't asked for)
  private(set) var systemNote = ""
  private var startedAt = Date()

  private func devices() -> [AVCaptureDevice] {
    AVCaptureDevice.DiscoverySession(deviceTypes: [.builtInMicrophone, .externalUnknown], mediaType: .audio, position: .unspecified).devices
  }

  private static func transport(_ uid: String) -> UInt32 {
    var cfUID = uid as CFString
    var dev = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyTranslateUIDToDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    let st = withUnsafeMutablePointer(to: &cfUID) { p in
      AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, UInt32(MemoryLayout<CFString>.size), p, &size, &dev)
    }
    guard st == noErr, dev != 0 else { return 0 }
    var t: UInt32 = 0
    var tsize = UInt32(MemoryLayout<UInt32>.size)
    var taddr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyTransportType, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    AudioObjectGetPropertyData(dev, &taddr, 0, nil, &tsize, &t)
    return t
  }

  private static func isBluetooth(_ d: AVCaptureDevice) -> Bool {
    let t = transport(d.uniqueID)
    return t == kAudioDeviceTransportTypeBluetooth || t == kAudioDeviceTransportTypeBluetoothLE
  }

  private static func isBuiltIn(_ d: AVCaptureDevice) -> Bool {
    d.deviceType == .builtInMicrophone || transport(d.uniqueID) == kAudioDeviceTransportTypeBuiltIn
  }

  func list() -> String {
    let arr: [[String: Any]] = devices().map { ["id": $0.uniqueID, "name": $0.localizedName, "bluetooth": Self.isBluetooth($0), "builtin": Self.isBuiltIn($0)] }
    let data = (try? JSONSerialization.data(withJSONObject: arr)) ?? Data("[]".utf8)
    return String(data: data, encoding: .utf8) ?? "[]"
  }

  /// `preferred` is a device id or "" for auto (the Mac's mic, else any non-Bluetooth mic, else whatever exists).
  /// Returns "" on success, otherwise a message for the user. Call off the main thread.
  func start(_ preferred: String, withSystem: Bool) -> String {
    lock.lock(); defer { lock.unlock() }
    if session != nil { return "" }
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .denied, .restricted:
      return "Sem acesso ao microfone. Permita em Ajustes do Sistema › Privacidade e Segurança › Microfone."
    case .notDetermined:
      let sem = DispatchSemaphore(value: 0); var ok = false
      AVCaptureDevice.requestAccess(for: .audio) { ok = $0; sem.signal() }
      sem.wait()
      if !ok { return "Sem acesso ao microfone." }
    default: break
    }
    let all = devices()
    guard let dev = all.first(where: { $0.uniqueID == preferred }) ?? all.first(where: Self.isBuiltIn) ?? all.first(where: { !Self.isBluetooth($0) }) ?? all.first
    else { return "Nenhum microfone encontrado." }

    let s = AVCaptureSession()
    guard let input = try? AVCaptureDeviceInput(device: dev), s.canAddInput(input) else { return "Não consegui abrir o microfone \(dev.localizedName)." }
    s.addInput(input)
    let out = AVCaptureAudioFileOutput()
    out.audioSettings = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 96000]
    guard s.canAddOutput(out) else { return "Não consegui gravar." }
    s.addOutput(out)
    s.startRunning()
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("talos-rec-\(Int(Date().timeIntervalSince1970 * 1000)).m4a")
    out.startRecording(to: file, outputFileType: .m4a, recordingDelegate: self)
    session = s; output = out; url = file; startedAt = Date()
    systemNote = ""
    if withSystem {
      let sys = SystemAudio()
      let note = sys.start(to: file.deletingPathExtension().appendingPathExtension("system.m4a"))
      if note.isEmpty { system = sys } else { systemNote = note }
    }
    return ""
  }

  func pause(_ on: Bool) {
    lock.lock(); defer { lock.unlock() }
    guard let output else { return }
    if on { output.pauseRecording() } else { output.resumeRecording() }
    system?.pause(on)
  }

  /// 0…1 loudness for the recorder's waveform.
  func level() -> Float {
    guard let ch = output?.connections.first?.audioChannels.first else { return 0 }
    let db = ch.averagePowerLevel // -∞ … 0 dB
    return max(0, min(1, (db + 55) / 55))
  }

  func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo outputFileURL: URL, from connections: [AVCaptureConnection], error: Error?) {
    finished?.signal()
  }

  /// Stops and returns the file path ("" if nothing was recording). `keep` false deletes the file. Call off-main.
  func stop(keep: Bool) -> String {
    lock.lock(); defer { lock.unlock() }
    guard let session, let output, let url else { return "" }
    let sem = DispatchSemaphore(value: 0)
    finished = sem
    output.stopRecording()
    _ = sem.wait(timeout: .now() + 10)
    session.stopRunning()
    let sysFile = system?.stop()
    // a screen recording running alongside is stopped here so it can get this recording's sound
    let screenStart = ScreenRecorder.shared.startedAt
    let video = keep && ScreenRecorder.shared.isActive ? ScreenRecorder.shared.stop() : ""
    self.session = nil; self.output = nil; self.url = nil; finished = nil; system = nil
    if !keep {
      try? FileManager.default.removeItem(at: url)
      if let sysFile { try? FileManager.default.removeItem(at: sysFile) }
      return ""
    }
    var final = url
    if let sysFile {
      let mixed = url.deletingPathExtension().appendingPathExtension("mix.m4a")
      let ok = mixAudio(mic: url, system: sysFile, to: mixed)
      try? FileManager.default.removeItem(at: sysFile)
      if ok { try? FileManager.default.removeItem(at: url); final = mixed }
    }
    if !video.isEmpty {
      // pauses are not mirrored in the video; the offset lines up a screen recording started mid-way
      let skip = screenStart.map { $0.timeIntervalSince(startedAt) } ?? 0
      _ = muxAudio(video: URL(fileURLWithPath: video), audio: final, skip: skip)
      ScreenRecorder.shared.lastPath = video
    }
    return final.path
  }

  /// Which device `start` would use right now (shown in the recorder menu).
  func current() -> String {
    (output?.connections.first?.inputPorts.first?.input as? AVCaptureDeviceInput)?.device.uniqueID ?? ""
  }
}

@_cdecl("talos_mic_list")
public func talosMicList() -> UnsafeMutablePointer<CChar> { cString(AudioRecorder.shared.list()) }

@_cdecl("talos_mic_start")
public func talosMicStart(_ id: UnsafePointer<CChar>, _ system: Bool) -> UnsafeMutablePointer<CChar> { cString(AudioRecorder.shared.start(String(cString: id), withSystem: system)) }

@_cdecl("talos_mic_system_note")
public func talosMicSystemNote() -> UnsafeMutablePointer<CChar> { cString(AudioRecorder.shared.systemNote) }

@_cdecl("talos_mic_pause")
public func talosMicPause(_ on: Bool) { AudioRecorder.shared.pause(on) }

@_cdecl("talos_mic_level")
public func talosMicLevel() -> Float { AudioRecorder.shared.level() }

@_cdecl("talos_mic_current")
public func talosMicCurrent() -> UnsafeMutablePointer<CChar> { cString(AudioRecorder.shared.current()) }

@_cdecl("talos_mic_stop")
public func talosMicStop(_ keep: Bool) -> UnsafeMutablePointer<CChar> { cString(AudioRecorder.shared.stop(keep: keep)) }

// MARK: - Keep the Mac's mic as the default input
// When a Bluetooth headset connects, macOS makes its mic the default input. Any app that then opens the
// default input (a browser call, Claude's voice mode…) flips the headset into call mode: the sound you
// hear goes muffled and mono. While this is on, the default input goes back to the Mac's own mic
// whenever a Bluetooth one takes over; the headset stays the output.
final class MicGuard {
  static let shared = MicGuard()
  private var on = false
  private var installed = false
  private let sys = AudioObjectID(kAudioObjectSystemObject)

  func set(_ value: Bool) {
    DispatchQueue.main.async {
      self.on = value
      if value { self.install(); self.enforce() }
    }
  }

  private func install() {
    guard !installed else { return }
    installed = true
    for sel in [kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDevices] {
      var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
      // a new headset can take a moment to settle before macOS picks it as the input
      AudioObjectAddPropertyListenerBlock(sys, &addr, .main) { [weak self] _, _ in
        self?.enforce()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self?.enforce() }
      }
    }
  }

  private func get<T>(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ zero: T) -> T {
    var v = zero
    var size = UInt32(MemoryLayout<T>.size)
    var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    AudioObjectGetPropertyData(obj, &addr, 0, nil, &size, &v)
    return v
  }

  private func transport(_ d: AudioDeviceID) -> UInt32 { get(d, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, UInt32(0)) }

  private func hasInput(_ d: AudioDeviceID) -> Bool {
    var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    return AudioObjectGetPropertyDataSize(d, &addr, 0, nil, &size) == noErr && size > 0
  }

  private func devices() -> [AudioDeviceID] {
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(sys, &addr, 0, nil, &size) == noErr else { return [] }
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(sys, &addr, 0, nil, &size, &ids) == noErr else { return [] }
    return ids
  }

  private func enforce() {
    guard on else { return }
    let cur = get(sys, kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyScopeGlobal, AudioDeviceID(0))
    let t = transport(cur)
    guard cur != 0, t == kAudioDeviceTransportTypeBluetooth || t == kAudioDeviceTransportTypeBluetoothLE else { return }
    guard var mac = devices().first(where: { transport($0) == kAudioDeviceTransportTypeBuiltIn && hasInput($0) }) else { return }
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultInputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    AudioObjectSetPropertyData(sys, &addr, 0, nil, UInt32(MemoryLayout<AudioDeviceID>.size), &mac)
  }
}

@_cdecl("talos_keep_mac_mic")
public func talosKeepMacMic(_ on: Bool) { MicGuard.shared.set(on) }
