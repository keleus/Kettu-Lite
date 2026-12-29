import Foundation

/// 灵动岛原生 NSPanel 的动态窗口尺寸、顶部像素对齐锚点与扩缩过渡规划（纯逻辑，便于独立单测）。
enum IslandPanelLayout {
  /// Compact/grown horizontal margin covering concave shoulders and floating pill shadow.
  static func compactHorizontalMargin(floating: Bool) -> CGFloat {
    floating ? 14 : Metrics.shoulderOpen + 2
  }
  /// Compact/grown bottom margin covering anti-aliasing and floating pill shadow.
  static func compactBottomMargin(floating: Bool) -> CGFloat {
    floating ? 12 : 4
  }
  /// Open horizontal margin covering open shoulders and 20pt shadow spread.
  static let openHorizontalMargin: CGFloat = Metrics.margin
  /// Open bottom margin covering y=9, radius=20 shadow without clipping.
  static let openBottomMargin: CGFloat = Metrics.margin + 4

  /// Window transition plan: grow immediately so the spring is never clipped; defer shrink until settled.
  struct FramePlan: Equatable {
    let immediate: NSRect?
    let deferred: NSRect?
  }

  /// Wait for the SwiftUI collapse spring or reduced-motion fade to settle before shrinking the panel.
  static func shrinkDelay(reduceMotion: Bool) -> TimeInterval {
    reduceMotion ? 0.24 : 0.48
  }

  /// Pixel-align the top center anchor so window frame and pointer hit rect share the exact grid.
  static func alignedAnchor(_ top: CGPoint, backingScale: CGFloat) -> CGPoint {
    let scale = max(backingScale, 1)
    return CGPoint(
      x: (top.x * scale).rounded() / scale,
      y: (top.y * scale).rounded() / scale)
  }

  /// Minimum NSPanel size for a mode: snug around compact/grown shells, full envelope when open.
  static func targetSize(mode: Mode, geometry: IslandGeometry, contentSize: CGSize) -> CGSize {
    switch mode {
    case .open:
      let width =
        max(Metrics.openWidth, geometry.notchWidth + Metrics.openWings, Metrics.grownWidth)
        + 2 * openHorizontalMargin
      let height = geometry.topMargin + geometry.maxHeight + openBottomMargin
      return CGSize(width: width, height: height)
    case .grown, .collapsed, .rest, .hidden:
      let hMargin = compactHorizontalMargin(floating: geometry.isFloating)
      let bMargin = compactBottomMargin(floating: geometry.isFloating)
      let width = max(contentSize.width, 1) + 2 * hMargin
      let height = geometry.topMargin + max(contentSize.height, geometry.notchHeight) + bMargin
      return CGSize(width: width, height: height)
    }
  }

  /// Screen-coordinate NSPanel frame around the pixel-aligned panel top edge.
  /// Width rounds up to an even integer so `width / 2` stays exact across mode transitions.
  static func panelFrame(
    anchorTop: CGPoint,
    topMargin: CGFloat,
    targetSize: CGSize,
    backingScale: CGFloat
  ) -> NSRect {
    let panelTop = CGPoint(x: anchorTop.x, y: anchorTop.y + topMargin)
    let anchor = alignedAnchor(panelTop, backingScale: backingScale)
    let evenWidth = ceil(max(targetSize.width, 2) / 2) * 2
    let alignedHeight = ceil(max(targetSize.height, 1))
    return NSRect(
      x: anchor.x - evenWidth / 2,
      y: anchor.y - alignedHeight,
      width: evenWidth,
      height: alignedHeight)
  }

  /// Plan frame transition around a shared anchor:
  /// - Display/anchor change or hidden window updates immediately.
  /// - Any expanding dimension grows immediately to the union envelope of current and target.
  /// - Any shrinking dimension waits until the collapse spring finishes.
  static func planTransition(
    current: NSRect,
    target: NSRect,
    anchorTop: CGPoint,
    topMargin: CGFloat,
    backingScale: CGFloat,
    anchorChanged: Bool,
    allowImmediateShrink: Bool
  ) -> FramePlan {
    if current.isEmpty || anchorChanged || allowImmediateShrink {
      return FramePlan(immediate: framesEqual(current, target) ? nil : target, deferred: nil)
    }

    let eps: CGFloat = 0.01
    let needsGrowWidth = target.width > current.width + eps
    let needsGrowHeight = target.height > current.height + eps
    let needsShrinkWidth = target.width < current.width - eps
    let needsShrinkHeight = target.height < current.height - eps

    if needsGrowWidth || needsGrowHeight {
      let envelopeSize = CGSize(
        width: max(current.width, target.width),
        height: max(current.height, target.height))
      let envelopeFrame = panelFrame(
        anchorTop: anchorTop, topMargin: topMargin, targetSize: envelopeSize,
        backingScale: backingScale)
      return FramePlan(
        immediate: framesEqual(current, envelopeFrame) ? nil : envelopeFrame,
        deferred: (needsShrinkWidth || needsShrinkHeight) ? target : nil)
    }

    if needsShrinkWidth || needsShrinkHeight {
      return FramePlan(immediate: nil, deferred: target)
    }

    return FramePlan(immediate: framesEqual(current, target) ? nil : target, deferred: nil)
  }

  private static func framesEqual(_ lhs: NSRect, _ rhs: NSRect) -> Bool {
    let eps: CGFloat = 0.01
    return abs(lhs.origin.x - rhs.origin.x) <= eps
      && abs(lhs.origin.y - rhs.origin.y) <= eps
      && abs(lhs.size.width - rhs.size.width) <= eps
      && abs(lhs.size.height - rhs.size.height) <= eps
  }
}
