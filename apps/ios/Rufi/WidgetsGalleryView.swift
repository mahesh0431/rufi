import SwiftUI
import WidgetKit

struct FocusGallery: View {
    let shell: Shell
    let added: (HomeBlock) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @State private var catalog = WidgetCatalog()
    @State private var selected: HomeBlock?
    @State private var saving: HomeBlock?
    private var theme: Theme { shell.theme }
    private var canSave: Bool { !shell.away && !shell.homeBusy && shell.home != nil }

    private func current(_ block: HomeBlock) -> HomeBlock? {
        shell.home?.layout.blocks.first { $0.id == block.id }
    }

    var body: some View {
        let snapshot = WidgetSnapshotPublisher.projection(shell, now: shell.clock)
        let recorded = WidgetCatalog.recordedMetrics(overview: shell.device?.overview, history: shell.history)
        let metrics = catalog.metrics(recorded: recorded)
        NavigationStack {
            List {
                if !catalog.styled.isEmpty {
                    Section("Widgets") {
                        ForEach(catalog.styled, id: \.self) { kind in
                            featured(kind, snapshot: snapshot)
                        }
                    }
                }
                if !catalog.daily.isEmpty {
                    Section("Daily lists") {
                        ForEach(catalog.daily) { block in
                            row(block, symbol: block.id == "needs" ? "tray" : block.id == "upcoming" ? "calendar" : "clock", tint: theme.accent)
                        }
                    }
                }
                if !metrics.isEmpty {
                    Section("Health signals") {
                        ForEach(metrics) { block in signal(block) }
                    }
                }
                if metrics.isEmpty && catalog.daily.isEmpty && catalog.styled.isEmpty {
                    ContentUnavailableView.search(text: catalog.query)
                }
            }
            .safeAreaInset(edge: .top) { FocusSaveNotice(shell: shell) }
            .searchable(text: $catalog.query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search widgets")
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle("Add to Focus")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
            .sheet(item: $selected) { block in
                FocusWidgetSheet(shell: shell, block: block) { saved in
                    selected = nil
                    if let saved { added(saved) }
                }
            }
        }
        .onChange(of: shell.homeBusy) { _, busy in
            guard !busy, let saving else { return }
            self.saving = nil
            if let saved = current(saving), shell.homeNotice == nil { added(saved) }
        }
    }

    private func add(_ block: HomeBlock) {
        guard canSave, let home = shell.home, current(block) == nil else { return }
        saving = block
        shell.saveHome(home.layout.setting(block, size: block.focusSize, look: block.look), baseRevision: home.revision)
    }

    private func featured(_ kind: RufiWidgetKind, snapshot: RufiWidgetSnapshot?) -> some View {
        let pinned = current(.widget(kind))
        let block = pinned ?? .widget(kind)
        let preview = WidgetCatalogPreview(kind, snapshot: snapshot, now: shell.clock)
        return Button { selected = block } label: {
            VStack(spacing: 10) {
                designPreview(kind, style: block.look, family: .systemMedium, preview: preview, theme: theme)
                HStack(spacing: 6) {
                    Text(block.title).font(.headline)
                    if preview.example { Text("Example").font(.caption).foregroundStyle(.secondary) }
                    Spacer(minLength: 8)
                    if pinned != nil { onFocus }
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .frame(maxWidth: 338)
            }
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    private var onFocus: some View {
        HStack(spacing: 4) {
            Image(systemName: "checkmark")
            Text("On Focus")
        }
        .font(.caption.weight(.medium)).foregroundStyle(theme.accentInk)
    }

    private func signal(_ block: HomeBlock) -> some View {
        let item = SignalCatalogItem.byKey(block.id)
        return row(block, symbol: item?.symbol ?? "waveform", tint: item?.tintColor(dark: colorScheme == .dark) ?? theme.accent)
    }

    /// The row opens a block; only + adds it, and nothing here takes one off.
    private func row(_ block: HomeBlock, symbol: String, tint: Color) -> some View {
        let pinned = current(block)
        return HStack {
            Button { selected = pinned ?? block } label: {
                HStack {
                    IconBadge(symbol: symbol, tint: tint)
                    Text(block.title)
                    Spacer()
                    if pinned != nil { onFocus }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if pinned == nil {
                Button { add(block) } label: {
                    Image(systemName: "plus.circle").font(.title2).frame(width: 44, height: 44)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Add \(block.title)")
                .disabled(!canSave)
            } else {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                    .frame(minHeight: 44)
            }
        }
    }
}

private struct FocusSaveNotice: View {
    let shell: Shell
    var body: some View {
        if shell.away || shell.home == nil { Text("Connect to edit Focus").font(.footnote) }
        else if shell.homeNoticeFor == nil, let notice = shell.homeNotice { Text(notice).font(.footnote) }
    }
}

@ViewBuilder private func designPreview(_ kind: RufiWidgetKind, style: WidgetVisualStyle, family: WidgetFamily,
                                        preview: WidgetCatalogPreview, theme: Theme) -> some View {
    if let id = kind.design(family, style: style), let spec = WidgetSpecLibrary.specs[id] {
        WidgetPreview(spec: spec, family: family, data: preview.providers, edge: style == .minimal ? theme : nil)
    }
}

struct FocusWidgetSheet: View {
    let shell: Shell
    let block: HomeBlock
    let saved: (HomeBlock?) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var size: FocusSize
    @State private var style: WidgetVisualStyle
    @State private var saving: HomeLayout?
    @State private var contentHeight: CGFloat = 0

    init(shell: Shell, block: HomeBlock, saved: @escaping (HomeBlock?) -> Void) {
        self.shell = shell
        self.block = block
        self.saved = saved
        _size = State(initialValue: block.focusSize)
        _style = State(initialValue: block.look)
    }

    private var current: HomeBlock? { shell.home?.layout.blocks.first { $0.id == block.id } }
    private var matched: Bool { current != nil && (block.sizes.isEmpty || current?.focusSize == size && current?.look == style) }
    private var canSave: Bool { !shell.homeBusy && !shell.away && shell.home != nil }
    private var theme: Theme { shell.theme }
    private var animation: Animation? { reduceMotion ? nil : .snappy(duration: 0.3) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    hero
                    if !block.sizes.isEmpty {
                        controls
                    }
                    actions
                    FocusSaveNotice(shell: shell)
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 16)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    contentHeight = height
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .background(theme.canvas)
            .navigationTitle(block.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.height(contentHeight == 0 ? (size == .large ? 700 : 500) : contentHeight + 60)])
        .presentationDragIndicator(.visible)
        .onChange(of: shell.homeBusy) { _, busy in
            guard !busy, let saving else { return }
            self.saving = nil
            if shell.home?.layout == saving { saved(current) }
        }
    }

    @ViewBuilder private var hero: some View {
        if block.sizes.isEmpty {
            if block.kind == "widget" { Text("iPhone widget") }
            else { FocusTilePreview(shell: shell, block: block) }
        } else {
            let preview = block.widgetKind.map {
                WidgetCatalogPreview($0, snapshot: WidgetSnapshotPublisher.projection(shell, now: shell.clock), now: shell.clock)
            }
            VStack(spacing: 8) {
                TabView(selection: $size) {
                    ForEach(block.sizes, id: \.self) { option in
                        page(option, preview: preview).tag(option)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .frame(height: size == .large ? FocusTileMetrics.largeHeight : FocusTileMetrics.compactHeight)
                .animation(animation, value: size)
                if preview?.example == true {
                    Text("Example").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }

    @ViewBuilder private func page(_ option: FocusSize, preview: WidgetCatalogPreview?) -> some View {
        if let kind = block.widgetKind, let preview {
            designPreview(kind, style: style, family: option.family, preview: preview, theme: theme)
                .id(style).transition(.opacity).animation(animation, value: style)
        } else {
            let tile = HomeBlock(kind: block.kind, metric: block.metric, size: option.rawValue)
            FocusTilePreview(shell: shell, block: tile)
                .frame(maxWidth: option == .small ? 170 : .infinity)
        }
    }

    private var controls: some View {
        VStack(spacing: 14) {
            HStack {
                Text("Size").frame(width: 50, alignment: .leading)
                Picker("Size", selection: $size.animation(animation)) {
                    ForEach(block.sizes, id: \.self) { Text($0.title).tag($0) }
                }
            }
            if block.widgetKind != nil {
                HStack {
                    Text("Style").frame(width: 50, alignment: .leading)
                    Picker("Style", selection: $style.animation(animation)) {
                        ForEach(WidgetVisualStyle.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                }
            }
        }
        .font(.subheadline.weight(.medium))
        .pickerStyle(.segmented)
        .disabled(shell.homeBusy)
    }

    private var actions: some View {
        VStack(spacing: 8) {
            if !block.sizes.isEmpty || block.kind != "widget" {
                if matched {
                    Label("On Focus", systemImage: "checkmark")
                        .foregroundStyle(theme.accentInk)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(theme.accentSoft, in: .capsule)
                } else {
                    Button { save(remove: false) } label: {
                        Text(current != nil ? "Save changes" : block.sizes.isEmpty ? "Add to Focus" : "Add \(size.title)")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .foregroundStyle(canSave ? theme.onAccent : theme.ink)
                    .disabled(!canSave)
                }
            }
            if current != nil {
                Button("Remove from Focus", role: .destructive) { save(remove: true) }
                    .frame(minHeight: 44)
                    .disabled(!canSave)
            }
        }
        .controlSize(.large)
    }

    private func save(remove: Bool) {
        guard canSave, let home = shell.home else { return }
        let next = remove ? HomeLayout(blocks: home.layout.blocks.filter { $0.id != block.id })
            : home.layout.setting(block, size: size, look: style)
        saving = next
        shell.saveHome(next, baseRevision: home.revision)
    }
}

struct WidgetPreview: View {
    let spec: WidgetSpec
    let family: WidgetFamily
    let data: [String: WidgetValue]
    var localState: [String: String]?
    /// Draws a card's edge, for a design with no picture behind it.
    var edge: Theme?

    var body: some View {
        let width: CGFloat = family == .systemSmall ? 158 : 338
        let height = family == .systemLarge ? FocusTileMetrics.largeHeight : FocusTileMetrics.compactHeight
        GeometryReader { geometry in
            let scale = min(1, geometry.size.width / width)
            RufiWidgetView(spec: spec, providers: data.merging(family.rufiFlags) { _, flag in flag },
                           localState: localState ?? spec.defaultLocalState ?? [:], mode: .inApp(focus: false) { _ in },
                           contentMargin: WidgetFamily.rufiMargin)
                .frame(width: width, height: height)
                .clipShape(.rect(cornerRadius: FocusTileMetrics.cornerRadius, style: .continuous))
                .overlay { if let edge { FocusHairline(theme: edge) } }
                .scaleEffect(scale)
                .position(x: geometry.size.width / 2, y: height / 2)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .frame(height: height)
    }
}
