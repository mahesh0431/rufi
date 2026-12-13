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

    /// Legacy fallback filter for older rows saved before server-side filtering:
    /// hides ToolSearch, Skill, bundled SKILL.md reads, and internal MCP schema
    /// JSONs while never hiding user workspace files like `work/glucose-schema.json`.
    nonisolated static func isInternalPlumbing(kind: String, activity: String?, text: String, detail: String?) -> Bool {
        guard kind == "activity", activity == nil || activity == "other" else { return false }
        let lower = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower == "toolsearch" || lower == "tool_search" || lower == "skill" { return true }
        return candidatePaths(text: text, detail: detail).contains {
            !isUserWorkspacePath($0) && (isBundledSkillPath($0) || isInternalMcpSchemaPath($0))
        }
    }

    /// Plain-English summary for an Activity step on the chat surface: prefers the
    /// server-formatted label directly and falls back cleanly for legacy rows.
    static func friendlyStep(_ entry: Entry) -> String {
        if entry.kind == "reply" { return entry.text.trimmingCharacters(in: .whitespacesAndNewlines) }
        return friendlyStep(text: entry.text, detail: entry.detail, activity: entry.activity, status: entry.status)
    }

    static func friendlyStep(_ step: Step) -> String {
        if step.kind == "reply" { return step.text.trimmingCharacters(in: .whitespacesAndNewlines) }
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

    private static func pick(_ running: String, _ done: String, _ failed: String, stopped: String? = nil, for state: StepState) -> String {
        switch state {
        case .running: running
        case .done: done
        case .failed: failed
        case .stopped: stopped ?? "Stopped · \(running)"
        }
    }

    static func friendlyStep(text: String, detail: String?, activity: String?, status: String? = nil) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let state = StepState(status)

        switch activity {
        case "note": return trimmed
        case "tool":
            if let name = exactRufiToolName(trimmed), let label = legacyToolLabel(name, state: state) {
                return label
            }
            return humanizedToolSlug(trimmed, state: state) ?? trimmed
        case "command":
            return pick("Running analysis", "Ran analysis", "Analysis failed", stopped: "Analysis stopped", for: state)
        case "web_search":
            if trimmed.isEmpty {
                return pick("Searching the web", "Searched the web", "Web search failed", stopped: "Web search stopped", for: state)
            }
            if trimmed.hasPrefix("Searching:") || trimmed.hasPrefix("Searched:")
                || trimmed.hasPrefix("Search failed:") || trimmed.hasPrefix("Search stopped:")
                || trimmed.hasPrefix("Web search") {
                return trimmed
            }
            return pick("Searching: \(trimmed)", "Searched: \(trimmed)", "Search failed: \(trimmed)",
                        stopped: "Search stopped: \(trimmed)", for: state)
        case "file_change":
            return pick("Updating files", "Updated files", "Couldn't update files", stopped: "Stopped updating files", for: state)
        case "sub_agent":
            return pick("Running helper", "Helper finished", "Helper failed", stopped: "Helper stopped", for: state)
        case "compaction":
            return pick("Compacting chat history", "Compacted chat history", "Couldn't compact chat history",
                        stopped: "Stopped compacting chat history", for: state)
        case "picture":
            return pick("Creating image", "Created image", "Couldn't create image", stopped: "Stopped creating image", for: state)
        default:
            let lower = trimmed.lowercased()
            if lower == "toolsearch" || lower == "tool_search" {
                return pick("Checking tools", "Checked tools", "Couldn't check tools", for: state)
            }
            let paths = candidatePaths(text: trimmed, detail: detail)
            if paths.contains(where: { !isUserWorkspacePath($0) && isInternalMcpSchemaPath($0) }) {
                return pick("Checking tools", "Checked tools", "Couldn't check tools", for: state)
            }
            if lower == "skill" || paths.contains(where: { !isUserWorkspacePath($0) && isBundledSkillPath($0) }) {
                return pick("Checking instructions", "Checked instructions", "Couldn't check instructions", for: state)
            }
            if lower.hasPrefix("file ") || lower.hasPrefix("read ") || lower == "read"
                || lower.hasPrefix("../") || lower.hasPrefix("./") || lower.hasPrefix("/") {
                return pick("Reading file", "Read file", "Couldn't read file", for: state)
            }
            return trimmed
        }
    }

    /// Compact legacy fallback for older Macs / historical rows saved with raw Rufi tool slugs.
    private static let legacyCheckTools: [String: String] = [
        "get_device_trends": "health device trends", "get_device_window": "health device details",
        "get_device_readings": "health device readings", "get_overview": "health record",
        "get_records": "health record", "get_documents": "documents", "read_chat": "chat history",
        "read_doses": "medicine doses", "agent_status": "helper", "read_agent": "helper",
        "waiting_messages": "waiting messages", "usage": "usage",
    ]
    private static let legacyActionTools: [String: (String, String, String, String)] = [
        "query_health_data": ("Querying", "Queried", "query", "health data"),
        "log_dose": ("Logging", "Logged", "log", "medicine dose"),
        "save_changes": ("Updating", "Updated", "update", "health record"),
        "save_reading": ("Saving", "Saved", "save", "document reading"),
        "sort_documents": ("Sorting", "Sorted", "sort", "documents"),
        "dismiss_items": ("Dismissing", "Dismissed", "dismiss", "draft items"),
        "create_brief": ("Creating", "Created", "create", "visit brief"),
        "show_face": ("Showing", "Showed", "show", "expression"),
        "ask": ("Asking", "Asked", "ask", "a question"),
        "start_agent": ("Starting", "Started", "start", "helper"),
        "send_agent": ("Messaging", "Messaged", "message", "helper"),
        "stop_agent": ("Stopping", "Stopped", "stop", "helper"),
        "set_agent_model": ("Switching", "Switched", "switch", "model"),
    ]

    private static func legacyToolLabel(_ name: String, state: StepState) -> String? {
        if let what = legacyCheckTools[name] {
            return pick("Checking \(what)", "Checked \(what)", "Couldn't check \(what)", for: state)
        }
        if let a = legacyActionTools[name] {
            return pick("\(a.0) \(a.3)", "\(a.1) \(a.3)", "Couldn't \(a.2) \(a.3)", for: state)
        }
        return nil
    }

    private nonisolated static func candidatePaths(text: String, detail: String?) -> [String] {
        var paths: [String] = []
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        if lower.hasPrefix("file ") { paths.append(String(trimmed.dropFirst(5))) }
        else if lower.hasPrefix("read ") { paths.append(String(trimmed.dropFirst(5))) }
        else if trimmed.contains("/") { paths.append(trimmed) }
        if let detail, !detail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { paths.append(detail) }
        return paths.map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: CharacterSet(charactersIn: "'\"`"))
                .replacingOccurrences(of: "\\", with: "/")
        }
    }

    private nonisolated static func isUserWorkspacePath(_ path: String) -> Bool {
        path.range(of: #"(?:^|/)work/"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private nonisolated static func isBundledSkillPath(_ path: String) -> Bool {
        path.range(of: #"(?:^|/)skills/[a-z0-9-]+/skill\.md$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private nonisolated static func isInternalMcpSchemaPath(_ path: String) -> Bool {
        path.range(
            of: #"(?:^|/)(?:mcp/[^/\s]+/(?:[^/\s]+\.json|instructions\.md)|(?:antigravity(?:-[^/\s]+)?|\.rufi)/(?:[^/\s]+/)*(?:tools|mcp)/[^/\s]+\.json)$"#,
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    private static func exactRufiToolName(_ raw: String) -> String? {
        guard !raw.isEmpty, !raw.contains(where: \.isWhitespace), !raw.contains("/") else { return nil }
        let lower = raw.lowercased()
        let bare = lower.hasPrefix("rufi.") ? String(lower.dropFirst(5))
            : lower.hasPrefix("mcp__rufi__") ? String(lower.dropFirst(11))
            : !lower.contains(".") ? lower : ""
        return !bare.isEmpty && !bare.contains(".") ? bare : nil
    }

    private static func humanizedToolSlug(_ raw: String, state: StepState) -> String? {
        guard !raw.isEmpty, !raw.contains(where: \.isWhitespace), !raw.contains("/"),
              raw.contains(".") || raw.contains("_") else { return nil }
        let bare: String
        if raw.lowercased().hasPrefix("mcp__"),
           let range = raw.range(of: "__", range: raw.index(raw.startIndex, offsetBy: 5)..<raw.endIndex) {
            bare = String(raw[range.upperBound...])
        } else {
            bare = raw.split(separator: ".").last.map(String.init) ?? raw
        }
        let words = bare.replacingOccurrences(of: "_", with: " ").trimmingCharacters(in: .whitespaces)
        guard let first = words.first else { return nil }
        let title = first.uppercased() + words.dropFirst()
        return pick("Running \(words.lowercased())", title, "\(title) failed", stopped: "\(title) stopped", for: state)
    }
}
