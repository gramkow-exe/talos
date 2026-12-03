import SwiftUI
import ServiceManagement

struct IntegrationsView: View {
    @Environment(AppState.self) private var state
    @State private var editing: Integration?
    @State private var creatingType: IntegrationType?
    @State private var testing: Set<String> = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Conecte agentes de IA e APIs. Segredos ficam no Keychain do macOS — nunca no banco nem nos exports.")
                    .foregroundStyle(.secondary)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 300), spacing: 14)], spacing: 14) {
                    ForEach(state.integrations) { i in card(i) }
                }
                if state.integrations.isEmpty {
                    EmptyState(icon: "puzzlepiece.extension", title: "Nenhuma integração", message: "Clique em Detectar para encontrar Claude Code, Cursor Agent e Grok instalados neste Mac.",
                               action: ("Detectar", { detect() })).frame(height: 240)
                }
            }.padding(20)
        }
        .navigationTitle("Integrações")
        .toolbar {
            Button { detect() } label: { Label("Detectar CLIs", systemImage: "sparkle.magnifyingglass") }
            Menu {
                ForEach(state.meta?.integrationTypes ?? []) { t in
                    Button { creatingType = t } label: { Label(t.label, systemImage: t.icon) }
                }
            } label: { Label("Adicionar", systemImage: "plus") }
        }
        .sheet(item: $editing) { i in
            IntegrationEditor(type: state.integrationType(i.type)!, existing: i)
        }
        .sheet(item: $creatingType) { t in IntegrationEditor(type: t, existing: nil) }
    }

    private func detect() {
        state.perform {
            let created: [Integration] = try await state.client.request("POST", "/integrations/detect")
            await state.refreshIntegrations()
            state.flash(created.isEmpty ? "Nada novo encontrado" : "Detectado: \(created.map(\.name).joined(separator: ", "))")
        }
    }

    private func card(_ i: Integration) -> some View {
        let t = state.integrationType(i.type)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: t?.icon ?? "puzzlepiece").font(.title2).frame(width: 32)
                VStack(alignment: .leading) {
                    Text(i.name).font(.headline)
                    Text(t?.label ?? i.type).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                StatusBadge(status: i.status)
            }
            Text(i.info.isEmpty ? (t?.description ?? "") : i.info).font(.caption).foregroundStyle(i.status == "error" ? .red : .secondary)
                .lineLimit(4).textSelection(.enabled)
            HStack {
                if !i.secrets.isEmpty { Label("\(i.secrets.count) segredo(s) no Keychain", systemImage: "key.fill").font(.caption2).foregroundStyle(.secondary) }
                Spacer()
                Button {
                    testing.insert(i.id)
                    state.perform { _ = try await state.client.send("POST", "/integrations/\(i.id)/test"); await state.refreshIntegrations(); testing.remove(i.id) }
                } label: { testing.contains(i.id) ? AnyView(ProgressView().controlSize(.small)) : AnyView(Text("Testar")) }
                Button("Editar") { editing = i }
                Button(role: .destructive) {
                    state.perform("Removida") { try await state.client.send("DELETE", "/integrations/\(i.id)"); await state.refreshIntegrations() }
                } label: { Image(systemName: "trash") }
            }
        }.card()
    }
}

struct IntegrationEditor: View {
    let type: IntegrationType
    let existing: Integration?
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var config: Config = [:]
    @State private var secrets: [String: String] = [:]
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Image(systemName: type.icon).font(.title2)
                VStack(alignment: .leading) {
                    Text(existing == nil ? "Nova integração: \(type.label)" : "Editar \(existing!.name)").font(.headline)
                    Text(type.description).font(.caption).foregroundStyle(.secondary)
                }
            }.padding()
            Form {
                TextField("Nome", text: $name)
                DynamicForm(fields: type.fields.filter { $0.secret != true }, config: $config)
                ForEach(type.fields.filter { $0.secret == true }) { f in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(f.label).font(.caption.weight(.semibold))
                        SecureField(existing?.secrets.contains(f.key) == true ? "•••••• (salvo no Keychain — deixe vazio para manter)" : "", text: Binding(
                            get: { secrets[f.key] ?? "" }, set: { secrets[f.key] = $0 }))
                    }
                }
                if let error { Text(error).foregroundStyle(.red).font(.caption) }
            }.formStyle(.grouped)
            HStack {
                Button("Cancelar") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button("Salvar e testar") { save() }.keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent).disabled(saving)
            }.padding()
        }
        .frame(width: 520, height: 520)
        .onAppear {
            name = existing?.name ?? type.label
            config = existing?.config ?? Dictionary(uniqueKeysWithValues: type.fields.compactMap { f in f.default.map { (f.key, $0) } })
        }
    }

    private func save() {
        saving = true; error = nil
        Task {
            do {
                let secretValues = secrets.filter { !$0.value.isEmpty }.mapValues { JSONValue.string($0) }
                let body: [String: JSONValue] = ["type": .string(type.type), "name": .string(name), "config": .object(config), "secretValues": .object(secretValues)]
                if let existing {
                    _ = try await state.client.send("PUT", "/integrations/\(existing.id)", body: body)
                } else {
                    _ = try await state.client.send("POST", "/integrations", body: body)
                }
                await state.refreshIntegrations()
                dismiss()
            } catch { self.error = error.localizedDescription }
            saving = false
        }
    }
}

// MARK: - Skills

struct SkillsView: View {
    @Environment(AppState.self) private var state
    @State private var selection: String?
    @State private var draft = Skill(id: "", name: "", description: "", instructions: "")

    var body: some View {
        HSplitView {
            List(selection: $selection) {
                ForEach(state.skills) { s in
                    VStack(alignment: .leading) { Text(s.name); Text(s.description).font(.caption).foregroundStyle(.secondary).lineLimit(1) }.tag(s.id)
                }
            }
            .frame(minWidth: 220, idealWidth: 260, maxWidth: 340)
            if selection != nil || !draft.name.isEmpty || draft.id == "new" {
                Form {
                    TextField("Nome", text: $draft.name)
                    TextField("Descrição", text: $draft.description)
                    VStack(alignment: .leading) {
                        Text("Instruções").font(.caption.weight(.semibold))
                        TextEditor(text: $draft.instructions).font(.system(.body, design: .monospaced)).frame(minHeight: 300)
                    }
                    HStack {
                        if draft.id != "new" && !draft.id.isEmpty {
                            Button("Excluir", role: .destructive) {
                                let id = draft.id
                                state.perform("Excluída") { try await state.client.send("DELETE", "/skills/\(id)"); await state.refreshSkills(); selection = nil }
                            }
                        }
                        Spacer()
                        Button("Salvar") { save() }.buttonStyle(.borderedProminent).disabled(draft.name.isEmpty)
                    }
                }.formStyle(.grouped).frame(minWidth: 420)
            } else {
                EmptyState(icon: "book.closed", title: "Skills", message: "Instruções reutilizáveis (como no Grok Bot) que você anexa aos nós de IA: “revisar PR”, “extrair nota fiscal”, “resumo executivo”…",
                           action: ("Nova skill", { newSkill() }))
            }
        }
        .navigationTitle("Skills")
        .toolbar { Button { newSkill() } label: { Label("Nova skill", systemImage: "plus") } }
        .onChange(of: selection) { _, id in if let s = state.skills.first(where: { $0.id == id }) { draft = s } }
    }

    private func newSkill() {
        selection = nil
        draft = Skill(id: "new", name: "Nova skill", description: "", instructions: "Você é…\n\nRegras:\n- ")
    }

    private func save() {
        let d = draft
        state.perform("Skill salva") {
            var body: [String: JSONValue] = ["name": .string(d.name), "description": .string(d.description), "instructions": .string(d.instructions)]
            let saved: Skill
            if d.id == "new" || d.id.isEmpty { saved = try await state.client.request("POST", "/skills", body: body) }
            else { body["id"] = .string(d.id); saved = try await state.client.request("PUT", "/skills/\(d.id)", body: body) }
            await state.refreshSkills()
            selection = saved.id
            draft = saved
        }
    }
}

// MARK: - Settings

struct SettingsView: View {
    @Environment(AppState.self) private var state
    @State private var loginItem = LoginItem.enabled
    @State private var network: NetworkInfo?
    @State private var dockAlways = DockPresence.shared.always

    var body: some View {
        Form {
            SwiftUI.Section("App") {
                Toggle("Mostrar sempre no Dock e no ⌘Tab", isOn: Binding(get: { DockPresence.shared.always }, set: { DockPresence.shared.always = $0; dockAlways = $0 }))
                    .help("Desligado: aparece no Dock/⌘Tab só enquanto houver uma janela do Talos aberta")
                Toggle("Abrir Talos ao iniciar sessão", isOn: $loginItem)
                    .onChange(of: loginItem) { _, v in do { try LoginItem.set(v) } catch { state.flash("⚠︎ \(error.localizedDescription)") } }
                LabeledContent("Notificações", value: Notifier.shared.statusText)
                HStack {
                    Button("Enviar notificação de teste") { Notifier.shared.test() }
                    Button("Ajustes de notificação…") {
                        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!)
                    }
                }
            }
            SwiftUI.Section("Daemon (talosd)") {
                LabeledContent("Status", value: state.connected ? "Conectado" : "Offline")
                LabeledContent("Versão", value: state.meta?.version ?? "—")
                LabeledContent("Endereço", value: state.client.baseURL.absoluteString)
                LabeledContent("Dados", value: state.meta?.dataDir ?? "—")
                Text("O daemon roda via launchd (inicia com o Mac e se reinicia sozinho). Comandos:\n  npm run talos -- service install | restart | logs | status")
                    .font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                Button("Abrir logs") { NSWorkspace.shared.open(FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Talos")) }
            }
            SwiftUI.Section {
                Toggle("Aceitar webhooks de outros aparelhos da rede", isOn: Binding(
                    get: { network?.lanWebhooks ?? true },
                    set: { v in state.perform { network = try await state.client.request("PUT", "/settings/network", body: ["lanWebhooks": v]) } }))
                if let n = network {
                    LabeledContent("Endereço na rede", value: n.listening ? "http://\(n.hostname):\(n.port)" : "—")
                    if let ip = n.ip, n.listening { LabeledContent("IP", value: "http://\(ip):\(n.port)") }
                }
            } header: {
                Text("Rede")
            } footer: {
                Text("Só as rotas de webhook ficam acessíveis na rede, cada uma protegida pela sua chave. A API de gerenciamento continua só neste Mac. Nada fica exposto à internet. Se outro aparelho não conseguir conectar, libere o “node” em Ajustes do Sistema → Rede → Firewall.")
                    .font(.caption)
            }
            SwiftUI.Section("Replicar em outra máquina") {
                LabeledContent("Workspace", value: state.meta?.workspaceDir ?? "—")
                Text("Exporte para workspace/ e faça commit. Em outra máquina: clonar → npm run setup. Segredos não são exportados; a integração fica “Falta segredo” até você preencher.")
                    .font(.caption).foregroundStyle(.secondary)
                HStack {
                    Button("Exportar para workspace/") {
                        state.perform { let r = try await state.client.send("POST", "/workspace/export"); state.flash("Exportados \(r["flows"]?.display ?? "0") fluxos") }
                    }
                    Button("Importar de workspace/") {
                        state.perform { let r = try await state.client.send("POST", "/workspace/import"); state.flash("Importados \(r["flows"]?.display ?? "0") fluxos") }
                    }
                }
            }
            SwiftUI.Section("Atalhos e URL") {
                Text("talos://run/<id ou nome do fluxo> executa um fluxo. Use no app Atalhos (ação “Abrir URL”) para criar atalhos de teclado globais.")
                    .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Ajustes")
        .task { network = try? await state.client.request("GET", "/settings/network") }
    }
}
