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
    var unread: Int { rows.filter { $0.status == "unread" }.count }
    var active: Int { rows.count - unread }
    func label(_ key: String) -> String { strings[key] ?? key }

    init() {
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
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
            if expanded { setExpanded(false) }
            return
        }
        let frame = screen.frame
        let inset = screen.safeAreaInsets.top
        floating = style == "pill" || (style == "auto" && inset == 0)
        gap = 0
        if !floating, let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea {
            gap = max(0, right.minX - left.maxX)
        }
        let top = floating ? max(5, inset + 4) : 0
        let width = min(frame.width - 24, expanded ? max(410, gap + 198) : gap + 138)
        let content = CGFloat(rows.count * 62 + cards.count * 172 + 60)
        let height = expanded ? min(max(178, content), frame.height * 0.58) : max(34, inset + 4)
        let rect = NSRect(x: frame.midX - width / 2, y: frame.maxY - top - height, width: width, height: height)
        if panel.frame != rect { panel.setFrame(rect, display: true) }
        objectWillChange.send()
        if !panel.isVisible { panel.orderFrontRegardless() }
    }

    func setExpanded(_ next: Bool) {
        collapse?.cancel()
        guard next != expanded else { return }
        expanded = next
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

    func receive(_ input: Message) {
        guard let type = input["type"] as? String else { return }
        if let values = input["strings"] as? [String: String] { strings = values }
        if let next = input["style"] as? String { style = next }
        if let next = input["display"] as? Message { display = next }
        if let next = input["displayId"] as? Int { windowDisplay = next }
        switch type {
        case "hello":
            send(["type": "ready", "protocol": 4, "version": "1.0.0", "features": ["liteApprovals", "display"]])
        case "view", "change":
            guard let next = input["seq"] as? Int else { return }
            if type == "change" && seq + 1 != next { send(["type": "resync"]); return }
            do {
                let all = type == "view"
                let nextRows = try merge(all ? [] : rows, input, "rows", "removedRows", "order")
                let nextCards = try merge(all ? [] : cards, input, "requests", "removedRequests", "requestOrder")
                rows = nextRows
                cards = nextCards
                seq = next
                let keys = Set(cards.map(\.key))
                pending = pending.filter { keys.contains($0.key) }
                failed = failed.filter { keys.contains($0.key) }
            } catch {
                if type == "change" { send(["type": "resync"]) }
                return
            }
        case "pop":
            if !rows.isEmpty && !hovered { setExpanded(true); deferCollapse(5) }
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

struct IslandView: View {
    @ObservedObject var model: Island

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label(String(model.active), systemImage: model.cards.isEmpty ? "waveform" : "hand.raised.fill")
                    .foregroundStyle(model.cards.isEmpty ? Color.mint : .orange)
                Spacer(minLength: model.gap)
                Label(String(model.unread), systemImage: "envelope.fill")
                    .foregroundStyle(model.unread > 0 ? Color.cyan : .secondary)
            }
            .font(.system(.callout, design: .rounded, weight: .semibold)).monospacedDigit()
            .padding(.horizontal, 19).frame(height: max(36, model.panel.screen?.safeAreaInsets.top ?? 0))
            .contentShape(Rectangle())
            .onTapGesture { model.setExpanded(!model.expanded) }
            if model.expanded {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(model.rows) { row in
                            let requests = model.cards.filter { $0.row == row.key }
                            VStack(alignment: .leading, spacing: 9) {
                                Button { send(["type": "open", "row": row.key]) } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack {
                                            Text(verbatim: row.title).fontWeight(.semibold).lineLimit(1)
                                            Spacer()
                                            Text(model.label("status." + (row.status == "sign_in" ? "signIn" : row.status)))
                                                .font(.caption).foregroundStyle(requests.isEmpty ? Color.mint : .orange)
                                        }
                                        Text(verbatim: [row.host?.name, row.project, row.line].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                                            .font(.caption).lineLimit(1).foregroundStyle(.secondary)
                                    }.contentShape(Rectangle())
                                }.buttonStyle(.plain)
                                ForEach(requests) { card in
                                    Divider()
                                    Approval(model: model, card: card)
                                }
                            }.padding(12).background(.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 13))
                        }
                    }.padding(.horizontal, 10).padding(.bottom, 10)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(.black)
        .clipShape(RoundedRectangle(cornerRadius: model.expanded ? 21 : 17))
        .preferredColorScheme(.dark)
        .onHover { inside in
            model.hovered = inside
            if inside { model.setExpanded(true) } else { model.deferCollapse(0.45) }
        }
    }
}

struct Approval: View {
    @ObservedObject var model: Island
    let card: Card
    @State private var details = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(verbatim: card.title).font(.callout).lineLimit(2)
                Spacer()
                Button(model.label("openInKettu")) { send(["type": "openRequest", "request": card.key]) }
                    .buttonStyle(.link)
            }
            if let intent = card.intent {
                Text(verbatim: intent.isEmpty ? model.label("noIntent") : model.label("intent") + " · " + intent)
                    .font(.callout).fixedSize(horizontal: false, vertical: true)
            }
            if !card.lines.isEmpty {
                let text = card.lines.joined(separator: "\n")
                Text(verbatim: text).font(card.code ? .system(.caption, design: .monospaced) : .body)
                    .foregroundStyle(.secondary).lineLimit(details ? nil : 3)
                    .fixedSize(horizontal: false, vertical: true)
                if text.count > 130 || card.lines.count > 3 {
                    Button(model.label(details ? "less" : "more")) { details.toggle() }.buttonStyle(.link)
                }
            }
            if card.shortened == true { Text(model.label("partial")).font(.caption).foregroundStyle(.orange) }
            if let failure = model.failed[card.key] { Text(verbatim: failure).foregroundStyle(.orange) }
            if !card.options.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 9) { options }.fixedSize()
                    VStack(alignment: .leading, spacing: 7) { options }
                }.disabled(model.pending[card.key] != nil)
            }
        }
    }

    var options: some View {
        ForEach(card.options) { option in
            Button { model.answer(card, option) } label: {
                Text(verbatim: option.label).fixedSize(horizontal: false, vertical: true)
                    .fontWeight(.medium).padding(.horizontal, 10).padding(.vertical, 6)
                    .background((option.style == "allow_once" ? Color.mint : .white).opacity(0.16), in: Capsule())
                    .foregroundStyle(option.style == "deny" ? Color.red : .primary)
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
