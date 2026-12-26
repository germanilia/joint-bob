import AppKit

// Jev looks at a picture of the window Bob works in, to find a control that has no label Bob can read. Jev's reading
// of pictures is not production-ready, so the person turns this on in Settings → Bob Master, Jev looks twice, and Bob
// rings the place on the screen and asks before it presses there.
struct Sight {
    // Takes the picture of one window. A test draws its own.
    var picture: (pid_t, CGRect) async throws -> CGImage = { try await VisualLabel.capture(pid: $0, frame: $1) }
    // Rings a place on the screen while Bob asks about it. Nil takes the ring away.
    let mark: @MainActor (CGRect?) -> Void

    // The four edges of a place in a picture, each as a share of its width or height, measured from the top left.
    struct Box: Codable, Equatable {
        let left, top, right, bottom: Double

        // The same place on the screen, for a picture of the window at `frame`.
        func rect(in frame: CGRect) -> CGRect {
            CGRect(x: frame.minX + left * frame.width, y: frame.minY + top * frame.height,
                   width: (right - left) * frame.width, height: (bottom - top) * frame.height)
        }
    }
    // The first look's place, the part of the whole picture the close-up shows, and the whole picture's size in pixels.
    struct FirstLook: Encodable {
        let box, cut: Box
        let width, height: Int
    }
    struct Place: Decodable {
        let seen: Bool
        let box: Box
    }

    // Jev takes a picture of 280 to 1568 pixels a side and never resizes one itself.
    static let sides = 280...1568
    // A blinking text cursor changes fewer of a picture's pixels than this share.
    static let noise = 0.0005
    // The place Jev saw has changed when more of its close-up than this share differs.
    static let moved = 0.005

    private static func canvas(_ image: CGImage, width: Int, height: Int) -> CGContext? {
        guard width > 0, height > 0,
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return context
    }

    // The whole window, no larger than Jev takes it.
    static func whole(_ shot: CGImage) -> CGImage {
        let longest = max(shot.width, shot.height), limit = sides.upperBound
        guard longest > limit else { return shot }
        return canvas(shot, width: shot.width * limit / longest, height: shot.height * limit / longest)?.makeImage() ?? shot
    }

    // Smaller than Jev's bound, for planner vision decisions sent on every step.
    static let plannerLimit = 1280

    static func plannerImage(_ shot: CGImage) -> CGImage {
        let longest = max(shot.width, shot.height)
        guard longest > plannerLimit else { return shot }
        return canvas(shot, width: max(1, shot.width * plannerLimit / longest), height: max(1, shot.height * plannerLimit / longest))?.makeImage() ?? shot
    }

    // The part of a window a close-up shows: up to 480 by 300 points around a place, inside the window.
    static func cut(around box: Box, in size: CGSize, of part: CGSize = CGSize(width: 480, height: 300)) -> Box {
        let width = min(part.width, size.width) / size.width, height = min(part.height, size.height) / size.height
        let left = min(max(0, (box.left + box.right) / 2 - width / 2), 1 - width)
        let top = min(max(0, (box.top + box.bottom) / 2 - height / 2), 1 - height)
        return Box(left: left, top: top, right: left + width, bottom: top + height)
    }

    // That part of the picture, enlarged to two pixels a point when the picture has fewer.
    static func closeUp(_ shot: CGImage, _ cut: Box) -> CGImage {
        let bounds = CGRect(x: 0, y: 0, width: shot.width, height: shot.height)
        let area = cut.rect(in: bounds)
        let clamped = CGRect(x: area.minX.rounded(), y: area.minY.rounded(), width: area.width.rounded(), height: area.height.rounded()).intersection(bounds)
        guard !clamped.isNull, clamped.width >= 1, clamped.height >= 1, let part = shot.cropping(to: clamped) else { return shot }
        let scale = min(960 / Double(part.width), 600 / Double(part.height))
        guard scale > 1 else { return part }
        return canvas(part, width: Int((Double(part.width) * scale).rounded()), height: Int((Double(part.height) * scale).rounded()))?.makeImage() ?? part
    }

    static func png(_ image: CGImage) -> Data? {
        NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    }

    // Smaller than a PNG, for a planner that reads the picture with every decision.
    static func jpeg(_ image: CGImage, quality: Double = 0.65) -> Data? {
        NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: quality])
    }

    // The share of pixels that differ between two pictures. Pictures of different sizes share none.
    static func difference(_ one: CGImage, _ other: CGImage) -> Double {
        guard one.width == other.width, one.height == other.height else { return 1 }
        let count = one.width * one.height
        guard let first = canvas(one, width: one.width, height: one.height),
              let second = canvas(other, width: one.width, height: one.height),
              let firstData = first.data, let secondData = second.data else { return 1 }
        let a = firstData.assumingMemoryBound(to: UInt32.self), b = secondData.assumingMemoryBound(to: UInt32.self)
        var differing = 0, index = 0
        while index < count {
            if a[index] != b[index] { differing += 1 }
            index += 1
        }
        return Double(differing) / Double(count)
    }

    // Whether two pictures of a window show something else.
    static func differs(_ one: CGImage, _ other: CGImage) -> Bool { difference(whole(one), whole(other)) > noise }

    // Whether a person would find anything else in the second picture, down to one digit. A mere line does not count, such as a text cursor that
    // blinks or a bar that shows how far a page has loaded, and neither do several of them one below the other.
    static func altered(_ one: CGImage, _ other: CGImage) -> Bool {
        guard one.width == other.width, one.height == other.height, let first = canvas(one, width: one.width, height: one.height),
              let second = canvas(other, width: one.width, height: one.height), let a = first.data, let b = second.data else { return true }
        let (one, two, width) = (a.assumingMemoryBound(to: UInt8.self), b.assumingMemoryBound(to: UInt8.self), one.width)
        var (left, right, top, bottom) = (Int.max, -1, -1, -1), pixel = 0
        while pixel < width * other.height {
            let at = pixel * 4
            if abs(Int(one[at]) - Int(two[at])) > 24 || abs(Int(one[at + 1]) - Int(two[at + 1])) > 24 || abs(Int(one[at + 2]) - Int(two[at + 2])) > 24 {
                let (column, row) = (pixel % width, pixel / width)
                if top < 0 || row > bottom + 5 { (left, right, top) = (column, column, row) }
                (left, right, bottom) = (min(left, column), max(right, column), row)
                if right - left > 5 && bottom - top > 5 { return true }
            }
            pixel += 1
        }
        return false
    }

    // The columns of a picture of one line that hold no ink, as runs from left to right.
    static func gaps(_ line: CGImage) -> [Range<Int>] {
        guard let drawn = canvas(line, width: line.width, height: line.height), let data = drawn.data else { return [] }
        let dots = data.assumingMemoryBound(to: UInt8.self), (width, height) = (line.width, line.height)
        let empty = (0..<width).map { column in
            let shades = (0..<height).map { Int(dots[($0 * width + column) * 4 + 1]) }
            return shades.max()! - shades.min()! < 24
        }
        var runs: [Range<Int>] = [], from: Int?
        for column in 0...width {
            if column < width, empty[column] { from = from ?? column } else if let begin = from { runs.append(begin..<column); from = nil }
        }
        return runs
    }

    // Whether a picture still shows around a place what another did, in the 160 by 100 points around it. A view that is being drawn finer and
    // finer looks the same in its large parts, and a menu that opened there does not.
    static func stands(_ place: Box, of size: CGSize, in one: CGImage, and other: CGImage) -> Bool {
        let (width, height) = (160 / Double(size.width), 100 / Double(size.height)), (across, down) = (32, 20)
        let cut = Box(left: max(0, place.left - width / 2), top: max(0, place.top - height / 2), right: min(1, place.right + width / 2), bottom: min(1, place.bottom + height / 2))
        func small(_ image: CGImage) -> CGContext? {
            let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            return image.cropping(to: cut.rect(in: bounds).integral.intersection(bounds)).flatMap { canvas($0, width: across, height: down) }
        }
        guard let first = small(one), let second = small(other), let a = first.data, let b = second.data else { return false }
        let count = across * down * 4, one = a.assumingMemoryBound(to: UInt8.self), two = b.assumingMemoryBound(to: UInt8.self)
        let other = stride(from: 0, to: count, by: 4).filter { at in (0..<3).contains { abs(Int(one[at + $0]) - Int(two[at + $0])) > 32 } }
        return other.count * 4 < across * down
    }

    // Whether a press changed what the window shows. Near the place a small change counts, because the close-up is
    // enlarged. Elsewhere it takes a larger one.
    static func changed(_ before: CGImage, _ after: CGImage, near cut: Box) -> Bool {
        difference(closeUp(before, cut), closeUp(after, cut)) > noise || difference(whole(before), whole(after)) > noise
    }
}

// A ring on the screen around the place Bob asks about. It takes no clicks, and a picture of the app's window leaves it out.
@MainActor final class SpotRing {
    private var panel: NSPanel?

    func show(_ place: CGRect?) {
        panel?.orderOut(nil)
        panel = nil
        guard let place, let main = NSScreen.screens.first else { return }
        // A place found through Accessibility is measured from the top left of the main screen.
        let frame = CGRect(x: place.minX, y: main.frame.maxY - place.maxY, width: place.width, height: place.height).insetBy(dx: -8, dy: -8)
        let ring = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        ring.level = .floating
        ring.hidesOnDeactivate = false
        ring.ignoresMouseEvents = true
        ring.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        ring.isOpaque = false
        ring.backgroundColor = .clear
        ring.contentView!.wantsLayer = true
        ring.contentView!.layer!.cornerRadius = 10
        ring.contentView!.layer!.borderColor = NSColor.systemTeal.cgColor
        ring.contentView!.layer!.borderWidth = 3
        ring.orderFrontRegardless()
        panel = ring
    }
}
