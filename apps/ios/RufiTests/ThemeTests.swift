import Foundation
import Testing
@testable import Rufi

/// `Theme.palettes` stays in lockstep with `packages/brand/tokens.css`, and
/// applying a named colour persists across launches.
@MainActor
struct ThemeTests {
    @Test func palettesMatchBrandTokensCSS() throws {
        let root = URL(filePath: #filePath)
            .deletingLastPathComponent() // RufiTests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repo root
        let css = try String(contentsOf: root.appending(path: "packages/brand/tokens.css"), encoding: .utf8)

        let expected = ["white", "blue", "periwinkle", "plum", "ocean", "graphite", "sand"]
        #expect(Set(Theme.palettes.keys) == Set(expected))

        for name in expected {
            let palette = try #require(Theme.palettes[name])
            let lightBlock = try #require(Self.block(in: css, matching: #"\[data-colour="\#(name)"\]\s*\{([^}]+)\}"#),
                                          "missing light block for \(name)")
            let darkBlock = try #require(
                Self.block(in: css, matching: #"\[data-theme="dark"\]\[data-colour="\#(name)"\][^\{]*\{([^}]+)\}"#),
                "missing dark block for \(name)"
            )
            #expect(palette.light == Self.colours(from: lightBlock), "light mismatch for \(name)")
            #expect(palette.dark == Self.colours(from: darkBlock), "dark mismatch for \(name)")
        }
    }

    @Test func applyColourPersistsPerPairingAndIsolatesUnpair() throws {
        let suite = "rufi.theme.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let theme = Theme(defaults: defaults)
        theme.bind(app: "app-a")
        theme.apply(colour: "plum", for: "app-a")
        #expect(theme.colour == "plum")
        #expect(theme.light == Theme.palettes["plum"]?.light)
        #expect(theme.dark == Theme.palettes["plum"]?.dark)

        // Unknown names keep the current palette untouched.
        theme.apply(colour: "ultraviolet", for: "app-a")
        #expect(theme.colour == "plum")

        // Reloading for the same pairing restores its persisted palette.
        let reloaded = Theme(defaults: defaults)
        reloaded.bind(app: "app-a")
        #expect(reloaded.colour == "plum")

        // Unpairing clears the active palette and defaults; a second pairing
        // does not inherit the first pairing's theme or accept late responses.
        theme.forget()
        #expect(theme.owner == nil)
        #expect(theme.colour == nil)
        #expect(theme.light == nil)
        #expect(theme.dark == nil)

        theme.bind(app: "app-b")
        #expect(theme.colour == nil)
        theme.apply(colour: "plum", for: "app-a")
        #expect(theme.colour == nil)
        #expect(theme.light == nil)

        theme.apply(colour: "white", for: "app-b")
        #expect(theme.colour == "white")
        let reloadedB = Theme(defaults: defaults)
        reloadedB.bind(app: "app-b")
        #expect(reloadedB.colour == "white")
    }

    private static func block(in css: String, matching pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let range = NSRange(css.startIndex..., in: css)
        // Match standalone light `[data-colour="name"] {` without preceding `[data-theme="dark"]`.
        for match in regex.matches(in: css, range: range) {
            guard let full = Range(match.range, in: css), let body = Range(match.range(at: 1), in: css) else { continue }
            let prefixStart = css.index(full.lowerBound, offsetBy: -22, limitedBy: css.startIndex) ?? css.startIndex
            let before = css[prefixStart..<full.lowerBound]
            if !pattern.contains("data-theme"), before.contains("data-theme") { continue }
            return String(css[body])
        }
        return nil
    }

    private static func colours(from block: String) -> Theme.Colours {
        func token(_ name: String) -> String {
            let pattern = #"--\#(name):\s*(#[0-9a-fA-F]{6})\s*;"#
            guard let regex = try? NSRegularExpression(pattern: pattern),
                  let match = regex.firstMatch(in: block, range: NSRange(block.startIndex..., in: block)),
                  let value = Range(match.range(at: 1), in: block)
            else { return "" }
            return String(block[value]).lowercased()
        }
        return Theme.Colours(
            page: token("page"),
            side: token("side"),
            surface: token("surface"),
            accent: token("accent"),
            accentSoft: token("accent-soft"),
            accentInk: token("accent-ink"),
            onAccent: token("on-accent")
        )
    }
}
