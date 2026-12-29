import AppKit
import SwiftUI

typealias Message = [String: Any]

func send(_ message: Message) {
    guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

struct Row: Decodable, Identifiable {
    var id: String { key }
    let key, title, project, line, status: String
    struct Host: Decodable { let name: String }
    let host: Host?
    struct Agent: Decodable { let name, harness: String }
    let agent: Agent?
    let bot: Bool?
    let phase: String?

    fileprivate var activity: Activity {
        switch status {
        case "waiting", "sign_in": return .waiting
        case "failed", "limited": return .failed
        case "unread", "idle": return .done
        default: return .running
        }
    }
}

struct Card: Decodable, Identifiable {
    struct Option: Decodable, Identifiable {
        let id, label, style: String
    }
    var id: String { key }
    let key, title: String
    let row, intent: String?
    let code: Bool
    let shortened: Bool?
    let lines: [String]
    let options: [Option]
}

func merge<T: Decodable & Identifiable>(_ existing: [T], _ input: Message,
                                        _ field: String, _ removed: String, _ order: String) throws -> [T] where T.ID == String {
    let data = try JSONSerialization.data(withJSONObject: input[field] ?? [])
    let items = try JSONDecoder().decode([T].self, from: data)
    var map = Dictionary(existing.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    for key in input[removed] as? [String] ?? [] { map[key] = nil }
    for item in items { map[item.id] = item }
    let keys = input[order] as? [String] ?? (existing.map(\.id) + items.map(\.id))
    return keys.compactMap { map.removeValue(forKey: $0) }
}

final class Island: ObservableObject {
    let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
    var rows: [Row] = []
    var cards: [Card] = []
    var strings: [String: String] = [:]
    var pending: [String: String] = [:]
    var failed: [String: String] = [:]
    var seq = 0
    var expanded = false
    var floating = false
    var gap: CGFloat = 0
    var style = "auto"
    var display: Message = [:]
    var windowDisplay: Int?
    var collapse: DispatchWorkItem?
    var hovered = false
    var visibleRows: Set<String> = []
    var regular: [Row] = []
    var botsFirst = false
    var bots: [Row] = []
    var requests: [String: [Card]] = [:]
    var reduceMotion = false
    var listHeight: CGFloat = 0
    fileprivate var metrics = Metrics.notch
    var header = Metrics.notch.compact
    fileprivate var activity: Activity = .running
    var activityCount = 0

    func label(_ key: String, _ count: Int? = nil) -> String {
        let text = strings[key] ?? key
        guard let count else { return text }
        return text.replacingOccurrences(of: "{{count}}", with: String(count))
    }

    init() {
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.acceptsMouseMovedEvents = true
        panel.level = .statusBar
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        let view = NSHostingView(rootView: IslandView(model: self))
        view.sizingOptions = []
        panel.contentView = view
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
                                               object: nil, queue: .main) { [weak self] _ in self?.layout() }
    }

    func screen() -> NSScreen? {
        let screens = NSScreen.screens
        let mode = display["mode"] as? String
        if mode == "cursor", let screen = screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) {
            return screen
        }
        let target = mode == "fixed" ? display["displayId"] as? Int : windowDisplay
        return screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? Int) == target }
            ?? NSScreen.main ?? screens.first
    }

    func layout() {
        guard !rows.isEmpty, let screen = screen() else {
            hovered = false
            panel.orderOut(nil)
            if expanded { setExpanded(false) } else { objectWillChange.send() }
            return
        }
        let frame = screen.frame
        let inset = screen.safeAreaInsets.top
        floating = style == "pill" || (style == "auto" && inset == 0)
        gap = 0
        if !floating, let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea {
            gap = max(0, right.minX - left.maxX)
        }
        let usesMenuBar = inset == 0
        if metrics.usesMenuBar != usesMenuBar {
            metrics = Metrics(usesMenuBar: usesMenuBar)
            if expanded { listHeight = estimatedHeight() }
        }
        let top: CGFloat
        if metrics.usesMenuBar {
            // The menu bar belongs to the target screen. Auto-hide can leave no reserved space.
            let reserved = frame.maxY - screen.visibleFrame.maxY
            let bar = reserved > 0 ? reserved : NSStatusBar.system.thickness
            let pill = min(metrics.compact, max(16, bar - 4))
            top = floating ? max(0, (bar - pill) / 2) : 0
            header = expanded ? metrics.header : (floating ? pill : min(bar, metrics.header))
        } else {
            top = floating ? inset + 4 : 0
            header = max(expanded ? metrics.header : metrics.compact, floating ? 0 : inset)
        }
        panel.hasShadow = expanded || !metrics.usesMenuBar
        let compactWidth = gap + metrics.compactWidth
        let width = min(frame.width - 24, expanded ? max(Metrics.width, gap + 232) : compactWidth)
        // Lazy stacks can report the previous extent for offscreen rows. Only cards vary in height.
        let content = cards.isEmpty ? estimatedHeight() : listHeight
        let height = expanded ? min(header + content + 1, frame.height * metrics.heightLimit) : header
        let rect = NSRect(x: frame.midX - width / 2, y: frame.maxY - top - height, width: width, height: height)
        if panel.frame != rect { panel.setFrame(rect, display: true) }
        objectWillChange.send()
        if !panel.isVisible { panel.orderFrontRegardless() }
    }

    // The scroll view reports the actual height once its approval cards are laid out.
    private func estimatedHeight() -> CGFloat {
        metrics.inset + metrics.gutter + CGFloat(rows.count) * metrics.row
            + (bots.isEmpty ? 0 : metrics.botHeader)
            + CGFloat(cards.count) * Metrics.estimatedCard
    }

    func setExpanded(_ next: Bool) {
        collapse?.cancel()
        guard next != expanded else { return }
        expanded = next
        if next { listHeight = estimatedHeight() }
        send(["type": next ? "expanded" : "collapsed"])
        layout()
    }

    func deferCollapse(_ after: Double) {
        collapse?.cancel()
        let job = DispatchWorkItem { [weak self] in
            if self?.hovered == false { self?.setExpanded(false) }
        }
        collapse = job
        DispatchQueue.main.asyncAfter(deadline: .now() + after, execute: job)
    }

    func answer(_ card: Card, _ option: Card.Option) {
        guard pending[card.key] == nil, cards.contains(where: { $0.key == card.key }) else { return }
        let id = UUID().uuidString
        pending[card.key] = id
        failed[card.key] = nil
        objectWillChange.send()
        send(["type": "answer", "request": card.key, "option": option.id, "id": id])
    }

    private func update(rows: [Row], cards: [Card]) {
        let changedCount = self.cards.count != cards.count || self.rows.count != rows.count
        self.rows = rows
        self.cards = cards
        regular = rows.filter { $0.bot != true }
        bots = rows.filter { $0.bot == true }
        if expanded && changedCount { listHeight = estimatedHeight() }
        // Keep the first pending approval above the fold even if it belongs to a bot.
        botsFirst = rows.first?.bot == true && rows.first?.activity == .waiting
        requests = Dictionary(grouping: cards, by: { $0.row ?? "" })
        let counts = rows.reduce(into: [Activity: Int]()) { $0[$1.activity, default: 0] += 1 }
        activity = Activity.allCases.first { counts[$0] != nil } ?? .running
        activityCount = counts[activity] ?? 0
        let keys = Set(cards.map(\.key))
        pending = pending.filter { keys.contains($0.key) }
        failed = failed.filter { keys.contains($0.key) }
    }

    func receive(_ input: Message) {
        guard let type = input["type"] as? String else { return }
        if let values = input["strings"] as? [String: String] { strings = values }
        if let next = input["reduceMotion"] as? String { reduceMotion = next == "always" }
        if let next = input["style"] as? String { style = next }
        if let next = input["display"] as? Message { display = next }
        if let next = input["displayId"] as? Int { windowDisplay = next }
        switch type {
        case "hello":
            send(["type": "ready", "protocol": 4, "version": "1.0.0", "features": ["liteApprovals", "display", "popReceipt"]])
        case "view", "change":
            guard let next = input["seq"] as? Int else { return }
            if type == "change" && seq + 1 != next { send(["type": "resync"]); return }
            do {
                let all = type == "view"
                let nextRows = try merge(all ? [] : rows, input, "rows", "removedRows", "order")
                let nextCards = try merge(all ? [] : cards, input, "requests", "removedRequests", "requestOrder")
                update(rows: nextRows, cards: nextCards)
                seq = next
            } catch {
                if type == "change" { send(["type": "resync"]) }
                return
            }
        case "pop":
            let row = input["row"] as? String
            let found = rows.contains { $0.key == row }
            if found && !hovered { setExpanded(true); deferCollapse(5) }
            if let receipt = input["receipt"] as? String {
                // Wait for the expanded list to lay out. A row below the fold needs a notification too.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [self] in
                    let shown = found && expanded && panel.isVisible && panel.occlusionState.contains(.visible)
                        && row.map { visibleRows.contains($0) } == true
                    send(["type": "popResult", "receipt": receipt, "shown": shown])
                }
            }
            return
        case "answered":
            if let id = input["id"] as? String, let key = pending.first(where: { $0.value == id })?.key {
                if input["result"] as? String == "failed" {
                    pending[key] = nil
                    failed[key] = input["message"] as? String
                }
            }
        case "quit": NSApp.terminate(nil)
        default: break
        }
        layout()
    }
}

// The export uses the same agent marks and dark theme tokens as the desktop renderer.
private enum Assets {
    static let folder = Bundle.main.executableURL!.deletingLastPathComponent()
        .appendingPathComponent("island-assets")
    static let fox = NSImage(contentsOf: folder.appendingPathComponent("brand-fox.png"))
    static let marks: [String: NSImage] = {
        let files = (try? FileManager.default.contentsOfDirectory(
            at: folder.appendingPathComponent("marks"), includingPropertiesForKeys: nil
        )) ?? []
        var images: [String: NSImage] = [:]
        for file in files {
            images[file.deletingPathExtension().lastPathComponent] = NSImage(byReferencing: file)
        }
        return images
    }()

    static let palette: [String: String] = {
        guard let data = try? Data(contentsOf: folder.appendingPathComponent("tokens.json")),
              let tokens = try? JSONDecoder().decode([String: [String: String]].self, from: data)
        else { return [:] }
        return tokens["tokenHex"] ?? [:]
    }()

    static func color(_ key: String, fallback: Color) -> Color {
        guard let hex = palette[key], let rgb = UInt32(hex.dropFirst(), radix: 16) else { return fallback }
        return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
                     blue: Double(rgb & 255) / 255)
    }

    static let activity = color("attention-dot", fallback: .orange)
    static let waiting = color("warning", fallback: .yellow)
    static let done = color("success", fallback: .green)
    static let error = color("danger", fallback: .red)
    static let bot = color("merged", fallback: .purple)
}

private enum Activity: String, CaseIterable {
    case waiting, failed, running, done

    var tint: Color {
        switch self {
        case .waiting: return Assets.waiting
        case .failed: return Assets.error
        case .running: return Assets.activity
        case .done: return Assets.done
        }
    }
}

private struct Metrics {
    static let notch = Metrics(usesMenuBar: false)
    static let width: CGFloat = 408
    static let estimatedCard: CGFloat = 150
    static let glide = Animation.easeOut(duration: 0.15)

    let usesMenuBar: Bool
    var compact: CGFloat { usesMenuBar ? 22 : 32 }
    var compactWidth: CGFloat { usesMenuBar ? 78 : 106 }
    var compactPadding: CGFloat { usesMenuBar ? 9 : 13 }
    var header: CGFloat { usesMenuBar ? 32 : 44 }
    var badge: CGFloat { usesMenuBar ? 20 : 25 }
    var row: CGFloat { usesMenuBar ? 28 : 34 }
    var botHeader: CGFloat { usesMenuBar ? 22 : 28 }
    var icon: CGFloat { usesMenuBar ? 16 : 18 }
    var title: CGFloat { usesMenuBar ? 13 : 14 }
    var inset: CGFloat { usesMenuBar ? 8 : 10 }
    var gutter: CGFloat { usesMenuBar ? 4 : 6 }
    var radius: CGFloat { usesMenuBar ? 18 : 28 }
    var tile: CGFloat { usesMenuBar ? 9 : 12 }
    var heightLimit: CGFloat { usesMenuBar ? 0.45 : 0.58 }
}

private struct Signal: View {
    let activity: Activity
    var phase: String? = nil
    let reduceMotion: Bool

    var body: some View {
        Group {
            switch activity {
            case .running:
                if reduceMotion {
                    matrix(0)
                } else {
                    TimelineView(.periodic(from: .now, by: 0.18)) { context in
                        matrix(Int(context.date.timeIntervalSinceReferenceDate / 0.18) % 9)
                    }
                }
            case .waiting: Image(systemName: "hand.raised.fill")
            case .failed: Image(systemName: "exclamationmark.circle.fill")
            case .done: Image(systemName: "checkmark.circle.fill")
            }
        }
        .foregroundStyle(activity.tint)
        .frame(width: 16, height: 16)
        .accessibilityHidden(true)
    }

    private func matrix(_ tick: Int) -> some View {
        Canvas { context, _ in
            for index in 0..<9 {
                let x = index % 3, y = index / 3
                let position = phase == "read" || phase == "write" ? index : x * 3 + y
                let distance = (position - tick + 9) % 9
                let alpha = distance == 0 ? 1.0 : distance == 1 ? 0.65 : distance == 2 ? 0.42 : 0.22
                let dot = CGRect(x: CGFloat(x * 5), y: CGFloat(y * 5), width: 3.6, height: 3.6)
                context.fill(Path(ellipseIn: dot), with: .color(Assets.activity.opacity(alpha)))
            }
        }.frame(width: 14, height: 14)
    }
}

private struct VisibleSessions: PreferenceKey {
    static let defaultValue: Set<String> = []
    static func reduce(value: inout Set<String>, nextValue: () -> Set<String>) {
        value.formUnion(nextValue())
    }
}

struct IslandView: View {
    @ObservedObject var model: Island
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @Namespace private var highlight
    @State private var pointed: String?

    private var metrics: Metrics { model.metrics }
    private var reduceMotion: Bool { systemReduceMotion || model.reduceMotion || model.rows.isEmpty }

    var body: some View {
        let radius = model.expanded ? metrics.radius : model.header / 2
        VStack(spacing: 0) {
            header
            if model.expanded {
                Divider().padding(.horizontal, metrics.inset + metrics.gutter)
                ScrollView {
                    LazyVStack(spacing: 0) {
                        if !model.botsFirst { sessions(model.regular) }
                        if !model.bots.isEmpty {
                            LazyVStack(spacing: 0) {
                                HStack(spacing: 6) {
                                    Image(systemName: "cpu")
                                    Text(model.label("bot")).fontWeight(.bold)
                                    Text(String(model.bots.count)).monospacedDigit()
                                    Spacer()
                                }
                                .foregroundStyle(Assets.bot).font(.callout)
                                .padding(.horizontal, metrics.gutter)
                                .frame(height: metrics.botHeader)
                                sessions(model.bots)
                            }
                            .background(Assets.bot.opacity(0.12), in: RoundedRectangle(cornerRadius: metrics.tile))
                        }
                        if model.botsFirst { sessions(model.regular) }
                    }
                    // Moving the same row IDs across lazy groups can retain the old labels.
                    .id(model.botsFirst)
                    .padding(.horizontal, metrics.inset)
                    .padding(.top, metrics.gutter).padding(.bottom, metrics.inset)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { resize(to: $0) }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(.black)
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous)
            .offset(y: model.floating ? 0 : -radius)
            .size(width: model.panel.frame.width, height: model.panel.frame.height + (model.floating ? 0 : radius)))
        .preferredColorScheme(.dark)
        .onPreferenceChange(VisibleSessions.self) { model.visibleRows = $0 }
        .onHover { inside in
            model.hovered = inside
            if inside { model.setExpanded(true) } else { model.deferCollapse(0.45) }
        }
    }

    private func resize(to height: CGFloat) {
        guard !model.cards.isEmpty, height > 0, model.expanded, ceil(height) != model.listHeight else { return }
        model.listHeight = ceil(height)
        DispatchQueue.main.async { model.layout() }
    }

    private var header: some View {
        let activity = model.activity
        let count = model.activityCount
        let key = activity == .waiting && count == 1 ? "waitingOne" : activity.rawValue
        let summary = model.label("summary." + key, count)
        let total = model.label(model.rows.count == 1 ? "session" : "sessions", model.rows.count)
        return Button { model.setExpanded(!model.expanded) } label: {
            HStack(spacing: 0) {
                if model.expanded {
                    Text(total).font(.system(size: metrics.title, weight: .semibold))
                        .foregroundStyle(.white.opacity(0.76))
                } else if let fox = Assets.fox {
                    let size = min(19, model.header - 6)
                    Image(nsImage: fox).resizable().frame(width: size, height: size)
                }
                Spacer(minLength: model.gap)
                HStack(spacing: 5) {
                    Signal(activity: activity, reduceMotion: reduceMotion)
                        .scaleEffect(metrics.usesMenuBar && !model.expanded ? 0.8 : 1)
                    Text(model.expanded ? summary : String(count))
                        .font(.system(.callout, design: .rounded, weight: .semibold))
                }
                .padding(.horizontal, model.expanded ? 10 : 0)
                .frame(height: model.expanded ? metrics.badge : model.header)
                .background(activity.tint.opacity(model.expanded ? 0.16 : 0), in: Capsule())
            }
            .monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
            .padding(.horizontal, model.expanded ? metrics.inset + metrics.gutter : metrics.compactPadding)
            .frame(height: model.header).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(total + ", " + summary))
    }

    private func sessions(_ rows: [Row]) -> some View {
        ForEach(rows) { row in
            let title = row.title.isEmpty ? model.label("untitled") : row.title
            let status = model.label("status." + (row.status == "sign_in" ? "signIn" : row.status))
            let detail = [row.host?.name, row.agent?.name, row.project, status, row.line]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            Button { send(["type": "open", "row": row.key]) } label: {
                HStack(spacing: 7) {
                    if let image = Assets.marks[row.agent?.harness ?? ""] ?? Assets.fox {
                        Image(nsImage: image).resizable().scaledToFit().frame(width: metrics.icon, height: metrics.icon)
                    }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 7) {
                            Text(verbatim: title)
                            if !row.project.isEmpty {
                                Text(verbatim: row.project).font(.callout).fontWeight(.medium)
                                    .foregroundStyle(.white.opacity(0.72))
                                    .padding(.horizontal, 7).frame(height: metrics.usesMenuBar ? 18 : 20)
                                    .background(.white.opacity(0.095), in: RoundedRectangle(cornerRadius: 6))
                            }
                        }.fixedSize()
                        Text(verbatim: title)
                    }
                    .font(.system(size: metrics.title, weight: .semibold)).lineLimit(1)
                    Spacer(minLength: 0)
                    Signal(activity: row.activity, phase: row.phase, reduceMotion: reduceMotion)
                }
                .padding(.horizontal, metrics.gutter).frame(height: metrics.row)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .background {
                if pointed == row.key {
                    RoundedRectangle(cornerRadius: metrics.tile)
                        .fill(.white.opacity(0.1))
                        .matchedGeometryEffect(id: "hover", in: highlight)
                }
            }
            .onHover { inside in
                withAnimation(reduceMotion ? nil : Metrics.glide) {
                    if inside { pointed = row.key } else if pointed == row.key { pointed = nil }
                }
            }
            .background {
                GeometryReader { proxy in
                    let y = proxy.frame(in: .global).midY
                    let visible = y >= model.header && y < model.panel.frame.height
                    Color.clear.preference(key: VisibleSessions.self, value: visible ? [row.key] : [])
                }
            }
            .help(Text(verbatim: title + "\n" + detail))
            .accessibilityLabel(Text(verbatim: title + ", " + detail))
            ForEach(model.requests[row.key] ?? []) { card in
                Approval(model: model, card: card)
            }
        }
    }
}

struct Approval: View {
    @ObservedObject var model: Island
    let card: Card
    @State private var details = false
    @State private var truncated = false
    private var metrics: Metrics { model.metrics }

    var body: some View {
        VStack(alignment: .leading, spacing: metrics.usesMenuBar ? 6 : 8) {
            HStack {
                Text(verbatim: card.title).font(.callout).fontWeight(.semibold)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                if model.pending[card.key] != nil {
                    ProgressView().controlSize(.small)
                }
                Button(model.label("openInKettu")) { send(["type": "openRequest", "request": card.key]) }
                    .buttonStyle(.link).fixedSize()
            }
            if !card.lines.isEmpty {
                let text = Text(verbatim: card.lines.joined(separator: "\n"))
                    .font(card.code ? .system(.caption, design: .monospaced) : .body)
                text.lineLimit(details ? nil : 3)
                    .foregroundStyle(.white.opacity(0.84))
                    .fixedSize(horizontal: false, vertical: true)
                    .background {
                        if !details {
                            GeometryReader { preview in
                                text.fixedSize(horizontal: false, vertical: true).hidden()
                                    .background(GeometryReader { full in
                                        let clipped = full.size.height > preview.size.height
                                        Color.clear
                                            .onAppear { truncated = clipped }
                                            .onChange(of: clipped) { truncated = $0 }
                                    })
                            }
                        }
                    }
                    .padding(metrics.usesMenuBar ? 6 : 8).frame(maxWidth: .infinity, alignment: .leading)
                    .background(.black.opacity(0.45), in: RoundedRectangle(cornerRadius: 8))
                if !card.code && (details || truncated) {
                    Button(model.label(details ? "less" : "more")) { details.toggle() }.buttonStyle(.link)
                }
            }
            if card.shortened == true || (card.code && truncated) {
                Text(model.label("partial")).font(.caption).foregroundStyle(Assets.waiting)
            }
            if let failure = model.failed[card.key] {
                Text(verbatim: failure).foregroundStyle(Assets.error)
            }
            if !card.options.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 9) { options }.fixedSize()
                    VStack(alignment: .leading, spacing: 7) { options }
                }.disabled(model.pending[card.key] != nil)
            }
            if let intent = card.intent {
                let pending = intent == model.label("pendingIntent")
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    if pending { ProgressView().controlSize(.small) }
                    Text(verbatim: intent.isEmpty ? model.label("noIntent") :
                        (pending ? intent : model.label("intent") + " · " + intent))
                        .font(.callout).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(metrics.tile)
        .background(.white.opacity(0.075), in: RoundedRectangle(cornerRadius: metrics.tile))
        .padding(.vertical, 3)
    }

    var options: some View {
        ForEach(card.options) { option in
            Button { model.answer(card, option) } label: {
                Text(verbatim: option.label).fixedSize(horizontal: false, vertical: true)
                    .fontWeight(.medium).padding(.horizontal, 10).padding(.vertical, 6)
                    .background((option.style == "allow_once" ? Assets.done : .white).opacity(0.16), in: Capsule())
                    .foregroundStyle(option.style == "deny" ? Assets.error : .primary)
            }.buttonStyle(.plain)
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let island = Island()
DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine() {
        guard let data = line.data(using: .utf8),
              let message = try? JSONSerialization.jsonObject(with: data) as? Message else { continue }
        DispatchQueue.main.async { island.receive(message) }
    }
    DispatchQueue.main.async { NSApp.terminate(nil) }
}
app.run()
