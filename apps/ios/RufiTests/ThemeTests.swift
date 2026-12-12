import Foundation
import Testing
@testable import Rufi

/// `Theme.light` and `Theme.dark` stay in lockstep with `packages/brand/tokens.css`,
/// including the 6-colour chart palette.
@MainActor
struct ThemeTests {
    @Test func lightAndDarkPalettesMatchBrandTokensCSS() throws {
        let root = URL(filePath: #filePath)
            .deletingLastPathComponent() // RufiTests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repo root
        let css = try String(contentsOf: root.appending(path: "packages/brand/tokens.css"), encoding: .utf8)

        let lightBlock = try #require(Self.block(in: css, matching: #":root\s*\{([^}]+)\}"#),
                                      "missing :root light block")
        let darkBlock = try #require(Self.block(in: css, matching: #":root\[data-theme="dark"\]\s*\{([^}]+)\}"#),
                                     "missing :root[data-theme=\"dark\"] block")

        #expect(Theme.light == Self.colours(from: lightBlock))
        #expect(Theme.dark == Self.colours(from: darkBlock))
        #expect(Theme.light.ink == "#2e2e32")
        #expect(Theme.light.muted == "#6c6c75")
        #expect(Theme.dark.ink == "#e7e7e9")
        #expect(Theme.dark.muted == "#a1a1aa")
    }

    @Test func visualThemeVariablesIncludeChartPaletteAndInkTokens() throws {
        let theme = Theme()
        for dark in [false, true] {
            let payload = theme.visual(dark: dark, fontSize: 17)
            #expect(payload["scheme"] as? String == (dark ? "dark" : "light"))
            #expect(payload["framed"] as? String == "ios")
            let vars = try #require(payload["variables"] as? [String: String])
            let expectedPalette = dark ? Theme.dark : Theme.light
            #expect(vars["--ink"] == expectedPalette.ink)
            #expect(vars["--muted"] == expectedPalette.muted)
            let expectedCharts = Theme.chartHex(dark: dark)
            #expect(expectedCharts.count == 6)
            for (index, hex) in expectedCharts.enumerated() {
                #expect(vars["--chart-\(index + 1)"] == hex)
            }
        }
        let unframed = theme.visual(dark: false, fontSize: 17, framed: false)
        #expect(unframed["framed"] == nil)
    }

    private static func block(in css: String, matching pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: css, range: NSRange(css.startIndex..., in: css)),
              let body = Range(match.range(at: 1), in: css)
        else { return nil }
        return String(css[body])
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
            line: token("line"),
            ink: token("ink"),
            muted: token("muted"),
            accent: token("accent"),
            accentSoft: token("accent-soft"),
            accentInk: token("accent-ink"),
            onAccent: token("on-accent"),
            charts: (1...6).map { token("chart-\($0)") }
        )
    }
}
