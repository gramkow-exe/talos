import SwiftUI
import ServiceManagement

@main
struct TalosApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @State private var state = AppState.shared

    var body: some Scene {
        Window("Talos", id: "main") {
            MainView()
                .environment(state)
                .frame(minWidth: 1000, minHeight: 640)
                .background(WindowOpenerBridge())
                .onOpenURL { state.handleURL($0) }
        }
        .defaultSize(width: 1280, height: 820)
        .commands { TalosCommands() }

        WindowGroup("Aprovação", id: "approval", for: String.self) { $id in
            ApprovalWindow(approvalId: id ?? "")
                .environment(state)
                .background(WindowOpenerBridge())
        }
        .windowResizability(.contentSize)
        .defaultPosition(.center)

        WindowGroup("Resultado", id: "result", for: String.self) { $id in
            ResultWindow(approvalId: id ?? "")
                .environment(state)
        }
        .defaultSize(width: 880, height: 300)
        .defaultPosition(.center)

        WindowGroup("Resultado da execução", id: "run-result", for: String.self) { $id in
            RunResultWindow(runId: id ?? "")
                .environment(state)
        }
        .defaultSize(width: 1100, height: 860)

        MenuBarExtra {
            MenuBarView().environment(state).background(WindowOpenerBridge())
        } label: {
            MenuBarLabel().environment(state)
        }
        .menuBarExtraStyle(.window)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        Notifier.shared.setup()
        DockPresence.shared.start()
        Task { @MainActor in
            AppState.shared.start()
            SystemMonitor.shared.start(state: AppState.shared)
            Snapshotter.runIfRequested()
        }
        // Start at login by default (re-registers if the app moved or the registration was lost).
        if !UserDefaults.standard.bool(forKey: "loginItemConfigured") || SMAppService.mainApp.status == .notFound {
            do { try SMAppService.mainApp.register() } catch { AppLog.write("login item: \(error.localizedDescription)") }
            UserDefaults.standard.set(true, forKey: "loginItemConfigured")
        }
        AppLog.write("login item status=\(SMAppService.mainApp.status.rawValue) (0=notRegistered 1=enabled 2=requiresApproval 3=notFound) path=\(Bundle.main.bundlePath)")
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        Task { @MainActor in for u in urls { AppState.shared.handleURL(u) } }
    }

    // Menubar app: keep running when the last window closes.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    // Clicking the Dock icon with no windows reopens the main window.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { Task { @MainActor in AppState.shared.openWindow?("main", "") } }
        return true
    }
}

/// Gives AppState access to SwiftUI's openWindow from anywhere.
struct WindowOpenerBridge: View {
    @Environment(\.openWindow) private var openWindow
    var body: some View {
        Color.clear.frame(width: 0, height: 0).onAppear {
            let open = openWindow
            AppState.shared.openWindow = { id, value in
                NSApp.activate(ignoringOtherApps: true)
                if id == "main" { open(id: "main") } else { open(id: id, value: value) }
            }
        }
    }
}

struct TalosCommands: Commands {
    var body: some Commands {
        CommandGroup(after: .newItem) {
            Button("Recarregar") { Task { await AppState.shared.refreshAll() } }.keyboardShortcut("r", modifiers: [.command, .shift])
        }
    }
}

struct MenuBarLabel: View {
    @Environment(AppState.self) private var state
    var body: some View {
        let active = state.activeRuns.count
        let pending = state.pendingApprovals.count
        HStack(spacing: 2) {
            Image(systemName: !state.connected ? "bolt.slash" : pending > 0 ? "bolt.badge.clock.fill" : active > 0 ? "bolt.fill" : "bolt")
            if pending > 0 { Text("\(pending)") } else if active > 0 { Text("\(active)") }
        }
    }
}

enum LoginItem {
    static var enabled: Bool { SMAppService.mainApp.status == .enabled }
    static func set(_ on: Bool) throws {
        if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
    }
}

/// Menu bar app that shows up in the Dock and ⌘Tab while it has a window open
/// (or always, if the user prefers), and goes back to menu-bar-only when windows close.
@MainActor
final class DockPresence {
    static let shared = DockPresence()
    static let alwaysKey = "showInDockAlways"
    private var observers: [NSObjectProtocol] = []

    var always: Bool {
        get { UserDefaults.standard.bool(forKey: Self.alwaysKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.alwaysKey); update() }
    }

    func start() {
        let nc = NotificationCenter.default
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didBecomeMainNotification, NSWindow.didDeminiaturizeNotification] {
            observers.append(nc.addObserver(forName: name, object: nil, queue: .main) { _ in Task { @MainActor in DockPresence.shared.update() } })
        }
        observers.append(nc.addObserver(forName: NSWindow.willCloseNotification, object: nil, queue: .main) { _ in
            // The closing window is still "visible" right now: re-check on the next turn.
            DispatchQueue.main.async { Task { @MainActor in DockPresence.shared.update() } }
        })
        update()
    }

    /// Real app windows (main, approval, result) — not the menu bar panel, popovers or sheets.
    private var hasAppWindow: Bool {
        NSApp.windows.contains { w in
            w.isVisible && !(w is NSPanel) && w.styleMask.contains(.titled) && w.level == .normal && w.sheetParent == nil
        }
    }

    func update() {
        let want: NSApplication.ActivationPolicy = (always || hasAppWindow) ? .regular : .accessory
        guard NSApp.activationPolicy() != want else { return }
        NSApp.setActivationPolicy(want)
        if want == .regular {
            NSApp.applicationIconImage = NSImage(named: "AppIcon") ?? NSApp.applicationIconImage
            NSApp.activate(ignoringOtherApps: true)
        }
    }
}
