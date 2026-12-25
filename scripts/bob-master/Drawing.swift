import AppKit

// One part of a drawing, as it comes from Joint Bob and goes back there for a change: a line with SVG path data, or a text. The canvas is
// 1000 wide, whatever the screen has. A part takes the place of the one that has its name.
struct DrawnPart: Codable, Equatable {
    let name: String
    var color: String? = nil
    var width: Double? = nil
    var fill: String? = nil
    var d: String? = nil
    var text: String? = nil
    var x: Double? = nil
    var y: Double? = nil
    var size: Double? = nil
    var gone: Bool? = nil

    // The part as one shape: its line, or the outlines of its letters. Nil when a number is missing.
    var shape: CGPath? {
        if let d { return Self.line(d) }
        guard let text, let x, let y, let size else { return nil }
        return Self.letters(text, size: size, at: CGPoint(x: x, y: y))
    }

    // SVG path data with only the absolute commands M, L, C, Q and Z. Several points can follow one letter.
    static func line(_ data: String) -> CGPath? {
        let path = CGMutablePath()
        for part in data.matches(of: #/([MLCQZ])([^MLCQZ]*)/#) {
            let numbers = part.2.matches(of: #/-?\d*\.?\d+/#).compactMap { Double($0.0) }.map { min(max($0, -1000), 3000) }
            let points = stride(from: 0, to: numbers.count - 1, by: 2).map { CGPoint(x: numbers[$0], y: numbers[$0 + 1]) }
            let each = ["M": 1, "L": 1, "Q": 2, "C": 3][String(part.1)]
            guard let each else { path.closeSubpath(); continue }
            guard !points.isEmpty, numbers.count.isMultiple(of: 2 * each) else { return nil }
            for start in stride(from: 0, to: points.count, by: each) {
                switch part.1 {
                case "M" where start == 0: path.move(to: points[start])
                case "Q": path.addQuadCurve(to: points[start + 1], control: points[start])
                case "C": path.addCurve(to: points[start + 2], control1: points[start], control2: points[start + 1])
                default: path.addLine(to: points[start])
                }
            }
        }
        return path.isEmpty ? nil : path
    }

    // A text as the outlines of its letters, centered on a place and standing on it. The pen can then write it like any other line.
    static func letters(_ text: String, size: CGFloat, at place: CGPoint) -> CGPath {
        let font = CTFontCreateWithName("ChalkboardSE-Bold" as CFString, size, nil), path = CGMutablePath()
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
        let left = place.x - CTLineGetTypographicBounds(line, nil, nil, nil) / 2
        for run in CTLineGetGlyphRuns(line) as! [CTRun] {
            // A letter the font lacks, such as a Hebrew one, comes in another.
            let own = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
            var glyphs = [CGGlyph](repeating: 0, count: CTRunGetGlyphCount(run)), places = [CGPoint](repeating: .zero, count: glyphs.count)
            CTRunGetGlyphs(run, CFRange(), &glyphs)
            CTRunGetPositions(run, CFRange(), &places)
            for (glyph, at) in zip(glyphs, places) {
                guard let letter = CTFontCreatePathForGlyph(own, glyph, nil) else { continue }
                path.addPath(letter, transform: CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: left + at.x, ty: place.y))
            }
        }
        return path
    }

    static func color(_ hex: String) -> CGColor? {
        guard let value = Int(hex.dropFirst(), radix: 16) else { return nil }
        return CGColor(srgbRed: CGFloat(value >> 16 & 255) / 255, green: CGFloat(value >> 8 & 255) / 255, blue: CGFloat(value & 255) / 255, alpha: 1)
    }
}

// What Bob draws on the screen. It lies above the windows of every app and takes no clicks, so the person works on beneath it.
@MainActor final class Drawing {
    private var shown: [(part: DrawnPart, layer: CAShapeLayer)] = []
    var parts: [DrawnPart] { shown.map(\.part) }
    private(set) var panel: NSPanel?
    private let canvas = CALayer()
    // When the pen is done with the part before.
    private var penDone: CFTimeInterval = 0
    // The part of the screen it covers. A test draws where nobody sees it.
    private let area: () -> CGRect?
    var frame: CGRect? { panel?.frame ?? area() }

    init(area: @escaping () -> CGRect? = { NSScreen.main?.frame }) {
        self.area = area
        // The canvas is measured from its top left.
        canvas.isGeometryFlipped = true
    }

    private func open(over frame: CGRect) -> NSPanel {
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        // Below Bob's own window.
        panel.level = .init(rawValue: NSWindow.Level.floating.rawValue - 1)
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.contentView!.wantsLayer = true
        canvas.frame = panel.contentView!.bounds
        panel.contentView!.layer!.addSublayer(canvas)
        panel.orderFrontRegardless()
        return panel
    }

    func add(_ part: DrawnPart) {
        if part.gone == true { erase(part.name == "*" ? nil : [part.name]); return }
        guard let frame, let shape = part.shape, let color = part.color.flatMap(DrawnPart.color) else { return }
        let panel = self.panel ?? open(over: frame), scale = frame.width / 1000
        self.panel = panel
        var zoom = CGAffineTransform(scaleX: scale, y: scale)
        let layer = CAShapeLayer(), path = shape.copy(using: &zoom)!, fill = part.text == nil ? part.fill.flatMap(DrawnPart.color) : color
        layer.frame = canvas.bounds
        layer.contentsScale = panel.backingScaleFactor
        layer.path = path
        layer.strokeColor = color
        layer.fillColor = fill ?? .clear
        layer.lineWidth = (part.width ?? 1) * scale
        layer.lineCap = .round
        layer.lineJoin = .round
        // Light lines stand out from a white window by their shadow.
        layer.shadowPath = fill == nil ? path.copy(strokingWithWidth: layer.lineWidth, lineCap: .round, lineJoin: .round, miterLimit: 10) : path
        layer.shadowRadius = 3 * scale
        layer.shadowOffset = .zero
        layer.shadowOpacity = 0.5
        if let place = shown.firstIndex(where: { $0.part.name == part.name }) {
            canvas.replaceSublayer(shown[place].layer, with: layer)
            shown[place] = (part, layer)
            penDone = 0
        } else {
            canvas.addSublayer(layer)
            shown.append((part, layer))
        }
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { trace(layer, length: Self.length(shape)) }
    }

    // The pen goes along the line, and then its inside fills. One part comes after the other, and the pen hurries when many wait for it.
    private func trace(_ layer: CAShapeLayer, length: CGFloat) {
        let now = CACurrentMediaTime(), start = max(now, penDone), stroke = min(0.7, max(0.12, length / 2200)) * (start - now > 1 ? 0.4 : 1)
        penDone = start + stroke
        func play(_ key: String, from value: Any, after delay: CFTimeInterval, for duration: CFTimeInterval) {
            let animation = CABasicAnimation(keyPath: key)
            animation.fromValue = value
            animation.beginTime = start + delay
            animation.duration = duration
            animation.fillMode = .backwards
            layer.add(animation, forKey: key)
        }
        play("strokeEnd", from: 0, after: 0, for: stroke)
        play("fillColor", from: CGColor.clear, after: stroke * 0.6, for: 0.25)
        play("shadowOpacity", from: 0, after: stroke * 0.6, for: 0.25)
    }

    // About how long a line is, along the points that shape it.
    static func length(_ path: CGPath) -> CGFloat {
        var length: CGFloat = 0, at = CGPoint.zero
        path.applyWithBlock { element in
            let kind = element.pointee.type, count = [CGPathElementType.moveToPoint: 1, .addLineToPoint: 1, .addQuadCurveToPoint: 2, .addCurveToPoint: 3][kind] ?? 0
            for index in 0..<count {
                let next = element.pointee.points[index]
                if kind != .moveToPoint { length += hypot(next.x - at.x, next.y - at.y) }
                at = next
            }
        }
        return length
    }

    // Takes the parts with these names away, or all of them.
    func erase(_ names: [String]? = nil) {
        let going = shown.filter { names?.contains($0.part.name) ?? true }.map(\.layer)
        shown.removeAll { one in going.contains { $0 === one.layer } }
        let sheet = shown.isEmpty ? panel : nil
        if shown.isEmpty {
            panel = nil
            penDone = 0
        }
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.2)
        CATransaction.setCompletionBlock {
            going.forEach { $0.removeFromSuperlayer() }
            sheet?.orderOut(nil)
        }
        going.forEach { $0.opacity = 0 }
        CATransaction.commit()
    }

    // What was there before, for a drawing that begins again.
    func restore(_ before: [DrawnPart]) {
        let changed = parts.filter { !before.contains($0) }.map(\.name)
        if !changed.isEmpty { erase(changed) }
        for part in before where !parts.contains(part) { add(part) }
    }
}
