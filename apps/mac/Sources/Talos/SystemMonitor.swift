import AppKit
import Network

/// Forwards macOS events to the daemon so flows can trigger on them.
@MainActor
final class SystemMonitor {
    static let shared = SystemMonitor()
    private var observers: [NSObjectProtocol] = []
    private let path = NWPathMonitor()
    private var wasOnline: Bool?

    func start(state: AppState) {
        let ws = NSWorkspace.shared.notificationCenter
        observers.append(ws.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in state.sendSystemEvent("wake") }
        })
        observers.append(ws.addObserver(forName: NSWorkspace.didLaunchApplicationNotification, object: nil, queue: .main) { n in
            let name = (n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.localizedName ?? ""
            Task { @MainActor in state.sendSystemEvent("app_launched", data: ["app": name]) }
        })
        observers.append(ws.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { n in
            let name = (n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.localizedName ?? ""
            Task { @MainActor in state.sendSystemEvent("app_quit", data: ["app": name]) }
        })
        observers.append(DistributedNotificationCenter.default().addObserver(forName: .init("com.apple.screenIsUnlocked"), object: nil, queue: .main) { _ in
            Task { @MainActor in state.sendSystemEvent("screen_unlocked") }
        })
        path.pathUpdateHandler = { [weak self] p in
            let online = p.status == .satisfied
            Task { @MainActor in
                guard let self else { return }
                if self.wasOnline == false && online { state.sendSystemEvent("network_up") }
                self.wasOnline = online
            }
        }
        path.start(queue: .global())
    }
}
