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
    static let effortWords = "Medium: careful answers at a good speed. Low is faster; High and XHigh think longer."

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

    static func isCodexSignedOut(_ text: String?) -> Bool {
        guard let text else { return false }
        return text == codexSignedOut
            || (text.localizedCaseInsensitiveContains("chatgpt") && text.localizedCaseInsensitiveContains("signed out"))
    }

    /// Which provider a signed-out message names, if any.
    static func signedOutProvider(of text: String?) -> String? {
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
    static func activity(_ turn: Turn, steps: [Entry]) -> String {
        let failed = steps.count { $0.status == "failed" }
        let stopped = steps.count { $0.status == "stopped" }
        var parts = ["Activity", self.steps(steps.count)]
        if failed > 0 { parts.append("\(failed) failed") }
        if stopped > 0 { parts.append("\(stopped) stopped") }
        // A crash leaves no end to count to.
        if !(turn.status == "interrupted" && turn.endReason == nil), let start = instant(turn.startedAt),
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

    /// Plain-English summary for an Activity step on the chat surface, hiding
    /// raw MCP tool slugs, JSON schema paths, and shell commands while keeping
    /// exact raw details inside `StepDetails`.
    static func friendlyStep(_ entry: Entry) -> String {
        friendlyStep(text: entry.text, detail: entry.detail, activity: entry.activity)
    }

    static func friendlyStep(_ step: Step) -> String {
        friendlyStep(text: step.text, detail: step.detail, activity: step.activity)
    }

    static func friendlyStep(text: String, detail: String?, activity: String?) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if activity == "note" { return trimmed }

        if activity == "web_search" {
            return trimmed.isEmpty ? "Searched the web" : "Searched: \(trimmed)"
        }

        // File reads of tool schema JSONs or internal instruction files.
        let lower = trimmed.lowercased()
        if lower.hasPrefix("file ") || lower.hasPrefix("read ") || trimmed.contains("/") {
            if lower.hasSuffix(".json") && (lower.contains("antigravity") || lower.contains("/tools/") || lower.contains("schema") || lower.contains("mcp")) {
                return "Checked tools"
            }
            if lower.contains("skill.md") || lower.contains("/skills/") {
                return "Checked instructions"
            }
            if let tool = knownToolLabel(in: trimmed) {
                return lower.hasSuffix(".json") ? "Checked tools" : tool
            }
            if lower.hasPrefix("file ") || lower.hasPrefix("read ") || lower.hasPrefix("../") || lower.hasPrefix("./") || lower.hasPrefix("/") {
                return "Read file"
            }
        }

        // Known Rufi MCP/dynamic tool names (`rufi.get_device_trends`, `mcp__rufi__get_records`, etc.).
        if let label = knownToolLabel(in: trimmed) {
            return label
        }

        // Shell commands / script runs.
        if activity == "command" || looksLikeShellCommand(trimmed) {
            let firstWord = trimmed.split(whereSeparator: \.isWhitespace).first.map(String.init)?.lowercased() ?? ""
            if ["python", "python3", "node", "bun", "ruby", "Rscript".lowercased()].contains(firstWord) {
                return "Ran analysis"
            }
            if ["cat", "head", "tail", "ls", "find", "rg", "grep", "wc"].contains(firstWord) {
                return "Checked files"
            }
            return "Ran analysis"
        }

        // Unknown `server.tool_name` slug: humanize without leaking raw underscores.
        if !trimmed.contains(" "), trimmed.contains("_") || trimmed.contains(".") {
            let clean = trimmed
                .replacingOccurrences(of: "mcp__rufi__", with: "")
                .replacingOccurrences(of: "tools.", with: "")
                .replacingOccurrences(of: "rufi.", with: "")
            let bare = clean.split(separator: ".").last.map(String.init) ?? clean
            if bare.hasPrefix("save_") || bare.hasPrefix("record_") {
                return "Updated health record"
            }
            let words = bare.replacingOccurrences(of: "_", with: " ").trimmingCharacters(in: .whitespaces)
            if let first = words.first {
                return first.uppercased() + words.dropFirst()
            }
        }

        return step(trimmed, detail)
    }

    private static let toolLabels: [(String, String)] = [
        ("get_device_trends", "Checked Apple Health trends"),
        ("get_device_window", "Checked Apple Health details"),
        ("get_device_readings", "Checked Apple Health readings"),
        ("get_overview", "Checked health record"),
        ("get_records", "Checked health record"),
        ("search_records", "Checked health record"),
        ("get_documents", "Checked documents"),
        ("read_document", "Read document"),
        ("read_chat", "Checked chat history"),
        ("read_doses", "Checked medicine doses"),
        ("log_dose", "Logged medicine dose"),
        ("save_changes", "Updated health record"),
        ("save_reading", "Saved document reading"),
        ("sort_documents", "Sorted documents"),
        ("dismiss_items", "Dismissed draft items"),
        ("create_brief", "Created visit brief"),
        ("show_face", "Showed expression"),
        ("start_agent", "Started helper"),
        ("agent_status", "Checked helper"),
        ("read_agent", "Checked helper"),
        ("send_agent", "Messaged helper"),
        ("stop_agent", "Stopped helper"),
        ("waiting_messages", "Checked waiting messages"),
        ("set_agent_model", "Switched model"),
        ("usage", "Checked usage"),
    ]

    private static func knownToolLabel(in raw: String) -> String? {
        let lower = raw.lowercased()
        for (name, label) in toolLabels where lower.contains(name) {
            return label
        }
        // Match exact `ask` / `rufi.ask` without matching normal English words containing "ask".
        let normalized = lower
            .replacingOccurrences(of: "mcp__rufi__", with: "")
            .replacingOccurrences(of: "tools.", with: "")
            .replacingOccurrences(of: "rufi.", with: "")
        if normalized == "ask" { return "Asked a question" }
        if normalized.hasPrefix("save_") || normalized.hasPrefix("record_") {
            return "Updated health record"
        }
        return nil
    }

    private static func looksLikeShellCommand(_ text: String) -> Bool {
        let first = text.split(whereSeparator: \.isWhitespace).first.map(String.init)?.lowercased() ?? ""
        let shells: Set<String> = [
            "python", "python3", "node", "bash", "sh", "zsh", "sqlite3", "jq", "awk", "sed",
            "rg", "grep", "cat", "head", "tail", "ls", "find", "wc", "curl",
        ]
        return shells.contains(first)
    }
}
