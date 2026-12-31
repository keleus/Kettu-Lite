import AppKit
import SwiftUI

/// Where the island sits and how large it may grow, from the screen it is on.
struct IslandGeometry: Equatable {
  /// The cutout's width (including safety clearance); 0 on a screen without a physical cutout.
  var notchWidth: CGFloat = 196
  /// The height of the island's top band: the cutout's, or the menu bar's.
  var notchHeight: CGFloat = 32
  var hasNotch = true
  /// True when floating as a rounded pill (hardware floating pill cutout or manual "pill" style).
  var isFloating = false
  /// Vertical offset from the screen top edge to the top of the island body (0 when top-attached).
  var topOffset: CGFloat = 0
  /// Extra transparent top margin inside NSPanel above a floating pill so top shadows are not clipped.
  var topMargin: CGFloat = 0
  var maxHeight: CGFloat = 600
}

enum Mode: Equatable {
  case hidden
  /// Shrunk into the notch while nothing needs a mark; resting on the notch still opens it.
  case rest
  case collapsed
  case grown
  case open
}

/// What opened the island, which decides what closes it: the pointer leaving one the hover
/// opened, an answer to the last request one a request opened, and a click elsewhere any.
enum Opener {
  case hover
  case click
  case request
}

struct Pop: Equatable {
  let id: Int
  let botReminder: Bool
  let botReminderKey: String?
  let row: String?
  let kind: String
  let title: String
  let body: String
  /// Optional status pill label override sent by main.
  let label: String?
  /// Whose mark leads a pop with no row; nil for Kettu's fox.
  let mark: IslandMark?
  /// A plan limit window's use, for its ring.
  let percent: Double?
  /// What a click on a pop with no row does, sent back as a notice.
  let action: String?
}

/// The one fact the collapsed island adds to its signal.
enum Fact: Equatable {
  /// How many sessions of its group.
  case count(Int)
  /// The minutes stuck, or the day a used-up limit resets.
  case word(String)
}

/// What the collapsed island shows: who it is about, the marks of its most urgent group or Kettu's
/// fox for a task's request, that group's signal and one fact, and the title of the session it is
/// about where no notch is in the way.
struct Collapsed: Equatable {
  let agents: [IslandAgent]
  let signal: Signal?
  let fact: Fact?
  let unreadCount: Int
  let title: String?
  var botOnly = false
}

/// What came of an answer the user gave on the island, shown in place of its card for a moment.
struct Note: Equatable {
  let text: String
  let ok: Bool
}

/// The island's state: the view main sent, kept in `store`, and what the user is doing with it.
/// Everything here runs on the main thread.
final class IslandModel: ObservableObject {
  let store: Store
  private let send: (HelperMessage) -> Void

  @Published private(set) var mode: Mode = .hidden
  @Published private(set) var collapsed: Collapsed?
  @Published private(set) var pop: Pop?
  @Published private(set) var botReminders: [Pop] = []
  // Keep visible cards in place until collapse so reading one never shifts its neighbors.
  private var seenBotReminders: Set<Int> = []
  private static let maxBotReminders = 32
  @Published private(set) var queued = 0
  @Published private(set) var note: Note?
  @Published private(set) var pending: Set<String> = []
  @Published private(set) var revision = 0
  @Published private(set) var now = Date()
  @Published var geometry = IslandGeometry()
  @Published var reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  private var systemReduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  private var settingReduceMotion = false
  @Published var selected: String?
  /// The expanded panel's content height, as last laid out.
  @Published var panelHeight: CGFloat = 0
  /// While set, the panel is laid out unseen, so the island opens straight to its height.
  @Published var measuring = false
  private(set) var opener = Opener.hover
  var openedByClick: Bool { opener == .click }
  /// Whether the pointer is over the island, which the controller keeps.
  var pointerInside = false
  /// A request popped before main's view had it; the island opens to it once it has.
  private var requestPop: (pop: Pop, timer: Timer)?
  /// Notifies the window controller before a mode switch so NSPanel expands before frame 1.
  var onWillModeChange: ((Mode) -> Void)?
  var onModeChange: ((Mode) -> Void)?
  /// Notifies the window controller when measured wing widths change.
  var onLayoutChange: (() -> Void)?
  var onAnnounce: ((String) -> Void)?
  /// Reports whether the panel is currently visible and unoccluded on screen (for pop receipts).
  var isPanelVisible: (() -> Bool)?

  func setSystemReduceMotion(_ value: Bool) {
    systemReduceMotion = value
    reduceMotion = systemReduceMotion || settingReduceMotion
  }

  func setReduceMotionSetting(_ value: Bool) {
    settingReduceMotion = value
    reduceMotion = systemReduceMotion || settingReduceMotion
  }

  private var pops: [Pop] = []
  private var nextPop = 1
  private var popTimer: Timer?
  private var tick: Timer?
  private var noteTimer: Timer?
  private var stuckTimer: Timer?
  /// Failed, finished and limited rows the user saw on the open island, which stop marking the
  /// collapsed one.
  private var seen: Set<String> = []
  private var answers: [String: String] = [:]
  private var nextAnswer = 1

  init(store: Store, send: @escaping (HelperMessage) -> Void) {
    self.store = store
    self.send = send
  }

  // MARK: The view

  var rows: [IslandRow] { store.order.compactMap { store.rows[$0] } }

  /// The sessions the list shows, in main's order; the rest fold into one line that opens Kettu.
  var listRows: [IslandRow] { Array(rows.prefix(Metrics.listRows)) }

  /// While a request waits, or the word on one just answered shows, the panel is that card alone.
  var asking: Bool { note != nil || !requests.isEmpty }


  var requests: [IslandRequest] { store.requestOrder.compactMap { store.requests[$0] } }

  /// Kettu's update, the agents' updates and the fullest plan limit, under the sessions.
  var notices: [IslandNotice] { store.notices }

  func row(_ key: String?) -> IslandRow? { key.flatMap { store.rows[$0] } }

  func text(_ key: String, _ values: [String: String] = [:]) -> String { store.text(key, values) }

  /// A counted string, with i18next's `_one` and `_other` suffixes. Chinese, Japanese and Korean
  /// have no singular, so English's `_one`, which the strings fall back to, never applies there.
  func counted(_ key: String, _ count: Int) -> String {
    let values = ["count": "\(count)"]
    let language = store.locale.split(separator: "-").first.map(String.init) ?? store.locale
    let singular = !["zh", "ja", "ko"].contains(language)
    if count == 1, singular, store.strings["\(key)_one"] != nil {
      return text("\(key)_one", values)
    }
    if store.strings["\(key)_other"] != nil { return text("\(key)_other", values) }
    return text(key, values)
  }

  func duration(since ms: Double?) -> String? {
    guard let ms else { return nil }
    let seconds = max(0, Int(now.timeIntervalSince1970 - ms / 1000))
    if seconds < 60 { return text("duration.seconds", ["s": "\(seconds)"]) }
    let minutes = seconds / 60
    if minutes < 60 { return text("duration.minutes", ["m": "\(minutes)"]) }
    if minutes < 24 * 60 {
      return text("duration.hoursMinutes", ["h": "\(minutes / 60)", "m": "\(minutes % 60)"])
    }
    return text("duration.days", ["d": "\(minutes / (24 * 60))"])
  }

  /// How long ago, in its largest unit only: "3 minutes ago", "1 hour ago".
  func ago(since ms: Double?) -> String? {
    guard let ms else { return nil }
    let seconds = max(0, Int(now.timeIntervalSince1970 - ms / 1000))
    let time: String
    if seconds < 60 {
      time = text("duration.seconds", ["s": "\(seconds)"])
    } else if seconds < 3600 {
      time = text("duration.minutes", ["m": "\(seconds / 60)"])
    } else if seconds < 24 * 3600 {
      time = text("duration.hours", ["h": "\(seconds / 3600)"])
    } else {
      time = text("duration.days", ["d": "\(seconds / (24 * 3600))"])
    }
    return text("ago", ["time": time])
  }

  /// The collapsed island's parts as last laid out, which its width follows.
  @Published private(set) var parts: [String: CGFloat] = [:]

  func setPart(_ name: String, _ width: CGFloat) {
    guard abs((parts[name] ?? -1) - width) > 0.5 else { return }
    parts[name] = width
    onLayoutChange?()
  }

  func status(of row: IslandRow) -> String { store.status(of: row, now: now) }

  func signal(of row: IslandRow) -> Signal? {
    switch status(of: row) {
    case "waiting", "sign_in": return .waiting
    case "failed": return .failed
    case "running": return .running(TurnDots.Pattern(phase: row.phase))
    case "starting": return .running(.think)
    case "stuck": return .stuck
    case "limited": return .limited
    case "unread": return .unread
    default: return nil
    }
  }

  /// The task requests, which wait for the user like a session's.
  var taskRequests: Int { requests.filter { $0.task != nil }.count }

  var botRunning: Bool { store.summary.botRunning == true }

  var summaryText: String {
    let s = store.summary
    var parts: [String] = []
    if s.waiting > 0 { parts.append(text("summary.waiting", ["count": "\(s.waiting)"])) }
    if s.running > 0 { parts.append(text("summary.running", ["count": "\(s.running)"])) }
    if s.failed > 0 { parts.append(text("summary.failed", ["count": "\(s.failed)"])) }
    let done = rows.filter { $0.status == "unread" }.count
    if done > 0 { parts.append(text("summary.done", ["count": "\(done)"])) }
    if !botReminders.isEmpty { parts.append(counted("botReminders", botReminders.count)) }
    if botRunning { parts.append(text("botRunning")) }
    if parts.isEmpty, let today = s.today, today > 0 {
      parts.append(text("today", ["count": "\(today)"]))
    }
    return parts.joined(separator: " · ")
  }

  // MARK: The prompt cache

  /// How long a cache stays warm, as the island writes it, and whether it is in its last stretch;
  /// nil once it expired. The last stretch counts seconds.
  func cacheLeft(_ cache: IslandCache?) -> (text: String, ending: Bool)? {
    guard let cache else { return nil }
    let left = cache.expiresAt - now.timeIntervalSince1970 * 1000
    guard left > 0 else { return nil }
    let ending = left <= cache.endingMs
    var time: String
    if ending {
      let seconds = Int((left / 1000).rounded(.up))
      time = String(format: "%d:%02d", seconds / 60, seconds % 60)
    } else if left >= 3_600_000 {
      time = text("duration.hours", ["h": "\(Int(left / 3_600_000))"])
    } else {
      time = text("duration.minutes", ["m": "\(max(1, Int(left / 60_000)))"])
    }
    if cache.estimate { time = text("cache.about", ["time": time]) }
    return (time, ending)
  }

  /// A cache that expired within the last half hour, whose cost the focus card says once.
  func justExpired(_ cache: IslandCache?) -> Bool {
    guard let cache else { return false }
    let past = now.timeIntervalSince1970 * 1000 - cache.expiresAt
    return past >= 0 && past < 30 * 60_000
  }

  // MARK: Changes from main

  /// Called after every view or change main sent.
  func refresh() {
    now = Date()
    let all = rows
    let live = Set(all.filter { Self.marksUntilSeen($0) }.map(seenKey))
    seen.formIntersection(live)
    collapsed = Self.collapse(all, model: self)
    if let selected, store.rows[selected] == nil { self.selected = nil }
    revision += 1
    if [.hidden, .rest, .collapsed].contains(mode) { setMode(resting) }
    scheduleStuckCheck(all)
    if let waiting = requestPop, !requests.isEmpty {
      waiting.timer.invalidate()
      requestPop = nil
      expand(by: .request)
    }
    settleRequest()
  }

  /// An island a request opened closes once nothing is left to answer, unless the pointer is on
  /// it, which keeps it open as a hover would.
  private func settleRequest() {
    guard mode == .open, opener == .request, !asking else { return }
    if pointerInside {
      opener = .hover
    } else {
      collapse()
    }
  }

  /// A call turns stuck with no message from main, so the island looks again when the next one
  /// would, and each minute after that while one is stuck. With nothing running, no timer runs.
  private func scheduleStuckCheck(_ rows: [IslandRow]) {
    stuckTimer?.invalidate()
    let nowMs = now.timeIntervalSince1970 * 1000
    var wait: Double?
    for row in rows where row.status == "running" {
      guard let since = row.toolSince else { continue }
      let due = since + store.stuckAfterMs
      let next =
        due > nowMs ? due - nowMs : 60_000 - (nowMs - due).truncatingRemainder(dividingBy: 60_000)
      wait = min(wait ?? next, next)
    }
    guard let wait else { return }
    stuckTimer = Timer.scheduledTimer(withTimeInterval: max(1, wait / 1000), repeats: false) {
      [weak self] _ in self?.refresh()
    }
  }

  private func seenKey(_ row: IslandRow) -> String {
    // A used-up window is seen once, however many of its agent's sessions it holds back.
    if row.status == "limited", let limit = row.limit {
      return "limit:\(row.agent.id)@\(limit.label)@\(limit.resetsAt ?? 0)"
    }
    return "\(row.key)@\(row.status)@\(row.since ?? 0)"
  }

  /// A failed turn or used-up limit which the user has not seen yet; unread turns remain marked
  /// until read in Kettu so the collapsed unread badge stays accurate.
  private static func marksUntilSeen(_ row: IslandRow) -> Bool {
    row.status == "failed" || row.status == "limited"
  }

  /// Where the island goes when it is neither grown nor open: collapsed while something needs a
  /// mark, else back into the notch.
  private var resting: Mode { collapsed == nil ? .rest : .collapsed }

  /// The most urgent group decides what the collapsed island shows: waiting, failed, running,
  /// unread, limited, and with none of them nil, so the island shrinks into the notch. Unread
  /// count is always carried alongside higher-priority groups so the collapsed badge stays visible.
  private static func collapse(_ rows: [IslandRow], model: IslandModel) -> Collapsed? {
    func agents(_ list: [IslandRow]) -> [IslandAgent] {
      var seen = Set<String>()
      return list.map(\.agent).filter { seen.insert("\($0.harness)/\($0.color ?? "")").inserted }
    }
    func title(_ row: IslandRow?) -> String? {
      row.map { $0.title.isEmpty ? model.text("untitled") : $0.title }
    }
    func counted(_ count: Int) -> Fact? { count > 1 ? .count(count) : nil }
    let unread = rows.filter { $0.status == "unread" }
    let unreadCount = unread.count + model.botReminders.count

    let waiting = rows.filter { $0.status == "waiting" || $0.status == "sign_in" }
    if !waiting.isEmpty || model.taskRequests > 0 {
      let count = max(model.store.summary.waiting, waiting.count + model.taskRequests)
      // It names what opening it shows: the first request's session, or a task's fox and title.
      let first = model.requests.first
      let lead = first.map { model.row($0.row) } ?? waiting.first
      return Collapsed(
        agents: lead.map { [$0.agent] } ?? [], signal: .waiting, fact: counted(count),
        unreadCount: unreadCount, title: title(lead) ?? first?.task?.title)
    }
    let unseen = rows.filter { marksUntilSeen($0) && !model.seen.contains(model.seenKey($0)) }
    let failed = unseen.filter { $0.status == "failed" }
    if !failed.isEmpty {
      return Collapsed(
        agents: agents(failed), signal: .failed, fact: counted(failed.count),
        unreadCount: unreadCount, title: title(failed.first))
    }
    let running = rows.filter { $0.status == "running" || $0.status == "starting" }
    if !running.isEmpty {
      let moving = running.filter { model.status(of: $0) != "stuck" }
      if moving.isEmpty {
        let longest = running.compactMap(\.toolSince).min()
        let minutes = longest.map { max(1, Int(model.now.timeIntervalSince1970 - $0 / 1000) / 60) }
        return Collapsed(
          agents: agents(running), signal: .stuck,
          fact: minutes.map { .word(model.text("duration.minutes", ["m": "\($0)"])) },
          unreadCount: unreadCount, title: title(running.first))
      }
      let lead = moving[0]
      let signal: Signal =
        lead.status == "starting" ? .running(.think) : .running(TurnDots.Pattern(phase: lead.phase))
      return Collapsed(
        agents: agents(moving), signal: signal, fact: .count(moving.count),
        unreadCount: unreadCount, title: title(lead))
    }
    if !unread.isEmpty {
      return Collapsed(
        agents: agents(unread), signal: .unread, fact: nil, unreadCount: unreadCount,
        title: title(unread.first))
    }
    let limited = unseen.filter { $0.status == "limited" }
    if !limited.isEmpty {
      let reset = limited.compactMap { $0.limit?.resetsAt }.min()
      return Collapsed(
        agents: agents(limited), signal: .limited, fact: reset.map { .word(model.resetDay($0)) },
        unreadCount: unreadCount, title: title(limited.first))
    }
    if model.botRunning {
      return Collapsed(
        agents: [], signal: .running(.chase), fact: nil, unreadCount: unreadCount,
        title: model.text("botRunning"), botOnly: true)
    }
    if !model.botReminders.isEmpty {
      return Collapsed(
        agents: [], signal: .unread, fact: nil, unreadCount: unreadCount,
        title: model.counted("botReminders", unreadCount))
    }
    return nil
  }

  /// When a limit resets, as short as the collapsed island needs: a time today, else a weekday.
  func resetDay(_ ms: Double) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: store.locale)
    let soon = date.timeIntervalSince(now) < 20 * 3600
    formatter.setLocalizedDateFormatFromTemplate(soon ? "jmm" : "EEE")
    return formatter.string(from: date)
  }

  private func sameBotReminder(_ a: Pop, _ b: Pop) -> Bool {
    guard a.botReminder && b.botReminder else { return false }
    if let ak = a.botReminderKey, let bk = b.botReminderKey { return ak == bk }
    return a.title == b.title
  }

  private func samePopTarget(_ a: Pop, _ b: Pop) -> Bool {
    if a.botReminder || b.botReminder { return sameBotReminder(a, b) }
    return a.row != nil && a.row == b.row
  }

  func pop(_ message: MainMessage) {
    guard let kind = message.kind else { return }
    let receipt = message.receipt
    let item = Pop(
      id: nextPop, botReminder: message.botReminder == true,
      botReminderKey: message.botReminderKey, row: message.row, kind: kind,
      title: message.title ?? "", body: message.body ?? "", label: message.label, mark: message.mark,
      percent: message.percent, action: message.action)
    nextPop += 1
    if item.botReminder {
      let existingIds = Set(botReminders.filter { sameBotReminder($0, item) }.map(\.id))
      guard (!existingIds.isEmpty || botReminders.count < Self.maxBotReminders),
        !(mode == .open && asking)
      else {
        if let receipt { send(.popResult(receipt: receipt, shown: false)) }
        return
      }
      if !existingIds.isEmpty {
        seenBotReminders.subtract(existingIds)
        botReminders.removeAll { existingIds.contains($0.id) }
      }
      botReminders.insert(item, at: 0)
      collapsed = Self.collapse(rows, model: self)
    }
    onAnnounce?([item.title, item.body].filter { !$0.isEmpty }.joined(separator: ", "))
    // What needs an answer opens the island at its card, without a hint to hover first, and keeps
    // an island the pointer opened open until it is answered.
    if kind == "permission" {
      if mode == .open {
        if opener == .hover { opener = .request }
      } else {
        openForRequest(item)
      }
      acknowledgePop(item, receipt: receipt)
      return
    }
    if mode == .open {
      let listed = item.row.map { key in listRows.contains { $0.key == key } } ?? false
      acknowledgePop(item, receipt: receipt, listed: listed)
      return
    }
    // A newer pop of the session or Bot reminder showing takes its place, as a used-up limit does
    // the failed turn it stopped.
    if mode == .grown, let showing = pop, samePopTarget(showing, item) {
      if let index = pops.firstIndex(where: { $0.id == showing.id }) {
        pops[index] = item
      } else {
        pops.insert(item, at: 0)
      }
      pop = item
      holdPop()
      acknowledgePop(item, receipt: receipt)
      return
    }
    // A newer pop of the same session or Bot reminder replaces the one waiting in line.
    pops.removeAll { samePopTarget($0, item) && $0.id != pop?.id }
    pops.append(item)
    let rank = [
      "permission": 0, "error": 1, "limit-reached": 1, "routine-paused": 2, "limit-near": 2,
      "turn-ended": 3, "routine-ended": 4, "limit-reset": 4, "update": 5, "update-manual": 5,
    ]
    let showing = pops.first { $0.id == pop?.id }
    let rest = pops.filter { $0.id != pop?.id }.sorted {
      (rank[$0.kind] ?? 5) < (rank[$1.kind] ?? 5)
    }
    pops = (showing.map { [$0] } ?? []) + rest
    queued = max(0, pops.count - 1)
    if mode != .grown { showNextPop() }
    acknowledgePop(item, receipt: receipt)
  }

  private func acknowledgePop(_ item: Pop, receipt: String?, listed: Bool? = nil) {
    guard let receipt else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { [weak self] in
      guard let self else { return }
      let visible = self.isPanelVisible?() ?? false
      let shown: Bool
      if item.botReminder {
        // A queued alert is also available on expansion. Retract it if main must fall back.
        shown = visible || !self.botReminders.contains { $0.id == item.id }
        if !shown { self.dismissBotReminder(item.id) }
      } else {
        shown = visible && (listed ?? (self.mode == .open || self.mode == .grown))
      }
      self.send(.popResult(receipt: receipt, shown: shown))
    }
  }

  func sawBotReminder(_ id: Int) {
    guard mode == .open, opener != .request, !asking, isPanelVisible?() == true else { return }
    seenBotReminders.insert(id)
  }

  func dismissBotReminder(_ id: Int) {
    removeBotReminders([id])
  }

  func clearBotReminder(key: String) {
    let ids = Set(botReminders.filter { $0.botReminderKey == key }.map(\.id))
    guard !ids.isEmpty else { return }
    removeBotReminders(ids)
  }

  private func removeBotReminders(_ ids: Set<Int>) {
    seenBotReminders.subtract(ids)
    botReminders.removeAll { ids.contains($0.id) }
    collapsed = Self.collapse(rows, model: self)
    pops.removeAll { ids.contains($0.id) }
    if let current = pop, ids.contains(current.id) {
      showNextPop()
    } else {
      queued = max(0, pops.count - 1)
    }
    if [.hidden, .rest, .collapsed].contains(mode) {
      setMode(resting)
    } else if mode == .open, botReminders.isEmpty, rows.isEmpty, !botRunning, notices.isEmpty, !asking {
      collapse()
    }
  }

  /// Opens at the request once main's view has it; if it never comes, as for a request it could
  /// not read, the pop grows out as any other.
  private func openForRequest(_ item: Pop) {
    if !requests.isEmpty {
      expand(by: .request)
      return
    }
    requestPop?.timer.invalidate()
    let timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: false) { [weak self] _ in
      guard let self, let waiting = self.requestPop else { return }
      self.requestPop = nil
      self.pops.append(waiting.pop)
      if self.mode != .grown && self.mode != .open { self.showNextPop() }
    }
    requestPop = (item, timer)
  }

  private func showNextPop() {
    popTimer?.invalidate()
    guard let next = pops.first else {
      pop = nil
      queued = 0
      setMode(resting)
      return
    }
    pop = next
    queued = pops.count - 1
    setMode(.grown)
    holdPop()
  }

  /// Starts the shown pop's time; the pointer resting on the island stops it.
  func holdPop(paused: Bool = false) {
    popTimer?.invalidate()
    guard mode == .grown, let pop, !paused else { return }
    // A finished turn says so and goes; an update or a filling limit a little longer; an error
    // or a used-up limit longest.
    let seconds: Double =
      ["turn-ended", "routine-ended", "limit-reset"].contains(pop.kind)
      ? 2 : ["limit-near", "update", "update-manual"].contains(pop.kind) ? 4 : 6
    popTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
      guard let self else { return }
      self.pops.removeFirst()
      self.showNextPop()
    }
  }

  func answered(_ message: MainMessage) {
    guard let id = message.id, let key = answers.removeValue(forKey: id) else { return }
    pending.remove(key)
    switch message.result {
    case "answered":
      show(Note(text: text("answered"), ok: true))
    case "elsewhere":
      show(Note(text: text("answeredElsewhere"), ok: true))
    default:
      show(Note(text: text("answerFailed", ["message": message.message ?? ""]), ok: false))
    }
  }

  private func show(_ next: Note) {
    note = next
    noteTimer?.invalidate()
    noteTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
      self?.note = nil
      self?.settleRequest()
    }
  }

  // MARK: What the user does

  /// Lays the panel out unseen ahead of opening, as when the pointer comes onto the island.
  func prepare() {
    if !measuring { measuring = true }
  }

  func expand(byClick: Bool) {
    expand(by: byClick ? .click : .hover)
  }

  func expand(by cause: Opener) {
    guard mode != .open else {
      if cause == .click {
        opener = .click
        onModeChange?(.open)
      }
      return
    }
    // The panel's height is measured first, so the island grows to it in one move.
    if !measuring {
      measuring = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [weak self] in
        self?.expand(by: cause)
      }
      return
    }
    opener = cause
    popTimer?.invalidate()
    pops.removeAll()
    pop = nil
    queued = 0
    // Opening shows every ended turn and used-up limit, so the collapsed island stops pointing at
    // them.
    for row in rows where Self.marksUntilSeen(row) { seen.insert(seenKey(row)) }
    collapsed = Self.collapse(rows, model: self)
    now = Date()
    tick?.invalidate()
    tick = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      self?.now = Date()
    }
    setMode(.open)
    send(.expanded)
  }

  func collapse() {
    tick?.invalidate()
    tick = nil
    opener = .hover
    selected = nil
    measuring = false
    guard mode == .open || mode == .grown else { return }
    let wasOpen = mode == .open
    if !seenBotReminders.isEmpty {
      botReminders.removeAll { seenBotReminders.contains($0.id) }
      seenBotReminders.removeAll()
      collapsed = Self.collapse(rows, model: self)
    }
    popTimer?.invalidate()
    pops.removeAll()
    pop = nil
    setMode(resting)
    if wasOpen { send(.collapsed) }
  }

  /// Shrinks back into the notch, as before the island first showed, when the helper is to quit.
  func leave() {
    tick?.invalidate()
    tick = nil
    let wasOpen = mode == .open
    popTimer?.invalidate()
    pops.removeAll()
    pop = nil
    measuring = false
    setMode(.hidden)
    if wasOpen { send(.collapsed) }
  }

  func open(row: String?) {
    send(.open(row: row))
    collapse()
  }

  /// A notice's button or row: main restarts into the update or opens the page it is about.
  func act(_ notice: String) {
    send(.notice(notice))
    collapse()
  }

  /// A pop of Kettu's own goes where it is about; a session's opens the island at its list.
  func tapPop() {
    if let action = pop?.action {
      act(action)
    } else {
      expand(byClick: true)
    }
  }

  func open(request: IslandRequest) {
    send(.openRequest(request.key))
    collapse()
  }

  func newSession() {
    send(.newSession)
    collapse()
  }

  func answer(_ request: IslandRequest, option: IslandOption) {
    guard !pending.contains(request.key) else { return }
    let id = "a\(nextAnswer)"
    nextAnswer += 1
    answers[id] = request.key
    pending.insert(request.key)
    send(.answer(id: id, request: request.key, option: option.id))
  }

  func setPanelHeight(_ height: CGFloat) {
    guard abs(height - panelHeight) > 0.5 else { return }
    panelHeight = height
  }

  /// Moves the keyboard's row up or down through the rows the panel lists.
  func moveSelection(_ step: Int) {
    guard !asking else { return }
    let keys = listRows.map(\.key)
    guard !keys.isEmpty else { return }
    let index = selected.flatMap { keys.firstIndex(of: $0) } ?? (step > 0 ? -1 : keys.count)
    selected = keys[max(0, min(keys.count - 1, index + step))]
  }

  /// The view animates the change itself, keyed to the mode: a `withAnimation` here first flushes
  /// the changes made just before it, such as the pop cleared, and SwiftUI can read the old mode
  /// in that flush and never draw the new one.
  private func setMode(_ next: Mode) {
    guard next != mode else { return }
    onWillModeChange?(next)
    mode = next
    onModeChange?(next)
  }

  /// Responsive Dynamic Island springs: lively expansion with a subtle settle, and a swift,
  /// crisp retraction on collapse with zero wobble.
  func animation(to: Mode) -> Animation {
    if reduceMotion { return .easeInOut(duration: 0.18) }
    switch to {
    case .open: return .spring(response: 0.34, dampingFraction: 0.85, blendDuration: 0)
    case .grown: return .spring(response: 0.36, dampingFraction: 0.84, blendDuration: 0)
    case .collapsed, .rest, .hidden:
      return .spring(response: 0.27, dampingFraction: 0.94, blendDuration: 0)
    }
  }
}
