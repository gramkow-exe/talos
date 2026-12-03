import Foundation

// MARK: - Flexible JSON

enum JSONValue: Codable, Hashable {
    case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else if let o = try? c.decode([String: JSONValue].self) { self = .object(o) }
        else { self = .null }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .object(let o): try c.encode(o)
        case .array(let a): try c.encode(a)
        case .null: try c.encodeNil()
        }
    }

    var stringValue: String? { if case .string(let s) = self { return s }; return nil }
    var doubleValue: Double? {
        switch self { case .number(let n): return n; case .string(let s): return Double(s); default: return nil }
    }
    var boolValue: Bool? { if case .bool(let b) = self { return b }; return nil }
    var arrayValue: [JSONValue]? { if case .array(let a) = self { return a }; return nil }
    var objectValue: [String: JSONValue]? { if case .object(let o) = self { return o }; return nil }
    var isNull: Bool { if case .null = self { return true }; return false }

    subscript(key: String) -> JSONValue? { objectValue?[key] }

    /// Human readable text (strings as-is, others pretty JSON).
    var display: String {
        switch self {
        case .string(let s): return s
        case .number(let n): return n.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(n)) : String(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return ""
        default: return prettyJSON
        }
    }

    var prettyJSON: String {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        guard let d = try? enc.encode(self) else { return "" }
        return String(data: d, encoding: .utf8) ?? ""
    }

    static func parse(_ text: String) -> JSONValue? {
        guard let d = text.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: d)
    }
}

typealias Config = [String: JSONValue]

// MARK: - Flows

struct Position: Codable, Hashable { var x: Double; var y: Double }

struct FlowNode: Codable, Identifiable, Hashable {
    var id: String
    var type: String
    var name: String
    var position: Position
    var config: Config
    var disabled: Bool?
}

struct FlowEdge: Codable, Identifiable, Hashable {
    var id: String
    var from: String
    var fromPort: String
    var to: String
}

struct RetryPolicy: Codable, Hashable { var max: Int; var backoffSec: Double }

struct FlowSettings: Codable, Hashable {
    var concurrency: Int = 1
    var timeoutSec: Double = 900
    var retry: RetryPolicy = .init(max: 0, backoffSec: 10)
    var resumeOnBoot: Bool = true
    var notifyOn: String = "error"
    var resultMode: String = "popup" // "popup" = abre a janela de resultado; "inbox" = só guarda em Pendentes

    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        concurrency = try c.decodeIfPresent(Int.self, forKey: .concurrency) ?? 1
        timeoutSec = try c.decodeIfPresent(Double.self, forKey: .timeoutSec) ?? 900
        retry = try c.decodeIfPresent(RetryPolicy.self, forKey: .retry) ?? .init(max: 0, backoffSec: 10)
        resumeOnBoot = try c.decodeIfPresent(Bool.self, forKey: .resumeOnBoot) ?? true
        notifyOn = try c.decodeIfPresent(String.self, forKey: .notifyOn) ?? "error"
        resultMode = try c.decodeIfPresent(String.self, forKey: .resultMode) ?? "popup"
    }
}

struct WebhookInfo: Codable, Hashable { var nodeId: String; var name: String; var url: String; var lanUrl: String?; var ipUrl: String? }

struct NetworkInfo: Codable, Hashable { var lanWebhooks: Bool; var listening: Bool; var port: Int; var hostname: String; var ip: String? }

struct Flow: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var description: String
    var kind: String
    var enabled: Bool
    var nodes: [FlowNode]
    var edges: [FlowEdge]
    var settings: FlowSettings
    var createdAt: String
    var updatedAt: String
    var webhooks: [WebhookInfo]?

    var triggerSummary: String {
        nodes.filter { $0.type.hasPrefix("trigger.") }.map { $0.name }.joined(separator: ", ")
    }
}

// MARK: - Runs

struct TriggerInfo: Codable, Hashable {
    var nodeId: String?
    var type: String
    var payload: JSONValue?
    var catchUp: Bool?
    var scheduledFor: String?
    var test: Bool?
}

struct Run: Codable, Identifiable, Hashable {
    var id: String
    var flowId: String
    var flowName: String
    var status: String
    var trigger: TriggerInfo
    var output: JSONValue?
    var error: String?
    var createdAt: String
    var startedAt: String?
    var finishedAt: String?
    var attempt: Int
    var seenAt: String?
    var editedResult: String?
    var editedAt: String?
    var steps: [RunStep]?

    var isActive: Bool { ["queued", "running", "waiting"].contains(status) }
    var isUnseen: Bool { (status == "success" || status == "error") && seenAt == nil }
}

struct RunStep: Codable, Identifiable, Hashable {
    var id: String
    var runId: String
    var nodeId: String
    var nodeName: String
    var nodeType: String
    var stepKey: String
    var status: String
    var input: JSONValue?
    var output: JSONValue?
    var ports: [String]?
    var log: String?
    var error: String?
    var attempt: Int
    var startedAt: String
    var finishedAt: String?
}

// MARK: - Approvals / modals

struct Approval: Codable, Identifiable, Hashable {
    var id: String
    var runId: String
    var flowId: String
    var nodeId: String
    var kind: String
    var title: String
    var message: String
    var fields: [FieldDef]
    var status: String
    var response: JSONValue?
    var createdAt: String
    var expiresAt: String?
}

// MARK: - Schema

struct FieldOption: Codable, Hashable { var value: String; var label: String }

struct FieldDef: Codable, Hashable, Identifiable {
    var key: String
    var label: String
    var type: String
    var required: Bool?
    var `default`: JSONValue?
    var options: [FieldOption]?
    var placeholder: String?
    var help: String?
    var integrationTypes: [String]?
    var secret: Bool?
    var id: String { key }
}

struct DynamicOutputs: Codable, Hashable { var field: String; var extra: [String]? }

struct NodeType: Codable, Hashable, Identifiable {
    var type: String
    var category: String
    var label: String
    var description: String
    var icon: String
    var inputs: Bool
    var outputs: [String]
    var dynamicOutputs: DynamicOutputs?
    var fields: [FieldDef]
    var noTimeout: Bool?
    var id: String { type }

    func ports(for node: FlowNode) -> [String] {
        guard let dyn = dynamicOutputs else { return outputs }
        let list = node.config[dyn.field]?.arrayValue?.compactMap { $0.stringValue?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } ?? []
        return list + (dyn.extra ?? [])
    }
}

struct IntegrationType: Codable, Hashable, Identifiable {
    var type: String
    var label: String
    var description: String
    var icon: String
    var kind: String
    var fields: [FieldDef]
    var id: String { type }
}

struct Integration: Codable, Identifiable, Hashable {
    var id: String
    var type: String
    var name: String
    var config: Config
    var secrets: [String]
    var status: String
    var info: String
    var checkedAt: String?
}

struct Skill: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var description: String
    var instructions: String
}

struct Meta: Codable {
    var version: String
    var nodeTypes: [NodeType]
    var integrationTypes: [IntegrationType]
    var workspaceDir: String
    var dataDir: String
    var port: Int
}

struct Stats: Codable {
    var last24h: [String: Int]
    var flows: Int
    var enabledFlows: Int
    var pendingApprovals: Int
    var activeRuns: Int
    var unseenResults: Int?
}

struct TestTrigger: Codable, Hashable, Identifiable {
    var nodeId: String
    var name: String
    var type: String
    var sample: JSONValue
    var id: String { nodeId }
}

struct DailyStat: Codable, Hashable { var day: String; var status: String; var count: Int }

struct UpcomingRun: Codable, Hashable, Identifiable {
    var flowId: String; var flowName: String; var nodeName: String; var at: String; var cron: String
    var id: String { flowId + nodeName + at }
}

// MARK: - Chat

struct Attachment: Codable, Hashable, Identifiable {
    var name: String
    var path: String
    var size: Int
    var kind: String
    var id: String { path }
}

struct Chat: Codable, Identifiable, Hashable {
    var id: String
    var title: String
    var agent: String
    var integrationId: String?
    var model: String?
    var cwd: String?
    var mode: String
    var skillId: String?
    var sessionId: String?
    var pinned: Bool
    var createdAt: String
    var updatedAt: String
    var lastMessage: String?
    var running: Bool?
    var messages: [ChatMessage]?
}

struct ToolUse: Codable, Hashable { var name: String; var detail: String? }

struct ChatMessage: Codable, Identifiable, Hashable {
    var id: String
    var chatId: String
    var role: String
    var content: String
    var attachments: [Attachment]
    var status: String
    var error: String?
    var meta: JSONValue?
    var createdAt: String

    var tools: [ToolUse] {
        guard let arr = meta?["tools"]?.arrayValue else { return [] }
        return arr.compactMap { t in t["name"]?.stringValue.map { ToolUse(name: $0, detail: t["detail"]?.stringValue) } }
    }
}

// MARK: - Helpers

enum Dates {
    static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    static func parse(_ s: String?) -> Date? { s.flatMap { iso.date(from: $0) } }
    static func relative(_ s: String?) -> String {
        guard let d = parse(s) else { return "—" }
        let f = RelativeDateTimeFormatter()
        f.locale = Locale(identifier: "pt_BR")
        f.unitsStyle = .short
        return f.localizedString(for: d, relativeTo: Date())
    }
    static func duration(_ start: String?, _ end: String?) -> String {
        guard let a = parse(start) else { return "" }
        let b = parse(end) ?? Date()
        let s = Int(b.timeIntervalSince(a))
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m \(s % 60)s" }
        return "\(s / 3600)h \((s % 3600) / 60)m"
    }
    static func short(_ s: String?) -> String {
        guard let d = parse(s) else { return "—" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "pt_BR")
        f.dateStyle = .short
        f.timeStyle = .medium
        return f.string(from: d)
    }
}
