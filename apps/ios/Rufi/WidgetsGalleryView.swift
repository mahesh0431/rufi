import SwiftUI
import WidgetKit

struct WidgetsGalleryView: View {
    let shell: Shell
    var added: ((HomeBlock) -> Void)?
    var ask: (() -> Void)?
    @State private var catalog = WidgetCatalog()
    @State private var ui = WidgetUIStateSnapshot()
    @State private var selected: RufiWidgetKind?
    @State private var saving: HomeBlock?
    @State private var saveFailed = false
    private var owner: String { shell.pairing.widgetScope }
    private var theme: Theme { shell.theme }
    private var layout: HomeLayout { shell.home?.layout ?? HomeLayout(blocks: []) }

    var body: some View {
        let snapshot = WidgetSnapshotPublisher.projection(shell, now: shell.clock)
        let recorded = WidgetCatalog.recordedMetrics(overview: shell.device?.overview, history: shell.history)
        let metrics = catalog.metrics(recorded: recorded)
        VStack(spacing: 0) {
            VStack(spacing: 12) {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("Search widgets", text: $catalog.query).autocorrectionDisabled()
                    if !catalog.query.isEmpty {
                        Button("Clear", systemImage: "xmark.circle.fill") { catalog.query = "" }
                            .labelStyle(.iconOnly).foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 12).frame(minHeight: 42).background(theme.card, in: .capsule)
                Picker("Show styles", selection: $catalog.filter) {
                    Text("All").tag(nil as WidgetVisualStyle?)
                    ForEach(WidgetVisualStyle.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
                }
                .pickerStyle(.segmented)
            }
            .padding(.horizontal)
            .padding(.top)
            .padding(.bottom, 4)
            ScrollView {
                LazyVStack(spacing: 20) {
                    if saveFailed { Text("Can’t save style").font(.footnote) }
                    FocusSaveNotice(shell: shell)
                    ForEach(catalog.styled, id: \.self) { kind in
                        featured(kind, snapshot: snapshot)
                    }
                    ForEach(catalog.daily) { plain($0) }
                    LazyVGrid(columns: [.init(.flexible()), .init(.flexible())], spacing: 14) {
                        ForEach(metrics) { plain($0) }
                    }
                    if metrics.isEmpty && catalog.daily.isEmpty && catalog.styled.isEmpty {
                        ContentUnavailableView.search(text: catalog.query)
                    }
                    if let ask {
                        Button("Ask Rufi to pin a lab or medicine", systemImage: "message", action: ask)
                            .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                    }
                }
                .padding()
            }
            .id(catalog)
            .scrollDismissesKeyboard(.immediately)
        }
        .background(theme.canvas)
        .navigationTitle(added == nil ? "Widgets" : "Add Widget")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if added == nil {
                ToolbarItem(placement: .primaryAction) {
                    Menu("Widget options", systemImage: "ellipsis") {
                        Picker("Default style", selection: Binding(get: { ui.defaultStyle ?? .visual }, set: save)) {
                            ForEach(WidgetVisualStyle.allCases, id: \.self) { Text($0.title).tag($0) }
                        }.pickerStyle(.menu)
                    }
                }
            }
        }
        .onAppear { ui = shell.widgets?.uiState(for: owner) ?? .init() }
        .onChange(of: shell.homeBusy) { _, busy in
            guard !busy, let saving else { return }
            self.saving = nil
            if layout.blocks.contains(saving) { added?(saving) }
        }
        .sheet(item: $selected) { kind in
            WidgetDetail(shell: shell, kind: kind, ui: $ui, added: added, look: catalog.filter?.rawValue ?? "visual")
        }
    }

    private func featured(_ kind: RufiWidgetKind, snapshot: RufiWidgetSnapshot?) -> some View {
        let style = catalog.filter ?? .visual
        let preview = WidgetCatalogPreview(kind, snapshot: snapshot, now: shell.clock)
        let starred = ui.favorites?.contains { $0.subject == kind && (catalog.filter == nil || $0.style == style) } == true
        return Button { selected = kind } label: {
            VStack(spacing: 9) {
                HStack(spacing: 6) {
                    Text(kind.title).font(.headline)
                    if starred { Image(systemName: "star.fill").font(.caption).foregroundStyle(theme.accentInk) }
                    Spacer()
                    if preview.example { Text("Example").font(.caption).foregroundStyle(.secondary) }
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 4)
                designPreview(kind, style: style, family: .systemMedium, preview: preview)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(kind.title)
        .accessibilityValue([preview.example ? "Example" : nil, starred ? "Favorite" : nil].compactMap { $0 }.joined(separator: ", "))
    }

    private func plain(_ block: HomeBlock) -> some View {
        let pinned = layout.blocks.contains { $0.id == block.id }
        return Button {
            guard let home = shell.home else { return }
            saving = block
            shell.saveHome(HomeLayout(blocks: home.layout.blocks + [block]), baseRevision: home.revision)
        } label: {
            FocusTilePreview(shell: shell, block: block)
                .overlay(alignment: .topTrailing) {
                    Image(systemName: pinned ? "checkmark" : "plus")
                        .font(.caption.bold()).foregroundStyle(pinned ? theme.accentInk : theme.onAccent)
                        .frame(width: 24, height: 24)
                        .background(pinned ? theme.accentSoft : theme.accent, in: .circle)
                        .offset(x: 3, y: -5).accessibilityHidden(true)
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(block.title)
        .accessibilityValue(pinned ? "On Focus" : "Add to Focus")
        .disabled(pinned || shell.homeBusy || shell.away || shell.home == nil)
    }

    private func save(_ style: WidgetVisualStyle) {
        do {
            guard let widgets = shell.widgets else { throw StorageError.unavailable }
            try widgets.setDefaultStyle(style, owner: owner)
            ui.defaultStyle = style
            saveFailed = false
        } catch { saveFailed = true }
    }
}

extension RufiWidgetKind: Identifiable {
    var id: String { rawValue }
}

private struct FocusSaveNotice: View {
    let shell: Shell
    var body: some View {
        if shell.away || shell.home == nil { Text("Connect to edit Focus").font(.footnote) }
        else if shell.homeNoticeFor == nil, let notice = shell.homeNotice { Text(notice).font(.footnote) }
    }
}

@ViewBuilder private func designPreview(_ kind: RufiWidgetKind, style: WidgetVisualStyle, family: WidgetFamily,
                                        preview: WidgetCatalogPreview) -> some View {
    if let id = kind.design(family, style: style), let spec = WidgetSpecLibrary.specs[id] {
        WidgetPreview(spec: spec, family: family, data: preview.providers)
            .accessibilityHidden(true)
    }
}

private struct WidgetDetail: View {
    let shell: Shell
    let kind: RufiWidgetKind
    @Binding var ui: WidgetUIStateSnapshot
    let added: ((HomeBlock) -> Void)?
    @State var look: String
    @State private var family = WidgetFamily.systemMedium
    @State private var detent = PresentationDetent.fraction(0.74)
    @State private var saving = false
    @State private var starFailed = false
    @Environment(\.dismiss) private var dismiss

    private var sizes: [WidgetFamily] { kind == .sleep ? [.systemSmall, .systemMedium] : [.systemMedium, .systemLarge] }
    private var current: HomeBlock? { shell.home?.layout.blocks.first { $0.widgetKind == kind } }
    private var matched: Bool { current?.look == look }
    private var style: WidgetVisualStyle? { WidgetVisualStyle(rawValue: look) }

    var body: some View {
        let preview = WidgetCatalogPreview(kind, snapshot: WidgetSnapshotPublisher.projection(shell, now: shell.clock), now: shell.clock)
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    if let style {
                        if preview.example { Text("Example").font(.caption).foregroundStyle(.secondary) }
                        TabView(selection: $family) {
                            ForEach(sizes, id: \.self) { size in
                                designPreview(kind, style: style, family: size, preview: preview).tag(size)
                            }
                        }
                        .tabViewStyle(.page(indexDisplayMode: .never))
                        .frame(height: family == .systemLarge ? 354 : 158)
                        .animation(.snappy, value: family)
                        HStack(spacing: 10) {
                            ForEach(sizes, id: \.self) { size in
                                if size != sizes.first { Text("·") }
                                Button(size == .systemSmall ? "Small" : size == .systemLarge ? "Large" : "Medium") {
                                    family = size
                                }
                                .fontWeight(size == family ? .semibold : .regular)
                                .foregroundStyle(size == family ? shell.theme.ink : shell.theme.muted)
                                .accessibilityAddTraits(size == family ? .isSelected : [])
                            }
                        }.font(.subheadline)
                    } else {
                        FocusTilePreview(shell: shell, block: current ?? (kind == .sleep ? HomeBlock(kind: "signal", metric: "sleep") : HomeBlock(kind: "doses")))
                    }
                    Picker("Look", selection: $look) {
                        if added != nil && (kind == .sleep || kind == .doses) { Text("Standard").tag("standard") }
                        ForEach(WidgetVisualStyle.allCases, id: \.self) { Text($0.title).tag($0.rawValue) }
                    }.pickerStyle(.segmented).disabled(saving)
                    Button {
                        guard let home = shell.home else { return }
                        saving = true
                        shell.saveHome(home.layout.setting(kind, look: look), baseRevision: home.revision)
                    } label: {
                        Label(matched ? "On Focus" : "Add to Focus", systemImage: matched ? "checkmark" : "plus")
                            .frame(maxWidth: .infinity)
                    }
                    .foregroundStyle(shell.theme.onAccent)
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .disabled(matched || shell.homeBusy || shell.away || shell.home == nil)
                    FocusSaveNotice(shell: shell)
                    if added == nil, let style { favorite(.init(subject: kind, style: style)) }
                }
                .padding()
            }
            .background(shell.theme.canvas)
            .navigationTitle(kind.title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.fraction(0.74), .large], selection: $detent)
        .onChange(of: family) { _, size in
            if size == .systemLarge { detent = .large }
        }
        .onChange(of: shell.homeBusy) { _, busy in
            guard saving, !busy else { return }
            saving = false
            if let added, matched, let current { added(current) }
        }
    }

    @ViewBuilder private func favorite(_ design: FavoriteDesign) -> some View {
        let starred = ui.favorites?.contains(design) == true
        Button {
            do {
                guard let widgets = shell.widgets else { throw StorageError.unavailable }
                let owner = shell.pairing.widgetScope
                try widgets.toggleFavorite(design, owner: owner)
                ui = widgets.uiState(for: owner)
                starFailed = false
            } catch { starFailed = true }
        } label: {
            Label(starred ? "Favorited for Home Screen" : "Favorite for Home Screen", systemImage: starred ? "star.fill" : "star")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered).controlSize(.large)
        if starFailed { Text("Can’t save favorite").font(.footnote) }
        if starred {
            Text("Long-press Home Screen → + → Rufi → Favorite").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

struct WidgetPreview: View {
    let spec: WidgetSpec
    let family: WidgetFamily
    let data: [String: WidgetValue]
    var localState: [String: String]?

    var body: some View {
        let width: CGFloat = family == .systemSmall ? 158 : 338
        let height: CGFloat = family == .systemLarge ? 354 : 158
        GeometryReader { geometry in
            let scale = min(1, geometry.size.width / width)
            RufiWidgetView(spec: spec, providers: data.merging(family.rufiFlags) { _, flag in flag },
                           localState: localState ?? spec.defaultLocalState ?? [:], mode: .inApp(focus: false) { _ in },
                           contentMargin: family.rufiMargin)
                .frame(width: width, height: height)
                .clipShape(.rect(cornerRadius: 23, style: .continuous))
                .scaleEffect(scale)
                .position(x: geometry.size.width / 2, y: height / 2)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .frame(height: height)
    }
}
