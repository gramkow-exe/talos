// Things only AppKit can do, exposed as C functions for the Rust side (swift-rs).
// Every function is safe to call from the main thread; Rust dispatches there.
import AppKit
import QuickLookUI
import LocalAuthentication

// MARK: - Window backdrop: dark sidebar vibrancy (or Liquid Glass on macOS 26) behind the webview

private let backdropID = NSUserInterfaceItemIdentifier("talos.backdrop")

/// Installs a dark translucent backdrop behind the (transparent) webview, so the sidebar area
/// shows the desktop through it like Woday/Finder sidebars while the content cards stay opaque.
/// style: 0 = sidebar vibrancy, 1 = HUD (launcher/popover), 2 = Liquid Glass when available.
@_cdecl("talos_install_backdrop")
public func talosInstallBackdrop(_ windowPtr: UnsafeMutableRawPointer, _ style: Int, _ radius: Double) {
  let window = Unmanaged<NSWindow>.fromOpaque(windowPtr).takeUnretainedValue()
  guard let content = window.contentView else { return }
  content.subviews.filter { $0.identifier == backdropID }.forEach { $0.removeFromSuperview() }
  window.isOpaque = false
  window.backgroundColor = .clear

  var backdrop: NSView
  if style == 2, #available(macOS 26.0, *) {
    let glass = NSGlassEffectView()
    glass.cornerRadius = radius
    glass.tintColor = NSColor(white: 0.05, alpha: 0.55)
    backdrop = glass
  } else {
    let v = NSVisualEffectView()
    v.material = style == 1 ? .hudWindow : .sidebar
    v.blendingMode = .behindWindow
    v.state = .active
    v.appearance = NSAppearance(named: .darkAqua)
    if radius > 0 { v.wantsLayer = true; v.layer?.cornerRadius = radius; v.layer?.masksToBounds = true }
    backdrop = v
  }
  backdrop.identifier = backdropID
  backdrop.frame = content.bounds
  backdrop.autoresizingMask = [.width, .height]
  content.addSubview(backdrop, positioned: .below, relativeTo: nil)
}

/// Moves the traffic lights so they sit inside the sidebar card (Woday style).
@_cdecl("talos_position_traffic_lights")
public func talosPositionTrafficLights(_ windowPtr: UnsafeMutableRawPointer, _ x: Double, _ y: Double) {
  let window = Unmanaged<NSWindow>.fromOpaque(windowPtr).takeUnretainedValue()
  guard let close = window.standardWindowButton(.closeButton),
        let mini = window.standardWindowButton(.miniaturizeButton),
        let zoom = window.standardWindowButton(.zoomButton),
        let bar = close.superview?.superview else { return }
  let height = close.frame.height + y
  var frame = bar.frame
  frame.size.height = height
  frame.origin.y = window.frame.height - height
  bar.frame = frame
  let spacing = mini.frame.minX - close.frame.minX
  for (i, b) in [close, mini, zoom].enumerated() {
    var f = b.frame
    f.origin.x = x + CGFloat(i) * spacing
    f.origin.y = (height - f.height) / 2 - y / 2 + 2
    b.setFrameOrigin(f.origin)
  }
}

// MARK: - Haptics (Force Touch trackpad)

@_cdecl("talos_haptic")
public func talosHaptic(_ kind: Int) {
  let pattern: NSHapticFeedbackManager.FeedbackPattern = kind == 1 ? .alignment : kind == 2 ? .levelChange : .generic
  NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
}

// MARK: - System accent colour and appearance

@_cdecl("talos_accent_color")
public func talosAccentColor() -> Int {
  let c = NSColor.controlAccentColor.usingColorSpace(.sRGB) ?? .systemBlue
  return (Int(c.redComponent * 255) << 16) | (Int(c.greenComponent * 255) << 8) | Int(c.blueComponent * 255)
}

@_cdecl("talos_is_dark")
public func talosIsDark() -> Bool {
  NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
}

// MARK: - Quick Look

private final class PreviewSource: NSObject, QLPreviewPanelDataSource {
  var urls: [URL] = []
  func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int { urls.count }
  func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> QLPreviewItem! { urls[index] as NSURL }
}
private let previewSource = PreviewSource()

@_cdecl("talos_quick_look")
public func talosQuickLook(_ path: UnsafePointer<CChar>) {
  previewSource.urls = [URL(fileURLWithPath: String(cString: path))]
  guard let panel = QLPreviewPanel.shared() else { return }
  panel.dataSource = previewSource
  panel.reloadData()
  panel.makeKeyAndOrderFront(nil)
}

// MARK: - Share sheet

@_cdecl("talos_share")
public func talosShare(_ windowPtr: UnsafeMutableRawPointer, _ text: UnsafePointer<CChar>, _ path: UnsafePointer<CChar>) {
  let window = Unmanaged<NSWindow>.fromOpaque(windowPtr).takeUnretainedValue()
  guard let view = window.contentView else { return }
  var items: [Any] = []
  let p = String(cString: path); if !p.isEmpty { items.append(URL(fileURLWithPath: p)) }
  let t = String(cString: text); if !t.isEmpty { items.append(t) }
  let picker = NSSharingServicePicker(items: items)
  let loc = window.mouseLocationOutsideOfEventStream
  picker.show(relativeTo: NSRect(x: loc.x, y: loc.y, width: 1, height: 1), of: view, preferredEdge: .minY)
}

// MARK: - Touch ID (locks private notes)

/// Blocks until the user authenticates (call from a background thread). Returns true on success.
@_cdecl("talos_authenticate")
public func talosAuthenticate(_ reason: UnsafePointer<CChar>) -> Bool {
  let ctx = LAContext()
  var error: NSError?
  guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
  let sem = DispatchSemaphore(value: 0)
  var ok = false
  ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: String(cString: reason)) { success, _ in ok = success; sem.signal() }
  sem.wait()
  return ok
}

// MARK: - Dock

@_cdecl("talos_dock_badge")
public func talosDockBadge(_ label: UnsafePointer<CChar>) {
  let s = String(cString: label)
  NSApp.dockTile.badgeLabel = s.isEmpty ? nil : s
}

@_cdecl("talos_bounce_dock")
public func talosBounceDock() { NSApp.requestUserAttention(.informationalRequest) }

// MARK: - Quick Launcher as a real NSPanel (floats over full-screen apps, doesn't steal activation)

final class TalosPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

@_cdecl("talos_make_panel")
public func talosMakePanel(_ windowPtr: UnsafeMutableRawPointer) {
  let window = Unmanaged<NSWindow>.fromOpaque(windowPtr).takeUnretainedValue()
  if !(window is TalosPanel) { object_setClass(window, TalosPanel.self) }
  window.styleMask.insert(.nonactivatingPanel)
  window.level = .floating
  window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
  window.isMovableByWindowBackground = true
  window.hidesOnDeactivate = false
  window.hasShadow = true
  (window as? NSPanel)?.isFloatingPanel = true
  (window as? NSPanel)?.becomesKeyOnlyIfNeeded = false
}

@_cdecl("talos_show_panel")
public func talosShowPanel(_ windowPtr: UnsafeMutableRawPointer) {
  let window = Unmanaged<NSWindow>.fromOpaque(windowPtr).takeUnretainedValue()
  if let screen = NSScreen.screens.first(where: { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) }) ?? NSScreen.main {
    let f = screen.visibleFrame
    window.setFrameOrigin(NSPoint(x: f.midX - window.frame.width / 2, y: f.minY + f.height * 0.62))
  }
  window.makeKeyAndOrderFront(nil)
}
