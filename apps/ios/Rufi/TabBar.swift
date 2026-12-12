import SwiftUI

/// Slim, borderless 4-icon bottom navigation bar (`Chat · Today · Browse · Profile`):
/// no text labels and no outer chrome box — only a soft capsule behind the active icon.
struct BottomTabBar: View {
    static let height: CGFloat = 46

    let selected: Tab
    let theme: Theme
    let choose: (Tab) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Tab.allCases) { tab in
                let isSelected = tab == selected
                Button {
                    choose(tab)
                } label: {
                    Image(systemName: tab.symbol(selected: isSelected))
                        .font(.system(size: 20, weight: isSelected ? .semibold : .regular))
                        .symbolRenderingMode(.monochrome)
                        .foregroundStyle(isSelected ? theme.ink : theme.muted)
                        .frame(width: 58, height: 36)
                        .background {
                            if isSelected {
                                Capsule().fill(theme.tabPill)
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.title)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityShowsLargeContentViewer {
                    Label(tab.title, systemImage: tab.symbol(selected: true))
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 2)
        .frame(height: Self.height)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .sensoryFeedback(.selection, trigger: selected)
    }
}

/// Progressive bottom blur + subtle canvas fade mirroring `TopBlurVeil` so
/// scrolling content softens gently behind the floating chat composer and
/// dissolves cleanly behind the 4-icon `BottomTabBar` down to the home indicator.
struct BottomBlurVeil: View {
    enum Mode {
        /// Progressive blur behind `BottomTabBar` on Today, Browse, Profile, and pushed screens.
        case tabBar
        /// Two-band progressive blur behind the floating chat composer (upper subtle band)
        /// and `BottomTabBar` (lower richer band when visible).
        case chat(withTabBar: Bool)
    }

    let pageColor: Color
    let indicator: CGFloat
    let mode: Mode

    var body: some View {
        switch mode {
        case .tabBar:
            ZStack(alignment: .bottom) {
                Rectangle()
                    .fill(.thinMaterial)
                    .mask {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0),
                                .init(color: .black.opacity(0.6), location: 0.34),
                                .init(color: .black.opacity(0.95), location: 0.65),
                                .init(color: .black, location: 1),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    }
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0),
                        .init(color: pageColor.opacity(0.35), location: 0.35),
                        .init(color: pageColor.opacity(0.75), location: 0.72),
                        .init(color: pageColor.opacity(0.92), location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            }
            .frame(height: BottomTabBar.height + indicator + 28)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)

        case let .chat(withTabBar):
            ZStack(alignment: .bottom) {
                // Upper band: subtle progressive blur softening scrolling chat behind the composer.
                Rectangle()
                    .fill(.ultraThinMaterial)
                    .mask {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0),
                                .init(color: .black.opacity(0.45), location: 0.28),
                                .init(color: .black.opacity(0.85), location: 0.62),
                                .init(color: .black, location: 1),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    }

                // Lower band: richer blur directly behind the 4-icon TabBar down to the home indicator.
                if withTabBar {
                    Rectangle()
                        .fill(.thinMaterial)
                        .mask {
                            LinearGradient(
                                stops: [
                                    .init(color: .clear, location: 0),
                                    .init(color: .black.opacity(0.85), location: 0.42),
                                    .init(color: .black, location: 1),
                                ],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        }
                        .frame(height: BottomTabBar.height + indicator + 18)
                }

                // Gentle page-colour fade keeping the bottom icons crisp with no hard edge.
                LinearGradient(
                    stops: withTabBar
                        ? [
                            .init(color: .clear, location: 0),
                            .init(color: pageColor.opacity(0.18), location: 0.28),
                            .init(color: pageColor.opacity(0.55), location: 0.62),
                            .init(color: pageColor.opacity(0.88), location: 0.9),
                            .init(color: pageColor.opacity(0.94), location: 1),
                        ]
                        : [
                            .init(color: .clear, location: 0),
                            .init(color: pageColor.opacity(0.22), location: 0.38),
                            .init(color: pageColor.opacity(0.75), location: 1),
                        ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            }
            .padding(.top, -18)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        }
    }
}
