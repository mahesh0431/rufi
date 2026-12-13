import SwiftUI

/// What waits to go to the AI, over the box, as the Mac's waiting list
/// (waiting.tsx): the person's messages and Rufi's notes, in the order they
/// go, a short list that scrolls when long. A waiting message can be
/// steered into the running reply, edited, moved (touch and hold, then
/// drag) or removed; one Rufi didn't send says Failed, or Not sent, with
/// why as it came, and goes only when the person sends it.
struct WaitingList: View {
    let chat: ChatModel
    /// Opens a waiting message's words to edit.
    let edit: (QueueItem) -> Void
    /// Rufi can't be reached: disables the Sign in button on Codex holds.
    var away = false
    /// Opens ChatGPT device-code sign-in for a Codex signed-out hold.
    var signIn: (() -> Void)?
    @Environment(Theme.self) private var theme
    @State private var height: CGFloat = 0

    var body: some View {
        let items = chat.waiting
        if !items.isEmpty || chat.queueProblem != nil {
            let running = chat.transcript.running != nil
            let movable = items.count { $0.state == "waiting" } > 1
            VStack(alignment: .leading, spacing: 2) {
                Text(Words.waitingHeading(items, running: running))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .padding(.top, 6)
                if let problem = chat.queueProblem {
                    Text(problem).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 12)
                }
                List {
                    ForEach(items) { item in
                        WaitingRow(item: item, running: running, chat: chat, away: away, edit: { edit(item) }, signIn: signIn)
                            .listRowBackground(Color.clear)
                            .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 6))
                            .moveDisabled(!movable || item.state != "waiting" || item.held != nil)
                            .listRowSeparator(item.id == items.last?.id ? .hidden : .automatic, edges: .bottom)
                    }
                    .onMove { from, to in
                        var moved = items
                        moved.move(fromOffsets: from, toOffset: to)
                        Task { await chat.reorder(moved.filter { $0.state == "waiting" }.map(\.id)) }
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .environment(\.defaultMinListRowHeight, 36)
                .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { height = $1 }
                // A long list scrolls here; the box stays where it is.
                .frame(height: min(max(height, 36), 160))
            }
            .background(theme.surface, in: .rect(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Color(.separator), lineWidth: 0.5) }
            .padding(.horizontal, 10)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Waiting messages")
        }
    }
}

/// A row of what waits: Rufi's note marked as Rufi's, its chips, its words,
/// why it is held, and what can be done with it now.
struct WaitingRow: View {
    enum Action: Hashable {
        /// A held message goes now: sent, or with the AI's thread opened again.
        case send
        /// A message whose AI thread didn't open goes in a new thread.
        case newThread
        /// A Codex signed-out hold: sign back in to ChatGPT on this iPhone.
        case signIn
        /// A waiting message goes into the running reply.
        case steer
        case edit
        case remove
    }

    let item: QueueItem
    let running: Bool
    let chat: ChatModel
    var away = false
    let edit: () -> Void
    var signIn: (() -> Void)?

    var body: some View {
        let canSignInCodex = signIn != nil
            && Self.isCodexSignedOutHold(item, chatModel: chat.transcript.chat?.model)
        HStack(spacing: 6) {
            if item.origin != "person" {
                // Rufi's note for the AI: never the person's words.
                Image(systemName: "bell").font(.footnote).foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 2) {
                if item.origin != "person" { Text("Rufi's note").font(.caption).foregroundStyle(.secondary) }
                if !item.refs.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 4) { ForEach(item.refs.indices, id: \.self) { ChipLabel(chip: item.refs[$0]) } }
                    }
                }
                Text(item.text).font(.subheadline).lineLimit(2)
                if let why = Words.held(item) { Text(why).font(.caption).foregroundStyle(.secondary) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            ForEach(Self.actions(item, running: running, canSignInCodex: canSignInCodex), id: \.self) { button($0) }
        }
    }

    /// Whether a `signed_out` hold is waiting on ChatGPT (Codex), not Claude or Antigravity.
    /// Uses structured `heldProvider` first; falls back to text/model only for older Macs.
    static func isCodexSignedOutHold(_ item: QueueItem, chatModel: String?) -> Bool {
        guard item.held == "signed_out" else { return false }
        if let provider = item.heldProvider, !provider.isEmpty {
            return provider == "codex"
        }
        if let text = item.heldText {
            if text.localizedCaseInsensitiveContains("claude")
                || text.localizedCaseInsensitiveContains("antigravity") {
                return false
            }
            if Words.isCodexSignedOut(text) { return true }
        }
        return Words.provider(of: chatModel) == "codex"
    }

    /// What a row offers, as the Mac's: a held one, Send (and New thread
    /// when its AI thread didn't open, unless a reply runs), except signed-out
    /// holds hide Send and offer Sign in for Codex; one free to go, Steer
    /// while a reply runs; a waiting message of the person's, Edit; any
    /// waiting row, Remove. One being given to the AI, nothing.
    static func actions(_ item: QueueItem, running: Bool, canSignInCodex: Bool = false) -> [Action] {
        let waiting = item.state == "waiting"
        var actions: [Action] = []
        if item.held == "open_failed", item.holdId != nil {
            actions.append(.send)
            if !running { actions.append(.newThread) }
        } else if waiting, item.held == "signed_out" {
            if canSignInCodex { actions.append(.signIn) }
        } else if waiting, item.held != nil {
            actions.append(.send)
        } else if waiting, running {
            actions.append(.steer)
        }
        if waiting, item.origin == "person" { actions.append(.edit) }
        if waiting { actions.append(.remove) }
        return actions
    }

    @ViewBuilder
    private func button(_ action: Action) -> some View {
        let one = "\(ChatModel.one(item))"
        switch action {
        case .send:
            icon("Send", "arrow.up") {
                if let hold = item.holdId, item.held == "open_failed" {
                    await chat.change("POST", "\(one)/recover", body: ["hold": hold, "choice": "retry"], sends: true)
                } else {
                    await chat.change("POST", "\(one)/send", sends: true)
                }
            }
        case .newThread:
            Button("New thread") {
                Task {
                    await chat.change("POST", "\(one)/recover", body: ["hold": item.holdId ?? "", "choice": "new_thread"],
                                      sends: true)
                }
            }
            .font(.caption)
            .buttonStyle(.bordered)
            .controlSize(.small)
            .fixedSize()
        case .signIn:
            if let signIn {
                Button("Sign in", systemImage: "key", action: signIn)
                    .font(.caption)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .fixedSize()
                    .disabled(away)
            }
        case .steer:
            icon("Steer", "arrow.triangle.merge") { await chat.change("POST", "\(one)/steer", sends: true) }
        case .edit:
            Button("Edit", systemImage: "pencil", action: edit)
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .frame(width: 30, height: 30)
                .foregroundStyle(.secondary)
        case .remove:
            icon("Remove", "xmark") { await chat.change("DELETE", one) }
        }
    }

    private func icon(_ name: String, _ symbol: String, _ act: @escaping () async -> Void) -> some View {
        Button(name, systemImage: symbol) { Task { await act() } }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
            .frame(width: 30, height: 30)
            .foregroundStyle(.secondary)
    }
}

/// Edit: a waiting message's words, saved over it. It closes once Rufi
/// keeps them; until then they stay here, with why they weren't saved.
struct EditWaiting: View {
    let item: QueueItem
    let chat: ChatModel
    @State private var text: String
    @State private var saving = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    init(item: QueueItem, chat: ChatModel) {
        self.item = item
        self.chat = chat
        _text = State(initialValue: item.text)
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                if let problem {
                    Text(problem).font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 16)
                }
                TextEditor(text: $text)
                    .focused($focused)
                    // While Save runs, the words it saves are the ones here.
                    .disabled(saving)
                    .padding(.horizontal, 12)
                    .accessibilityLabel("Waiting message")
            }
            .navigationTitle("Waiting message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    Button("Save", systemImage: "checkmark") {
                        saving = true
                        Task {
                            if await chat.change("PUT", ChatModel.one(item), body: ["text": words]) {
                                dismiss()
                            } else {
                                problem = chat.queueProblem
                                saving = false
                                focused = true
                            }
                        }
                    }
                    .disabled(words.isEmpty || saving)
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }
}
