import SwiftUI
import AppKit

// Native look: Liquid Glass on macOS 26+, materials on macOS 14/15.

extension View {
    /// Floating glass surface (toolbars, palettes, HUDs).
    @ViewBuilder func glassSurface(cornerRadius: CGFloat = 16, interactive: Bool = false) -> some View {
        if #available(macOS 26.0, *) {
            self.glassEffect(interactive ? .regular.interactive() : .regular, in: .rect(cornerRadius: cornerRadius))
        } else {
            self.background(.regularMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).strokeBorder(.white.opacity(0.08)))
                .shadow(color: .black.opacity(0.12), radius: 10, y: 4)
        }
    }

    /// Capsule-shaped glass (pills, zoom controls).
    @ViewBuilder func glassCapsule() -> some View {
        if #available(macOS 26.0, *) {
            self.glassEffect(.regular, in: .capsule)
        } else {
            self.background(.regularMaterial, in: Capsule()).shadow(color: .black.opacity(0.12), radius: 8, y: 3)
        }
    }

    @ViewBuilder func prominentStyle() -> some View {
        if #available(macOS 26.0, *) { self.buttonStyle(.glassProminent) } else { self.buttonStyle(.borderedProminent) }
    }

    @ViewBuilder func glassButtonStyle() -> some View {
        if #available(macOS 26.0, *) { self.buttonStyle(.glass) } else { self.buttonStyle(.bordered) }
    }

    /// Content card used on pages (subtle fill + hairline, adapts to light/dark).
    func card(padding: CGFloat = 16, cornerRadius: CGFloat = 14) -> some View {
        self.padding(padding)
            .background(.background.secondary, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
    }
}

/// Rounded gradient tile with a white SF Symbol (like System Settings icons).
struct IconTile: View {
    let symbol: String
    var color: Color = .accentColor
    var size: CGFloat = 28
    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
            .fill(color.gradient)
            .overlay {
                Image(systemName: symbol)
                    .font(.system(size: size * 0.5, weight: .semibold))
                    .foregroundStyle(.white)
                    .symbolRenderingMode(.hierarchical)
            }
            .frame(width: size, height: size)
            .shadow(color: color.opacity(0.25), radius: size * 0.08, y: size * 0.04)
    }
}

/// Small capsule chip with an icon (triggers, tags).
struct Chip: View {
    let text: String
    var symbol: String? = nil
    var color: Color = .secondary
    var body: some View {
        HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).imageScale(.small) }
            Text(text).lineLimit(1)
        }
        .font(.caption.weight(.medium))
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(color.opacity(0.12), in: Capsule())
        .foregroundStyle(color == .secondary ? Color.secondary : color)
    }
}

/// Page header used at the top of each section.
struct PageHeader<Trailing: View>: View {
    let title: String
    var subtitle: String? = nil
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.largeTitle.weight(.bold))
                if let subtitle { Text(subtitle).font(.callout).foregroundStyle(.secondary) }
            }
            Spacer()
            trailing
        }
    }
}

extension PageHeader where Trailing == EmptyView {
    init(title: String, subtitle: String? = nil) { self.title = title; self.subtitle = subtitle; self.trailing = EmptyView() }
}

/// Primary icon for a flow (its first AI node, else its first trigger).
@MainActor
func flowSymbol(_ f: Flow, _ state: AppState) -> (String, Color) {
    if let ai = f.nodes.first(where: { $0.type.hasPrefix("ai.") }) {
        return (state.nodeType(ai.type)?.icon ?? "sparkles", aiColor(ai.type))
    }
    if let b = f.nodes.first(where: { $0.type.hasPrefix("browser.") }) { return (state.nodeType(b.type)?.icon ?? "safari", .teal) }
    if let t = f.nodes.first(where: { $0.type.hasPrefix("trigger.") }) { return (state.nodeType(t.type)?.icon ?? "bolt", .orange) }
    return ("point.3.connected.trianglepath.dotted", .indigo)
}

func aiColor(_ type: String) -> Color {
    switch type {
    case "ai.claude": Color(red: 0.85, green: 0.47, blue: 0.34)
    case "ai.cursor": Color(red: 0.25, green: 0.25, blue: 0.3)
    case "ai.grok": .black
    default: .purple
    }
}

func statusColor(_ s: String) -> Color { StatusBadge(status: s).color }

/// ScrollView that becomes a plain container in snapshot mode (ImageRenderer can't draw scroll views).
struct PageScroll<Content: View>: View {
    var axes: Axis.Set = .vertical
    @ViewBuilder var content: Content
    var body: some View {
        if Snapshotter.active {
            VStack(spacing: 0) { content; Spacer(minLength: 0) }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        } else {
            ScrollView(axes) { content }
        }
    }
}

/// Usable screen height for sizing modals (85% of the visible frame, capped).
@MainActor
func modalHeight(max cap: CGFloat = 980) -> CGFloat {
    min((NSScreen.main?.visibleFrame.height ?? 900) * 0.85, cap)
}

/// Sets the hosting window's size once when it appears (overrides the size macOS restored from a previous session).
struct WindowSizer: NSViewRepresentable {
    let width: CGFloat
    let height: CGFloat
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        DispatchQueue.main.async {
            guard let w = v.window else { return }
            let visible = w.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? .zero
            let size = NSSize(width: min(width, visible.width * 0.9), height: min(height, visible.height))
            w.setFrame(NSRect(x: visible.midX - size.width / 2, y: visible.midY - size.height / 2, width: size.width, height: size.height), display: true, animate: false)
        }
        return v
    }
    func updateNSView(_ nsView: NSView, context: Context) {}
}

struct ContentHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// Keeps the hosting window sized to its content. The window stays invisible until the content
/// was measured (`ready`), then appears directly at the final size (no visible shrink); later
/// changes resize keeping the top edge in place.
struct FitWindow: NSViewRepresentable {
    let width: CGFloat
    let height: CGFloat
    var ready: Bool = true
    final class Coordinator { var placed = false; var lastHeight: CGFloat = 0 }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        let c = context.coordinator
        DispatchQueue.main.async { if !c.placed { v.window?.alphaValue = 0 } }
        // Safety net: never leave the window invisible if the measurement doesn't arrive.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { if !c.placed { v.window?.alphaValue = 1 } }
        return v
    }
    func updateNSView(_ v: NSView, context: Context) {
        let c = context.coordinator
        let h = height, ready = ready
        DispatchQueue.main.async {
            guard let w = v.window else { return }
            if !c.placed && !ready { w.alphaValue = 0; return }
            guard !c.placed || abs(h - c.lastHeight) > 2 else { return }
            c.lastHeight = h
            let visible = w.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? .zero
            let size = NSSize(width: min(width, visible.width * 0.9), height: min(h, visible.height))
            var frame: NSRect
            let first = !c.placed
            if first {
                c.placed = true
                frame = NSRect(x: visible.midX - size.width / 2, y: visible.midY - size.height / 2 + visible.height * 0.08, width: size.width, height: size.height)
            } else {
                frame = NSRect(x: w.frame.minX, y: w.frame.maxY - size.height, width: w.frame.width, height: size.height)
            }
            if frame.minY < visible.minY { frame.origin.y = visible.minY }
            w.setFrame(frame, display: true, animate: !first)
            if first { w.alphaValue = 1 }
        }
    }
}

/// Talos brand mark (logo.png bundled as Logo.png; falls back to the app icon).
struct LogoMark: View {
    var size: CGFloat = 32
    var body: some View {
        Image(nsImage: NSImage(named: "Logo") ?? NSApp.applicationIconImage)
            .resizable()
            .scaledToFill()
            .frame(width: size, height: size)
            .background(Color.black)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).strokeBorder(.white.opacity(0.12), lineWidth: 0.5))
            .shadow(color: Color.orange.opacity(0.25), radius: size * 0.12, y: size * 0.03)
    }
}
