// Generates apps/mac/AppIcon.icns: `swift scripts/make-icon.swift`
// Uses apps/mac/logo.png when present (clipped into the macOS rounded-square shape), else a generated symbol icon.
import AppKit

let logoPath = (CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "apps/mac") + "/logo.png"
let logo = NSImage(contentsOfFile: logoPath)

func render(_ px: Int) -> Data {
    let s = CGFloat(px)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let inset = s * 0.1
    let rect = NSRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let path = NSBezierPath(roundedRect: rect, xRadius: rect.width * 0.225, yRadius: rect.width * 0.225)
    // Shadow
    NSGraphicsContext.current?.saveGraphicsState()
    let sh = NSShadow(); sh.shadowColor = NSColor.black.withAlphaComponent(0.3); sh.shadowBlurRadius = s * 0.03; sh.shadowOffset = NSSize(width: 0, height: -s * 0.012)
    sh.set()
    NSColor.black.setFill(); path.fill()
    NSGraphicsContext.current?.restoreGraphicsState()
    if let logo {
        // Logo fills the rounded square (its own black background becomes the icon background).
        NSGraphicsContext.current?.saveGraphicsState()
        path.addClip()
        NSColor.black.setFill(); path.fill()
        let zoom: CGFloat = 1.06 // trims the logo's outer margin a bit
        let side = rect.width * zoom
        logo.draw(in: NSRect(x: rect.midX - side / 2, y: rect.midY - side / 2, width: side, height: side), from: .zero, operation: .sourceOver, fraction: 1)
        // subtle top sheen + hairline, like native icons
        NSGradient(colors: [NSColor.white.withAlphaComponent(0.10), NSColor.white.withAlphaComponent(0)])!.draw(in: path, angle: -90)
        NSGraphicsContext.current?.restoreGraphicsState()
        NSColor.white.withAlphaComponent(0.12).setStroke(); path.lineWidth = max(1, s * 0.004); path.stroke()
        NSGraphicsContext.restoreGraphicsState()
        return rep.representation(using: .png, properties: [:])!
    }
    // Gradient body
    NSGradient(colors: [NSColor(red: 0.42, green: 0.36, blue: 1.0, alpha: 1), NSColor(red: 0.18, green: 0.13, blue: 0.55, alpha: 1)])!
        .draw(in: path, angle: -70)
    // Soft top highlight
    NSGradient(colors: [NSColor.white.withAlphaComponent(0.22), NSColor.white.withAlphaComponent(0)])!
        .draw(in: NSBezierPath(roundedRect: rect.insetBy(dx: s * 0.01, dy: s * 0.01), xRadius: rect.width * 0.22, yRadius: rect.width * 0.22), angle: -90)
    // Symbol
    let cfg = NSImage.SymbolConfiguration(pointSize: s * 0.36, weight: .semibold)
        .applying(.init(paletteColors: [.white]))
    if let sym = NSImage(systemSymbolName: "point.3.filled.connected.trianglepath.dotted", accessibilityDescription: nil)?.withSymbolConfiguration(cfg) {
        let sz = sym.size
        sym.draw(in: NSRect(x: (s - sz.width) / 2, y: (s - sz.height) / 2, width: sz.width, height: sz.height))
    }
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

let root = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "apps/mac")
let set = FileManager.default.temporaryDirectory.appendingPathComponent("AppIcon.iconset")
try? FileManager.default.removeItem(at: set)
try! FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
for base in [16, 32, 128, 256, 512] {
    try! render(base).write(to: set.appendingPathComponent("icon_\(base)x\(base).png"))
    try! render(base * 2).write(to: set.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
}
let p = Process()
p.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
p.arguments = ["-c", "icns", set.path, "-o", root.appendingPathComponent("AppIcon.icns").path]
try! p.run(); p.waitUntilExit()
try! render(512).write(to: root.appendingPathComponent("AppIcon-preview.png"))
print("✓ \(root.appendingPathComponent("AppIcon.icns").path)")
