import SwiftUI
import UIKit

/// Rufi's calm light and dark colour tokens, the Mac app's in `packages/brand/tokens.css`.
@Observable
final class Theme {
    /// One colour mode's hex tokens, as `#rrggbb`.
    struct Colours: Equatable, Sendable {
        let page: String
        let side: String
        let surface: String
        let line: String
        let ink: String
        let muted: String
        let accent: String
        let accentSoft: String
        let accentInk: String
        let onAccent: String
        /// The open or chosen one, and the period picked on a chart.
        let chosen: String
        /// Older or quieter marks: days before today, home readings.
        let mark: String
        /// A small chart's line, a ring, a quiet arrow.
        let markInk: String
        /// The lab's printed range, behind a line.
        let band: String
        let charts: [String]
    }

    static let light = Colours(
        page: "#fbfaf8",
        side: "#f4f3f0",
        surface: "#ffffff",
        line: "#e6e4de",
        ink: "#22252b",
        muted: "#5e6066",
        accent: "#1f7a8c",
        accentSoft: "#e6f1f3",
        accentInk: "#17606e",
        onAccent: "#ffffff",
        chosen: "#e9e7e4",
        mark: "#cfccc4",
        markInk: "#85837b",
        band: "#f4f4f4",
        charts: ["#247b8c", "#4f46e5", "#c24a32", "#2b7a54", "#a66810", "#7c4d94"]
    )

    static let dark = Colours(
        page: "#121213",
        side: "#19191a",
        surface: "#1c1c1e",
        line: "#303033",
        ink: "#ecebe7",
        muted: "#a5a4a1",
        accent: "#5ac8d8",
        accentSoft: "#15323a",
        accentInk: "#7cd4e2",
        onAccent: "#0e0e10",
        chosen: "#2f2f31",
        mark: "#4b4b4e",
        markInk: "#858482",
        band: "#28282a",
        charts: ["#5ac8d8", "#818cf8", "#f08a73", "#5ac18e", "#eab354", "#b88cce"]
    )

    @MainActor
    private struct ResolvedPalette {
        let pageUI: UIColor
        let sideUI: UIColor
        let surfaceUI: UIColor
        let lineUI: UIColor
        let inkUI: UIColor
        let mutedUI: UIColor
        let accentUI: UIColor
        let accentSoftUI: UIColor
        let accentInkUI: UIColor
        let onAccentUI: UIColor
        let chosenUI: UIColor
        let hairlineUI: UIColor
        let tabPillUI: UIColor

        let page: Color
        let side: Color
        let surface: Color
        let line: Color
        let ink: Color
        let muted: Color
        let accent: Color
        let accentSoft: Color
        let accentInk: Color
        let onAccent: Color
        let chosen: Color
        let mark: Color
        let markInk: Color
        let band: Color
        let canvas: Color
        let hairline: Color
        let tabPill: Color

        static let shared = ResolvedPalette()

        private static func dynamic(_ key: KeyPath<Colours, String>) -> UIColor {
            let lightColor = UIColor(hex: Theme.light[keyPath: key]) ?? .systemBackground
            let darkColor = UIColor(hex: Theme.dark[keyPath: key]) ?? .systemBackground
            return UIColor { @Sendable traits in
                traits.userInterfaceStyle == .dark ? darkColor : lightColor
            }
        }

        private init() {
            pageUI = Self.dynamic(\.page)
            sideUI = Self.dynamic(\.side)
            surfaceUI = Self.dynamic(\.surface)
            lineUI = Self.dynamic(\.line)
            inkUI = Self.dynamic(\.ink)
            mutedUI = Self.dynamic(\.muted)
            accentUI = Self.dynamic(\.accent)
            accentSoftUI = Self.dynamic(\.accentSoft)
            accentInkUI = Self.dynamic(\.accentInk)
            onAccentUI = Self.dynamic(\.onAccent)
            hairlineUI = UIColor { @Sendable traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor.white.withAlphaComponent(0.09)
                    : UIColor.black.withAlphaComponent(0.06)
            }
            tabPillUI = UIColor { @Sendable traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor.white.withAlphaComponent(0.12)
                    : UIColor.black.withAlphaComponent(0.07)
            }
            page = Color(uiColor: pageUI)
            side = Color(uiColor: sideUI)
            surface = Color(uiColor: surfaceUI)
            line = Color(uiColor: lineUI)
            ink = Color(uiColor: inkUI)
            muted = Color(uiColor: mutedUI)
            accent = Color(uiColor: accentUI)
            accentSoft = Color(uiColor: accentSoftUI)
            accentInk = Color(uiColor: accentInkUI)
            onAccent = Color(uiColor: onAccentUI)
            chosenUI = Self.dynamic(\.chosen)
            chosen = Color(uiColor: chosenUI)
            mark = Color(uiColor: Self.dynamic(\.mark))
            markInk = Color(uiColor: Self.dynamic(\.markInk))
            band = Color(uiColor: Self.dynamic(\.band))
            let (behind, darkBehind) = (sideUI, pageUI)
            canvas = Color(uiColor: UIColor { @Sendable traits in
                (traits.userInterfaceStyle == .dark ? darkBehind : behind).resolvedColor(with: traits)
            })
            hairline = Color(uiColor: hairlineUI)
            tabPill = Color(uiColor: tabPillUI)
        }
    }

    var page: Color { ResolvedPalette.shared.page }
    var side: Color { ResolvedPalette.shared.side }
    var surface: Color { ResolvedPalette.shared.surface }
    var line: Color { ResolvedPalette.shared.line }
    var chosen: Color { ResolvedPalette.shared.chosen }
    var mark: Color { ResolvedPalette.shared.mark }
    var markInk: Color { ResolvedPalette.shared.markInk }
    var band: Color { ResolvedPalette.shared.band }
    var ink: Color { ResolvedPalette.shared.ink }
    var muted: Color { ResolvedPalette.shared.muted }
    /// Behind cards and groups: the warm grey in the light, the page itself in
    /// the dark, so the cards on it stay lighter in both.
    var canvas: Color { ResolvedPalette.shared.canvas }
    /// Elevated card fill over `canvas`.
    var card: Color { ResolvedPalette.shared.surface }
    /// Crisp subtle border around cards and visual frames.
    var hairline: Color { ResolvedPalette.shared.hairline }
    /// Soft translucent capsule behind the active bottom-bar icon.
    var tabPill: Color { ResolvedPalette.shared.tabPill }
    var accent: Color { ResolvedPalette.shared.accent }
    var accentSoft: Color { ResolvedPalette.shared.accentSoft }
    var accentInk: Color { ResolvedPalette.shared.accentInk }
    var onAccent: Color { ResolvedPalette.shared.onAccent }

    var uiPage: UIColor { ResolvedPalette.shared.pageUI }
    var uiSide: UIColor { ResolvedPalette.shared.sideUI }
    var uiSurface: UIColor { ResolvedPalette.shared.surfaceUI }
    var uiInk: UIColor { ResolvedPalette.shared.inkUI }
    var uiMuted: UIColor { ResolvedPalette.shared.mutedUI }
    var uiCard: UIColor { ResolvedPalette.shared.surfaceUI }
    var uiHairline: UIColor { ResolvedPalette.shared.hairlineUI }
    var uiAccent: UIColor { ResolvedPalette.shared.accentUI }
    var uiAccentSoft: UIColor { ResolvedPalette.shared.accentSoftUI }
    var uiAccentInk: UIColor { ResolvedPalette.shared.accentInkUI }
    var uiChosen: UIColor { ResolvedPalette.shared.chosenUI }
    var uiOnAccent: UIColor { ResolvedPalette.shared.onAccentUI }

    /// The 6 soothing multi-series chart hex colours for `dark` or light mode.
    static func chartHex(dark: Bool) -> [String] {
        dark ? Self.dark.charts : Self.light.charts
    }
}

extension UIColor {
    /// `#rrggbb`; none for anything else.
    convenience init?(hex: String) {
        let digits = hex.trimmingCharacters(in: .whitespaces)
        guard digits.count == 7, digits.hasPrefix("#"), let value = UInt32(digits.dropFirst(), radix: 16)
        else { return nil }
        self.init(red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
                  blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }
}

extension View {
    /// A page or sheet in the theme, grouped as iOS draws it: the canvas
    /// behind, its rows on the surface's colour.
    func themed(_ theme: Theme) -> some View {
        scrollContentBackground(.hidden)
            .background(theme.canvas)
    }
}
