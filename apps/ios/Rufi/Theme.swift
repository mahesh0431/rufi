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

    var page: Color { dynamic(\.page) }
    var side: Color { dynamic(\.side) }
    var surface: Color { dynamic(\.surface) }
    var ink: Color { dynamic(\.ink) }
    var muted: Color { dynamic(\.muted) }
    /// The grouped canvas behind Bento cards, Browse groups, and This iPhone.
    var canvas: Color { side }
    /// Elevated card fill over `canvas`.
    var card: Color { surface }
    /// Crisp subtle border around cards and visual frames.
    var hairline: Color {
        Color(uiColor: UIColor { @Sendable traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.09)
                : UIColor.black.withAlphaComponent(0.06)
        })
    }
    /// Soft translucent capsule behind the active bottom-bar icon.
    var tabPill: Color {
        Color(uiColor: UIColor { @Sendable traits in
            traits.userInterfaceStyle == .dark
                ? UIColor.white.withAlphaComponent(0.12)
                : UIColor.black.withAlphaComponent(0.07)
        })
    }
    var accent: Color { dynamic(\.accent) }
    var accentSoft: Color { dynamic(\.accentSoft) }
    var accentInk: Color { dynamic(\.accentInk) }
    var onAccent: Color { dynamic(\.onAccent) }

    /// The 6 soothing multi-series chart hex colours for `dark` or light mode.
    static func chartHex(dark: Bool) -> [String] {
        dark ? Self.dark.charts : Self.light.charts
    }

    private func dynamic(_ key: KeyPath<Colours, String>) -> Color {
        let lightColor = UIColor(hex: Self.light[keyPath: key]) ?? .systemBackground
        let darkColor = UIColor(hex: Self.dark[keyPath: key]) ?? .systemBackground
        return Color(uiColor: UIColor { @Sendable traits in
            traits.userInterfaceStyle == .dark ? darkColor : lightColor
        })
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
