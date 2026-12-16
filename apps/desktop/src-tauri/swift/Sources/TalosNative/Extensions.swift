// Native side of the optional extensions (Ajustes → Extensões):
//  • Ilha      – a Dynamic-Island-style overlay around the notch (windows styled here, UI in React)
//  • Teclado   – mechanical keyboard sounds from real recordings (Resources/sounds, see CREDITS.md)
//  • Música    – now playing from Apple Music / Spotify (AppleScript + distributed notifications), plus the
//                system now-playing and the YouTube Music tab (MediaSources.swift)
// plus the window chrome helpers the main window needs (title-bar double click, traffic-light frame).
import AppKit
import AVFoundation
import AudioToolbox
import CoreAudio
import ApplicationServices

// MARK: - Bridge helpers

public typealias TalosCallback = @convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>) -> Void
private var talosCallback: TalosCallback?

/// Rust registers one callback; Swift pushes events through it ("music", "hover", "volume"…).
@_cdecl("talos_set_callback")
public func talosSetCallback(_ cb: TalosCallback) { talosCallback = cb }

func talosEmit(_ kind: String, _ payload: String) {
  guard let cb = talosCallback else { return }
  kind.withCString { k in payload.withCString { p in cb(k, p) } }
}

/// Runs AppKit work on the main thread whether we are called from it (sync Tauri commands) or not.
@discardableResult
func onMain<T>(_ work: () -> T) -> T {
  if Thread.isMainThread { return work() }
  return DispatchQueue.main.sync(execute: work)
}

func cString(_ s: String) -> UnsafeMutablePointer<CChar> { strdup(s)! }

func window(_ ptr: UnsafeMutableRawPointer) -> NSWindow { Unmanaged<NSWindow>.fromOpaque(ptr).takeUnretainedValue() }

// MARK: - Main window chrome

/// Double click on the (custom) title bar: honour System Settings → Desktop & Dock → "Double-click a window's title bar to…".
@_cdecl("talos_titlebar_double_click")
public func talosTitlebarDoubleClick(_ ptr: UnsafeMutableRawPointer) {
  onMain {
    let w = window(ptr)
    let action = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick")
      ?? (UserDefaults.standard.bool(forKey: "AppleMiniaturizeOnDoubleClick") ? "Minimize" : "Maximize")
    switch action {
    case "Minimize": w.miniaturize(nil)
    case "None": break
    default: w.zoom(nil) // "Maximize" / "Fill": fill the screen, double click again to restore
    }
  }
}

/// Frame of the traffic lights in web (top-left origin) points: [minX, maxX, midY, visible].
@_cdecl("talos_traffic_lights_frame")
public func talosTrafficLightsFrame(_ ptr: UnsafeMutableRawPointer, _ out: UnsafeMutablePointer<Double>) {
  onMain {
    let w = window(ptr)
    guard let close = w.standardWindowButton(.closeButton), let zoom = w.standardWindowButton(.zoomButton) else {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0; return
    }
    let c = close.convert(close.bounds, to: nil)
    let z = zoom.convert(zoom.bounds, to: nil)
    let h = w.contentView?.bounds.height ?? w.frame.height
    out[0] = Double(c.minX)
    out[1] = Double(z.maxX)
    out[2] = Double(h - c.midY)
    out[3] = (close.isHidden || w.styleMask.contains(.fullScreen)) ? 0 : 1
  }
}

// MARK: - Extension windows

/// kind: 0 island (above the menu bar), 1 wallpaper (desktop level, click-through), 2 desktop widget,
/// 3 floating mini player, 4 mini player at normal level.
@_cdecl("talos_style_ext_window")
public func talosStyleExtWindow(_ ptr: UnsafeMutableRawPointer, _ kind: Int) {
  onMain {
    let w = window(ptr)
    w.isOpaque = false
    w.backgroundColor = .clear
    w.ignoresMouseEvents = false
    switch kind {
    case 0:
      talosMakePanel(ptr)
      w.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.mainMenuWindow)) + 3)
      w.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
      w.isMovableByWindowBackground = false
      w.hasShadow = false
    case 1:
      w.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)))
      w.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
      w.ignoresMouseEvents = true
      w.hasShadow = false
      if let s = NSScreen.screens.first { w.setFrame(s.frame, display: true) }
    case 2:
      w.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)
      w.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
      w.hasShadow = true
    case 3:
      talosMakePanel(ptr)
      w.level = .floating
      w.hasShadow = true
    default:
      talosMakePanel(ptr)
      w.level = .normal
      w.collectionBehavior = [.canJoinAllSpaces, .ignoresCycle]
      w.hasShadow = true
    }
    w.orderFrontRegardless()
  }
}

private func islandScreen() -> NSScreen? {
  NSScreen.screens.first(where: { $0.safeAreaInsets.top > 0 }) ?? NSScreen.screens.first
}

/// [hasNotch, notchWidth, notchHeight (or menu bar height), screenWidth]
@_cdecl("talos_notch_info")
public func talosNotchInfo(_ out: UnsafeMutablePointer<Double>) {
  onMain {
    guard let s = islandScreen() else { out[0] = 0; out[1] = 0; out[2] = 24; out[3] = 0; return }
    if s.safeAreaInsets.top > 0 {
      out[0] = 1
      if let l = s.auxiliaryTopLeftArea, let r = s.auxiliaryTopRightArea {
        out[1] = Double(s.frame.width - l.width - r.width)
      } else { out[1] = 200 }
      out[2] = Double(s.safeAreaInsets.top)
    } else {
      out[0] = 0; out[1] = 0
      let bar = s.frame.maxY - s.visibleFrame.maxY
      out[2] = Double(bar > 0 ? bar : 24)
    }
    out[3] = Double(s.frame.width)
  }
}

/// Sizes the island window, anchored to the top centre of the notch screen.
@_cdecl("talos_island_frame")
public func talosIslandFrame(_ ptr: UnsafeMutableRawPointer, _ width: Double, _ height: Double) {
  onMain {
    guard let s = islandScreen() else { return }
    let w = window(ptr)
    let f = NSRect(x: s.frame.midX - width / 2, y: s.frame.maxY - height, width: width, height: height)
    w.setFrame(f, display: true)
    w.orderFrontRegardless()
  }
}

// Hover tracking that works even when Talos is not the active app (WKWebView only tracks the key window).
private struct Tracked { let label: String; weak var window: NSWindow?; var inside: Bool }
private var tracked: [ObjectIdentifier: Tracked] = [:]
private var hoverMonitors: [Any] = []

private func checkHover() {
  let p = NSEvent.mouseLocation
  for (k, var t) in tracked {
    guard let w = t.window, w.isVisible else { continue }
    let inside = NSMouseInRect(p, w.frame, false)
    if inside != t.inside {
      t.inside = inside
      tracked[k] = t
      talosEmit("hover", "\(t.label):\(inside ? 1 : 0)")
    }
  }
}

@_cdecl("talos_track_hover")
public func talosTrackHover(_ ptr: UnsafeMutableRawPointer, _ label: UnsafePointer<CChar>, _ on: Bool) {
  let name = String(cString: label)
  onMain {
    let w = window(ptr)
    let id = ObjectIdentifier(w)
    if on { tracked[id] = Tracked(label: name, window: w, inside: false) } else { tracked.removeValue(forKey: id) }
    if tracked.isEmpty {
      hoverMonitors.forEach { NSEvent.removeMonitor($0) }
      hoverMonitors = []
    } else if hoverMonitors.isEmpty {
      let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged]
      if let g = NSEvent.addGlobalMonitorForEvents(matching: mask, handler: { _ in checkHover() }) { hoverMonitors.append(g) }
      if let l = NSEvent.addLocalMonitorForEvents(matching: mask, handler: { e in checkHover(); return e }) { hoverMonitors.append(l) }
    }
  }
}

// MARK: - System volume (island HUD)

private var volumeDevice: AudioObjectID = 0
private var volumeObserving = false
private var volumeAddr = AudioObjectPropertyAddress(mSelector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
private var muteAddr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyMute, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
private var defaultAddr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
private let volumeBlock: AudioObjectPropertyListenerBlock = { _, _ in reportVolume() }
private let deviceBlock: AudioObjectPropertyListenerBlock = { _, _ in attachVolume() }

private func defaultOutput() -> AudioObjectID {
  var id = AudioObjectID(0); var size = UInt32(MemoryLayout<AudioObjectID>.size)
  AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &defaultAddr, 0, nil, &size, &id)
  return id
}

private func reportVolume() {
  var v = Float32(0); var size = UInt32(MemoryLayout<Float32>.size)
  AudioObjectGetPropertyData(volumeDevice, &volumeAddr, 0, nil, &size, &v)
  var m = UInt32(0); var ms = UInt32(MemoryLayout<UInt32>.size)
  AudioObjectGetPropertyData(volumeDevice, &muteAddr, 0, nil, &ms, &m)
  talosEmit("volume", String(format: "%.3f", m != 0 ? 0 : v))
}

private func attachVolume() {
  if volumeDevice != 0 {
    AudioObjectRemovePropertyListenerBlock(volumeDevice, &volumeAddr, DispatchQueue.main, volumeBlock)
    AudioObjectRemovePropertyListenerBlock(volumeDevice, &muteAddr, DispatchQueue.main, volumeBlock)
  }
  volumeDevice = defaultOutput()
  AudioObjectAddPropertyListenerBlock(volumeDevice, &volumeAddr, DispatchQueue.main, volumeBlock)
  AudioObjectAddPropertyListenerBlock(volumeDevice, &muteAddr, DispatchQueue.main, volumeBlock)
}

@_cdecl("talos_volume_observe")
public func talosVolumeObserve(_ on: Bool) {
  onMain {
    if on == volumeObserving { return }
    volumeObserving = on
    if on {
      attachVolume()
      AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &defaultAddr, DispatchQueue.main, deviceBlock)
    } else {
      AudioObjectRemovePropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &defaultAddr, DispatchQueue.main, deviceBlock)
      if volumeDevice != 0 {
        AudioObjectRemovePropertyListenerBlock(volumeDevice, &volumeAddr, DispatchQueue.main, volumeBlock)
        AudioObjectRemovePropertyListenerBlock(volumeDevice, &muteAddr, DispatchQueue.main, volumeBlock)
      }
      volumeDevice = 0
    }
  }
}

// MARK: - Teclado (keyboard sounds)

private struct SwitchPreset {
  let body: Double      // resonance of the case/plate (Hz)
  let decay: Double     // how long the body rings (s)
  let click: Double     // loudness of the bottom-out transient
  let bright: Double    // 0 muffled … 1 bright
  let tick: Double      // click-jacket tick (clicky switches)
  let tickHz: Double
  let lowpass: Double   // final low-pass (Hz)
  let rattle: Double    // stabiliser rattle on big keys
}

// Mouse clicks and scroll ticks are still synthesised; keys play the recorded packs.
private let pointerVoice = SwitchPreset(body: 185, decay: 0.034, click: 0.55, bright: 0.30, tick: 0, tickHz: 0, lowpass: 4200, rattle: 0)
private let packIds: Set<String> = ["creme", "preto", "vermelho", "marrom", "azul", "panda", "topre", "macbook", "maquina"]

private enum KeyKind: String, CaseIterable { case normal, space, enter, delete, modifier, mouse, scroll }

final class Clack {
  static let shared = Clack()
  private let engine = AVAudioEngine()
  private var players: [AVAudioPlayerNode] = []
  private var nextPlayer = 0
  private var speeds: [AVAudioUnitVarispeed] = []
  private let format = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 1)!
  private let stereo = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2)!
  private var pointer: [String: [AVAudioPCMBuffer]] = [:]
  private var banks: [String: [String: [AVAudioPCMBuffer]]] = [:]
  private var pressedModifiers = Set<UInt16>()
  private var scrollAcc = 0.0
  private var unsaved = 0
  private var observer: NSObjectProtocol?

  var enabled = false
  var paused = false
  var preset = "creme"
  var volume: Float = 0.6
  var upSounds = true, randomPitch = true, spatial = true, modifiers = true, functionKeys = true, mouse = false, scroll = false, scrollHaptic = true

  init() {
    for _ in 0..<16 {
      let p = AVAudioPlayerNode(), v = AVAudioUnitVarispeed()
      engine.attach(p); engine.attach(v)
      engine.connect(p, to: v, format: stereo)
      engine.connect(v, to: engine.mainMixerNode, format: stereo)
      players.append(p); speeds.append(v)
    }
    observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
      guard let self, self.enabled else { return }
      self.startEngine()
    }
  }

  // ── synthesis ───────────────────────────────────────
  private func synth(_ p: SwitchPreset, _ kind: KeyKind, up: Bool, pitch: Double) -> AVAudioPCMBuffer {
    let sr = 44100.0
    let dur: Double = kind == .scroll ? 0.012 : kind == .mouse ? 0.03 : up ? 0.06 : kind == .space ? 0.16 : 0.11
    let n = Int(sr * dur)
    let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n))!
    buf.frameLength = AVAudioFrameCount(n)
    let out = buf.floatChannelData![0]
    let kindPitch: Double = [KeyKind.space: 0.68, .enter: 0.84, .delete: 0.9, .modifier: 1.08, .mouse: 6.5, .scroll: 9][kind] ?? 1
    let f = p.body * pitch * kindPitch * (up ? 1.35 : 1)
    let decay = kind == .mouse ? 0.004 : kind == .scroll ? 0.002 : p.decay * (kind == .space ? 1.5 : 1) * (up ? 0.6 : 1)
    let cutoff = 1200 + p.bright * 9000
    let a = exp(-2 * Double.pi * cutoff / sr)
    var lp = 0.0
    let gain: Double = up ? 0.42 : kind == .modifier ? 0.6 : kind == .scroll ? 0.22 : kind == .mouse ? 0.5 : kind == .space || kind == .enter ? 1.1 : 1
    var peak = 0.0
    var samples = [Double](repeating: 0, count: n)
    for i in 0..<n {
      let t = Double(i) / sr
      let noise = Double.random(in: -1...1)
      lp = (1 - a) * noise + a * lp
      let hp = noise - lp
      let texture = p.bright * hp + (1 - p.bright) * lp * 2.2
      var s = texture * exp(-t / 0.0011) * p.click * (up ? 0.6 : 1)
      let attack = min(1, t / 0.0007)
      s += attack * (sin(2 * .pi * f * t) * exp(-t / decay) * 0.62 + sin(2 * .pi * f * 2.71 * t) * exp(-t / (decay * 0.45)) * 0.24)
      if p.tick > 0, !up, kind != .mouse, kind != .scroll {
        let tt = t - 0.0042
        if tt > 0 { s += (hp * exp(-tt / 0.0005) + sin(2 * .pi * p.tickHz * pitch * tt) * exp(-tt / 0.0022) * 0.6) * p.tick }
      }
      if (kind == .space || kind == .enter || kind == .delete), p.rattle > 0, !up {
        let tr = t - 0.009
        if tr > 0 { s += texture * exp(-tr / 0.0014) * p.rattle * 0.7 + sin(2 * .pi * f * 1.6 * tr) * exp(-tr / (decay * 0.5)) * p.rattle * 0.3 }
      }
      samples[i] = s
      peak = max(peak, abs(s))
    }
    // gentle low-pass and normalisation; fade the tail so buffers never click
    let b = exp(-2 * Double.pi * p.lowpass / sr)
    var y = 0.0
    let fade = Int(sr * 0.004)
    for i in 0..<n {
      y = (1 - b) * samples[i] + b * y
      var v = y / max(peak, 0.0001) * 0.85 * gain
      if i > n - fade { v *= Double(n - i) / Double(fade) }
      out[i] = Float(v)
    }
    return buf
  }

  // A pack is Resources/sounds/<id>/{press,release}/<KIND>[_Rn].wav, KIND = GENERIC/SPACE/ENTER/BACKSPACE/MODIFIER.
  private static func soundsDir() -> URL? {
    let fm = FileManager.default
    var dirs: [URL] = []
    if let r = Bundle.main.resourceURL { dirs.append(r.appendingPathComponent("sounds")) }
    if let e = Bundle.main.executableURL?.deletingLastPathComponent() { dirs.append(e.appendingPathComponent("sounds")) }
    return dirs.first { fm.fileExists(atPath: $0.path) }
  }

  private func load(_ url: URL) -> AVAudioPCMBuffer? {
    guard let f = try? AVAudioFile(forReading: url), f.length > 0,
          let src = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)),
          (try? f.read(into: src)) != nil, let ch = src.floatChannelData else { return nil }
    // mono-ise and resample (nearest) to 44.1 kHz if needed, then drop the leading silence
    let n = Int(src.frameLength), chans = Int(src.format.channelCount)
    let ratio = src.format.sampleRate / 44100
    let outN = Int(Double(n) / ratio)
    var mono = [Float](repeating: 0, count: outN)
    for i in 0..<outN {
      let j = min(n - 1, Int(Double(i) * ratio))
      var v: Float = 0
      for c in 0..<chans { v += ch[c][j] }
      mono[i] = v / Float(chans)
    }
    let peak = mono.reduce(0) { max($0, abs($1)) }
    guard peak > 0 else { return nil }
    let first = mono.firstIndex { abs($0) > peak * 0.04 } ?? 0
    let start = max(0, first - 22) // keep ~0.5 ms before the attack
    let len = outN - start
    guard len > 0, let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(len)) else { return nil }
    buf.frameLength = AVAudioFrameCount(len)
    let out = buf.floatChannelData![0]
    let fade = min(len, 220)
    for i in 0..<len {
      var v = mono[start + i]
      if i >= len - fade { v *= Float(len - i) / Float(fade) }
      out[i] = v
    }
    return buf
  }

  private static let fileKind: [KeyKind: String] = [.normal: "GENERIC", .space: "SPACE", .enter: "ENTER", .delete: "BACKSPACE", .modifier: "MODIFIER"]

  private func bank(_ name: String) -> [String: [AVAudioPCMBuffer]] {
    if let b = banks[name] { return b }
    var b: [String: [AVAudioPCMBuffer]] = [:]
    if let dir = Clack.soundsDir()?.appendingPathComponent(name) {
      for (sub, dir2) in [("down", "press"), ("up", "release")] {
        let folder = dir.appendingPathComponent(dir2)
        let files = ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).filter { $0.hasSuffix(".wav") }.sorted()
        for (kind, prefix) in Clack.fileKind {
          let bufs = files.filter { $0 == "\(prefix).wav" || $0.hasPrefix("\(prefix)_") }.compactMap { load(folder.appendingPathComponent($0)) }
          if !bufs.isEmpty { b["\(sub).\(kind.rawValue)"] = bufs }
        }
      }
      // one loudness for every pack: the loudest press take sits at 0.9
      let peak = b.filter { $0.key.hasPrefix("down.") }.values.joined().reduce(Float(0)) { acc, buf in
        let d = buf.floatChannelData![0]; var m = acc
        for i in 0..<Int(buf.frameLength) { m = max(m, abs(d[i])) }
        return m
      }
      if peak > 0 {
        let g = 0.9 / peak
        for buf in b.values.joined() { let d = buf.floatChannelData![0]; for i in 0..<Int(buf.frameLength) { d[i] *= g } }
      }
    }
    banks[name] = b
    return b
  }

  private func pointerBank() -> [String: [AVAudioPCMBuffer]] {
    if !pointer.isEmpty { return pointer }
    for (key, kind, up) in [("down.mouse", KeyKind.mouse, false), ("up.mouse", .mouse, true), ("down.scroll", .scroll, false)] {
      pointer[key] = (0..<4).map { i in synth(pointerVoice, kind, up: up, pitch: i == 0 ? 1 : Double.random(in: 0.93...1.07)) }
    }
    return pointer
  }

  /// Looks the sound up, falling back to the generic take (modifiers a bit softer).
  private func takes(_ key: String, _ name: String) -> ([AVAudioPCMBuffer], Float)? {
    if key.hasSuffix(".mouse") || key.hasSuffix(".scroll") { return pointerBank()[key].map { ($0, 1) } }
    let b = bank(name)
    if let t = b[key] { return (t, 1) }
    let side = key.split(separator: ".").first.map(String.init) ?? "down"
    if let t = b["\(side).normal"] { return (t, key.hasSuffix("modifier") ? 0.7 : 1) }
    return nil
  }

  /// Mono take → stereo with level and arrival-time differences (ILD + ITD), so a key on the left
  /// really sounds on the left in headphones.
  private func spatialise(_ mono: AVAudioPCMBuffer, pan: Float, gain: Float) -> AVAudioPCMBuffer? {
    let n = Int(mono.frameLength)
    let p = max(-1, min(1, pan))
    let itd = Int(abs(p) * 0.00065 * 44100) // up to ~0.65 ms, the width of a head
    guard let out = AVAudioPCMBuffer(pcmFormat: stereo, frameCapacity: AVAudioFrameCount(n + itd)) else { return nil }
    out.frameLength = AVAudioFrameCount(n + itd)
    let src = mono.floatChannelData![0], l = out.floatChannelData![0], r = out.floatChannelData![1]
    let angle = Double(p + 1) * .pi / 4
    let gl = Float(cos(angle)) * 1.41 * gain, gr = Float(sin(angle)) * 1.41 * gain
    let dl = p > 0 ? itd : 0, dr = p < 0 ? itd : 0
    for i in 0..<(n + itd) { l[i] = 0; r[i] = 0 }
    for i in 0..<n { l[i + dl] = src[i] * gl; r[i + dr] = src[i] * gr }
    return out
  }

  // ── playback ────────────────────────────────────────
  private func startEngine() {
    if !engine.isRunning {
      // Don't touch the device's I/O buffer size: it is shared by every app on that device, and a small one on a
      // Bluetooth headset made the whole Mac go silent.
      engine.prepare()
      do { try engine.start(); lastError = "" } catch { lastError = "engine: \(error.localizedDescription)"; NSLog("Talos clack: \(lastError)") }
    }
    engine.mainMixerNode.outputVolume = volume
    writeDebug()
  }

  private var lastError = ""
  private var played = 0
  /// State of the sound engine in UserDefaults (talos.clack.debug), to diagnose "no sound" from outside the app.
  private func writeDebug() {
    let b = banks[preset]
    let info: [String: Any] = [
      "enabled": enabled, "paused": paused, "running": engine.isRunning, "preset": preset, "volume": volume,
      "sounds": Clack.soundsDir()?.path ?? "none", "takes": b?.values.reduce(0) { $0 + $1.count } ?? -1,
      "played": played, "error": lastError, "output": engine.outputNode.outputFormat(forBus: 0).description,
    ]
    UserDefaults.standard.set(info, forKey: "talos.clack.debug")
  }

  private func play(_ key: String, pan: Float = 0, presetName: String? = nil) {
    if !engine.isRunning { startEngine() } // e.g. stopped by a device change (Bluetooth headset switching modes)
    guard engine.isRunning else { return }
    guard let (arr, gain) = takes(key, presetName ?? preset), !arr.isEmpty else { lastError = "no take for \(key)"; writeDebug(); return }
    guard let buf = spatialise(arr.randomElement()!, pan: spatial ? pan : 0, gain: gain) else { return }
    played += 1
    if played % 25 == 1 { writeDebug() }
    let i = nextPlayer
    nextPlayer = (nextPlayer + 1) % players.count
    speeds[i].rate = randomPitch ? Float.random(in: 0.96...1.04) : 1
    let p = players[i]
    p.scheduleBuffer(buf, at: nil, options: .interrupts, completionHandler: nil)
    if !p.isPlaying { p.play() }
  }

  func preview(_ name: String) {
    startEngine()
    _ = bank(name)
    let seq: [(String, Float)] = [("normal", -0.8), ("normal", -0.4), ("normal", 0), ("space", 0), ("normal", 0.4), ("normal", 0.7), ("enter", 0.9)]
    for (i, (k, pan)) in seq.enumerated() {
      DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * 0.13) {
        self.play("down.\(k)", pan: pan, presetName: name)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.07) { if self.upSounds { self.play("up.\(k)", pan: pan, presetName: name) } }
      }
    }
    if !enabled { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if !self.enabled { self.engine.stop() } } }
  }

  // ── input ───────────────────────────────────────────
  private func kind(of code: UInt16) -> KeyKind {
    switch code {
    case 49: return .space
    case 36, 76: return .enter
    case 51, 117: return .delete
    default: return .normal
    }
  }

  private static let functionCodes: Set<UInt16> = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113]

  private func count() {
    let d = UserDefaults.standard
    let key = "talos.clack.\(Clack.day())"
    d.set(d.integer(forKey: key) + 1, forKey: key)
    d.set(d.integer(forKey: "talos.clack.total") + 1, forKey: "talos.clack.total")
  }

  static func day() -> String {
    let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; return f.string(from: Date())
  }

  private func handle(_ e: NSEvent) {
    guard enabled, !paused else { return }
    switch e.type {
    case .keyDown:
      if e.isARepeat { return }
      if !functionKeys && Clack.functionCodes.contains(e.keyCode) { return }
      play("down.\(kind(of: e.keyCode).rawValue)", pan: keyPan(e.keyCode))
      count()
    case .keyUp:
      if !upSounds { return }
      if !functionKeys && Clack.functionCodes.contains(e.keyCode) { return }
      play("up.\(kind(of: e.keyCode).rawValue)", pan: keyPan(e.keyCode))
    case .flagsChanged:
      guard modifiers, (54...63).contains(e.keyCode) else { return }
      if pressedModifiers.contains(e.keyCode) {
        pressedModifiers.remove(e.keyCode)
        if upSounds { play("up.modifier", pan: keyPan(e.keyCode)) }
      } else {
        pressedModifiers.insert(e.keyCode)
        play("down.modifier", pan: keyPan(e.keyCode))
      }
    case .leftMouseDown, .rightMouseDown:
      if mouse { play("down.mouse", pan: mousePan()) }
    case .leftMouseUp, .rightMouseUp:
      if mouse && upSounds { play("up.mouse", pan: mousePan()) }
    case .scrollWheel:
      guard scroll else { return }
      scrollAcc += Double(abs(e.scrollingDeltaY)) * (e.hasPreciseScrollingDeltas ? 1.0 : 12.0)
      if scrollAcc >= 26 {
        scrollAcc = 0
        play("down.scroll", pan: mousePan())
        if scrollHaptic { NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now) }
      }
    default: break
    }
  }

  private func mousePan() -> Float {
    guard let s = NSScreen.main else { return 0 }
    return Float((NSEvent.mouseLocation.x - s.frame.minX) / s.frame.width * 2 - 1)
  }

  // A listen-only CGEventTap sees every keystroke in every app (NSEvent's global monitor misses keys
  // unless Accessibility is trusted for this exact binary). Needs "Input Monitoring" in System Settings.
  private var tap: CFMachPort?
  private var tapSource: CFRunLoopSource?

  fileprivate func onTap(_ type: CGEventType, _ ev: CGEvent) {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
      return
    }
    if let e = NSEvent(cgEvent: ev) { handle(e) }
  }

  private func installMonitors() {
    if tap != nil { return }
    let types: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .scrollWheel]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
    let me = Unmanaged.passUnretained(self).toOpaque()
    guard let t = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask,
                                    callback: clackTapCallback, userInfo: me) else { return }
    tap = t
    tapSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, t, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), tapSource, .commonModes)
    CGEvent.tapEnable(tap: t, enable: true)
  }

  private func removeMonitors() {
    if let tap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
    if let tapSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), tapSource, .commonModes) }
    tap = nil; tapSource = nil
  }

  var listening: Bool { tap != nil }

  func configure(_ json: String) {
    guard let data = json.data(using: .utf8), let c = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
    let wasEnabled = enabled
    enabled = c["enabled"] as? Bool ?? false
    paused = c["paused"] as? Bool ?? false
    preset = packIds.contains(c["preset"] as? String ?? "") ? c["preset"] as! String : "creme"
    volume = Float(c["volume"] as? Double ?? 0.6)
    upSounds = c["upSounds"] as? Bool ?? true
    randomPitch = c["randomPitch"] as? Bool ?? true
    spatial = c["spatial"] as? Bool ?? true
    modifiers = c["modifiers"] as? Bool ?? true
    functionKeys = c["functionKeys"] as? Bool ?? true
    mouse = c["mouse"] as? Bool ?? false
    scroll = c["scroll"] as? Bool ?? false
    scrollHaptic = c["scrollHaptic"] as? Bool ?? true
    if enabled {
      _ = bank(preset)
      startEngine()
      // Retried on every configure: the tap can only be created once Input Monitoring is granted.
      installMonitors()
    } else if wasEnabled {
      removeMonitors()
      engine.stop()
    }
  }
}

// Horizontal position of each key on an ANSI keyboard (-1 left … 1 right) for the spatial mix.
private let keyX: [UInt16: Float] = {
  let rows: [[UInt16]] = [
    [53, 122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111],
    [50, 18, 19, 20, 21, 23, 22, 26, 28, 25, 29, 27, 24, 51],
    [48, 12, 13, 14, 15, 17, 16, 32, 34, 31, 35, 33, 30, 42],
    [57, 0, 1, 2, 3, 5, 4, 38, 40, 37, 41, 39, 36],
    [56, 6, 7, 8, 9, 11, 45, 46, 43, 47, 44, 60],
    [63, 59, 58, 55, 49, 54, 61, 123, 125, 124, 126],
  ]
  var m: [UInt16: Float] = [:]
  for r in rows { for (i, k) in r.enumerated() { m[k] = Float(i) / Float(max(1, r.count - 1)) * 2 - 1 } }
  m[49] = 0
  return m
}()
private func keyPan(_ code: UInt16) -> Float { keyX[code] ?? 0.85 /* numpad & friends sit on the right */ }

private func clackTapCallback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
  if let refcon { Unmanaged<Clack>.fromOpaque(refcon).takeUnretainedValue().onTap(type, event) }
  return Unmanaged.passUnretained(event)
}

@_cdecl("talos_clack_configure")
public func talosClackConfigure(_ json: UnsafePointer<CChar>) {
  let s = String(cString: json)
  onMain { Clack.shared.configure(s) }
}

@_cdecl("talos_clack_preview")
public func talosClackPreview(_ preset: UnsafePointer<CChar>) {
  let s = String(cString: preset)
  onMain { Clack.shared.preview(s) }
}

/// {"today": n, "total": n, "week": [7 days oldest→today]}
@_cdecl("talos_clack_stats")
public func talosClackStats() -> UnsafeMutablePointer<CChar> {
  let d = UserDefaults.standard
  let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"
  let week = (0..<7).reversed().map { i -> Int in
    let day = Calendar.current.date(byAdding: .day, value: -i, to: Date())!
    return d.integer(forKey: "talos.clack.\(f.string(from: day))")
  }
  return cString("{\"today\":\(week.last ?? 0),\"total\":\(d.integer(forKey: "talos.clack.total")),\"week\":[\(week.map(String.init).joined(separator: ","))]}")
}

/// Keyboard sounds need Input Monitoring (listen-only event tap). prompt=true asks the system once.
@_cdecl("talos_ax_trusted")
public func talosAxTrusted(_ prompt: Bool) -> Bool {
  if CGPreflightListenEventAccess() { return true }
  if prompt { return CGRequestListenEventAccess() }
  return false
}

@_cdecl("talos_free")
public func talosFree(_ p: UnsafeMutablePointer<CChar>) { free(p) }

// MARK: - Música (now playing)

final class NowPlaying {
  static let shared = NowPlaying()
  let queue = DispatchQueue(label: "talos.music")
  private var observing = false
  private var tokens: [NSObjectProtocol] = []
  private var lastSource = "music"
  private var artKey = ""
  private var artData = ""
  private var favoritedWorks = true

  private func running(_ bundle: String) -> Bool { !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty }

  private func run(_ src: String) -> NSAppleEventDescriptor? {
    var err: NSDictionary?
    let r = NSAppleScript(source: src)?.executeAndReturnError(&err)
    return err == nil ? r : nil
  }

  private func musicScript(_ fav: String) -> String {
    """
    tell application "Music"
      set st to player state as text
      if st is "stopped" then return {"stopped"}
      set t to current track
      set fav to false
      try
        set fav to \(fav) of t
      end try
      set sh to false
      try
        set sh to shuffle enabled
      end try
      return {st, name of t, artist of t, album of t, duration of t, player position, persistent ID of t, fav, sh, ""}
    end tell
    """
  }

  private let spotifyScript = """
    tell application "Spotify"
      set st to player state as text
      if st is "stopped" then return {"stopped"}
      set t to current track
      return {st, name of t, artist of t, album of t, (duration of t) / 1000, player position, id of t, false, shuffling, artwork url of t}
    end tell
    """

  private func read(_ source: String) -> [String: Any]? {
    var d: NSAppleEventDescriptor?
    if source == "music" {
      d = run(musicScript(favoritedWorks ? "favorited" : "loved"))
      if d == nil && favoritedWorks { favoritedWorks = false; d = run(musicScript("loved")) }
    } else {
      d = run(spotifyScript)
    }
    guard let d, d.numberOfItems >= 1 else { return nil }
    let st = d.atIndex(1)?.stringValue ?? "stopped"
    if st == "stopped" || d.numberOfItems < 10 { return ["source": source, "state": "stopped"] }
    let id = d.atIndex(7)?.stringValue ?? ""
    let artUrl = d.atIndex(10)?.stringValue ?? ""
    return [
      "source": source,
      "state": st.contains("play") ? "playing" : "paused",
      "title": d.atIndex(2)?.stringValue ?? "",
      "artist": d.atIndex(3)?.stringValue ?? "",
      "album": d.atIndex(4)?.stringValue ?? "",
      "duration": d.atIndex(5)?.doubleValue ?? 0,
      "position": d.atIndex(6)?.doubleValue ?? 0,
      "id": id,
      "favorite": d.atIndex(8)?.booleanValue ?? false,
      "shuffle": d.atIndex(9)?.booleanValue ?? false,
      "artUrl": artUrl,
      "artKey": source + ":" + id,
    ]
  }

  func state() -> String {
    queue.sync {
      var found: [[String: Any]] = []
      if running("com.apple.Music"), let m = read("music") { found.append(m) }
      if running("com.spotify.client"), let s = read("spotify") { found.append(s) }
      if let x = systemState() { found.append(x) }
      let pick = found.first(where: { $0["state"] as? String == "playing" })
        ?? found.first(where: { $0["state"] as? String == "paused" })
        ?? ["state": "none"]
      if let src = pick["source"] as? String { lastSource = src }
      let data = (try? JSONSerialization.data(withJSONObject: pick)) ?? Data("{}".utf8)
      return String(data: data, encoding: .utf8) ?? "{}"
    }
  }

  /// Anything else that plays (browser tabs, QuickTime, Podcasts…) from the system now-playing; a
  /// YouTube Music tab is read straight from the page instead, which adds like and shuffle.
  private func systemState() -> [String: Any]? {
    SystemMedia.shared.start()
    guard let s = SystemMedia.shared.snapshot(), let title = s["title"] as? String, !title.isEmpty else { return nil }
    let bundle = s["bundle"] as? String ?? "", parent = s["parent"] as? String ?? ""
    if ["com.apple.Music", "com.spotify.client"].contains(bundle) { return nil }
    let browser = YTMusicTab.isBrowser(bundle) || YTMusicTab.isBrowser(parent)
    if browser, var y = YTMusicTab.read() { y["app"] = parent.isEmpty ? bundle : parent; return y }
    let playing = (s["playing"] as? Bool) ?? false
    let rate = (s["rate"] as? Double).flatMap { $0 > 0 ? $0 : nil } ?? 1
    var pos = (s["elapsed"] as? Double) ?? 0
    if playing, let ts = s["timestamp"] as? Double, ts > 0 { pos += (Date().timeIntervalSince1970 - ts) * rate }
    let dur = (s["duration"] as? Double) ?? 0
    var o: [String: Any] = [
      "source": "system",
      "state": playing ? "playing" : "paused",
      "title": title,
      "artist": s["artist"] as? String ?? "",
      "album": s["album"] as? String ?? "",
      "duration": dur,
      "position": dur > 0 ? min(pos, dur) : pos,
      "id": s["id"] as? String ?? "",
      "favorite": false,
      "shuffle": false,
      "artUrl": "",
      "artKey": "system:" + (s["artKey"] as? String ?? ""),
      "app": parent.isEmpty ? bundle : parent,
    ]
    if browser, let v = YTMusicTab.videoId() { o["ytVideo"] = v }
    if browser, let b = YTMusicTab.blocked { o["hint"] = "Para curtir e usar o aleatório do YouTube Music, ative Desenvolvedor → Permitir JavaScript de Apple Events no \(b)." }
    return o
  }

  /// Apple Music artwork as a data: URL (Spotify and YouTube Music give an https URL in the state instead;
  /// the system now-playing sends its cover through the helper).
  func artwork() -> String {
    queue.sync {
      if lastSource == "system" {
        let k = (SystemMedia.shared.snapshot()?["artKey"] as? String) ?? ""
        return k.isEmpty ? "" : SystemMedia.shared.artwork(for: k)
      }
      guard running("com.apple.Music") else { return "" }
      let idDesc = run("tell application \"Music\" to get persistent ID of current track")
      let key = "music:" + (idDesc?.stringValue ?? "")
      if key == artKey { return artData }
      var data = run("tell application \"Music\" to get raw data of artwork 1 of current track")?.data
      if data == nil || data!.isEmpty { data = run("tell application \"Music\" to get data of artwork 1 of current track")?.data }
      guard let bytes = data, !bytes.isEmpty else { artKey = key; artData = ""; return "" }
      // Downscale big covers: keeps the payload small for every window that shows it.
      var out = bytes
      var mime = bytes.starts(with: [0x89, 0x50]) ? "image/png" : "image/jpeg"
      if let img = NSImage(data: bytes), bytes.count > 400_000 {
        let size = NSSize(width: 800, height: 800)
        let r = NSImage(size: size)
        r.lockFocus(); img.draw(in: NSRect(origin: .zero, size: size)); r.unlockFocus()
        if let tiff = r.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.85]) {
          out = jpg; mime = "image/jpeg"
        }
      }
      artKey = key
      artData = "data:\(mime);base64," + out.base64EncodedString()
      return artData
    }
  }

  func command(_ cmd: String, _ arg: Double) {
    if cmd.hasPrefix("claude:") {
      // "claude:<mode>:<text>" from ⌥Espaço: text / voice / new.
      let rest = cmd.dropFirst("claude:".count)
      let mode = String(rest.prefix(while: { $0 != ":" }))
      let text = rest.contains(":") ? String(rest[rest.index(after: rest.firstIndex(of: ":")!)...]) : ""
      DispatchQueue.global(qos: .userInitiated).async { ClaudeWeb.open(mode: mode, query: text) }
      return
    }
    if cmd.hasPrefix("ytpl:") {
      // "ytpl:play:<playlist>" / "ytpl:add:<playlist>" from ⌥Espaço
      let parts = cmd.split(separator: ":", maxSplits: 2).map(String.init)
      if parts.count == 3 {
        DispatchQueue.global(qos: .userInitiated).async {
          if parts[1] == "add" { YTMusicTab.addToPlaylist(parts[2]) } else { YTMusicTab.playPlaylist(parts[2]); self.push(after: 2) }
        }
      }
      return
    }
    if cmd.hasPrefix("play:") {
      let q = String(cmd.dropFirst(5))
      DispatchQueue.global(qos: .userInitiated).async { YTMusicTab.playSearch(q); self.push(after: 2) }
      return
    }
    queue.async {
      if self.lastSource == "ytmusic" || self.lastSource == "system" {
        // The tab first (it can also like and shuffle); the system now-playing when the page can't be scripted.
        if self.lastSource == "ytmusic", YTMusicTab.command(cmd, arg) { self.push(after: 0.3); return }
        switch cmd {
        case "toggle", "next", "prev": SystemMedia.shared.send(cmd)
        case "seek": SystemMedia.shared.send("seek \(arg)")
        case "open":
          let b = (SystemMedia.shared.snapshot()?["parent"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? (SystemMedia.shared.snapshot()?["bundle"] as? String ?? "")
          DispatchQueue.main.async { NSRunningApplication.runningApplications(withBundleIdentifier: b).first?.activate() }
        default: return
        }
        self.push(after: 0.4)
        return
      }
      let app = self.lastSource == "spotify" ? "Spotify" : "Music"
      let body: String
      switch cmd {
      case "toggle": body = "playpause"
      case "next": body = "next track"
      case "prev": body = "previous track"
      case "seek": body = "set player position to \(arg)"
      case "shuffle": body = app == "Spotify" ? "set shuffling to not shuffling" : "set shuffle enabled to not shuffle enabled"
      case "favorite":
        if app == "Spotify" { return }
        let f = self.favoritedWorks ? "favorited" : "loved"
        body = "set \(f) of current track to not (\(f) of current track)"
      case "open": body = "activate"
      default: return
      }
      _ = self.run("tell application \"\(app)\" to \(body)")
      self.push(after: 0.25)
    }
  }

  func push(after: Double) {
    // Not on `queue`: state() does queue.sync and would deadlock on itself.
    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + after) {
      let s = self.state()
      DispatchQueue.main.async { talosEmit("music", s) }
    }
  }

  func observe(_ on: Bool) {
    if on == observing { return }
    observing = on
    let c = DistributedNotificationCenter.default()
    SystemMedia.shared.onChange = on ? { [weak self] in self?.push(after: 0.05) } : nil
    if on {
      SystemMedia.shared.start()
      for name in ["com.apple.Music.playerInfo", "com.spotify.client.PlaybackStateChanged"] {
        tokens.append(c.addObserver(forName: Notification.Name(name), object: nil, queue: .main) { [weak self] _ in self?.push(after: 0.15) })
      }
    } else {
      tokens.forEach { c.removeObserver($0) }
      tokens = []
    }
  }
}

@_cdecl("talos_music_state")
public func talosMusicState() -> UnsafeMutablePointer<CChar> { cString(NowPlaying.shared.state()) }

@_cdecl("talos_music_artwork")
public func talosMusicArtwork() -> UnsafeMutablePointer<CChar> { cString(NowPlaying.shared.artwork()) }

@_cdecl("talos_music_command")
public func talosMusicCommand(_ cmd: UnsafePointer<CChar>, _ arg: Double) { NowPlaying.shared.command(String(cString: cmd), arg) }

@_cdecl("talos_music_observe")
public func talosMusicObserve(_ on: Bool) { onMain { NowPlaying.shared.observe(on) } }
