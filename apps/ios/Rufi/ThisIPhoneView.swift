import SwiftUI
import UserNotifications

/// This iPhone: whose record and which Mac, light or dark, the lock's switch, whether iOS
/// lets Rufi ring and until when reminders are set, Apple Health, and Unpair.
/// Rendered inline as Tab 4 inside its own NavigationStack.
struct ThisIPhoneView: View {
    let app: AppModel
    let shell: Shell
    @Environment(\.openURL) private var openURL
    @Environment(Theme.self) private var theme
    @State private var unpairing = false
    @State private var signingIn = false
    @AppStorage(Appearance.stored) private var appearance = Appearance.system
    /// Whether iOS lets Rufi ring: unknown until read.
    @State private var notifications: UNAuthorizationStatus?

    private var pairing: Pairing { shell.pairing }

    var body: some View {
        @Bindable var lock = app.lock
        Form {
            Group {
                Section {
                    HStack(spacing: 14) {
                        Initials(name: pairing.person.name, size: 52)
                        VStack(alignment: .leading) {
                            Text(pairing.person.name).font(.headline)
                            Text("Paired with Rufi on \(pairing.mac)").foregroundStyle(.secondary)
                        }
                    }
                }
                Section("AI") {
                    aiRow(name: "ChatGPT", provider: "codex")
                    aiRow(name: "Claude", provider: "claude")
                    aiRow(name: "Antigravity", provider: "antigravity")
                }
                Section("Appearance") {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.name).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
                Section {
                    Toggle("Lock Rufi", isOn: $lock.on)
                        .disabled(!lock.available)
                } footer: {
                    Text(lock.available
                        ? "Face ID, or your passcode, when you open Rufi and after a minute away."
                        : "Set a passcode in Settings › Face ID & Passcode to lock Rufi.")
                }
                Section {
                    LabeledContent("Notifications", value: notifications == nil ? "" : allowed ? "On" : "Off")
                    if notifications == .notDetermined {
                        Button("Turn On Reminders", systemImage: "bell") {
                            Task {
                                await app.allowNotifications()
                                await readNotifications()
                                await app.refresh()
                            }
                        }
                    } else if notifications == .denied,
                              let settings = URL(string: UIApplication.openNotificationSettingsURLString) {
                        Button("Turn On in Settings", systemImage: "gear") { openURL(settings) }
                    }
                    if let until = app.reminders?.until {
                        LabeledContent("Set until", value: until.reminderWords)
                    } else if app.reminders?.ring == .mac {
                        LabeledContent("Reminders ring on", value: "Your Mac")
                    } else {
                        LabeledContent("Set until", value: "Nothing set")
                    }
                    if !app.outbox.logs.isEmpty {
                        NavigationLink {
                            List { UnsentSection(outbox: app.outbox, pairing: pairing) }
                                .navigationTitle("Not on Your Mac Yet")
                                .navigationBarTitleDisplayMode(.inline)
                        } label: {
                            LabeledContent("Not on your Mac yet", value: "\(app.outbox.logs.count)")
                        }
                    }
                } header: {
                    Text("Reminders")
                } footer: {
                    Text("What a reminder shows and where it rings: the bell on Medicines.")
                }
                if let health = app.health {
                    Section {
                        NavigationLink {
                            HealthView(health: health, person: pairing.person.name)
                        } label: {
                            LabeledContent("Apple Health", value: health.compactStatusText)
                        }
                    }
                }
                Section {
                    Button("Unpair This iPhone", role: .destructive) { unpairing = true }
                        .confirmationDialog("Unpair This iPhone?", isPresented: $unpairing, titleVisibility: .hidden) {
                            Button("Unpair This iPhone", role: .destructive) {
                                app.unpair()
                            }
                        } message: {
                            Text("This iPhone can't open Rufi any more, and its reminders are removed. What it sent stays on your Mac.")
                        }
                } footer: {
                    Text("Rufi isn't a doctor; check with yours before medical decisions. Version \(version).")
                }
            }
            .listRowBackground(theme.surface)
        }
        .themed(theme)
        .task {
            await readNotifications()
            await readAI()
        }
        .onChange(of: app.active) { _, active in
            if active { Task { await readNotifications() } }
        }
        .onChange(of: shell.away) { _, away in
            if !away { Task { await readAI() } }
        }
        .sheet(isPresented: $signingIn) {
            SignInSheet(shell: shell) {
                Task { await shell.chat.readStatus(confirmed: ["codex"]) }
            }
        }
        .navigationTitle("This iPhone")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var allowed: Bool {
        notifications == .authorized || notifications == .provisional || notifications == .ephemeral
    }

    private func readNotifications() async {
        notifications = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func readAI() async {
        guard !shell.away else { return }
        await shell.chat.readStatus()
    }

    @ViewBuilder
    private func aiRow(name: String, provider: String) -> some View {
        if shell.away || shell.providers.state == .unreachable {
            LabeledContent(name, value: "Can't reach Rufi")
        } else if case let .loaded(map) = shell.providers.state, let status = map[provider] {
            switch status.state {
            case "signed_in":
                if provider == "codex", let account = status.account, !account.isEmpty {
                    LabeledContent(name, value: account)
                } else {
                    LabeledContent(name, value: "Signed in")
                }
            case "signed_out":
                if provider == "codex" {
                    LabeledContent(name) {
                        Button("Sign in", systemImage: "key") { signingIn = true }
                            .buttonStyle(.borderless)
                            .disabled(shell.away)
                    }
                } else {
                    LabeledContent(name, value: "Sign in on your Mac")
                }
            default:
                LabeledContent(name, value: "Unavailable")
            }
        } else if shell.providers.state == .loading {
            LabeledContent(name) { ProgressView().controlSize(.small) }
        } else {
            LabeledContent(name, value: "")
        }
    }

    private var version: String {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
    }
}

/// The person's picture: their initials, until Rufi has a photo of them.
struct Initials: View {
    let name: String
    let size: CGFloat
    // The theme's own accent: a list's rows don't always take the tint.
    @Environment(Theme.self) private var theme

    var body: some View {
        Text(letters)
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(theme.accent)
            .frame(width: size, height: size)
            .background(theme.accent.opacity(0.18), in: .circle)
            .accessibilityHidden(true)
    }

    private var letters: String {
        name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }
}
