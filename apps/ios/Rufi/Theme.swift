import SwiftUI
import UIKit

/// Rufi's calm light and dark colour tokens, matching `packages/brand/tokens.css`.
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
        let charts: [String]
    }

    static let light = Colours(
        page: "#fafafa",
        side: "#f5f6f8",
        surface: "#ffffff",
        line: "#e5e7eb",
        ink: "#2e2e32",
        muted: "#6c6c75",
        accent: "#1f7a8c",
        accentSoft: "#e4f3f6",
        accentInk: "#17606e",
        onAccent: "#ffffff",
        charts: ["#247b8c", "#4f46e5", "#c24a32", "#2b7a54", "#a66810", "#7c4d94"]
    )

    static let dark = Colours(
        page: "#0e0e10",
        side: "#16161a",
        surface: "#1a1a1e",
        line: "#2d2d34",
        ink: "#e7e7e9",
        muted: "#a1a1aa",
        accent: "#5ac8d8",
        accentSoft: "#14333a",
        accentInk: "#7cd4e2",
        onAccent: "#0e0e10",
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
            hairline = Color(uiColor: hairlineUI)
            tabPill = Color(uiColor: tabPillUI)
        }
    }

    var page: Color { ResolvedPalette.shared.page }
    var side: Color { ResolvedPalette.shared.side }
    var surface: Color { ResolvedPalette.shared.surface }
    var ink: Color { ResolvedPalette.shared.ink }
    var muted: Color { ResolvedPalette.shared.muted }
    /// The grouped canvas behind Bento cards, Browse groups, and This iPhone.
    var canvas: Color { ResolvedPalette.shared.side }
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
    var uiLine: UIColor { ResolvedPalette.shared.lineUI }
    var uiInk: UIColor { ResolvedPalette.shared.inkUI }
    var uiMuted: UIColor { ResolvedPalette.shared.mutedUI }
    var uiCard: UIColor { ResolvedPalette.shared.surfaceUI }
    var uiHairline: UIColor { ResolvedPalette.shared.hairlineUI }
    var uiAccent: UIColor { ResolvedPalette.shared.accentUI }
    var uiAccentSoft: UIColor { ResolvedPalette.shared.accentSoftUI }
    var uiAccentInk: UIColor { ResolvedPalette.shared.accentInkUI }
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
    /// A settings sheet in the theme, grouped as iOS draws it: the
    /// sidebar's colour behind, its rows on the surface's.
    func themed(_ theme: Theme) -> some View {
        scrollContentBackground(.hidden)
            .background(theme.side)
    }
}
