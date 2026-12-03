import Foundation

struct APIError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// HTTP + WebSocket client for talosd (127.0.0.1:7777, token in ~/Library/Application Support/Talos/token).
final class DaemonClient: @unchecked Sendable {
    var port: Int = Int(ProcessInfo.processInfo.environment["TALOS_PORT"] ?? "") ?? 7777
    var baseURL: URL { URL(string: "http://127.0.0.1:\(port)")! }

    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 30
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    static let tokenURL: URL = {
        if let d = ProcessInfo.processInfo.environment["TALOS_DATA_DIR"], !d.isEmpty { return URL(fileURLWithPath: d).appendingPathComponent("token") }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Talos/token")
    }()

    var token: String? {
        (try? String(contentsOf: Self.tokenURL, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()

    func request<T: Decodable>(_ method: String, _ path: String, body: Encodable? = nil, as: T.Type = T.self) async throws -> T {
        let data = try await raw(method, path, body: body)
        do { return try decoder.decode(T.self, from: data) }
        catch { throw APIError(message: "Resposta inesperada de \(path): \(error)") }
    }

    @discardableResult
    func send(_ method: String, _ path: String, body: Encodable? = nil) async throws -> JSONValue {
        try await request(method, path, body: body, as: JSONValue.self)
    }

    func raw(_ method: String, _ path: String, body: Encodable? = nil) async throws -> Data {
        guard let url = URL(string: baseURL.absoluteString + path) else { throw APIError(message: "URL inválida: \(path)") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try encoder.encode(AnyEncodable(body))
        }
        let (data, resp): (Data, URLResponse)
        do { (data, resp) = try await session.data(for: req) }
        catch { throw APIError(message: "Daemon offline (\(baseURL.absoluteString)). Rode: npm run talos -- service install") }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if status >= 400 {
            let msg = (try? decoder.decode([String: String].self, from: data))?["error"] ?? "HTTP \(status)"
            throw APIError(message: msg)
        }
        return data
    }

    func eventsURL() -> URL? {
        guard let token else { return nil }
        return URL(string: "ws://127.0.0.1:\(port)/events?token=\(token)")
    }
}

struct AnyEncodable: Encodable {
    let value: Encodable
    init(_ v: Encodable) { value = v }
    func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }
}

/// Reconnecting WebSocket that yields decoded daemon events.
final class EventStream: NSObject, @unchecked Sendable {
    private var task: URLSessionWebSocketTask?
    private let client: DaemonClient
    private var stopped = false
    var onEvent: ((JSONValue) -> Void)?
    var onConnection: ((Bool) -> Void)?

    init(client: DaemonClient) { self.client = client }

    func start() { stopped = false; connect() }
    func stop() { stopped = true; task?.cancel(with: .goingAway, reason: nil) }

    private func connect() {
        guard !stopped else { return }
        guard let url = client.eventsURL() else { retry(); return }
        let t = URLSession.shared.webSocketTask(with: url)
        task = t
        t.resume()
        receive(t)
    }

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let msg):
                var text: String?
                switch msg {
                case .string(let s): text = s
                case .data(let d): text = String(data: d, encoding: .utf8)
                @unknown default: break
                }
                if let text, let ev = JSONValue.parse(text) {
                    if ev["type"]?.stringValue == "hello" { self.onConnection?(true) }
                    self.onEvent?(ev)
                }
                self.receive(t)
            case .failure:
                self.onConnection?(false)
                self.retry()
            }
        }
    }

    private func retry() {
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) { [weak self] in self?.connect() }
    }
}
