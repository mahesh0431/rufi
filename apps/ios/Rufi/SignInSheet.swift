import Observation
import SwiftUI
import UIKit

/// One pairing-scoped source for provider sign-in status (`/api/status`),
/// shared by Chat and This iPhone. Uses `NewestRead` so a delayed older read
/// can never overwrite a newer sign-in refresh or a signed-out event.
@Observable
final class ProviderStatusStore {
    enum State: Equatable {
        case loading
        case loaded([String: Door.ProviderStatus])
        case unreachable
    }

    private(set) var state: State = .loading
    /// Which providers are signed in on the Mac: optimistic before first load.
    private(set) var signedIn: Set<String> = ["codex", "claude", "antigravity"]

    private let door: Door
    @ObservationIgnored private var unpaired: () -> Void
    @ObservationIgnored private let reads = NewestRead()
    /// Providers locally known to have signed out (e.g. a failed turn or held
    /// queue item) whose cached Mac `/api/status` may still read `signed_in`
    /// while the Mac's background probe catches up.
    @ObservationIgnored private var locallySignedOut: Set<String> = []
    @ObservationIgnored private var ended = false

    init(door: Door, unpaired: @escaping () -> Void = {}) {
        self.door = door
        self.unpaired = unpaired
    }

    /// Reads `/api/status`, dropping any response older than a newer read or
    /// a local signed-out reconciliation. Routes `.unpaired` to pairing teardown.
    /// Pass `confirmed` when a recovery event (e.g. SignInSheet completion or
    /// cleared hold) confirms those providers may transition back to `signed_in`.
    func refresh(confirmed: Set<String> = []) async {
        guard !ended else { return }
        if !confirmed.isEmpty { locallySignedOut.subtract(confirmed) }
        let outcome: Result<[String: Door.ProviderStatus], Door.Problem>? = await reads.read {
            do throws(Door.Problem) {
                return .success(try await self.door.status())
            } catch {
                return .failure(error)
            }
        }
        guard !ended, let outcome else { return }
        switch outcome {
        case let .success(map):
            var adjusted = map
            for provider in locallySignedOut {
                if adjusted[provider]?.state == "signed_in" {
                    adjusted[provider] = Door.ProviderStatus(state: "signed_out", account: nil, text: nil)
                } else {
                    locallySignedOut.remove(provider)
                }
            }
            state = .loaded(adjusted)
            signedIn = Set(adjusted.filter { $0.value.state == "signed_in" }.keys)
        case .failure(.unpaired):
            end()
            unpaired()
        case .failure:
            state = .unreachable
        }
    }

    /// Immediately reconciles a known signed-out event and invalidates older
    /// in-flight status reads so stale cached Mac answers cannot undo it.
    func markSignedOut(_ provider: String) {
        guard !ended else { return }
        reads.invalidate()
        locallySignedOut.insert(provider)
        signedIn.remove(provider)
        if case var .loaded(map) = state {
            map[provider] = Door.ProviderStatus(state: "signed_out", account: nil, text: nil)
            state = .loaded(map)
        }
    }

    /// Clears a local signed-out guard once the provider is observed working again.
    func confirmWorking(_ provider: String) {
        guard !ended else { return }
        locallySignedOut.remove(provider)
    }

    /// Its pairing ended: stops accepting any in-flight responses.
    func end() {
        ended = true
        locallySignedOut.removeAll()
        reads.invalidate()
    }
}

/// Drives Codex device-code sign-in over the remote door, scoped to one
/// pairing so unpairing stops it cleanly and never updates a new pairing.
@Observable
final class SignInModel {
    enum Phase: Equatable {
        case starting
        case waiting(link: String?, code: String?)
        case done
        case failed(String)
    }

    static let securitySettingsURL = URL(string: "https://chatgpt.com/#settings/Security")!
    static let defaultPollTimeout: Duration = .seconds(5 * 60)

    let mac: String
    private(set) var phase: Phase = .starting
    private(set) var shouldDismiss = false

    private let door: Door
    private let isCurrent: () -> Bool
    private let pollInterval: Duration
    private let pollTimeout: Duration
    private let unpaired: () -> Void
    private let onDone: () -> Void

    @ObservationIgnored private var startTask: Task<Void, Never>?
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var hasStarted = false
    @ObservationIgnored private var ended = false
    /// True only while this sheet owns a waiting sign-in on the Mac.
    @ObservationIgnored private var ownsWaiting = false

    init(
        door: Door,
        pairing: Pairing,
        isCurrent: (() -> Bool)? = nil,
        pollInterval: Duration = .milliseconds(1500),
        pollTimeout: Duration = defaultPollTimeout,
        unpaired: @escaping () -> Void = {},
        onDone: @escaping () -> Void = {}
    ) {
        self.door = door
        self.mac = pairing.mac
        self.isCurrent = isCurrent ?? { Pairing.saved()?.app == pairing.app }
        self.pollInterval = pollInterval
        self.pollTimeout = pollTimeout
        self.unpaired = unpaired
        self.onDone = onDone
    }

    /// Starts Codex device-code sign-in if startup was skipped (e.g. opened while away).
    func startIfIdle() {
        guard !ended, !hasStarted, startTask == nil else { return }
        beginStart()
    }

    /// Starts Codex device-code sign-in in a model-owned task so dismissing
    /// the sheet mid-start still observes a late "waiting" response and cancels it.
    func beginStart() {
        guard !ended, isCurrent(), startTask == nil else { return }
        hasStarted = true
        pollTask?.cancel()
        pollTask = nil
        phase = .starting
        startTask = Task { [weak self] in
            guard let self else { return }
            await self.runStart()
        }
    }

    /// Awaits one start attempt; useful for tests and explicit retries.
    func start() async {
        beginStart()
        await startTask?.value
    }

    private func runStart() async {
        defer { startTask = nil }
        do throws(Door.Problem) {
            let state = try await door.startSignIn(provider: "codex")
            // If the sheet closed while startup was in flight and the Mac admitted
            // our waiting attempt, cancel it so the Mac isn't left waiting 5 min.
            if ended {
                if state.state == "waiting", isCurrent() {
                    _ = try? await door.cancelSignIn()
                }
                return
            }
            guard isCurrent() else { return }
            apply(state)
        } catch .unpaired {
            guard !ended else { return }
            handleUnpaired()
        } catch .unreachable {
            guard !ended, isCurrent() else { return }
            ownsWaiting = false
            phase = .failed("Can't reach Rufi")
        } catch let .refused(message) {
            guard !ended, isCurrent() else { return }
            ownsWaiting = false
            if message == "Already signed in." {
                finish()
            } else {
                phase = .failed(message)
            }
        } catch {
            guard !ended, isCurrent() else { return }
            ownsWaiting = false
            phase = .failed("Update Rufi on your Mac.")
        }
    }

    /// Cancels a waiting sign-in on the Mac (best-effort) and marks this sheet ended.
    func cancel() {
        let shouldCancel = ownsWaiting && !ended && isCurrent()
        ended = true
        ownsWaiting = false
        pollTask?.cancel()
        pollTask = nil
        shouldDismiss = true
        if shouldCancel {
            let door = self.door
            Task { _ = try? await door.cancelSignIn() }
        }
    }

    /// Called when the sheet closes: cancels on the Mac if waiting or starting.
    func disappear() {
        if phase != .done { cancel() }
    }

    static func isDeviceCodeDisabled(_ message: String) -> Bool {
        message.localizedCaseInsensitiveContains("Settings › Security")
            || message.localizedCaseInsensitiveContains("device code")
    }

    static func httpsURL(_ string: String?) -> URL? {
        guard let string, let url = URL(string: string),
              url.scheme?.lowercased() == "https", url.host() != nil
        else { return nil }
        return url
    }

    private func apply(_ state: Door.SignInState) {
        switch state.state {
        case "waiting":
            ownsWaiting = true
            let next: Phase = .waiting(link: state.link, code: state.code)
            if phase != next { phase = next }
            startPolling()
        case "done":
            ownsWaiting = false
            finish()
        case "failed":
            ownsWaiting = false
            phase = .failed(state.error ?? "The sign-in didn't finish. Try again.")
        case "idle":
            ownsWaiting = false
            phase = .failed("Sign-in cancelled.")
        default:
            ownsWaiting = false
            phase = .failed("Sign-in didn't finish.")
        }
    }

    private func startPolling() {
        guard pollTask == nil else { return }
        let deadline = ContinuousClock.now + pollTimeout
        pollTask = Task { [weak self] in
            while let self, !Task.isCancelled, !self.ended, self.isCurrent() {
                if ContinuousClock.now >= deadline {
                    self.ownsWaiting = false
                    self.phase = .failed("The sign-in didn't finish in 5 minutes. Try again.")
                    return
                }
                try? await Task.sleep(for: self.pollInterval)
                guard !Task.isCancelled, !self.ended, self.isCurrent() else { return }
                if ContinuousClock.now >= deadline {
                    self.ownsWaiting = false
                    self.phase = .failed("The sign-in didn't finish in 5 minutes. Try again.")
                    return
                }
                do throws(Door.Problem) {
                    let state = try await self.door.signInState()
                    guard !Task.isCancelled, !self.ended, self.isCurrent() else { return }
                    switch state.state {
                    case "waiting":
                        let next: Phase = .waiting(link: state.link, code: state.code)
                        if self.phase != next { self.phase = next }
                    case "done":
                        self.ownsWaiting = false
                        self.finish()
                        return
                    case "failed":
                        self.ownsWaiting = false
                        self.phase = .failed(state.error ?? "The sign-in didn't finish. Try again.")
                        return
                    case "idle":
                        self.ownsWaiting = false
                        self.phase = .failed("Sign-in cancelled.")
                        return
                    default:
                        self.ownsWaiting = false
                        self.phase = .failed("Sign-in didn't finish.")
                        return
                    }
                } catch .unpaired {
                    self.handleUnpaired()
                    return
                } catch .unreachable {
                    // Keep waiting across brief background/Safari transitions until deadline.
                    continue
                } catch let .refused(message) {
                    self.ownsWaiting = false
                    self.phase = .failed(message)
                    return
                } catch {
                    self.ownsWaiting = false
                    self.phase = .failed("Update Rufi on your Mac.")
                    return
                }
            }
        }
    }

    private func finish() {
        guard !ended, isCurrent() else { return }
        ended = true
        pollTask?.cancel()
        pollTask = nil
        phase = .done
        shouldDismiss = true
        onDone()
    }

    private func handleUnpaired() {
        guard !ended else { return }
        ended = true
        ownsWaiting = false
        pollTask?.cancel()
        pollTask = nil
        shouldDismiss = true
        unpaired()
    }
}

/// Native sheet for signing in to ChatGPT (Codex) from a paired iPhone using
/// OpenAI's device-code flow in Safari.
struct SignInSheet: View {
    let shell: Shell
    let onDone: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(Theme.self) private var theme
    @State private var model: SignInModel
    @State private var copied = false

    init(shell: Shell, onDone: @escaping () -> Void) {
        self.shell = shell
        self.onDone = onDone
        _model = State(initialValue: SignInModel(
            door: shell.door,
            pairing: shell.pairing,
            unpaired: { shell.chat.unpaired() },
            onDone: onDone
        ))
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Spacer(minLength: 0)
                content
                Spacer(minLength: 0)
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(theme.side)
            .navigationTitle("Sign in with ChatGPT")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") {
                        model.cancel()
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear {
            if !shell.away { model.startIfIdle() }
        }
        .onChange(of: shell.away) { _, away in
            if !away { model.startIfIdle() }
        }
        .onChange(of: model.shouldDismiss) { _, shouldDismiss in
            if shouldDismiss { dismiss() }
        }
        .onDisappear {
            model.disappear()
        }
    }

    @ViewBuilder
    private var content: some View {
        if shell.away {
            awayView
        } else {
            switch model.phase {
            case .starting:
                startingView
            case let .waiting(link, code):
                if let code {
                    waitingView(link: link, code: code)
                } else {
                    startingView
                }
            case .done:
                Label("Signed in", systemImage: "checkmark.circle")
                    .font(.headline)
                    .foregroundStyle(.secondary)
            case let .failed(message):
                failedView(message)
            }
        }
    }

    private var awayView: some View {
        VStack(spacing: 14) {
            Text("Can't reach Rufi")
                .font(.headline)
                .foregroundStyle(.secondary)
            Button("Try again", systemImage: "arrow.clockwise") {
                Task {
                    await shell.check()
                    if !shell.away { model.beginStart() }
                }
            }
            .buttonStyle(.bordered)
        }
    }

    private var startingView: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text("Starting sign-in…")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }

    private func waitingView(link: String?, code: String) -> some View {
        VStack(spacing: 18) {
            Text("Enter this code on ChatGPT to sign in Rufi on \(model.mac).")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)

            Button {
                copy(code)
            } label: {
                VStack(spacing: 6) {
                    Text(code)
                        .font(.system(.largeTitle, design: .monospaced, weight: .bold))
                        .tracking(2)
                        .foregroundStyle(.primary)
                    Label(copied ? "Copied" : "Tap to copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
                .background(theme.surface, in: .rect(cornerRadius: 16))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Sign-in code \(code)")
            .accessibilityHint("Copies the code")

            if let url = SignInModel.httpsURL(link) {
                Button {
                    copy(code)
                    openURL(url)
                } label: {
                    Label("Copy code & open ChatGPT", systemImage: "safari")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(theme.accent)
                .controlSize(.large)
            }

            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Waiting for ChatGPT…")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 4)
        }
    }

    private func failedView(_ message: String) -> some View {
        VStack(spacing: 16) {
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)

            if SignInModel.isDeviceCodeDisabled(message) {
                Button {
                    openURL(SignInModel.securitySettingsURL)
                } label: {
                    Label("Open ChatGPT Settings", systemImage: "safari")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(theme.accent)
                .controlSize(.large)
            }

            Button("Try again", systemImage: "arrow.clockwise") {
                model.beginStart()
            }
            .buttonStyle(.bordered)
        }
    }

    /// Local-only, 10-minute expiring pasteboard write so the one-time code
    /// never syncs over Universal Clipboard.
    private func copy(_ code: String) {
        UIPasteboard.general.setItems(
            [[UIPasteboard.typeAutomatic: code]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)]
        )
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}
