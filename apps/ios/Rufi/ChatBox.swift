import SwiftUI

/// The chat's floating Liquid Glass composer pill:
/// - At rest: circular `+`, text field, compact `Model ▾` pill, and crisp circular send button.
/// - Keyboard raised or typing: expanded pill with multiline text field above `+`, `Model · Effort ▾`,
///   context `%` ring, and send button.
struct ChatBoxView: View {
    static let showContextUsedKey = "rufi.showContextUsed"

    let shell: Shell
    let chat: ChatModel
    let keyboardRaised: Bool
    /// Rufi stands behind the box: the chat is empty.
    var peeking = false
    var signIn: (() -> Void)?
    @Environment(Theme.self) private var theme
    @AppStorage(Self.showContextUsedKey) private var showContextUsed = false
    @FocusState private var focused: Bool
    @State private var lit = false
    @State private var meter = false
    /// Where `+` adds documents from now.
    @State private var adding: AddFrom?
    @State private var sendHaptic = 0

    var body: some View {
        let expanded = keyboardRaised || !chat.text.isEmpty || !chat.chips.isEmpty
        let away = shell.away
        let editable = chat.loaded && !chat.readOnly
        VStack(spacing: 4) {
            // While Rufi can't be reached, the pill over the box says so.
            if !away { BoxLine(chat: chat, signIn: signIn) }
            VStack(alignment: .leading, spacing: expanded ? 6 : 0) {
                if !chat.chips.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(chat.chips, id: \.ref.key) { chip in
                                ChipView(chip: chip, removable: editable) { Task { await chat.remove(chip) } }
                            }
                        }
                        .padding(.top, 4)
                    }
                    .padding(.horizontal, 6)
                }

                ComposerLayout(expanded: expanded) {
                    AttachButton(disabled: !shell.canAddDocuments) { adding = $0 }
                    TextField("Ask Rufi",
                              text: Binding { chat.text } set: { chat.typed($0) }, axis: .vertical)
                        .lineLimit(expanded ? 1...5 : 1...1)
                        .focused($focused)
                        .disabled(!editable)
                        .padding(.horizontal, expanded ? 8 : 0)
                        .padding(.top, 6)
                        .padding(.bottom, expanded ? 2 : 6)
                        .accessibilityLabel("Message to Rufi")
                    HStack(spacing: 8) {
                        if !away {
                            modelPill(compact: !expanded)
                            if expanded, showContextUsed, let used { meter(used) }
                        }
                        send()
                    }
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .glassEffect(.regular.interactive(), in: .rect(cornerRadius: expanded ? 24 : 26))
            .overlay {
                if lit {
                    RoundedRectangle(cornerRadius: expanded ? 24 : 26)
                        .strokeBorder(theme.accent, lineWidth: 2)
                }
            }
            .peeking(.greeting, up: peeking, x: 14)
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 6)
        .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.45), trigger: sendHaptic)
        .onChange(of: focused) { _, isFocused in
            shell.composerFocused = isFocused
        }
        .onChange(of: chat.asked) {
            lit = true
            Task {
                try? await Task.sleep(for: .milliseconds(900))
                lit = false
            }
        }
        .onAppear {
            if editable && chat.pendingComposerFocus {
                focused = true
                chat.consumeComposerFocus()
            }
        }
        .onChange(of: chat.focusComposer) {
            if editable && chat.pendingComposerFocus {
                focused = true
                chat.consumeComposerFocus()
            }
        }
        .onChange(of: editable) { _, canEdit in
            if canEdit && chat.pendingComposerFocus {
                focused = true
                chat.consumeComposerFocus()
            }
        }
        // Leaving the screen keeps what is typed now.
        .onDisappear {
            if focused { focused = false }
            shell.composerFocused = false
            chat.clearPendingComposerFocus()
            if editable { chat.save() }
        }
        .addingDocuments(shell: shell, from: $adding)
    }

    /// How much of the AI's memory the chat uses, in percent.
    private var used: Int? {
        guard let context = chat.transcript.chat?.context, context.window > 0 else { return nil }
        return min(100, max(0, Int((100 * Double(context.tokens) / Double(context.window)).rounded())))
    }

    /// Send, or while a reply runs: Stop, or Steer or Queue (as the Mac's
    /// setting says) once there are words. While Rufi can't be reached,
    /// Send keeps the message to send when it can.
    @ViewBuilder
    private func send() -> some View {
        let button = chat.working && !shell.away && !chat.readOnly ? (chat.hasText ? chat.whileReplying : "stop") : "send"
        let can = !chat.readOnly && (button == "stop" || (chat.loaded && chat.hasText))
        Button {
            sendHaptic += 1
            if button == "stop" { Task { await chat.stop() } } else { chat.send() }
        } label: {
            Image(systemName: Self.symbol(button))
                .font(.system(size: 15, weight: .semibold))
                .frame(width: 34, height: 34)
                .foregroundStyle(button == "stop" ? Color(.systemBackground) : can ? theme.onAccent : .white)
                .background(button == "stop" ? Color(.label) : can ? theme.accent : Color(.systemGray3), in: .circle)
        }
        .disabled(!can)
        .accessibilityLabel(button.capitalized)
    }

    private static func symbol(_ button: String) -> String {
        switch button {
        case "stop": "stop.fill"
        case "steer": "arrow.triangle.merge"
        case "queue": "text.badge.plus"
        default: "arrow.up"
        }
    }

    struct PickerModel: Equatable {
        let id: String
        let name: String
        let available: Bool
    }

    /// Models shown in the picker: every signed-in provider's models, plus the
    /// chat's currently selected model (disabled) if its provider signed out.
    static func pickerModels(signedIn: Set<String>, currentModel: String?) -> [PickerModel] {
        Words.models.compactMap { id, name, provider in
            if signedIn.contains(provider) {
                return PickerModel(id: id, name: name, available: true)
            }
            if id == currentModel {
                return PickerModel(id: id, name: name, available: false)
            }
            return nil
        }
    }

    /// The model and the effort, from the next reply; only signed-in providers'
    /// models show (plus the chat's active model disabled if its provider signed out).
    private func modelPill(compact: Bool) -> some View {
        let info = chat.transcript.chat
        let available = Words.models.filter { chat.signedIn.contains($0.2) }
        let model = info?.model ?? available.first?.0 ?? Words.models[0].0
        let effort = info?.effort ?? "medium"
        let items = Self.pickerModels(signedIn: chat.signedIn, currentModel: info?.model)
        return Menu {
            if !items.isEmpty {
                Picker("Model", selection: Binding { model } set: { id in Task { await chat.choose("model", id) } }) {
                    ForEach(items, id: \.id) { item in
                        Text(item.name).tag(item.id).selectionDisabled(!item.available)
                    }
                }
                .pickerStyle(.inline)
            }
            if available.isEmpty, let signIn {
                Button("Sign in with ChatGPT", systemImage: "key", action: signIn)
            }
            Picker("Effort", selection: Binding { effort } set: { id in Task { await chat.choose("effort", id) } }) {
                ForEach(Words.efforts, id: \.0) { Text($0.1).tag($0.0) }
            }
            .pickerStyle(.inline)
        } label: {
            HStack(spacing: 4) {
                if compact {
                    Text(Words.shortModel(model)).lineLimit(1)
                } else {
                    Text("\(Words.shortModel(model)) · \(Words.effort(effort))").lineLimit(1)
                }
                Image(systemName: "chevron.down")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Color(.label))
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(Color(.tertiarySystemFill), in: .capsule)
            .fixedSize(horizontal: true, vertical: false)
        }
        .menuOrder(.fixed)
        .accessibilityLabel("Model and effort: \(Words.model(model)), \(Words.effort(effort))")
    }

    /// How much of the AI's memory the chat uses; a tap says what it means.
    private func meter(_ used: Int) -> some View {
        Button { meter = true } label: {
            ZStack {
                Circle().stroke(.secondary.opacity(0.25), lineWidth: 2.5)
                Circle().trim(from: 0, to: Double(used) / 100)
                    .stroke(theme.accent, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                Text("\(used)%")
                    .font(.system(size: 10, weight: .medium).monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            .frame(width: 34, height: 34)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Context used: \(used)%")
        .popover(isPresented: $meter) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Context used: \(used)%").bold()
                Text("Of the AI's memory for this chat. Near full, Codex compacts the chat history.")
            }
            .font(.footnote)
            .padding()
            .frame(width: 260)
            .presentationCompactAdaptation(.popover)
        }
    }
}

/// Single-row (collapsed) or two-row (expanded) composer layout that keeps ONE
/// stable `TextField` identity so tapping to focus never drops keyboard focus.
/// Subviews in order: `[attach, field, trailing]`.
private struct ComposerLayout: Layout {
    let expanded: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard subviews.count == 3 else { return .zero }
        let attach = subviews[0].sizeThatFits(.unspecified)
        let trailing = subviews[2].sizeThatFits(.unspecified)
        if expanded {
            let field = subviews[1].sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
            let totalWidth = proposal.width ?? max(field.width, attach.width + trailing.width + 8)
            let row2 = max(attach.height, trailing.height)
            return CGSize(width: totalWidth, height: field.height + 6 + row2)
        } else {
            let spacing: CGFloat = 8
            let fieldWidth = proposal.width.map { max(0, $0 - attach.width - trailing.width - spacing * 2) }
            let field = subviews[1].sizeThatFits(ProposedViewSize(width: fieldWidth, height: nil))
            let totalWidth = proposal.width ?? (attach.width + field.width + trailing.width + spacing * 2)
            return CGSize(width: totalWidth, height: max(attach.height, field.height, trailing.height))
        }
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 3 else { return }
        let attach = subviews[0].sizeThatFits(.unspecified)
        let trailing = subviews[2].sizeThatFits(.unspecified)
        if expanded {
            let fieldProposal = ProposedViewSize(width: bounds.width, height: nil)
            let field = subviews[1].sizeThatFits(fieldProposal)
            subviews[1].place(at: CGPoint(x: bounds.minX, y: bounds.minY), anchor: .topLeading, proposal: fieldProposal)
            let row2Mid = bounds.minY + field.height + 6 + max(attach.height, trailing.height) / 2
            subviews[0].place(at: CGPoint(x: bounds.minX, y: row2Mid), anchor: .leading, proposal: .unspecified)
            subviews[2].place(at: CGPoint(x: bounds.maxX, y: row2Mid), anchor: .trailing, proposal: .unspecified)
        } else {
            let spacing: CGFloat = 8
            let midY = bounds.midY
            let fieldWidth = max(0, bounds.width - attach.width - trailing.width - spacing * 2)
            subviews[0].place(at: CGPoint(x: bounds.minX, y: midY), anchor: .leading, proposal: .unspecified)
            subviews[1].place(at: CGPoint(x: bounds.minX + attach.width + spacing, y: midY),
                              anchor: .leading, proposal: ProposedViewSize(width: fieldWidth, height: nil))
            subviews[2].place(at: CGPoint(x: bounds.maxX, y: midY), anchor: .trailing, proposal: .unspecified)
        }
    }
}

/// A chip in the box: what it is, and ✕ to take it out.
private struct ChipView: View {
    let chip: Chip
    let removable: Bool
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: ChipLabel.symbol(chip.ref.type))
                .font(.footnote)
                .foregroundStyle(.secondary)
            Text(chip.label.isEmpty ? "Adding…" : chip.label)
                .font(.footnote)
                .lineLimit(1)
                .frame(maxWidth: 220, alignment: .leading)
            if chip.ref.readAgain == true {
                Text("· read again").font(.footnote).foregroundStyle(.secondary)
            }
            if removable {
                Button("Take \(chip.label) out of the message", systemImage: "xmark", action: remove)
                    .labelStyle(.iconOnly)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(Color(.tertiarySystemFill), in: .rect(cornerRadius: 10))
    }
}

/// Under the chat: a reminder to check what the AI says. One line, a little
/// smaller where needed; two lines at the largest text sizes.
struct Disclaimer: View {
    private let words = "AI can make mistakes. Check important health decisions with your doctor."
    @ScaledMetric(relativeTo: .caption2) private var size: CGFloat = 11

    var body: some View {
        ViewThatFits(in: .horizontal) {
            Text(words).font(.system(size: size)).lineLimit(1)
            Text(words).font(.system(size: size * 0.88)).lineLimit(1)
            Text(words).font(.system(size: size)).multilineTextAlignment(.center)
        }
        .foregroundStyle(.secondary)
        .padding(.top, 2)
    }
}

/// The box's line over it, here and on a page's bar: why the box can't
/// keep or send what it has, why a message came back to it, or Not saved,
/// with Retry.
struct BoxLine: View {
    let chat: ChatModel
    var signIn: (() -> Void)?

    var body: some View {
        if let line = chat.line {
            HStack(spacing: 8) {
                Text(line)
                if chat.retry {
                    Button("Retry", systemImage: "arrow.clockwise") { chat.save() }
                } else if chat.canSignInCodex, let signIn {
                    Button("Sign in", systemImage: "key", action: signIn)
                }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
        }
    }
}
