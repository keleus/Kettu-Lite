import AppKit
import QuartzCore
import SwiftUI

/// The island's window: borderless, above the menu bar, on every Space and over full-screen apps.
/// It never activates Kettu, and takes the keyboard only while the user opened it with a click.
final class IslandPanel: NSPanel {
  var keyable = false

  override var canBecomeKey: Bool { keyable }
  override var canBecomeMain: Bool { false }

  // The island sits over the menu bar, where AppKit would otherwise push a window down.
  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
    frameRect
  }
}

/// 将灵动岛锚定在当前菜单栏屏幕顶部并处理指针、点击与键盘交互。
/// 收起与通知态下动态将 NSPanel 紧贴可见胶囊尺寸，仅在展开态扩展至完整大窗，避免常驻超大透明合成层。
final class IslandController {
  private let model: IslandModel
  private let panel: IslandPanel
  /// 灵动岛顶边中点（按当前屏幕缩放倍率对齐后的屏幕坐标）。
  private var top = CGPoint.zero
  /// 当前所在屏幕的像素缩放倍率，用于像素级锁定顶部锚点。
  private var screenScale: CGFloat = 2
  private var monitors: [Any] = []
  private var moveMonitors: [Any] = []
  private var observers: [(NotificationCenter, NSObjectProtocol)] = []
  private var hoverTimer: Timer?
  private var leaveTimer: Timer?
  private var pollTimer: Timer?
  private var inside = false
  /// The pointer's latest place and time, and its speed in points per ms, smoothed.
  private var lastPoint: CGPoint?
  private var lastMove: TimeInterval = 0
  private var speed: Double = 0
  private var hideWork: DispatchWorkItem?
  /// 收起/收窄动画收敛后再将 NSPanel 缩回紧凑尺寸的延迟任务。
  private var shrinkWork: DispatchWorkItem?
  private let floating: Bool
  private let notchScreen: Bool
  private var cutoutStyle = "auto"
  private var displayPref: IslandDisplayPreference = .follow
  private var windowDisplayId: Int?
  private var activeFollowDisplayId: Int?
  private var activeDisplayId: Int?

  /// 鼠标进入屏幕顶部预热区时挂载原生移动监听，离开迟滞带后退回低频坐标轮询，避免全局每像素唤醒。
  private static let warmZoneEnter: CGFloat = 160
  private static let warmZoneExit: CGFloat = 200
  private static let warmPollInterval: TimeInterval = 0.18
  private static let warmPollTolerance: TimeInterval = 0.04

  /// `floating` and `notchScreen` are development switches: draw the island as on a screen without
  /// a notch, and keep to the screen with the notch whichever display is in use.
  init(model: IslandModel, floating: Bool = false, notchScreen: Bool = false) {
    self.model = model
    self.floating = floating
    self.notchScreen = notchScreen
    panel = IslandPanel(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: true)
    panel.level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 3)
    panel.collectionBehavior = [
      .canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle,
    ]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.hidesOnDeactivate = false
    panel.isMovable = false
    panel.isReleasedWhenClosed = false
    panel.ignoresMouseEvents = true
    panel.acceptsMouseMovedEvents = true
    panel.becomesKeyOnlyIfNeeded = true
    panel.animationBehavior = .none
    let host = NSHostingView(rootView: IslandRoot(model: model))
    host.sizingOptions = []
    panel.contentView = host

    model.onWillModeChange = { [weak self] next in self?.willModeChange(next) }
    model.onModeChange = { [weak self] mode in self?.modeChanged(mode) }
    model.onLayoutChange = { [weak self] in
      self?.syncPanelFrame(for: nil, anchorChanged: false, allowImmediateShrink: false)
    }
    model.onAnnounce = { [weak self] text in self?.announce(text) }
    model.isPanelVisible = { [weak self] in
      guard let self else { return false }
      return self.panel.isVisible && self.panel.occlusionState.contains(.visible)
    }
    place()
    watch()
    syncPointerTracking()
  }

  func setStyle(_ next: String) {
    guard next != cutoutStyle else { return }
    cutoutStyle = next
    place()
  }

  func setDisplay(_ next: IslandDisplayPreference) {
    guard next != displayPref else { return }
    displayPref = next
    if next.mode != "follow" { activeFollowDisplayId = nil }
    place()
  }

  func setWindowDisplay(_ id: Int) {
    guard id > 0 else { return }
    windowDisplayId = id
    if displayPref.mode == "follow" { activeFollowDisplayId = id }
    if model.mode != .open { place() }
  }

  deinit {
    hoverTimer?.invalidate()
    leaveTimer?.invalidate()
    pollTimer?.invalidate()
    hideWork?.cancel()
    shrinkWork?.cancel()
    for m in moveMonitors { NSEvent.removeMonitor(m) }
    for m in monitors { NSEvent.removeMonitor(m) }
    for (center, token) in observers { center.removeObserver(token) }
  }

  // MARK: Placement

  private func screenNumber(_ screen: NSScreen) -> Int? {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.intValue
  }

  /// Resolves the target macOS display according to the user's display preference (`follow`,
  /// `cursor`, or `fixed` with automatic fallback to `follow` when disconnected).
  private func screen() -> NSScreen? {
    let screens = NSScreen.screens
    guard !screens.isEmpty else { return nil }
    if notchScreen, let notched = screens.first(where: { $0.safeAreaInsets.top > 0 }) {
      return notched
    }
    if displayPref.mode == "cursor" {
      let point = NSEvent.mouseLocation
      if let underCursor = screens.first(where: { $0.frame.contains(point) }) {
        return underCursor
      }
    }
    if displayPref.mode == "fixed", let fixedId = displayPref.displayId {
      if let pinned = screens.first(where: { screenNumber($0) == fixedId }) {
        return pinned
      }
    }
    if let followId = activeFollowDisplayId ?? windowDisplayId,
      let matched = screens.first(where: { screenNumber($0) == followId })
    {
      return matched
    }
    if NSScreen.screensHaveSeparateSpaces, let main = NSScreen.main { return main }
    return NSScreen.main ?? screens.first
  }

  func place(for modeOverride: Mode? = nil) {
    guard let screen = screen() else { return }
    let frame = screen.frame
    let nextScale = max(screen.backingScaleFactor, 1)
    let nextDisplayId = screenNumber(screen)
    let safeTop = screen.safeAreaInsets.top
    let auxLeft = screen.auxiliaryTopLeftArea
    let auxRight = screen.auxiliaryTopRightArea

    let hasHardwareCutout = !floating && safeTop > 0 && auxLeft != nil && auxRight != nil
    let rawCutoutWidth: CGFloat
    let cutoutCenterX: CGFloat
    let auxTopGap: CGFloat
    if hasHardwareCutout, let left = auxLeft, let right = auxRight {
      let between = max(0, right.minX - left.maxX)
      let remaining = max(0, frame.width - left.width - right.width)
      rawCutoutWidth = between > 0 ? between : remaining
      cutoutCenterX = left.maxX + rawCutoutWidth / 2
      auxTopGap = max(0, frame.maxY - max(left.maxY, right.maxY))
    } else {
      rawCutoutWidth = 0
      cutoutCenterX = frame.midX
      auxTopGap = 0
    }

    let isFloatingPill: Bool
    switch cutoutStyle {
    case "pill":
      isFloatingPill = true
    case "notch":
      isFloatingPill = false
    default:
      // Auto: float on hardware floating-pill displays; top-attach with concave shoulders on
      // notched MacBooks and standard monitors.
      isFloatingPill = hasHardwareCutout && auxTopGap > 0.5
    }

    var g = IslandGeometry()
    let rawTop: CGPoint
    if hasHardwareCutout {
      g.hasNotch = true
      g.notchWidth = rawCutoutWidth + Metrics.cutoutClearance
      g.isFloating = isFloatingPill
      if isFloatingPill {
        g.topOffset = auxTopGap > 0.5 ? min(auxTopGap, 10) : 5
        g.notchHeight = max(26, safeTop - g.topOffset)
        g.topMargin = min(8, g.topOffset)
      } else {
        g.topOffset = 0
        g.notchHeight = safeTop
        g.topMargin = 0
      }
      rawTop = CGPoint(x: cutoutCenterX, y: frame.maxY - g.topOffset)
    } else {
      let reserved = frame.maxY - screen.visibleFrame.maxY
      let menuBar = reserved > 0 ? reserved : NSStatusBar.system.thickness
      g.hasNotch = false
      g.notchWidth = 0
      g.isFloating = isFloatingPill
      if isFloatingPill {
        let pillHeight = min(24, max(18, menuBar - 4))
        g.notchHeight = pillHeight
        g.topOffset = max(3, floor((menuBar - pillHeight) / 2))
        g.topMargin = min(8, g.topOffset)
      } else {
        g.notchHeight = menuBar > 0 ? min(max(menuBar, 24), Metrics.bandHeight) : Metrics.bandHeight
        g.topOffset = 0
        g.topMargin = 0
      }
      rawTop = CGPoint(x: frame.midX, y: frame.maxY - g.topOffset)
    }
    g.maxHeight = (frame.height * Metrics.maxHeightShare).rounded()

    let nextTop = IslandPanelLayout.alignedAnchor(rawTop, backingScale: nextScale)
    let anchorChanged =
      nextDisplayId != activeDisplayId
      || abs(nextTop.x - top.x) > 0.01
      || abs(nextTop.y - top.y) > 0.01
      || abs(nextScale - screenScale) > 0.01
      || g.isFloating != model.geometry.isFloating
    top = nextTop
    screenScale = nextScale
    activeDisplayId = nextDisplayId
    if model.geometry != g { model.geometry = g }
    let activeMode = modeOverride ?? model.mode
    syncPanelFrame(
      for: activeMode,
      anchorChanged: anchorChanged,
      allowImmediateShrink: anchorChanged || !panel.isVisible)
    if modeOverride == nil, isReachable(), !panel.isVisible {
      panel.orderFrontRegardless()
    }
    syncPointerTracking()
  }

  /// 计算指定模式下的目标窗口帧：增大维度同步即刻扩展，缩小维度等待动画完全静止后再缩回。
  private func syncPanelFrame(
    for modeOverride: Mode?,
    anchorChanged: Bool,
    allowImmediateShrink: Bool
  ) {
    let activeMode = modeOverride ?? model.mode
    let targetSize = IslandPanelLayout.targetSize(
      mode: activeMode,
      geometry: model.geometry,
      contentSize: model.frameSize(for: activeMode))
    let targetFrame = IslandPanelLayout.panelFrame(
      anchorTop: top,
      topMargin: model.geometry.topMargin,
      targetSize: targetSize,
      backingScale: screenScale)
    let plan = IslandPanelLayout.planTransition(
      current: panel.frame,
      target: targetFrame,
      anchorTop: top,
      topMargin: model.geometry.topMargin,
      backingScale: screenScale,
      anchorChanged: anchorChanged,
      allowImmediateShrink: allowImmediateShrink)

    shrinkWork?.cancel()
    shrinkWork = nil

    if let immediate = plan.immediate {
      applyPanelFrame(immediate)
    }
    if plan.deferred != nil {
      schedulePanelShrink()
    }
  }

  /// 延迟到当前过渡动画收尾后，再按实时模式与内容尺寸将 NSPanel 精确缩回紧凑矩形。
  private func schedulePanelShrink() {
    shrinkWork?.cancel()
    let delay = IslandPanelLayout.shrinkDelay(reduceMotion: model.reduceMotion)
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.shrinkWork = nil
      // 若期间重新切回展开态，保持大窗不收缩。
      guard self.model.mode != .open else { return }
      self.syncPanelFrame(for: self.model.mode, anchorChanged: false, allowImmediateShrink: true)
    }
    shrinkWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  /// 在单次无隐式动画的 CoreAnimation 事务中更新窗口尺寸，并同步刷新子视图布局与 hover 跟踪区域。
  private func applyPanelFrame(_ frame: NSRect) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    panel.setFrame(frame, display: true, animate: false)
    panel.contentView?.layoutSubtreeIfNeeded()
    panel.contentView?.updateTrackingAreas()
    CATransaction.commit()
  }

  private func watch() {
    let center = NotificationCenter.default
    let workspace = NSWorkspace.shared.notificationCenter
    observers.append(
      (
        center,
        center.addObserver(
          forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.place() }
      ))
    // With a menu bar on every display, the one in use changes with the active app and Space.
    for name in [
      NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.didActivateApplicationNotification,
    ] {
      observers.append(
        (
          workspace,
          workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.model.mode != .open else { return }
            if self.displayPref.mode == "follow", NSScreen.screensHaveSeparateSpaces,
              let main = NSScreen.main, let mainId = self.screenNumber(main)
            {
              self.activeFollowDisplayId = mainId
            }
            self.place()
          }
        ))
    }
    observers.append(
      (
        workspace,
        workspace.addObserver(
          forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil,
          queue: .main
        ) { [weak self] _ in
          self?.model.setSystemReduceMotion(
            NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
        }
      ))

    // 点击与按键监听事件频率极低，常驻注册；高频鼠标移动监听按需在顶部预热区或展开态挂载。
    if let m = NSEvent.addGlobalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown],
      handler: { [weak self] event in
        guard let self else { return }
        if self.model.mode == .open {
          self.model.collapse()
        } else if self.model.mode == .rest, self.inside, event.type == .leftMouseDown {
          // The island in the notch lets clicks through, so a click on the notch comes here.
          self.model.expand(byClick: true)
        }
      })
    {
      monitors.append(m)
    }
    if let m = NSEvent.addLocalMonitorForEvents(
      matching: .keyDown,
      handler: { [weak self] event in
        guard let self, self.panel.isKeyWindow else { return event }
        return self.key(event) ? nil : event
      })
    {
      monitors.append(m)
    }
  }

  // MARK: Pointer and keys

  private func isReachable() -> Bool {
    model.mode != .hidden && (model.mode != .rest || model.geometry.hasNotch)
  }

  private func inWarmZone(_ point: CGPoint, margin: CGFloat) -> Bool {
    if displayPref.mode == "cursor" {
      return NSScreen.screens.contains {
        $0.frame.contains(point) && point.y >= $0.frame.maxY - margin
      }
    }
    return point.y >= top.y - margin
  }

  private func followCursorDisplayIfNeeded(at point: CGPoint) {
    guard displayPref.mode == "cursor", model.mode != .open, !inside else { return }
    guard let screen = NSScreen.screens.first(where: { $0.frame.contains(point) }),
      let nextId = screenNumber(screen),
      nextId != activeDisplayId
    else { return }
    place()
  }

  private func mountMoveMonitors() {
    guard moveMonitors.isEmpty else { return }
    let moves: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged]
    if let m = NSEvent.addGlobalMonitorForEvents(
      matching: moves,
      handler: { [weak self] _ in
        self?.pointerMoved()
      })
    {
      moveMonitors.append(m)
    }
    if let m = NSEvent.addLocalMonitorForEvents(
      matching: moves,
      handler: { [weak self] event in
        self?.pointerMoved()
        return event
      })
    {
      moveMonitors.append(m)
    }
  }

  private func unmountMoveMonitors() {
    guard !moveMonitors.isEmpty else { return }
    for m in moveMonitors { NSEvent.removeMonitor(m) }
    moveMonitors.removeAll()
    lastPoint = nil
    speed = 0
  }

  private func startWarmPoll() {
    guard pollTimer == nil else { return }
    let timer = Timer(
      timeInterval: Self.warmPollInterval,
      repeats: true,
      block: { [weak self] _ in
        self?.pollWarmZone()
      })
    timer.tolerance = Self.warmPollTolerance
    RunLoop.main.add(timer, forMode: .common)
    pollTimer = timer
  }

  private func stopWarmPoll() {
    pollTimer?.invalidate()
    pollTimer = nil
  }

  private func pollWarmZone() {
    guard isReachable() else {
      stopWarmPoll()
      unmountMoveMonitors()
      return
    }
    let point = NSEvent.mouseLocation
    followCursorDisplayIfNeeded(at: point)
    if inWarmZone(point, margin: Self.warmZoneEnter) {
      stopWarmPoll()
      mountMoveMonitors()
      pointerMoved(at: point)
    }
  }

  /// 根据当前岛状态与指针区域动态切换监听策略：不可达时全休眠，远离顶部时退回低频轮询。
  private func syncPointerTracking(at point: CGPoint? = nil) {
    guard isReachable() else {
      stopWarmPoll()
      unmountMoveMonitors()
      return
    }
    if model.mode == .open || inside {
      stopWarmPoll()
      mountMoveMonitors()
      return
    }
    let current = point ?? NSEvent.mouseLocation
    if moveMonitors.isEmpty {
      if inWarmZone(current, margin: Self.warmZoneEnter) {
        stopWarmPoll()
        mountMoveMonitors()
      } else {
        startWarmPoll()
      }
    } else if !inWarmZone(current, margin: Self.warmZoneExit) {
      unmountMoveMonitors()
      startWarmPoll()
    }
  }

  private func islandRect() -> NSRect {
    let size = model.frameSize()
    return NSRect(
      x: top.x - size.width / 2, y: top.y - size.height, width: size.width, height: size.height)
  }

  private func pointerMoved(at givenPoint: CGPoint? = nil) {
    let point = givenPoint ?? NSEvent.mouseLocation
    followCursorDisplayIfNeeded(at: point)
    let reachable = isReachable()
    let rect = reachable ? islandRect().insetBy(dx: -1, dy: -1) : .zero
    let over = reachable && rect.contains(point)
    if over || inside || inWarmZone(point, margin: Self.warmZoneEnter) {
      let time = ProcessInfo.processInfo.systemUptime
      if let last = lastPoint, time > lastMove {
        let now = hypot(point.x - last.x, point.y - last.y) / ((time - lastMove) * 1000)
        speed = 0.6 * now + 0.4 * speed
      }
      lastPoint = point
      lastMove = time
    }
    let catches = over && model.mode != .rest
    if panel.ignoresMouseEvents == catches { panel.ignoresMouseEvents = !catches }
    model.pointerInside = over
    if over != inside {
      inside = over
      if over { entered() } else { left() }
    }
    syncPointerTracking(at: point)
  }

  /// The pointer rests on the island for 120 ms and moves slower than 1.2 pt per ms before it
  /// opens, so passing over it on the way to the menu bar opens nothing.
  private static let dwell: TimeInterval = 0.12
  private static let slow = 1.2
  /// How long the pointer may be off an island it opened before it closes.
  private static let grace: TimeInterval = 0.4

  private func entered() {
    leaveTimer?.invalidate()
    guard [.rest, .collapsed, .grown].contains(model.mode) else { return }
    model.holdPop(paused: true)
    // Laid out now, so the island opens straight to the panel's height.
    model.prepare()
    armHover(after: Self.dwell)
  }

  private func armHover(after seconds: TimeInterval) {
    hoverTimer?.invalidate()
    hoverTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) {
      [weak self] _ in
      guard let self, self.inside else { return }
      let still = ProcessInfo.processInfo.systemUptime - self.lastMove > 0.05
      if still || self.speed < Self.slow {
        self.model.expand(byClick: false)
      } else {
        self.armHover(after: 0.04)
      }
    }
  }

  private func left() {
    hoverTimer?.invalidate()
    if model.mode == .grown { model.holdPop() }
    if model.mode == .collapsed || model.mode == .rest { model.measuring = false }
    // An island a request opened stays until it is answered or dismissed with a click elsewhere.
    if model.mode == .open && model.opener == .hover {
      leaveTimer = Timer.scheduledTimer(withTimeInterval: Self.grace, repeats: false) {
        [weak self] _ in self?.model.collapse()
      }
    }
  }

  /// The keys of an island opened by a click: Esc closes it, the arrows move through the rows,
  /// Return opens one, and a digit answers the request on top with that option.
  private func key(_ event: NSEvent) -> Bool {
    switch event.keyCode {
    case 53:
      model.collapse()
      return true
    case 125:
      model.moveSelection(1)
      return true
    case 126:
      model.moveSelection(-1)
      return true
    case 36, 76:
      if let row = model.selected {
        model.open(row: row)
        return true
      }
      if let request = model.requests.first {
        model.open(request: request)
        return true
      }
      return false
    default:
      guard !event.modifierFlags.contains(.command),
        let digit = event.charactersIgnoringModifiers.flatMap(Int.init), (1...9).contains(digit),
        let request = model.requests.first, digit <= request.options.count
      else { return false }
      model.answer(request, option: request.options[digit - 1])
      return true
    }
  }

  // MARK: Showing

  /// 模式切换前优先扩展窗口（如进入 .grown 或 .open），保证动画首帧就有充足画布而不被裁切。
  private func willModeChange(_ next: Mode) {
    hideWork?.cancel()
    shrinkWork?.cancel()
    shrinkWork = nil
    guard next != .hidden else { return }
    if !panel.isVisible {
      place(for: next)
    } else {
      syncPanelFrame(for: next, anchorChanged: false, allowImmediateShrink: false)
    }
  }

  private func modeChanged(_ mode: Mode) {
    // 窗口初始化完成后才会收到主进程 hello 带来的本地化文案。
    panel.setAccessibilityLabel(model.text("label"))
    hideWork?.cancel()
    let shouldOrderOut = mode == .hidden || (mode == .rest && !isReachable())
    if shouldOrderOut {
      // 收起淡出完成后将窗口移出窗口列表，彻底释放 WindowServer 合成开销。
      let delay = IslandPanelLayout.shrinkDelay(reduceMotion: model.reduceMotion)
      let work = DispatchWorkItem { [weak self] in
        guard let self else { return }
        let stillOffscreen =
          self.model.mode == .hidden || (self.model.mode == .rest && !self.isReachable())
        guard stillOffscreen else { return }
        self.shrinkWork?.cancel()
        self.shrinkWork = nil
        self.panel.orderOut(nil)
      }
      hideWork = work
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    } else if !panel.isVisible {
      place(for: mode)
      panel.orderFrontRegardless()
    }
    if mode == .open && model.openedByClick {
      panel.keyable = true
      panel.makeKey()
    } else if mode != .open {
      panel.keyable = false
      if panel.isKeyWindow { panel.resignKey() }
    }
    if !shouldOrderOut {
      syncPanelFrame(for: mode, anchorChanged: false, allowImmediateShrink: false)
    }
    pointerMoved()
  }

  private func announce(_ text: String) {
    guard !text.isEmpty else { return }
    NSAccessibility.post(
      element: panel, notification: .announcementRequested,
      userInfo: [
        .announcement: text,
        .priority: NSAccessibilityPriorityLevel.high.rawValue,
      ])
  }
}
