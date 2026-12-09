import SwiftUI
import UIKit

/// The colour theme chosen on the Mac (`GET /api/settings`), in light and in
/// dark: the app's own parts (the tint, the sidebar, the sheets, behind the
/// page) take it, using the same palettes as `packages/brand/tokens.css`. Kept
/// in `UserDefaults` for the next start, so Rufi opens in it. Until a theme
/// has been read, iOS's own colours.
@Observable
final class Theme {
    /// The theme's colours, as `#rrggbb`.
    struct Colours: Codable, Equatable, Sendable {
        var page: String
        var side: String
        var surface: String
        var accent: String
        var accentSoft: String
        var accentInk: String
        /// Text and icons on the accent; none in a theme kept before it came.
        var onAccent: String?
    }

    /// Light and dark values of one named colour theme.
    struct Palette: Equatable, Sendable {
        let light: Colours
        let dark: Colours
    }

    /// The Mac's 7 colour themes (`packages/brand/tokens.css`).
    static let palettes: [String: Palette] = [
        "white": Palette(
            light: Colours(page: "#ffffff", side: "#f7f7f7", surface: "#ffffff",
                           accent: "#1f1f1f", accentSoft: "#f0f0f0", accentInk: "#1d4ed8", onAccent: "#ffffff"),
            dark: Colours(page: "#161616", side: "#1f1f1f", surface: "#242424",
                          accent: "#f2f2f2", accentSoft: "#2e2e2e", accentInk: "#adc9fc", onAccent: "#161616")
        ),
        "blue": Palette(
            light: Colours(page: "#f7f7f7", side: "#f1f1f1", surface: "#ffffff",
                           accent: "#2563eb", accentSoft: "#e3edfc", accentInk: "#1d4ed8", onAccent: "#ffffff"),
            dark: Colours(page: "#1c1c1c", side: "#262626", surface: "#2a2a2a",
                          accent: "#2f6fe6", accentSoft: "#1e3250", accentInk: "#adc9fc", onAccent: "#ffffff")
        ),
        "periwinkle": Palette(
            light: Colours(page: "#f6f6fb", side: "#eeeef8", surface: "#ffffff",
                           accent: "#5b5fd0", accentSoft: "#e8e9fc", accentInk: "#4a4fb8", onAccent: "#ffffff"),
            dark: Colours(page: "#1c1c24", side: "#25252f", surface: "#2b2b36",
                          accent: "#8083db", accentSoft: "#2a2c4f", accentInk: "#b9bdfc", onAccent: "#1c1c24")
        ),
        "plum": Palette(
            light: Colours(page: "#f8f6f9", side: "#f1edf3", surface: "#ffffff",
                           accent: "#8a3ea6", accentSoft: "#f3e8f8", accentInk: "#7a3394", onAccent: "#ffffff"),
            dark: Colours(page: "#1e1b20", side: "#27232a", surface: "#2d2930",
                          accent: "#b372ca", accentSoft: "#3a2a44", accentInk: "#dcb6ec", onAccent: "#1e1b20")
        ),
        "ocean": Palette(
            light: Colours(page: "#f5f8f8", side: "#edf2f3", surface: "#ffffff",
                           accent: "#0e7490", accentSoft: "#e0f2f6", accentInk: "#0b6177", onAccent: "#ffffff"),
            dark: Colours(page: "#1a1e1f", side: "#222829", surface: "#283031",
                          accent: "#139abf", accentSoft: "#173840", accentInk: "#8fd3e6", onAccent: "#1a1e1f")
        ),
        "graphite": Palette(
            light: Colours(page: "#f7f7f7", side: "#f1f1f1", surface: "#ffffff",
                           accent: "#3f4651", accentSoft: "#e6e8eb", accentInk: "#2f3640", onAccent: "#ffffff"),
            dark: Colours(page: "#1c1c1c", side: "#262626", surface: "#2a2a2a",
                          accent: "#dfe2e7", accentSoft: "#33383f", accentInk: "#dfe2e7", onAccent: "#191c20")
        ),
        "sand": Palette(
            light: Colours(page: "#f7f4ef", side: "#f0ebe3", surface: "#ffffff",
                           accent: "#6b4f3a", accentSoft: "#efe6dc", accentInk: "#5e4532", onAccent: "#ffffff"),
            dark: Colours(page: "#1f1c19", side: "#282420", surface: "#2e2a25",
                          accent: "#e3d3c3", accentSoft: "#3a322a", accentInk: "#e3d3c3", onAccent: "#1f1c19")
        ),
    ]

    private(set) var owner: String?
    private(set) var colour: String?
    private(set) var light: Colours?
    private(set) var dark: Colours?
    private let defaults: UserDefaults

    private static let legacyStored = "theme"
    private static let legacyColour = "theme.colour"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private func colourKey(for app: String) -> String { "theme.\(app).colour" }

    /// Scopes the active theme to `app`, loading that pairing's saved palette
    /// or resetting to iOS defaults when none was saved for it yet.
    func bind(app: String) {
        owner = app
        if let name = defaults.string(forKey: colourKey(for: app)), let palette = Self.palettes[name] {
            colour = name
            light = palette.light
            dark = palette.dark
        } else {
            colour = nil
            light = nil
            dark = nil
        }
    }

    /// Clears the active pairing's theme on unpair (along with any legacy global keys).
    func forget() {
        if let owner {
            defaults.removeObject(forKey: colourKey(for: owner))
        }
        defaults.removeObject(forKey: Self.legacyStored)
        defaults.removeObject(forKey: Self.legacyColour)
        owner = nil
        colour = nil
        light = nil
        dark = nil
    }

    /// Applies the Mac's named colour theme (`white`, `blue`, …) from `/api/settings`
    /// only if `app` still owns the theme.
    func apply(colour name: String, for app: String) {
        guard owner == app, let palette = Self.palettes[name] else { return }
        guard colour != name || light != palette.light || dark != palette.dark else { return }
        colour = name
        light = palette.light
        dark = palette.dark
        defaults.set(name, forKey: colourKey(for: app))
    }

    /// A page drew in these colours, in dark or light.
    func took(_ colours: Colours, dark: Bool) {
        if dark {
            guard colours != self.dark else { return }
            self.dark = colours
        } else {
            guard colours != light else { return }
            light = colours
        }
    }

    var page: Color { colour(\.page, or: .systemBackground) }
    var side: Color { colour(\.side, or: .systemGroupedBackground) }
    /// The iPhone's sidebar: in light, halfway from the theme's sidebar grey
    /// to its surface white, a very light off-white, so the page beside it
    /// stands out less; in dark, the sidebar's colour.
    var sidebar: Color {
        let side = uiColour(\.side, or: .systemGroupedBackground)
        let surface = uiColour(\.surface, or: .secondarySystemGroupedBackground)
        return Color(uiColor: UIColor { @Sendable traits in
            let grey = side.resolvedColor(with: traits)
            guard traits.userInterfaceStyle != .dark else { return grey }
            let white = surface.resolvedColor(with: traits)
            var (r1, g1, b1, r2, g2, b2, a): (CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat) =
                (0, 0, 0, 0, 0, 0, 0)
            grey.getRed(&r1, green: &g1, blue: &b1, alpha: &a)
            white.getRed(&r2, green: &g2, blue: &b2, alpha: &a)
            return UIColor(red: (r1 + r2) / 2, green: (g1 + g2) / 2, blue: (b1 + b2) / 2, alpha: 1)
        })
    }
    var surface: Color { colour(\.surface, or: .secondarySystemGroupedBackground) }
    // Not iOS's tint: that is this colour, once the app takes it.
    var accent: Color { colour(\.accent, or: UIColor(named: "AccentColor") ?? .systemBlue) }
    var accentSoft: Color { colour(\.accentSoft, or: .tertiarySystemFill) }
    var accentInk: Color { colour(\.accentInk, or: .label) }
    var onAccent: Color { colour(\.onAccent, or: .white) }

    /// Behind the page, in UIKit's terms.
    var pageColour: UIColor { uiColour(\.page, or: .systemBackground) }

    private func colour(_ key: (Colours) -> String?, or fallback: UIColor) -> Color {
        Color(uiColor: uiColour(key, or: fallback))
    }

    private func uiColour(_ key: (Colours) -> String?, or fallback: UIColor) -> UIColor {
        let light = light.flatMap { key($0) }.flatMap { UIColor(hex: $0) }
        let dark = dark.flatMap { key($0) }.flatMap { UIColor(hex: $0) }
        // SwiftUI can resolve it off the main thread: it holds only colours.
        return UIColor { @Sendable traits in
            (traits.userInterfaceStyle == .dark ? dark : light) ?? fallback.resolvedColor(with: traits)
        }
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
