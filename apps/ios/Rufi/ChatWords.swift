import Foundation

// The Mac's words for the chat, ported from transcript.tsx, activity.tsx,
// thinking.ts and dates.ts. Days and times are this iPhone's.

extension Words {
    /// The line before a day's first entry: "Today", "Yesterday", "Thu 8 Oct",
    /// and the year when it isn't this one.
    static func dayLine(_ iso: String, now: Date = .now, calendar: Calendar = .current) -> String {
        guard let at = instant(iso) else { return iso }
        if calendar.isDate(at, inSameDayAs: now) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(at, inSameDayAs: yesterday) {
            return "Yesterday"
        }
        let parts = calendar.dateComponents([.weekday, .day, .month, .year], from: at)
        let day = "\(weekdays[(parts.weekday ?? 1) - 1]) \(parts.day ?? 0) \(months[(parts.month ?? 1) - 1])"
        return parts.year == calendar.component(.year, from: now) ? day : "\(day) \(parts.year ?? 0)"
    }

    /// How long something took: "0.4s", "12s", "1m 36s".
    static func took(_ seconds: Double) -> String {
        if seconds < 60 { return seconds < 10 ? String(format: "%.1fs", seconds) : "\(Int(seconds.rounded()))s" }
        let whole = Int(seconds.rounded())
        return "\(whole / 60)m \(whole % 60)s"
    }

    /// A running clock: "0:12", "3:05".
    static func clock(_ seconds: Double) -> String {
        let whole = max(0, Int(seconds))
        return "\(whole / 60):\(String(format: "%02d", whole % 60))"
    }

    static func steps(_ count: Int) -> String {
        plural(count, "step", "steps")
    }

    /// The latest heading of a thinking summary (a paragraph that starts in
    /// bold), else its first line, without the bold.
    static func heading(_ summary: String) -> String {
        let paragraphs = summary.split(separator: /\n\s*\n/)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        let paragraph = paragraphs.last { $0.hasPrefix("**") } ?? paragraphs.first ?? ""
        let line = paragraph.split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? ""
        return line.replacingOccurrences(of: "**", with: "").trimmingCharacters(in: .whitespaces)
    }

    /// Rufi's models' names; another shows its id.
    static let models = [
        ("gpt-6-astra", "GPT-6-Astra", "codex"), ("gpt-6.1-sol", "GPT-6.1-Sol", "codex"),
        ("claude-fable-5-1", "Claude Fable 5.1", "claude"), ("claude-opus-5-5", "Claude Opus 5.5", "claude"),
        ("gemini-4-carbon", "Gemini 4 Carbon", "antigravity"), ("gemini-4-neon", "Gemini 4 Neon", "antigravity"),
    ]
    static let efforts = [("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "XHigh")]

    static func model(_ id: String) -> String {
        models.first { $0.0 == id }?.1 ?? id
    }

    /// Compact model label for the floating composer pill ("Neon", "Astra", "Opus").
    static func shortModel(_ id: String) -> String {
        switch id {
        case "gpt-6-astra": "Astra"
        case "gpt-6.1-sol": "Sol"
        case "claude-fable-5-1": "Fable"
        case "claude-opus-5-5": "Opus"
        case "gemini-4-carbon": "Carbon"
        case "gemini-4-neon": "Neon"
        default: model(id)
        }
    }

    /// Which provider runs `modelId`; Codex when unknown or unset.
    static func provider(of modelId: String?) -> String {
        guard let modelId else { return "codex" }
        return models.first { $0.0 == modelId }?.2 ?? "codex"
    }

    /// Signed-out refusals from the server (packages/contracts).
    static let codexSignedOut = "You're signed out. Sign in with ChatGPT to chat."
    static let claudeSignedOut = "You're signed out of Claude. Sign in to Claude to chat."
    static let antigravitySignedOut = "You're signed out of Antigravity. Sign in to Antigravity to chat."

    static func isSignedOut(_ text: String?) -> Bool {
        guard let text else { return false }
        return text == codexSignedOut || text == claudeSignedOut || text == antigravitySignedOut
    }

    static func isCodexSignedOut(_ text: String?, provider: String? = nil) -> Bool {
        if let provider, !provider.isEmpty { return provider == "codex" }
        guard let text else { return false }
        return text == codexSignedOut
            || (text.localizedCaseInsensitiveContains("chatgpt") && text.localizedCaseInsensitiveContains("signed out"))
    }

    /// Which provider a signed-out message names, if any: uses structured `provider`
    /// first, falling back to text matching only when an older Mac omits it.
    static func signedOutProvider(of text: String?, provider: String? = nil) -> String? {
        if let provider, !provider.isEmpty { return provider }
        guard let text else { return nil }
        if isCodexSignedOut(text) { return "codex" }
        if text == claudeSignedOut
            || (text.localizedCaseInsensitiveContains("claude") && text.localizedCaseInsensitiveContains("signed out")) {
            return "claude"
        }
        if text == antigravitySignedOut
            || (text.localizedCaseInsensitiveContains("antigravity") && text.localizedCaseInsensitiveContains("signed out")) {
            return "antigravity"
        }
        return nil
    }

    static func effort(_ id: String) -> String {
        efforts.first { $0.0 == id }?.1 ?? id
    }

    /// "Model changed: GPT-6-Astra XHigh → Claude Opus 5.5 High".
    static func modelChanged(_ turn: Turn) -> String {
        modelChanged(from: turn.before, to: Turn.RanOn(model: turn.model, effort: turn.effort))
    }

    static func modelChanged(from: Turn.RanOn?, to: Turn.RanOn) -> String {
        let ran = { (model: String, effort: String?) in ([model.isEmpty ? nil : self.model(model), effort.map(self.effort)])
            .compactMap { $0 }.joined(separator: " ") }
        return "Model changed: \(ran(from?.model ?? "", from?.effort)) → \(ran(to.model, to.effort))"
    }

    /// The waiting list's heading: what happens to its rows now.
    static func waitingHeading(_ items: [QueueItem], running: Bool) -> String {
        if running { return "Waiting · these go in order after the reply" }
        // Held for the sign-in, a row goes by itself once signed in; any other hold waits for the person.
        if items.contains(where: { $0.held != nil && $0.held != "signed_out" }) {
            return "Not sent · Rufi sends these only when you say"
        }
        if items.contains(where: { $0.held == "signed_out" }) { return "Waiting until you sign in" }
        return "Waiting"
    }

    /// Why a waiting row doesn't go by itself: Failed, or Not sent, and why as it came.
    static func held(_ item: QueueItem) -> String? {
        switch item.held {
        case "restored": "Not sent · From a backup: it waited when the backup was made."
        case "stopped": "Not sent · \(item.heldText ?? "")"
        case "failed", "open_failed": "Failed · \(item.heldText ?? "")"
        case "signed_out": item.heldText
        default: nil
        }
    }

    /// An agent's line in its sheet: "running · 1:05 · GPT-6-Astra · Medium".
    static func agent(_ agent: SubAgent, among agents: [SubAgent], now: Date) -> String {
        let elapsed = agent.working ? agent.since.flatMap(instant).map { clock(now.timeIntervalSince($0)) } : nil
        return [status(agent, among: agents), elapsed, model(agent.model), effort(agent.effort)].compactMap { $0 }.joined(separator: " · ")
    }

    /// An agent's status in words: what a waiting one waits for, the answer of
    /// the agent that started it (Rufi AI, or one of `agents`) or a sign-in.
    static func status(_ agent: SubAgent, among agents: [SubAgent]) -> String {
        switch agent.waiting {
        case "signed_out": "signed out"
        case "asked": "waiting for \(agents.first { $0.id == agent.parent }?.title ?? "Rufi AI")"
        default: agent.status
        }
    }

    /// How a reply that didn't complete ended, as Rufi says it.
    static func ending(_ turn: Turn, calendar: Calendar = .current) -> String {
        if let text = turn.endText { return text }
        guard turn.endReason == "usage_limit", let resets = turn.resetsAt, let at = instant(resets) else {
            return "This reply didn't finish."
        }
        let parts = calendar.dateComponents([.hour, .minute, .day, .month, .year], from: at)
        let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        return "This reply didn't finish. It resets at \(time) on \(parts.day ?? 0) \(months[(parts.month ?? 1) - 1]) \(parts.year ?? 0)."
    }

    /// An Activity's label once its reply ended: "Activity · 12 steps · 1 failed · 1m 36s".
    static func activity(_ turn: Turn, steps: [Entry], includeDuration: Bool = true) -> String {
        let failed = steps.count { $0.status == "failed" }
        let stopped = steps.count { $0.status == "stopped" }
        var parts = ["Activity", self.steps(steps.count)]
        if failed > 0 { parts.append("\(failed) failed") }
        if stopped > 0 { parts.append("\(stopped) stopped") }
        // A crash leaves no end to count to; segmented turns omit total-turn duration.
        if includeDuration, !(turn.status == "interrupted" && turn.endReason == nil), let start = instant(turn.startedAt),
           let end = turn.endedAt.flatMap(instant) {
            parts.append(took(end.timeIntervalSince(start)))
        }
        return parts.joined(separator: " · ")
    }

    /// A step's one line: its text, and its detail when it has one.
    static func step(_ entry: Entry) -> String {
        step(entry.text, entry.detail)
    }

    static func step(_ text: String, _ detail: String?) -> String {
        let line = detail.map { "\(text) · \($0)" } ?? text
        return line.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Whether an Activity step is a non-tool internal read of MCP tool schema
    /// JSONs or `SKILL.md` / `/skills/` instruction files that stays hidden
    /// from user-facing Activity.
    nonisolated static func isInternalPlumbing(kind: String, activity: String?, text: String, detail: String?) -> Bool {
        guard kind == "activity", activity == nil || activity == "other" else { return false }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        if lower == "toolsearch" || lower == "tool_search" {
            return true
        }
        let combined = detail.map { "\(lower) \($0.lowercased())" } ?? lower
        guard lower.hasPrefix("file ") || lower.hasPrefix("read ") || lower == "read" || lower == "skill" || trimmed.contains("/") else {
            return false
        }
        if combined.contains(".json") && (combined.contains("antigravity") || combined.contains("/tools/") || combined.contains("schema") || combined.contains("mcp")) {
            return true
        }
        return combined.contains("skill.md") || combined.contains("/skills/") || lower == "skill"
    }

    /// Plain-English summary for an Activity step on the chat surface, hiding
    /// raw MCP tool slugs, JSON schema paths, and shell commands while keeping
    /// exact raw details inside `StepDetails`.
    static func friendlyStep(_ entry: Entry) -> String {
        if entry.kind == "reply" {
            return entry.text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return friendlyStep(text: entry.text, detail: entry.detail, activity: entry.activity, status: entry.status)
    }

    static func friendlyStep(_ step: Step) -> String {
        if step.kind == "reply" {
            return step.text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return friendlyStep(text: step.text, detail: step.detail, activity: step.activity, status: step.status)
    }

    private enum StepState {
        case running, failed, stopped, done

        init(_ status: String?) {
            switch status?.lowercased() {
            case "running": self = .running
            case "failed": self = .failed
            case "stopped": self = .stopped
            default: self = .done
            }
        }
    }

    private struct StepPhrases {
        let running: String
        let done: String
        let failed: String
        let stopped: String

        init(_ running: String, _ done: String, _ failed: String, stopped: String? = nil) {
            self.running = running
            self.done = done
            self.failed = failed
            self.stopped = stopped ?? "Stopped · \(running)"
        }

        func text(for state: StepState) -> String {
            switch state {
            case .running: running
            case .done: done
            case .failed: failed
            case .stopped: stopped
            }
        }
    }

    static func friendlyStep(text: String, detail: String?, activity: String?, status: String? = nil) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let state = StepState(status)

        switch activity {
        case "note":
            return trimmed

        case "tool":
            if let name = exactRufiToolName(trimmed), let phrases = toolLabels[name] {
                return phrases.text(for: state)
            }
            if let label = humanizedToolLabel(trimmed, state: state) {
                return label
            }
            return fallbackLabel(step(trimmed, detail), state: state)

        case "command":
            return StepPhrases("Running analysis", "Ran analysis", "Analysis failed", stopped: "Analysis stopped")
                .text(for: state)

        case "web_search":
            if trimmed.isEmpty {
                return StepPhrases("Searching the web", "Searched the web", "Web search failed", stopped: "Web search stopped")
                    .text(for: state)
            }
            return StepPhrases("Searching: \(trimmed)", "Searched: \(trimmed)", "Search failed: \(trimmed)",
                               stopped: "Search stopped: \(trimmed)").text(for: state)

        case "file_change":
            return StepPhrases("Updating files", "Updated files", "Couldn't update files", stopped: "Stopped updating files")
                .text(for: state)

        case "sub_agent":
            return StepPhrases("Running helper", "Helper finished", "Helper failed", stopped: "Helper stopped")
                .text(for: state)

        case "compaction":
            return StepPhrases("Compacting chat history", "Compacted chat history", "Couldn't compact chat history",
                               stopped: "Stopped compacting chat history").text(for: state)

        case "picture":
            return StepPhrases("Creating image", "Created image", "Couldn't create image", stopped: "Stopped creating image")
                .text(for: state)

        default:
            // Non-tool steps (`other` / `nil`): file reads of tool schema JSONs or
            // internal instruction files, never substring-matching Rufi tool names.
            let lower = trimmed.lowercased()
            if lower == "toolsearch" || lower == "tool_search" {
                return StepPhrases("Checking tools", "Checked tools", "Couldn't check tools").text(for: state)
            }
            let combined = detail.map { "\(lower) \($0.lowercased())" } ?? lower
            if lower.hasPrefix("file ") || lower.hasPrefix("read ") || lower == "read" || lower == "skill" || trimmed.contains("/") {
                if combined.contains(".json") && (combined.contains("antigravity") || combined.contains("/tools/") || combined.contains("schema") || combined.contains("mcp")) {
                    return StepPhrases("Checking tools", "Checked tools", "Couldn't check tools").text(for: state)
                }
                if combined.contains("skill.md") || combined.contains("/skills/") || lower == "skill" {
                    return StepPhrases("Checking instructions", "Checked instructions", "Couldn't check instructions").text(for: state)
                }
                if lower.hasPrefix("file ") || lower.hasPrefix("read ") || lower == "read"
                    || lower.hasPrefix("../") || lower.hasPrefix("./") || lower.hasPrefix("/") {
                    return StepPhrases("Reading file", "Read file", "Couldn't read file").text(for: state)
                }
            }
            return fallbackLabel(step(trimmed, detail), state: state)
        }
    }

    private static let toolLabels: [String: StepPhrases] = [
        "get_device_trends": StepPhrases("Checking Apple Health trends", "Checked Apple Health trends", "Couldn't check Apple Health trends"),
        "get_device_window": StepPhrases("Checking Apple Health details", "Checked Apple Health details", "Couldn't check Apple Health details"),
        "get_device_readings": StepPhrases("Checking Apple Health readings", "Checked Apple Health readings", "Couldn't check Apple Health readings"),
        "get_health_series": StepPhrases("Checking health trends", "Checked health trends", "Couldn't check health trends"),
        "get_overview": StepPhrases("Checking health record", "Checked health record", "Couldn't check health record"),
        "get_records": StepPhrases("Checking health record", "Checked health record", "Couldn't check health record"),
        "search_records": StepPhrases("Checking health record", "Checked health record", "Couldn't check health record"),
        "get_documents": StepPhrases("Checking documents", "Checked documents", "Couldn't check documents"),
        "read_document": StepPhrases("Reading document", "Read document", "Couldn't read document"),
        "read_chat": StepPhrases("Checking chat history", "Checked chat history", "Couldn't check chat history"),
        "read_doses": StepPhrases("Checking medicine doses", "Checked medicine doses", "Couldn't check medicine doses"),
        "log_dose": StepPhrases("Logging medicine dose", "Logged medicine dose", "Couldn't log medicine dose"),
        "save_changes": StepPhrases("Updating health record", "Updated health record", "Couldn't update health record"),
        "save_reading": StepPhrases("Saving document reading", "Saved document reading", "Couldn't save document reading"),
        "sort_documents": StepPhrases("Sorting documents", "Sorted documents", "Couldn't sort documents"),
        "dismiss_items": StepPhrases("Dismissing draft items", "Dismissed draft items", "Couldn't dismiss draft items"),
        "create_brief": StepPhrases("Creating visit brief", "Created visit brief", "Couldn't create visit brief"),
        "show_face": StepPhrases("Showing expression", "Showed expression", "Couldn't show expression"),
        "ask": StepPhrases("Asking a question", "Asked a question", "Couldn't ask a question"),
        "start_agent": StepPhrases("Starting helper", "Started helper", "Couldn't start helper"),
        "agent_status": StepPhrases("Checking helper", "Checked helper", "Couldn't check helper"),
        "read_agent": StepPhrases("Checking helper", "Checked helper", "Couldn't check helper"),
        "send_agent": StepPhrases("Messaging helper", "Messaged helper", "Couldn't message helper"),
        "stop_agent": StepPhrases("Stopping helper", "Stopped helper", "Couldn't stop helper"),
        "waiting_messages": StepPhrases("Checking waiting messages", "Checked waiting messages", "Couldn't check waiting messages"),
        "set_agent_model": StepPhrases("Switching model", "Switched model", "Couldn't switch model"),
        "usage": StepPhrases("Checking usage", "Checked usage", "Couldn't check usage"),
    ]

    /// Extracts an exact Rufi tool slug (`rufi.<name>`, `mcp__rufi__<name>`, or bare `<name>`)
    /// only when the input is a single structured tool identifier with no spaces or paths.
    private static func exactRufiToolName(_ raw: String) -> String? {
        guard !raw.isEmpty,
              !raw.contains(where: \.isWhitespace),
              !raw.contains("/") else { return nil }
        let lower = raw.lowercased()
        let bare: String
        if lower.hasPrefix("rufi.") {
            bare = String(lower.dropFirst("rufi.".count))
        } else if lower.hasPrefix("mcp__rufi__") {
            bare = String(lower.dropFirst("mcp__rufi__".count))
        } else if !lower.contains(".") {
            bare = lower
        } else {
            return nil
        }
        guard !bare.isEmpty, !bare.contains(".") else { return nil }
        return bare
    }

    private static func humanizedToolLabel(_ raw: String, state: StepState) -> String? {
        guard !raw.isEmpty, !raw.contains(where: \.isWhitespace), !raw.contains("/") else { return nil }
        let bare: String
        if raw.lowercased().hasPrefix("mcp__") {
            let parts = raw.split(separator: "_", omittingEmptySubsequences: false)
            // `mcp__<server>__<tool>` -> take everything after the second `__`.
            if let range = raw.range(of: "__", range: raw.index(raw.startIndex, offsetBy: 5)..<raw.endIndex) {
                bare = String(raw[range.upperBound...])
            } else {
                _ = parts
                bare = raw
            }
        } else {
            bare = raw.split(separator: ".").last.map(String.init) ?? raw
        }
        let words = bare.replacingOccurrences(of: "_", with: " ").trimmingCharacters(in: .whitespaces)
        guard let first = words.first else { return nil }
        let title = first.uppercased() + words.dropFirst()
        return switch state {
        case .running: "Running \(words.lowercased())"
        case .done: title
        case .failed: "\(title) failed"
        case .stopped: "\(title) stopped"
        }
    }

    private static func fallbackLabel(_ base: String, state: StepState) -> String {
        switch state {
        case .failed: "\(base) (failed)"
        case .stopped: "\(base) (stopped)"
        case .running, .done: base
        }
    }
}
