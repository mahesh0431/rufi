import SwiftUI

/// Rufi behind an edge of the screen: the chat's box, a question's card, the
/// pairing card. It rises from behind the edge, ducks behind it again, and
/// blinks now and then; with Reduce Motion it holds still. The drawings are
/// the brand's (`packages/brand/mark`), the page and its eyes apart so the
/// eyes can close.
///
/// Put it with `peeking(_:up:)`, which places it. It takes no touches.
struct PeekingRufi: View {
    enum Pose: String {
        case greeting = "PeekGreeting"
        case asking = "PeekAsking"

        /// The page's own width; the drawing is twice that, for a leaning page.
        var width: CGFloat { self == .greeting ? 176 : 104 }
        /// How much of the drawing is behind the edge.
        var depth: CGFloat { self == .greeting ? 24 : 20 }
        /// From the edge to the top of the page.
        var height: CGFloat { self == .greeting ? 192 : 106 }
        /// The eyes' middle, so they close about it.
        var eyes: UnitPoint { UnitPoint(x: 0.5, y: self == .greeting ? 0.68 : 0.707) }
    }

    let pose: Pose
    let up: Bool
    @State private var risen = false
    @State private var shut = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Image(decorative: pose.rawValue).resizable().scaledToFit()
            Image(decorative: "\(pose.rawValue)Eyes").resizable().scaledToFit()
                .scaleEffect(y: shut ? 0.08 : 1, anchor: pose.eyes)
        }
        .frame(width: pose.width * 2)
        .modifier(EdgeShadow())
        .offset(y: risen ? 0 : pose.height + pose.depth + 24)
        // Nothing below the drawing's end, where it goes down to; faint there, for an edge of glass.
        .mask {
            VStack(spacing: 0) {
                Color.black
                LinearGradient(colors: [.black, .black.opacity(0.55), .clear], startPoint: .top, endPoint: .bottom)
                    .frame(height: pose.depth)
            }
        }
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Rufi")
        .accessibilityHidden(!up || pose == .asking)
        .onChange(of: up, initial: true) { _, up in
            withAnimation(reduceMotion ? nil : up ? .spring(response: 0.55, dampingFraction: 0.68) : .easeIn(duration: 0.22)) {
                risen = up
            }
        }
        .task(id: up && !reduceMotion) {
            guard up, !reduceMotion else { return }
            while !Task.isCancelled {
                guard (try? await Task.sleep(for: .seconds(.random(in: 2.6...5.6)))) != nil else { break }
                withAnimation(.easeIn(duration: 0.08)) { shut = true }
                try? await Task.sleep(for: .milliseconds(110))
                withAnimation(.easeOut(duration: 0.16)) { shut = false }
            }
            shut = false
        }
    }
}

/// The soft shadow that lifts Rufi's pale page off a pale screen.
private struct EdgeShadow: ViewModifier {
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        let dark = scheme == .dark
        content
            .shadow(color: .black.opacity(dark ? 0.3 : 0.1), radius: 1, y: 1)
            .shadow(color: .black.opacity(dark ? 0.45 : 0.12), radius: 9, y: 7)
    }
}

extension View {
    /// Rufi behind this view's top edge, `x` points from its leading edge, or from its middle.
    func peeking(_ pose: PeekingRufi.Pose, up: Bool, from side: HorizontalAlignment = .center, x: CGFloat = 0) -> some View {
        background(alignment: Alignment(horizontal: side, vertical: .top)) {
            PeekingRufi(pose: pose, up: up)
                .fixedSize()
                .offset(x: x)
                .alignmentGuide(.top) { $0[.bottom] - pose.depth }
        }
    }
}

/// Rufi hanging down from the top of the screen, like a bookmark, its fold
/// on the free lower corner: `down` is how far, from 0 to 1.
struct HangingRufi: View {
    /// How far it reaches from the screen's top edge.
    static let reach: CGFloat = 147
    let down: CGFloat

    var body: some View {
        ZStack {
            Image(decorative: "PeekHanging").resizable().scaledToFit()
            Image(decorative: "PeekHangingEyes").resizable().scaledToFit()
        }
        .frame(width: 208)
        .modifier(EdgeShadow())
        .offset(y: (down - 1) * (Self.reach + 24))
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
