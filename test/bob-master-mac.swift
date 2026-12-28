import AppKit
import ApplicationServices

// The window a scenario works in, and the one in it that has the keyboard: a dialog, or the window itself.
@MainActor var fixtureWindow: NSWindow?
@MainActor var shownWindow: NSWindow? { fixtureWindow?.attachedSheet ?? fixtureWindow }
// The rows of a list whose entries are marked together, for a click on one of them.
@MainActor var fixtureRows: [AXUIElement] = []
// The events that say no key such as Shift is held.
@MainActor var unheld = 0
// What happens in the app while Bob takes the next picture of its window.
@MainActor var whilePictured: (() -> Void)?
// Whether an action brought up another app.
@MainActor var broughtUp = false

// A part of an app whose handler fails. Who asked it gets an error.
func refuse(_ reason: String) {
    #if IN_PROCESS
    InProcess.refused = true
    #else
    NSException(name: .genericException, reason: reason, userInfo: nil).raise()
    #endif
}

// Link the same interaction loop to our own process instead of launching or inspecting other apps.
extension Desktop {
    func front(_ id: String) async throws -> NSRunningApplication {
        _ = try window(for: id)
        return .current
    }

    func openForTask(_ id: String) async throws {
        _ = try window(for: id)
    }

    // Other apps that start on this Mac meanwhile are none of the test's business. The test itself stands for an app that an action brings up.
    nonisolated static func starting(_ app: NSRunningApplication) -> Bool { false }
    func cameUp(over target: String) -> NSRunningApplication? { broughtUp && target == Fixture.target ? .current : nil }
    func cameForward(over target: String, progress: (String) -> Void) async throws -> NSRunningApplication? { cameUp(over: target) }

    func window(for id: String) throws -> AXUIElement {
        guard [Fixture.target, Step.Browser.chrome.bundleID, Bundle.main.bundleIdentifier].contains(id), permits(id) else { throw MasterError("Unexpected app") }
        let app = AXUIElementCreateApplication(getpid())
        guard let focused = try attribute(app, kAXFocusedWindowAttribute) else { throw MasterError("No fixture window") }
        return focused as! AXUIElement
    }

    // The test window is transparent, and macOS finds nothing at a point in a transparent window. What is there is
    // some part of the test window, when the point lies in it.
    func onScreen(at point: CGPoint) -> AXUIElement? {
        let place = NSPoint(x: point.x, y: NSScreen.screens[0].frame.height - point.y)
        guard shownWindow?.frame.contains(place) == true,
              let window = try? attribute(AXUIElementCreateApplication(getpid()), kAXFocusedWindowAttribute),
              let parts = try? attribute(window as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement] else { return nil }
        return fixtureRows.first { frame($0)?.contains(point) == true } ?? parts.first
    }

    // A test program may take no picture of a window. It draws its own window's content instead.
    func capture(pid: pid_t, frame: CGRect, title: String? = nil) async throws -> CGImage {
        whilePictured?()
        whilePictured = nil
        guard let view = shownWindow?.contentView, let drawn = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
            throw MasterError("No window to draw")
        }
        view.cacheDisplay(in: view.bounds, to: drawn)
        return drawn.cgImage!
    }

    // The same with room for the title bar: a place counts from the top left corner of the window.
    func captureApp(pid: pid_t, frame: CGRect) async throws -> CGImage {
        let content = try await capture(pid: pid, frame: frame), height = shownWindow!.contentView!.bounds.height
        let context = CGContext(data: nil, width: Int(frame.width), height: Int(frame.height), bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(content, in: CGRect(x: 0, y: 0, width: frame.width, height: height))
        return context.makeImage()!
    }

    // macOS lets only a trusted app send input, which a test program is not. Its keys and clicks go into its own
    // queue of events, as they would arrive.
    func post(_ event: CGEvent, to pid: pid_t) {
        precondition(pid == getpid())
        if event.type == .flagsChanged && event.flags.isEmpty { unheld += 1 }
        guard let window = shownWindow, var made = NSEvent(cgEvent: event) else { return }
        // The wheel turns over the view at its place.
        if made.type == .scrollWheel {
            let place = window.convertPoint(fromScreen: NSPoint(x: event.location.x, y: NSScreen.screens[0].frame.height - event.location.y))
            window.contentView!.hitTest(place)?.enclosingScrollView?.scrollWheel(with: made)
            return
        }
        if [.mouseMoved, .leftMouseDown, .leftMouseUp, .leftMouseDragged].contains(made.type) {
            let clicks = made.type == .mouseMoved ? 0 : made.clickCount, place = window.convertPoint(fromScreen: NSPoint(x: event.location.x, y: NSScreen.screens[0].frame.height - event.location.y))
            made = NSEvent.mouseEvent(with: made.type, location: place, modifierFlags: made.modifierFlags, timestamp: ProcessInfo.processInfo.systemUptime,
                                      windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: clicks, pressure: 1)!
        }
        #if IN_PROCESS
        DispatchQueue.main.async { [made] in InProcess.deliver(made, to: window) }
        #else
        NSApp.postEvent(made, atStart: false)
        #endif
    }
}

// A button whose press comes back to its sender as failed and is carried out a moment later, as with an app that is
// slow to open a window.
final class LateButton: NSView {
    var opened = false
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? { opened ? "Draft opened" : "New draft" }
    override func accessibilityPerformPress() -> Bool {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.opened = true }
        refuse("late")
        return true
    }
}

// A slider as a web page draws one: it tells where it stands, and moves by one step at a time.
final class Dial: NSView {
    var hour = 6, steps = 0
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .slider }
    override func accessibilityLabel() -> String? { "Earliest departure" }
    override func accessibilityValue() -> Any? { hour }
    override func accessibilityMinValue() -> Any? { 0 }
    override func accessibilityMaxValue() -> Any? { 24 }
    private func move(by step: Int) -> Bool {
        steps += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { self.hour = min(24, max(0, self.hour + step)) }
        return true
    }
    override func accessibilityPerformIncrement() -> Bool { move(by: 1) }
    override func accessibilityPerformDecrement() -> Bool { move(by: -1) }
}

// A window that its app draws itself. It tells Accessibility nothing: not of its box for a number, its two buttons, the list one of them opens, or the
// board below them.
final class Painted: NSView {
    var depth = "0.1", chosen = false, edges = "", listed = false, cuts = 0, pressed = 0, turned = 0.0, from = 0.0
    // A field the app draws itself takes three clicks as one, and ⌘A for all it holds. In another app ⌘A marks every shape.
    var plain = true, marked = false
    // Such an app can learn of Shift from Shift's own key alone. With that held, an A adds a shape.
    var shift = false, added = 0
    // And it can give a click only to what the pointer has moved onto.
    var over = NSPoint.zero
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func flagsChanged(with event: NSEvent) { shift = event.modifierFlags.contains(.shift) }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.white.setFill()
        bounds.fill()
        func box(_ rect: NSRect, _ color: NSColor, _ text: String) {
            color.setFill()
            rect.fill()
            (text as NSString).draw(at: NSPoint(x: rect.minX + 6, y: rect.minY + 6), withAttributes: [.font: NSFont.systemFont(ofSize: 13)])
        }
        box(NSRect(x: 50, y: 50, width: 100, height: 50), .lightGray, depth)
        box(NSRect(x: 180, y: 50, width: 90, height: 50), .systemOrange, "Edges")
        box(NSRect(x: 300, y: 50, width: 150, height: 50), cuts > 0 ? .lightGray : .systemGreen, "Cut the board")
        if listed { for (at, name) in ["Round", "Straight"].enumerated() { box(NSRect(x: 300, y: 50 + at * 25, width: 150, height: 25), .systemYellow, name) } }
        box(NSRect(x: 40 + turned / 4, y: 150, width: 200, height: 60), .brown, edges)
        box(NSRect(x: 50, y: 212, width: 100, height: 28), .white, "Delete")
    }

    override func mouseMoved(with event: NSEvent) { over = convert(event.locationInWindow, from: nil) }

    override func mouseDown(with event: NSEvent) {
        let place = convert(event.locationInWindow, from: nil)
        guard abs(place.x - over.x) < 2, abs(place.y - over.y) < 2 else { return }
        (pressed, from, chosen) = (pressed + 1, place.x, event.clickCount == 3 && !plain)
        if listed, NSRect(x: 300, y: 50, width: 150, height: 50).contains(place) { (edges, listed) = (place.y < 75 ? "Round" : "Straight", false) }
        else if NSRect(x: 180, y: 50, width: 90, height: 50).contains(place) { listed = true }
        else if cuts == 0, NSRect(x: 300, y: 50, width: 150, height: 50).contains(place) { cuts += 1 }
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        turned += convert(event.locationInWindow, from: nil).x - from
        needsDisplay = true
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.characters == "a" else { return false }
        if plain { chosen = true } else { marked = true }
        return true
    }

    override func keyDown(with event: NSEvent) {
        // It takes one character from a key, however many that key brings.
        guard event.keyCode != 36, let typed = event.characters?.prefix(1) else { return }
        if shift, typed == "A" { added += 1; return }
        (depth, chosen) = ((chosen ? "" : depth) + typed, false)
        needsDisplay = true
    }
}

// A button whose app cannot be read for a moment after the press, as with an app that is busy opening a window.
final class BusyButton: NSView {
    var pressed = false
    var readableFrom = Date.distantPast
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? {
        if Date() < readableFrom { refuse("busy") }
        return pressed ? "Report ready" : "New report"
    }
    override func accessibilityPerformPress() -> Bool {
        pressed = true
        readableFrom = Date().addingTimeInterval(0.4)
        return true
    }
}

// An editor that says yes to a text change through Accessibility and shows none, as the body of a mail that a web
// view draws does.
final class DeafEditor: NSTextView {
    override func setAccessibilitySelectedText(_ accessibilitySelectedText: String?) {}
}

// One whose window is still filling, as that of a new email: it loses one of the keys.
final class BusyEditor: NSTextView {
    var keys = 0
    override func accessibilityRole() -> NSAccessibility.Role? { .textArea }
    override func setAccessibilityValue(_ accessibilityValue: Any?) { string = accessibilityValue as? String ?? "" }
    override func setAccessibilitySelectedText(_ accessibilitySelectedText: String?) {}
    override func keyDown(with event: NSEvent) {
        keys += 1
        if keys != 3 { super.keyDown(with: event) }
    }
}

// An editor of a web page as Chrome has it: it says yes to a new text and shows none, and its keys arrive a while after they were sent.
final class PageEditor: NSTextView {
    var asked = 0
    override func accessibilityRole() -> NSAccessibility.Role? { .textArea }
    override func accessibilityAttributeNames() -> [NSAccessibility.Attribute] { super.accessibilityAttributeNames() + [.init(rawValue: "AXDOMIdentifier")] }
    override func setAccessibilityValue(_ accessibilityValue: Any?) { string = accessibilityValue as? String ?? "" }
    override func setAccessibilitySelectedText(_ accessibilitySelectedText: String?) { asked += 1 }
    override func keyDown(with event: NSEvent) { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { super.keyDown(with: event) } }
}

// An editor that leaves a text selected that was put into it, as those built on WebKit do: the next key takes its place.
// `refuses` has it say yes to a new text and take none, and `took` is told of one it took.
final class KeptSelection: NSTextView {
    var refuses = false, took: () -> Void = {}
    override func accessibilityRole() -> NSAccessibility.Role? { .textArea }
    override func setAccessibilityValue(_ accessibilityValue: Any?) { string = accessibilityValue as? String ?? "" }
    override func setAccessibilitySelectedText(_ accessibilitySelectedText: String?) {
        guard !refuses else { return }
        let place = selectedRange(), text = accessibilitySelectedText ?? ""
        insertText(text, replacementRange: place)
        setSelectedRange(NSRange(location: place.location, length: text.utf16.count))
        took()
    }
}

// A field that says yes to a new value and to the keyboard focus through Accessibility and takes neither. A click
// gives it the focus, and it takes what is typed.
final class DeafField: NSTextView {
    override func setAccessibilityValue(_ accessibilityValue: Any?) {}
    override func setAccessibilityFocused(_ accessibilityFocused: Bool) {}
}

// A search field as some apps have it: a text that is only put in shows there, and the app looks for what is typed.
final class TypedSearch: NSTextView {
    var looked = ""
    override func accessibilityRole() -> NSAccessibility.Role? { .textField }
    override func accessibilitySubrole() -> NSAccessibility.Subrole? { .searchField }
    override func setAccessibilityValue(_ accessibilityValue: Any?) { string = accessibilityValue as? String ?? "" }
    override func didChangeText() {
        super.didChangeText()
        looked = string
    }
}

// A field for people, such as the recipients of a message. The app lists who a typed name can be, a moment later, and no one
// for a name that is only put in. The list is a small window of its own without a title bar, and a press on an entry works and
// is answered with an error, as in Outlook.
final class PeopleField: NSTextView {
    var known: [String] = [], chosen: [String] = [], typed = 0
    let list = NSWindow(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
    override func accessibilityRole() -> NSAccessibility.Role? { .textField }
    override func accessibilityLabel() -> String? { "Guests" }
    override func setAccessibilityValue(_ accessibilityValue: Any?) { string = accessibilityValue as? String ?? "" }
    override func didChangeText() {
        super.didChangeText()
        typed += 1
        let last = typed
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [self] in
            guard typed == last else { return }
            let found = known.filter { $0.hasPrefix(string) }, place = window!.convertToScreen(frame)
            guard !found.isEmpty else { return }
            list.setFrame(NSRect(x: place.minX, y: place.minY - 63, width: place.width, height: 60), display: false)
            for (index, person) in found.enumerated() {
                let row = PagePart(frame: NSRect(x: 0, y: index * 20, width: 150, height: 20)), entry = PagePart(frame: row.bounds)
                (row.role, entry.role, entry.label, entry.answers) = (.row, .cell, person, false)
                entry.pressed = { [self] in
                    chosen.append(person)
                    list.contentView!.subviews.forEach { $0.removeFromSuperview() }
                    window!.removeChildWindow(list)
                    list.orderOut(nil)
                }
                row.addSubview(entry)
                row.setAccessibilityChildren([entry])
                list.contentView!.addSubview(row)
            }
            list.isReleasedWhenClosed = false
            list.alphaValue = 0
            window!.addChildWindow(list, ordered: .above)
        }
    }
}

// The search field of a window that is not wide enough: a button until it is pressed. The field it opens takes the keyboard.
final class FoldedSearch: NSView {
    let field = TypedSearch(frame: NSRect(x: 330, y: 100, width: 150, height: 30))
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilitySubrole() -> NSAccessibility.Subrole? { .searchField }
    override func accessibilityLabel() -> String? { "Search" }
    override func accessibilityPerformPress() -> Bool {
        superview!.addSubview(field)
        window!.makeFirstResponder(field)
        removeFromSuperview()
        return true
    }
}

// A field that takes no text at all, neither through Accessibility nor from the keyboard.
final class ClosedField: NSView {
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .textField }
    override func accessibilityLabel() -> String? { "Colour" }
    override func accessibilityValue() -> Any? { "" }
    override func setAccessibilityValue(_ accessibilityValue: Any?) {}
    override func setAccessibilityFocused(_ accessibilityFocused: Bool) {}
}

// A file's name in a list, as Finder has it: a field to rename the file in, which opens the file when it is asked to.
final class FileName: NSView {
    var name = "", opened: () -> Void = {}
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .textField }
    override func accessibilityValue() -> Any? { name }
    override func setAccessibilityValue(_ accessibilityValue: Any?) { name = accessibilityValue as? String ?? "" }
    override func accessibilityActionNames() -> [NSAccessibility.Action] { [.init(rawValue: "AXOpen")] }
    override func accessibilityPerformAction(_ action: NSAccessibility.Action) { opened() }
}

// The box for a file's name, which belongs to another program of macOS: no key handed to the app comes to its field. The field takes a name and a
// Return through Accessibility, and the box stays open until it is closed.
final class NameBox: NSView {
    final class Field: NSTextView {
        var entered: (String) -> Void = { _ in }
        override func accessibilityRole() -> NSAccessibility.Role? { .textField }
        override func setAccessibilityValue(_ accessibilityValue: Any?) { string = accessibilityValue as? String ?? "" }
        override func accessibilityPerformConfirm() -> Bool { entered(string); return true }
        override func keyDown(with event: NSEvent) {}
    }
    let field = Field(frame: NSRect(x: 5, y: 5, width: 140, height: 20))
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .popover }
    override func accessibilityPerformCancel() -> Bool { removeFromSuperview(); return true }
}

// A name in a sidebar that goes somewhere once it is clicked.
final class Place: NSTextField {
    var clicked: () -> Void = {}
    override func mouseDown(with event: NSEvent) { clicked() }
}

// An entry that is marked by a click. With the Command key held it is added to those that are marked, or taken away from them.
final class Parcel: NSTextField {
    override func mouseDown(with event: NSEvent) {
        var above = superview
        while let view = above, !(view is NSTableView) { above = view.superview }
        guard let list = above as? NSTableView else { return }
        let row = list.row(for: self), more = event.modifierFlags.contains(.command)
        if more, list.isRowSelected(row) { list.deselectRow(row) } else { list.selectRowIndexes([row], byExtendingSelection: more) }
    }
}

// A list that says yes when it is told which of its rows are marked and does nothing, as the messages in Outlook do. A row that is told to be marked is the only one then.
final class OneByOne: NSTableView {
    override func accessibilitySetValue(_ value: Any?, forAttribute attribute: NSAccessibility.Attribute) {
        if attribute != .selectedRows { super.accessibilitySetValue(value, forAttribute: attribute) }
    }
}

// A part of a collection, as AppKit builds the files attached to an email: the collection, a section in it, and in that a heading, the entries and a foot. No part says what
// can be done with it, and what is marked is known to the collection alone.
final class Shelf: NSView {
    private let kind: NSAccessibility.Role, second: String?, name: String?, place: Int
    private(set) var marked: [Any] = []
    var clicked: ((Int) -> Void)?
    init(_ frame: NSRect, _ kind: NSAccessibility.Role = .group, _ second: String? = nil, name: String? = nil, place: Int = 0, holding parts: [NSView] = []) {
        (self.kind, self.second, self.name, self.place) = (kind, second, name, place)
        super.init(frame: frame)
        parts.forEach(addSubview)
    }
    required init?(coder: NSCoder) { nil }
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { kind }
    override func accessibilitySubrole() -> NSAccessibility.Subrole? { second.map { .init(rawValue: $0) } }
    override func accessibilityLabel() -> String? { name }
    override func accessibilityIndex() -> Int { place }
    override func accessibilityChildren() -> [Any]? { subviews }
    override func accessibilitySelectedChildren() -> [Any]? { marked }
    override func setAccessibilitySelectedChildren(_ accessibilitySelectedChildren: [Any]?) { marked = accessibilitySelectedChildren ?? [] }
    override func mouseDown(with event: NSEvent) { if let clicked { clicked(event.clickCount) } else { super.mouseDown(with: event) } }
}

// A cell that says what its row is and opens it when it is pressed, as for a message in Outlook.
final class NamedCell: NSTableCellView {
    var name = "", opened: () -> Void = {}
    override func accessibilityLabel() -> String? { name }
    override func accessibilityPerformPress() -> Bool { opened(); return true }
}

// A cell that says more than its text and does nothing, as for a folder in Outlook.
final class PlainCell: NSTableCellView {
    var name = ""
    override func accessibilityLabel() -> String? { name }
}

// A search field that counts itself among its parts, as the one of Outlook does.
final class LoopField: NSView {
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .textField }
    override func accessibilitySubrole() -> NSAccessibility.Subrole? { .searchField }
    override func accessibilityValue() -> Any? { "" }
    override func accessibilityChildren() -> [Any]? { [self] }
}

// The rows of a list. What a row shows, by row and column, is made when the list asks for it.
final class Entries: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    var count: Int
    let view: (Int, Int) -> NSView
    var chosen: (Int) -> Void = { _ in }, clicked: (Int) -> Void = { _ in }
    init(_ count: Int, view: @escaping (Int, Int) -> NSView) { (self.count, self.view) = (count, view) }
    @objc func click(_ table: NSTableView) { clicked(table.clickedRow) }
    // The list in a pane that shows four or five of its rows.
    func pane(_ widths: [CGFloat], in table: NSTableView = NSTableView()) -> NSScrollView {
        let pane = NSScrollView(frame: NSRect(x: 330, y: 40, width: 150, height: 90))
        for width in widths {
            let column = NSTableColumn()
            column.width = width
            table.addTableColumn(column)
        }
        (table.dataSource, table.delegate, table.target, table.action) = (self, self, self, #selector(click(_:)))
        pane.documentView = table
        return pane
    }
    func numberOfRows(in tableView: NSTableView) -> Int { count }
    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let view = view(row, tableView.tableColumns.firstIndex(of: tableColumn!)!)
        if view is NSTableCellView { return view }
        let cell = NSTableCellView()
        view.frame = NSRect(x: 0, y: 0, width: tableColumn!.width, height: 18)
        cell.addSubview(view)
        return cell
    }
    func tableViewSelectionDidChange(_ notification: Notification) { chosen((notification.object as! NSTableView).selectedRow) }
}

// A button that says yes to a press through Accessibility and does nothing. A real click opens it.
final class DeafButton: NSView {
    var opened = false
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? { opened ? "Palette open" : "Palette" }
    override func accessibilityPerformPress() -> Bool { true }
    override func mouseDown(with event: NSEvent) { opened = true }
}

// An entry in the list of suggestions below a search field. It refuses a press through Accessibility at once, and its
// list stays open. A real click takes it.
final class Suggestion: NSView {
    var taken = false
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .menuItem }
    override func accessibilityLabel() -> String? { "Maple Street" }
    override func accessibilityPerformPress() -> Bool { false }
    override func mouseDown(with event: NSEvent) { taken = true; removeFromSuperview() }
}

// A link or a button inside a page. A browser that serves assistive software lets it be pressed.
final class PagePart: NSView {
    var role = NSAccessibility.Role.button, label = "", pressed: () -> Void = {}, reached: () -> Void = {}, asked: () -> Void = {}
    // Whether a press is answered with a yes, and for a tab or a box to tick whether it is on.
    var answers = true, on: Bool?
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { asked(); return role }
    override func accessibilityLabel() -> String? { label }
    override func accessibilityValue() -> Any? { on.map { $0 ? 1 : 0 } }
    override func accessibilityPerformPress() -> Bool { pressed(); return answers }
    // A browser brings a part of its page into view when it is asked to.
    override func accessibilityPerformAction(_ action: NSAccessibility.Action) { if action.rawValue == "AXScrollToVisible" { reached() } }
}

// A part that fails to say what kind it is, as a plain group in the windows of Finder and Dictionary does.
final class OddPart: NSView {
    var role = NSAccessibility.Role.group
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { role }
    override func accessibilityLabel() -> String? { role == .group ? nil : "Door code" }
    override func accessibilitySubrole() -> NSAccessibility.Subrole? {
        refuse("no kind")
        return nil
    }
}

// A menu an app has open over its window, and the entries in it. One of them can hold a menu of its own.
final class OpenMenu: NSView {
    final class Entry: NSView {
        var title = "", inner: OpenMenu?, chosen = {}
        override func isAccessibilityElement() -> Bool { true }
        override func accessibilityRole() -> NSAccessibility.Role? { .menuItem }
        override func accessibilityTitle() -> String? { title }
        override func accessibilityChildren() -> [Any]? { inner.map { [$0] } ?? [] }
        override func accessibilityPerformPress() -> Bool { chosen(); return true }
        override func accessibilityPerformPick() -> Bool { chosen(); return true }
    }
    var closed = {}
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .menu }
    override func accessibilityChildren() -> [Any]? { subviews }
    override func accessibilityPerformCancel() -> Bool { closed(); return true }

    static func with(_ entries: [(String, OpenMenu?, () -> Void)]) -> OpenMenu {
        let menu = OpenMenu()
        for (title, inner, chosen) in entries {
            let entry = Entry()
            (entry.title, entry.inner, entry.chosen) = (title, inner, chosen)
            if let inner { entry.addSubview(inner) }
            menu.addSubview(entry)
        }
        return menu
    }
}

// A page of an app, and what can be set for it: a button that opens a panel, tabs in that with what belongs to each, and lists of choices.
final class WholePage: NSView {
    var left: () -> Void = {}
    override var acceptsFirstResponder: Bool { true }
    override func keyDown(with event: NSEvent) { if event.keyCode == 53 { left() } }
}

@MainActor final class Paper: NSObject, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 240), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    // What was chosen for it or put into it, and what it does before it closes.
    private(set) var changes: [String] = []
    var asks: () -> Bool = { false }
    private var open = false, tab = "Style", table = false
    private lazy var tabs = ["Style", "Text", "Whole Page", "Table"].enumerated().map { index, name in
        Self.part(.radioButton, name, x: 170 + CGFloat(index % 3) * 110, y: 190 + CGFloat(index / 3) * 25) { [unowned self] in
            if name == "Whole Page" { showWhole() } else { tab = name; arrange() }
        }
    }
    private lazy var held: [String: [NSView]] = [
        "Style": [list("Border kind", ["Thin", "Thick"], y: 150), Self.part(.checkBox, "Shadow", y: 120) { [unowned self] in changes.append("Shadow") }],
        "Text": [list("Columns", ["One", "Two"], y: 150), indent], "Table": [list("Rows", ["Three", "Four"], y: 150)]]
    private let indent = NSTextField(string: "")

    init(_ title: String) {
        super.init()
        window.isReleasedWhenClosed = false
        (window.title, window.delegate, window.alphaValue) = (title, self, 0)
        (indent.placeholderString, indent.frame) = ("Indent", NSRect(x: 170, y: 120, width: 140, height: 24))
        window.contentView!.addSubview(Self.part(.button, "Format", x: 10, y: 10) { [unowned self] in open.toggle(); arrange() })
    }

    static func part(_ role: NSAccessibility.Role, _ label: String, x: CGFloat = 170, y: CGFloat, pressed: @escaping () -> Void) -> PagePart {
        let made = PagePart(frame: NSRect(x: x, y: y, width: 100, height: 24))
        (made.role, made.label, made.pressed) = (role, label, pressed)
        if role == .checkBox { made.on = false }
        return made
    }

    // A list of choices opens as a menu over the window it is in.
    func list(_ label: String, _ choices: [String], y: CGFloat) -> PagePart {
        let made = Self.part(.popUpButton, label, y: y) {}
        made.pressed = { [unowned self, unowned made] in
            var menu: OpenMenu!
            menu = .with(choices.map { choice in (choice, nil, { [unowned self] in changes.append(label + " " + choice); menu.closed() }) })
            menu.closed = { menu.removeFromSuperview() }
            made.window!.contentView!.addSubview(menu)
        }
        return made
    }

    private func arrange() {
        let shown: [NSView] = open ? Array(tabs.prefix(table ? 4 : 3)) + held[tab]! : []
        for one in tabs { one.on = one.label == tab }
        for view in tabs as [NSView] + held.values.joined() {
            if !shown.contains(view) { view.removeFromSuperview() }
            else if view.superview == nil { window.contentView!.addSubview(view) }
        }
    }

    // It comes in the place of the page's window, as a slide show does. Escape leads back.
    private func showWhole() {
        let whole = NSWindow(contentRect: window.frame, styleMask: .titled, backing: .buffered, defer: false), view = WholePage(frame: window.contentView!.frame), under = window.parent
        (whole.title, whole.alphaValue, whole.isReleasedWhenClosed) = ("Show of " + window.title, 0, false)
        whole.contentView!.addSubview(view)
        whole.makeFirstResponder(view)
        func swap(_ old: NSWindow, _ new: NSWindow) {
            under?.removeChildWindow(old)
            old.orderOut(nil)
            under?.addChildWindow(new, ordered: .above)
            fixtureWindow = new
        }
        view.left = { [unowned self] in swap(whole, window) }
        swap(window, whole)
    }

    // With a table in it the page has something more to set.
    @objc func putTable() {
        changes.append("Table")
        table = true
        arrange()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { !asks() }
}

// A command of a menu.
final class Command: NSMenuItem {
    private var done: () -> Void = {}
    convenience init(_ title: String, _ done: @escaping () -> Void) {
        self.init(title: title, action: #selector(run), keyEquivalent: "")
        (target, self.done) = (self, done)
    }
    @objc private func run() { done() }
    @objc func _handleInsertFromPasswordsCommand() { done() }
}

// A meeting as Outlook has it in its calendar: a button that has the name and does nothing, around one that has no name,
// with commands the app names itself and a menu.
final class Meeting: NSView {
    final class Face: NSView {
        var opened = {}, removed = {}, asked = {}
        override func isAccessibilityElement() -> Bool { true }
        override func accessibilityRole() -> NSAccessibility.Role? { .button }
        override func accessibilityCustomActions() -> [NSAccessibilityCustomAction]? {
            [.init(name: "Open event") { self.opened(); return true }, .init(name: "\u{200E}Delete event") { self.removed(); return true }]
        }
        override func accessibilityPerformShowMenu() -> Bool { asked(); return true }
    }
    var name = ""
    let face = Face()
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? { name }
    override func accessibilityChildren() -> [Any]? { [face] }
}

@MainActor final class Fixture: NSObject {
    static let target = "org.fixture." + UUID().uuidString
    let appName = "Desk" + UUID().uuidString.prefix(6)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 250),
                          styleMask: [.titled], backing: .buffered, defer: false)
    let field = NSTextField(string: "")
    let status = NSTextField(labelWithString: "Ready")
    let toggle = NSButton(checkboxWithTitle: "Compact layout", target: nil, action: nil)
    let submit = NSButton(title: "Save draft", target: nil, action: nil)
    let news = NSTextField(labelWithString: "No news")
    var looks = 0
    let bridge = MasterBridge(node: CommandLine.arguments[1], script: CommandLine.arguments[2],
                              dataDirectory: CommandLine.arguments[3])
    var desktop = Desktop(bobURL: URL(string: "http://localhost")!, allowedApps: [], allowAllApps: true)
    var writes = 0
    // The page a browser would show, once the fixture has one.
    var page: NSView?
    // What the app asks about after the plan in front.
    var nextPlan: String?
    var draft: URL { URL(fileURLWithPath: bridge.dataDirectory).appendingPathComponent("draft.txt") }

    @objc func apply() {
        if submit.title == "Filter" {
            status.stringValue = ["Orchid", "Iris", "Fern"].filter { $0.hasPrefix(field.stringValue) }.joined()
        } else {
            try! field.stringValue.write(to: draft, atomically: true, encoding: .utf8)
            writes += 1
            status.stringValue = "Saved"
        }
    }

    func show() async throws {
        window.alphaValue = 0
        window.title = appName
        field.placeholderString = "Draft"
        submit.target = self
        submit.action = #selector(apply)
        for (index, view) in ([field, status, toggle, submit] as [NSView]).enumerated() {
            view.frame = NSRect(x: 20, y: 20 + index * 50, width: 300, height: 32)
            window.contentView!.addSubview(view)
        }
        #if !IN_PROCESS
        NSApp.activate(ignoringOtherApps: true)
        #endif
        bring(window)
        try await Task.sleep(for: .milliseconds(300))
    }

    func run(_ text: String, known: Step? = nil, editor: Step? = nil, told: String = "Verified",
             approve: @MainActor (Step) async -> Bool = { _ in true }, hold: @MainActor ([Desktop.Taken]) -> Void = { _ in },
             worked: @MainActor ([PlaceWork]) -> Void = { _ in }) async throws -> Step {
        let apps = [DesktopApp(id: Self.target, name: appName, active: true)]
        let plan = try await bridge.request(.init(op: "plan", text: text, apps: apps))
        guard let step = plan.steps?.first, step.kind == "operate" else { throw MasterError(plan.reply ?? "Missing plan") }
        let (reply, learned) = try await desktop.operate(known ?? step, config: plan.config, history: [], editor: editor, overText: editor != nil, bridge: bridge,
                                                         approve: approve, hold: hold, worked: worked, progress: { print($0) })
        guard reply == told else { throw MasterError(reply) }
        return learned
    }

    func verifyPage() async throws {
        let url = URL(string: "https://unfamiliar.example/search?q=plants")!
        let page = NSView(frame: window.contentView!.bounds)
        page.setAccessibilityElement(true)
        page.setAccessibilityRole(.init(rawValue: "AXWebArea"))
        page.setAccessibilityURL(url)
        let title = NSTextField(labelWithString: "Orchids")
        let count = NSTextField(labelWithString: "42 results")
        let privateField = NSTextField(string: "private field")
        let nested = NSView()
        nested.setAccessibilityElement(true)
        nested.setAccessibilityRole(.init(rawValue: "AXWebArea"))
        nested.setAccessibilityChildren([NSTextField(labelWithString: "Embedded text")])
        let link = PagePart()
        link.role = .link
        link.label = "Orchid guide"
        link.setAccessibilityURL(URL(string: "https://unfamiliar.example/guide")!)
        self.page = page
        for view in [title, count, privateField, nested, link] as [NSView] { page.addSubview(view) }
        page.setAccessibilityChildren([title, count, privateField, nested, link])
        window.contentView!.addSubview(page)
        let root = AXUIElementCreateApplication(getpid())
        let password = NSSecureTextField(frame: NSRect(x: 25, y: 40, width: 180, height: 26))
        page.setAccessibilityURL(URL(string: "https://login.example/")!)
        page.addSubview(password)
        page.setAccessibilityChildren([title, password, link])
        var signedIn = false
        var gated = desktop
        gated.handoff = { needsUser in
            if needsUser {
                let overlays = NSApp.windows.filter { $0.isVisible && $0.identifier?.rawValue == "BobSignInGuide" }
                precondition(overlays.count == 2 && overlays.allSatisfy { $0.ignoresMouseEvents && !$0.isKeyWindow })
                let field = self.window.convertToScreen(password.convert(password.bounds, to: nil))
                precondition(overlays.contains { $0.frame.contains(field) })
                precondition(overlays.contains { !$0.frame.intersects(field) })
                signedIn = true
                password.removeFromSuperview()
                page.setAccessibilityURL(url)
                page.setAccessibilityChildren([title, count, privateField, nested, link])
            }
            return needsUser
        }
        var checks = 0, observations = 0
        var interrupted = desktop
        interrupted.handoff = { _ in checks += 1; return checks == 2 }
        let fresh = try await interrupted.observeAfterSignIn { observations += 1; return observations }
        precondition(fresh == 2, "Reused the screen from before mouse takeover")
        let snapshot = try await gated.pageText(root, destination: url)
        precondition(!NSApp.windows.contains { $0.isVisible && $0.identifier?.rawValue == "BobSignInGuide" })
        precondition(signedIn, "Page read without a password handoff")
        precondition(snapshot?.lines == ["Orchids", "42 results", "Orchid guide"], "Wrong text \(String(describing: snapshot))")
        let wrong = try await desktop.pageText(root, destination: URL(string: "https://unfamiliar.example/search?q=other")!)
        precondition(wrong == nil)
        let config = try await bridge.request(.init(op: "config")).config!
        do {
            _ = try await bridge.request(.init(op: "readPage", text: "List the results",
                                               page: snapshot?.lines, plannerKey: String(repeating: "0", count: 64)))
            throw MasterError("Shared text with a changed planner")
        } catch let error as MasterError where error.message.contains("Planner changed") {}
        let answer = try await bridge.request(.init(op: "readPage", text: "List the results",
                                                    page: snapshot?.lines, plannerKey: config.plannerKey, linkTitles: snapshot?.links.map(\.title)))
        precondition(answer.reply == "Orchids, 42 results, Orchid guide")
        let selected = try snapshot!.selected(answer.linkIndices)
        precondition(selected.count == 1 && selected[0].url.absoluteString == "https://unfamiliar.example/guide")
        let file = try PageExcerpt.writeTable(selected, in: draft.deletingLastPathComponent())
        let rows = try String(contentsOf: file, encoding: .utf8)
        precondition(rows.contains("\"Orchid guide\",\"https://unfamiliar.example/guide\""))
        precondition(PageExcerpt.field("=1+2") == "\"'=1+2\"")
        precondition((try? snapshot!.selected([99])) == nil)
        var scoped = PageExcerpt(resultHost: "catalog.example")
        scoped.append("Art tutorial", address: "https://promotions.example/link")
        scoped.append("Art author", address: "https://catalog.example/@Author")
        scoped.append("Art lesson", address: "https://catalog.example/item")
        precondition(scoped.links.map(\.title) == ["Art lesson"])
        var duplicate = PageExcerpt()
        duplicate.append("New", address: "https://site.example/post")
        duplicate.append("Orchid care tutorial", address: "https://site.example/post")
        duplicate.append("2:13", address: "https://site.example/post")
        guard duplicate.links.count == 1, duplicate.links.first?.title == "Orchid care tutorial" else {
            throw MasterError("Lost the result title to a thumbnail")
        }
        scoped.append("123M views", address: nil)
        precondition(scoped.links.first?.views == nil)
        var ranked = PageExcerpt(resultHost: "catalog.example", collectViews: true)
        ranked.append("Forest", address: "https://catalog.example/forest")
        ranked.append("5:34", address: nil)
        ranked.append("810K", address: nil)
        ranked.append("Sea", address: "https://catalog.example/sea")
        ranked.append("1.2M views", address: nil)
        ranked.append("Unknown 999M views", address: "https://catalog.example/unknown")
        ranked.append("3 years ago", address: nil)
        let ordered = ranked.withViews(ranked: true)
        precondition(ordered.links.map(\.title) == ["Sea", "Forest"])
        precondition(ordered.links.map(\.views) == ["1.2M", "810K"])
        let fewer = try ordered.selected([0, 1], limit: 3)
        precondition(fewer.count == 2)
        let counted = try LinkWorkbook.write(ordered.links, in: draft.deletingLastPathComponent())
        print("Counts: \(counted.lastPathComponent)")
        var first = PageExcerpt(resultHost: "www.youtube.com")
        first.append("Home", address: "https://www.youtube.com/")
        first.append("Forest", address: "https://www.youtube.com/watch?v=abc&list=related")
        first.append("Forest", address: "https://www.youtube.com/shorts/abc")
        first.append("Sea", address: "https://www.youtube.com/watch?v=next")
        first.append("Clouds", address: "https://www.youtube.com/watch?v=last")
        guard first.links.count == 3 else { throw MasterError("Unexpected search navigation or duplicate video") }
        let top = try await first.selectLinks(goal: "put the top two in Excel", count: 2,
                                             search: URL(string: "https://www.youtube.com/results")!, key: "", bridge: bridge)
        precondition(top.map(\.title) == ["Forest", "Sea"])
        let relevant = try await first.selectLinks(goal: "put the first two in a draft", count: 2,
                                                  search: URL(string: "https://www.youtube.com/results?search_query=sea+and+sky")!,
                                                  key: config.plannerKey!, bridge: bridge)
        precondition(relevant.map(\.title) == ["Sea", "Clouds"], "Included an unrelated recommendation or lost page order")
        let fallback = try await first.selectLinks(goal: "put links in Excel", count: nil,
                                                  search: URL(string: "https://www.youtube.com/results?search_query=no+matches")!,
                                                  key: config.plannerKey!, bridge: bridge)
        precondition(fallback.map(\.title) == ["Forest", "Sea", "Clouds"], "YouTube search fallback dropped video results")
        var videos = PageExcerpt(resultHost: "www.youtube.com", collectViews: true)
        videos.append("Forest", address: "https://www.youtube.com/watch?v=abc&list=related")
        videos.append("1,201 views", address: nil)
        videos.append("Forest", address: "https://www.youtube.com/shorts/abc")
        videos.append("Channel", address: "https://www.youtube.com/@abc")
        videos.append("3M", address: nil)
        let matching = try await videos.withViews(ranked: true).selectLinks(goal: "top video", count: 1, key: "", bridge: bridge)
        precondition(matching.count == 1 && matching.first?.views == "1,201")
        var ages = PageExcerpt(resultHost: "www.youtube.com", collectDates: true)
        ages.append("Older film", address: "https://www.youtube.com/watch?v=older")
        ages.append("2mo ago", address: nil)
        ages.append("New film", address: "https://www.youtube.com/watch?v=new")
        ages.append("53m ago", address: nil)
        ages.append("Live", address: "https://www.youtube.com/watch?v=live")
        ages.append("544 watching", address: nil)
        let recent = try await ages.newestFirst().selectLinks(goal: "newest results", count: 2, key: "", bridge: bridge)
        precondition(recent.map(\.title) == ["New film", "Older film"])
        var paged = PageExcerpt(resultHost: "www.youtube.com", collectViews: true)
        for n in 1...13 {
            let url = "https://www.youtube.com/watch?v=" + String(n)
            paged.append("Clip " + String(n), address: url)
            paged.append("Thumbnail", address: url)
            if n == 10 { precondition(paged.needsMoreVideos(10)) }
            paged.append("23M", address: nil)
            precondition(paged.needsMoreVideos(10) == (n < 10))
            precondition(!paged.needsMoreVideos(nil))
        }
        precondition(!ordered.needsMoreVideos(10))
        precondition(ages.needsMoreVideos(3) && !ages.needsMoreVideos(2))
        let dated = try LinkWorkbook.write(recent, in: draft.deletingLastPathComponent())
        print("Dates: \(dated.lastPathComponent)")
        var results = PageExcerpt()
        results.append("Home", address: "https://site.example/")
        for i in 1...12 {
            results.append("Result \(i)", address: "https://site.example/item/\(i)")
            results.append("New", address: "https://site.example/item/\(i)")
        }
        let distinct = try results.selected([0, 0, 1], limit: 10)
        precondition(distinct.map(\.title) == ["Home", "Result 1"])
        let ten = try await results.selectLinks(goal: "Save the first ten results", count: 10,
                                               key: config.plannerKey!, bridge: bridge)
        precondition(ten.count == 10 && ten.last?.title == "Result 10")
        let table = try PageExcerpt.writeTable(ten, in: draft.deletingLastPathComponent())
        let csv = try String(contentsOf: table, encoding: .utf8)
        precondition(csv.components(separatedBy: "\r\n").filter { !$0.isEmpty }.count == 11)
        precondition(csv.contains("Result 10") && !csv.contains("Result 11"))
        let workbook = try LinkWorkbook.write(ten, in: draft.deletingLastPathComponent())
        precondition(workbook.pathExtension == "xlsx")
        print("Workbook: \(workbook.lastPathComponent)")
        var entry = MasterTurn(sessionId: UUID(), request: "Find ten links", planner: "test")
        entry.actions = ["Search", "Export"]
        entry.status = "completed"
        entry.result = "Ten rows"
        _ = try await bridge.request(.init(op: "record", turn: entry))
    }

    var refreshes = [Int]()

    @objc func refresh(_ button: NSButton) {
        refreshes.append(button.tag)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
            self.status.stringValue = button.tag == 1 ? "Work updated" : "Personal updated"
        }
    }

    func verifySections() async throws {
        for (index, name) in ["Personal", "Work"].enumerated() {
            let group = NSView(frame: NSRect(x: 330, y: 70 + index * 60, width: 150, height: 55))
            group.setAccessibilityElement(true)
            group.setAccessibilityRole(.group)
            group.setAccessibilityLabel(name)
            let button = NSButton(title: "Refresh", target: self, action: #selector(refresh(_:)))
            button.tag = index
            button.frame = group.bounds
            group.addSubview(button)
            group.setAccessibilityChildren([button])
            window.contentView!.addSubview(group)
        }
        // The same button and an unchanged sidebar can be present after changing the active record.
        var reviews = 0
        status.stringValue = "Selected: Work"
        do {
            _ = try await run("In \(appName), refresh the Work section") { step in
                if step.kind != "press" { return true }
                reviews += 1
                if reviews == 1 { self.status.stringValue = "Selected: Personal" }
                return reviews == 1
            }
            throw MasterError("Used approval after the active record changed")
        } catch is CancellationError {}
        precondition(reviews == 2 && refreshes.isEmpty)
        status.stringValue = "Selected: Work"
        _ = try await run("In \(appName), refresh the Work section") { step in
            step.kind != "press" || step.control?.contains("Work") == true
        }
        precondition(refreshes == [1] && status.stringValue == "Work updated")
    }

    // The command succeeds and changes its own label before the editor becomes available.
    private var opens = 0
    private let bodyField = NSTextView(frame: NSRect(x: 300, y: 140, width: 160, height: 80))
    @objc func startEditing(_ sender: NSButton) {
        opens += 1
        sender.title = "Opening editor"
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) { self.window.contentView!.addSubview(self.bodyField) }
    }

    func verifySlowEditor() async throws {
        let start = NSButton(title: "Compose here", target: self, action: #selector(startEditing(_:)))
        start.frame = NSRect(x: 300, y: 230, width: 170, height: 30)
        window.contentView!.addSubview(start)
        defer { start.removeFromSuperview(); bodyField.removeFromSuperview() }
        _ = try await run("In \(appName), open a slow editor")
        precondition(opens == 1 && bodyField.string == "Verified text")
    }

    // Several actions decided at once run without a new decision between them, as long as the window stays as the
    // planner saw it.
    private let guest = ["First name", "Last name"].map { name in
        let field = NSTextField(string: "")
        field.placeholderString = name
        return field
    }
    private let diet = NSButton(checkboxWithTitle: "Vegetarian", target: nil, action: nil)
    private let guests = NSTextField(labelWithString: "No guests")
    @objc func addGuest() {
        guests.stringValue = guest.map(\.stringValue).joined(separator: " ") + (diet.state == .on ? ", vegetarian" : "")
    }
    private var taken = 0

    func verifyRow() async throws {
        let add = NSButton(title: "Add guest", target: self, action: #selector(addGuest))
        for (index, view) in (guest + [diet, add, guests] as [NSView]).enumerated() {
            view.frame = NSRect(x: 330, y: 20 + index * 34, width: 150, height: 28)
            window.contentView!.addSubview(view)
        }
        _ = try await run("In \(appName), add Dana Levi, vegetarian, to the guest list as written")
        precondition(guests.stringValue == "Dana Levi, vegetarian", "A row of actions ended with \(guests.stringValue)")
        func clear() {
            guests.stringValue = "No guests"
            diet.title = "Vegetarian"
            diet.state = .off
            for field in guest { field.stringValue = "" }
        }
        clear()
        // The tick box gets another name while the names are typed.
        let renamed = Task { @MainActor in
            while guest[1].stringValue.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
            diet.title = "Eats no meat"
        }
        _ = try await run("In \(appName), add Dana Levi, vegetarian, to the guest list as changed")
        _ = try await renamed.value
        precondition(guests.stringValue == "Dana Levi, vegetarian")
        clear()
        // The person takes over after the first name and types another last name. Bob leaves it as it is.
        desktop.takeovers = { self.taken }
        let person = Task { @MainActor in
            while guest[0].stringValue.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
            taken += 1
            guest[1].stringValue = "Katz"
        }
        _ = try await run("In \(appName), add Dana Levi, vegetarian, to the guest list as interrupted")
        _ = try await person.value
        precondition(guests.stringValue == "Dana Katz, vegetarian", "After a takeover the row ended with \(guests.stringValue)")
        for view in guest + [diet, add, guests] as [NSView] { view.removeFromSuperview() }
    }

    // A form whose parts have no names of their own, only a text beside or above each, as in many windows.
    private let street = NSTextField(string: ""), town = NSTextField(string: ""), gift = NSButton(checkboxWithTitle: "", target: nil, action: nil)
    private let parcel = NSTextField(labelWithString: "No parcel")
    @objc func addParcel() { parcel.stringValue = street.stringValue + ", " + town.stringValue + (gift.state == .on ? ", wrapped" : "") }

    func verifyNames() async throws {
        // The stops on a ruler are nothing to work with.
        final class Ruler: NSView {
            override func isAccessibilityElement() -> Bool { true }
            override func accessibilityRole() -> NSAccessibility.Role? { .ruler }
            override func accessibilityChildren() -> [Any]? { subviews }
        }
        let ruler = Ruler(frame: NSRect(x: 330, y: 200, width: 150, height: 20))
        ruler.addSubview(NSButton(title: "Tab stop", target: nil, action: nil))
        window.contentView!.addSubview(ruler)
        let listed = try await desktop.observe(Self.target).controls.map(\.label)
        precondition(listed.contains(submit.title) && !listed.contains { $0.contains("Tab stop") }, "Listed with a ruler: \(listed)")
        ruler.removeFromSuperview()
        let size = NSPopUpButton(frame: .zero, pullsDown: false), add = NSButton(title: "", target: self, action: #selector(addParcel))
        add.toolTip = "Add parcel"
        size.addItems(withTitles: ["Small", "Large"])
        func text(_ words: String) -> NSTextField { NSTextField(labelWithString: words) }
        // The button lies in a group that fails to say its kind, and a field that fails to say it may hold a password.
        let group = OddPart(), secret = OddPart()
        secret.role = .textField
        add.frame = NSRect(x: 0, y: 0, width: 150, height: 28)
        group.addSubview(add)
        let form: [(NSView, NSRect)] = [
            (text("Street"), NSRect(x: 330, y: 214, width: 55, height: 17)), (street, NSRect(x: 390, y: 210, width: 90, height: 24)),
            (text("Town"), NSRect(x: 330, y: 186, width: 80, height: 17)), (town, NSRect(x: 330, y: 158, width: 150, height: 24)),
            (text("Size"), NSRect(x: 330, y: 128, width: 55, height: 17)), (size, NSRect(x: 390, y: 124, width: 90, height: 26)),
            (gift, NSRect(x: 330, y: 96, width: 20, height: 18)), (text("Gift wrap"), NSRect(x: 354, y: 97, width: 100, height: 17)),
            (text("Password"), NSRect(x: 330, y: 66, width: 60, height: 17)), (NSTextField(string: ""), NSRect(x: 395, y: 62, width: 85, height: 24)),
            (group, NSRect(x: 330, y: 26, width: 150, height: 28)), (secret, NSRect(x: 395, y: 56, width: 85, height: 6)),
            (parcel, NSRect(x: 330, y: 4, width: 150, height: 17))]
        for (view, frame) in form {
            view.frame = frame
            window.contentView!.addSubview(view)
        }
        _ = try await run("In \(appName), fill in the parcel form")
        precondition(parcel.stringValue == "Canal 5, Delft, wrapped", "The form without names ended with \(parcel.stringValue)")
        for (view, _) in form { view.removeFromSuperview() }
    }

    // Lists as most apps have them: an entry has no name of its own, and its row takes the selection. A note goes by its
    // title, and not by the number before it. A file goes by the name in its field, and is opened, never renamed.
    func verifyList() async throws {
        let shown = NSTextField(labelWithString: "Nothing chosen"), texts = [["1", "Harbour plans", "Monday"], ["2", "Shopping", "Friday"]]
        let bodies = ["Three boats", "Bread and tea"], names = ["Anchor list", "Crew names"].map { name in
            let file = FileName()
            file.name = name
            file.opened = { shown.stringValue = "Opened " + name }
            return file
        }
        let notes = Entries(2) { NSTextField(labelWithString: texts[$0][$1]) }
        let files = Entries(2) { $1 == 0 ? names[$0] : NSTextField(labelWithString: "Today at 15:40") }
        notes.chosen = { shown.stringValue = bodies[$0] }
        shown.frame = NSRect(x: 330, y: 4, width: 150, height: 17)
        window.contentView!.addSubview(shown)
        for (entries, widths, request) in [(notes, [16, 90, 40], "show the note Harbour plans"), (files, [90, 60], "open the file Crew names")] as [(Entries, [CGFloat], String)] {
            let pane = entries.pane(widths)
            window.contentView!.addSubview(pane)
            _ = try await run("In \(appName), \(request)")
            pane.removeFromSuperview()
        }
        precondition(shown.stringValue == "Opened Crew names" && names.map(\.name) == ["Anchor list", "Crew names"], "The lists ended with \(shown.stringValue)")
        // In columns a file has no row around its name.
        let column = NSStackView(views: names)
        column.orientation = .vertical
        column.frame = NSRect(x: 330, y: 40, width: 150, height: 60)
        for file in names { file.heightAnchor.constraint(equalToConstant: 18).isActive = true }
        window.contentView!.addSubview(column)
        _ = try await run("In \(appName), open the file Anchor list")
        precondition(shown.stringValue == "Opened Anchor list" && names.map(\.name) == ["Anchor list", "Crew names"], "The column ended with \(shown.stringValue)")
        column.removeFromSuperview()
        // Outlook's folders and messages, beside its search field.
        let folders = Entries(3) { row, _ in
            let cell = PlainCell(), name = ["Inbox", "Sent", "Trash"][row]
            cell.name = name + ", \(row + 1) unread"
            cell.addSubview(NSTextField(labelWithString: name))
            return cell
        }
        folders.chosen = { shown.stringValue = "In folder \($0)" }
        let subjects = ["Rope and sails", "Lunch on Friday"]
        let mails = Entries(2) { row, _ in
            let cell = NamedCell()
            cell.name = ["Unread, Dana Levi", "Noa Katz"][row] + ", " + subjects[row] + ", " + String(repeating: "We need more rope. ", count: 20)
            cell.opened = { shown.stringValue = "Reading " + subjects[row] }
            return cell
        }
        let loop = LoopField(frame: NSRect(x: 330, y: 135, width: 150, height: 20))
        window.contentView!.addSubview(loop)
        for (entries, request, end) in [(folders, "go to the folder Sent", "In folder 1"), (mails, "open the message from Dana", "Reading Rope and sails")] {
            let pane = entries.pane([140])
            var carried = ""
            window.contentView!.addSubview(pane)
            _ = try await run("In \(appName), \(request)")
            precondition(shown.stringValue == end, "\(request) ended with \(shown.stringValue)")
            _ = try await run("In \(appName), take along what the list says", hold: { carried = Desktop.together($0) })
            precondition(carried.contains(entries === folders ? "Sent" : "Noa Katz, Lunch on Friday"), "Bob took along: \(carried)")
            pane.removeFromSuperview()
        }
        loop.removeFromSuperview()
        try await verifyLongList(shown)
        // The Mac's own search field looks while Bob types.
        (search.target, search.action) = (self, #selector(narrowed(_:)))
        for view in [search, found] { window.contentView!.addSubview(view) }
        _ = try await run("In \(appName), show only the shopping notes")
        precondition(found.stringValue == "Found Shop", "The search ended with \(found.stringValue)")
        for view in [search, found] { view.removeFromSuperview() }
        try await verifyCollection(shown)
        shown.removeFromSuperview()
    }

    // An entry of a collection offers no action at all: it is marked through the collection, and two clicks open it.
    func verifyCollection(_ shown: NSTextField) async throws {
        var clicks: [Int] = []
        let files = ["Harbour plan.docx, 30 KB", "Crew photo.png, 2 MB"].enumerated().map { at, name in
            let file = Shelf(NSRect(x: 0, y: 25 * at, width: 150, height: 22), place: at + 1, holding: [Shelf(NSRect(x: 0, y: 0, width: 150, height: 22), name: name)])
            file.clicked = { clicks.append($0); if $0 == 2 { shown.stringValue = "Opened " + name } }
            return file
        }
        let heading = Shelf(NSRect(x: 0, y: 50, width: 150, height: 20), holding: [NSTextField(labelWithString: "Attached files")]), foot = Shelf(.zero, place: 3)
        let section = Shelf(NSRect(x: 0, y: 0, width: 150, height: 70), .list, "AXSectionList", holding: [heading] + files + [foot])
        let shelf = Shelf(NSRect(x: 330, y: 60, width: 150, height: 70), .group, "AXCollectionList", name: "2 Attachments", holding: [section])
        window.contentView!.addSubview(shelf)
        let seen = try await desktop.observe(Self.target)
        fixtureRows = seen.controls.indices.filter { seen.controls[$0].role == "AXRow" }.map { seen.elements[$0] }
        _ = try await run("In \(appName), mark the attached file Harbour plan")
        precondition(shelf.marked.count == 1 && shelf.marked.first as? NSView === files[0] && clicks.isEmpty, "Marked \(shelf.marked), clicks \(clicks)")
        _ = try await run("In \(appName), open the attached file Crew photo")
        precondition(shown.stringValue == "Opened Crew photo.png, 2 MB" && clicks == [1, 2], "The attached file ended with \(shown.stringValue), clicks \(clicks)")
        fixtureRows = []
        shelf.removeFromSuperview()
    }

    // Only the rows in view are listed: the rest of the window needs the room, and Bob scrolls for the others. A figure
    // that changes all the time is no sign of another window. A sidebar can mark an entry and wait for a click.
    func verifyLongList(_ shown: NSTextField) async throws {
        let load = NSTextField(labelWithString: "0.5"), sort = NSButton(title: "Sort stones", target: self, action: #selector(sorted(_:)))
        let fleet = NSTextField(labelWithString: "0.5 GB")
        let stones = Entries(400) { row, _ in NSTextField(labelWithString: "Stone \(row + 1)") }
        load.frame = NSRect(x: 330, y: 135, width: 44, height: 17)
        sort.frame = NSRect(x: 375, y: 132, width: 105, height: 24)
        fleet.frame = NSRect(x: 330, y: 22, width: 150, height: 17)
        let pane = stones.pane([120])
        pane.hasVerticalScroller = true
        // AppKit makes up such a name for a view without one.
        pane.setAccessibilityIdentifier("_NS:12")
        pane.documentView!.setAccessibilityIdentifier("stones")
        for view in [pane, load, sort, fleet] { window.contentView!.addSubview(view) }
        var sailing = false, marked = -1
        stones.chosen = { marked = $0 }
        let ticking = Task { @MainActor in
            for turn in 1... {
                try await Task.sleep(for: .milliseconds(20))
                load.stringValue = String(turn) + ".5"
                fleet.stringValue = sailing ? "\(turn) ships at sea" : "\(turn).5 GB"
            }
        }
        _ = try await run("In \(appName), sort the stones")
        precondition(sort.title == "Stones sorted")
        // Bob scrolls on to an entry further down by itself.
        _ = try await run("In \(appName), mark Stone 250")
        precondition(marked == 249, "Marked entry \(marked)")
        // macOS hands a program that reads itself another reference to the same row each time.
        (pane.documentView as! NSTableView).deselectAll(nil)
        // It goes on while Bob asks the person, too. Bob asks again only where the figure can be a price. A count of
        // something else makes Bob look again once.
        for (title, counts, questions) in [("Sort stones", true, 0), ("Delete stones", false, 1), ("Delete stones", true, 2), ("Buy stones", false, 2)] {
            sort.title = title
            sailing = counts
            try await Task.sleep(for: .milliseconds(60))
            var asked = 0
            _ = try await run("In \(appName), take care of the stones\(counts ? " while ships come in" : "")") { step in
                guard step.asksFirst else { return true }
                asked += 1
                try? await Task.sleep(for: .milliseconds(100))
                if title.hasPrefix("Buy") { ticking.cancel() }
                return true
            }
            precondition(asked == questions && sort.title == "Stones sorted", "\(title) asked \(asked) times")
        }
        for view in [pane, load, sort, fleet] { view.removeFromSuperview() }
        let places = ["Home", "Tools", "Paint", "Rope", "Sails", "Maps", "Logs", "Oars"], go = { shown.stringValue = "Now in " + places[$0] }
        let sidebar = Entries(places.count) { row, _ in
            let place = Place(labelWithString: places[row])
            place.clicked = { go(row) }
            return place
        }
        sidebar.clicked = go
        // As the free space in Finder, a figure of the window changes while the entry is only marked.
        sidebar.chosen = { _ in load.stringValue = "8.0 GB free" }
        load.stringValue = "8.1 GB free"
        let side = sidebar.pane([120])
        side.hasVerticalScroller = true
        for view in [side, load] { window.contentView!.addSubview(view) }
        _ = try await run("In \(appName), go to Oars in the sidebar")
        precondition(shown.stringValue == "Now in Oars", "The sidebar ended with \(shown.stringValue)")
        _ = try await run("In \(appName), look for Keel in the sidebar")
        for view in [side, load] { view.removeFromSuperview() }
    }

    // A field Bob cannot type in does not end the request, and a list without a name can be scrolled.
    func verifyOtherWays() async throws {
        let closed = ClosedField(frame: NSRect(x: 330, y: 100, width: 150, height: 26)), code = NSTextField(string: "")
        code.placeholderString = "Colour code"
        code.frame = NSRect(x: 330, y: 60, width: 150, height: 26)
        for view in [closed, code] as [NSView] { window.contentView!.addSubview(view) }
        _ = try await run("In \(appName), pick a colour, Teal")
        precondition(code.stringValue == "Teal")
        closed.removeFromSuperview()
        code.removeFromSuperview()
        let lines = NSTextField(labelWithString: (1...80).map { "Entry \($0)" }.joined(separator: "\n"))
        lines.sizeToFit()
        let list = NSScrollView(frame: NSRect(x: 330, y: 40, width: 150, height: 90))
        list.hasVerticalScroller = true
        list.documentView = lines
        window.contentView!.addSubview(list)
        // The text counts from its top, where macOS itself goes up on "page down".
        let place = { list.documentVisibleRect.minY }
        precondition(lines.isFlipped && place() == 0)
        _ = try await run("In \(appName), scroll the unnamed list")
        let first = place()
        precondition(first > 0, "The unnamed list did not go down from its top")
        _ = try await run("In \(appName), scroll the unnamed list")
        precondition(place() > first, "The unnamed list did not go further down: \(first), then \(place())")
        _ = try await run("In \(appName), scroll the unnamed list back")
        precondition(place() == first, "The unnamed list did not go back up: \(first), now \(place())")
        list.removeFromSuperview()
        try await verifyScroll()
        try await verifyCircle()
    }

    // Several entries of a list are marked together: some lists take all of them at once, and others add one for a click with the Command key held. One that is out of
    // view comes into view for it. A command can stay off until each marked entry was open by itself, as "Forward" does in Outlook.
    func verifySeveral() async throws {
        #if !IN_PROCESS
        return
        #endif
        let menus = NSApp.mainMenu, bar = NSMenu(), own = NSMenuItem(), holder = NSMenuItem(title: "Parcels", action: nil, keyEquivalent: ""), pack = NSMenuItem(title: "Pack Together", action: nil, keyEquivalent: "")
        (own.submenu, holder.submenu) = (NSMenu(title: appName), NSMenu(title: "Parcels"))
        holder.submenu!.autoenablesItems = false
        holder.submenu!.addItem(pack)
        bar.items = [own, holder]
        NSApp.mainMenu = bar
        defer { NSApp.mainMenu = menus }
        final class Turn: NSObject {
            var done = {}
            @objc func go() { done() }
        }
        let packs = Turn(), said = NSTextField(labelWithString: "Nothing packed")
        (pack.target, pack.action) = (packs, #selector(Turn.go))
        window.contentView!.addSubview(said)
        defer { said.removeFromSuperview() }
        for table in [NSTableView(), OneByOne()] {
            let parcels = Entries(40) { row, _ in Parcel(labelWithString: "Parcel \(row + 1)") }, pane = parcels.pane([120], in: table)
            table.allowsMultipleSelection = true
            pane.hasVerticalScroller = true
            pane.setAccessibilityIdentifier("parcels")
            window.contentView!.addSubview(pane)
            var open = Set<Int>()
            parcels.chosen = { [weak table] _ in
                guard let table else { return }
                pack.isEnabled = !table.selectedRowIndexes.isEmpty && table.selectedRowIndexes.allSatisfy(open.contains)
                let alone = table.selectedRowIndexes
                guard alone.count == 1 else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { if table.selectedRowIndexes == alone { open.formUnion(alone) } }
            }
            let seen = try await desktop.observe(Self.target)
            guard let list = try seen.elements.first(where: { try desktop.attribute($0, kAXIdentifierAttribute) as? String == "parcels" }).flatMap({ try desktop.attribute($0, kAXContentsAttribute) as? [AXUIElement] })?.first,
                  let rows = try desktop.attribute(list, kAXRowsAttribute) as? [AXUIElement], rows.count == 40 else { throw MasterError("The list of the parcels was not found") }
            fixtureRows = rows
            func mark(_ places: [Int], adding: Bool = false) async throws -> IndexSet {
                try await desktop.mark(places.map { rows[$0] }, adding: adding, in: seen, unless: desktop.takeovers())
                return table.selectedRowIndexes
            }
            // What was marked before is let go, but for more of the same list.
            table.selectRowIndexes([7], byExtendingSelection: false)
            let first = try await mark([1, 2, 30])
            precondition(first == [1, 2, 30], "Marked \(Array(first))")
            let more = try await mark([33, 12], adding: true)
            precondition(more == [1, 2, 12, 30, 33], "Marked \(Array(more)) in the end")
            _ = try await mark([4, 28])
            precondition(!pack.isEnabled)
            // Both are marked, and so are others beside them.
            table.selectRowIndexes([4, 6, 28, 35], byExtendingSelection: false)
            let only = try await mark([4, 28])
            precondition(only == [4, 28], "Marked \(Array(only)) beside others")
            // A request names them by the lines of the window. One that is marked already offers nothing to press there.
            for also in [[2], []] {
                table.scrollRowToVisible(0)
                table.selectRowIndexes([1, 2, 3], byExtendingSelection: false)
                let look = try await desktop.observe(Self.target), line = { (place: Int) in look.elements.firstIndex { CFEqual($0, rows[place]) }! }
                var decision = AppDecision(kind: "select", index: line(1), value: nil, reply: nil)
                (decision.also, decision.keep) = (also.map(line), false)
                let (_, done) = try await desktop.apply(decision, in: look, visual: false, goal: "", target: Self.target, holding: "", approve: { _ in true })
                precondition(done.changed && table.selectedRowIndexes == IndexSet([1] + also), "Marked \(Array(table.selectedRowIndexes)) and not \([1] + also)")
            }
            _ = try await mark([4, 28])
            let woken = try await desktop.wake([4, 28].map { rows[$0] }, for: "Parcels → Pack Together", in: seen, unless: desktop.takeovers(), progress: { _ in })
            precondition(woken && pack.isEnabled && table.selectedRowIndexes == [4, 28], "The command stayed off, with \(Array(table.selectedRowIndexes)) marked")
            // A request finds them marked by an earlier one, and has to open each of them for the command itself. The app tells of the one out of view too.
            open.removeAll()
            pack.isEnabled = false
            said.stringValue = "Nothing packed"
            packs.done = { [weak table] in said.stringValue = "Packed \(table!.selectedRowIndexes.map { $0 + 1 })" }
            let together = try await desktop.marked(in: desktop.observe(Self.target)).count
            precondition(together == 2, "\(together) entries are marked")
            _ = try await run("In \(appName), pack the marked parcels")
            precondition(said.stringValue == "Packed [5, 29]", said.stringValue)
            fixtureRows = []
            pane.removeFromSuperview()
        }
    }

    // A list is read on below what is in view, and one that loads more once its end is in view until nothing more comes.
    func verifyFurther() async throws {
        // Bob may not read three in a row, nor the last two.
        let kept = [71, 72, 73, 119, 120], name = { (number: Int) in kept.contains(number) ? "Password of parcel \(number)" : "Parcel \(number)" }
        var late = false, silent = Int.max
        let parcels = Entries(40) { row, _ in Parcel(labelWithString: row >= silent ? "" : late && row == 9 ? "Parcel of today" : name(late && row > 9 ? row : row + 1)) }, table = NSTableView(), pane = parcels.pane([120], in: table)
        table.allowsMultipleSelection = true
        pane.hasVerticalScroller = true
        pane.contentView.postsBoundsChangedNotifications = true
        window.contentView!.addSubview(pane)
        let loading = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: pane.contentView, queue: .main) { _ in
            MainActor.assumeIsolated {
                guard parcels.count < 120, pane.contentView.bounds.maxY > table.frame.maxY - 4 else { return }
                parcels.count += 40
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { table.noteNumberOfRowsChanged() }
            }
        }
        defer {
            NotificationCenter.default.removeObserver(loading)
            pane.removeFromSuperview()
        }
        var seen = try await desktop.observe(Self.target), reads = 0
        let ours = { (control: AppControl) in control.role == "AXRow" && control.label.hasPrefix("Parcel") }
        let list = seen.controls.first(where: ours)?.list
        precondition(seen.controls.filter(ours).count < 10 && seen.controls.contains { $0.label == AppControl.moreEntries && $0.list == list && list != nil },
                     "The list has no note of its own: \(seen.controls.filter(ours).count) entries of list \(list ?? -1), notes of \(seen.controls.filter { $0.label == AppControl.moreEntries }.map { $0.list ?? -1 }), \(seen.controls.count) controls")
        while let last = seen.controls.lastIndex(where: ours), let next = try await desktop.further(below: last, in: seen, of: Self.target) { (seen, reads) = (next, reads + 1) }
        let named = seen.controls.filter(ours)
        precondition(named.map(\.label) == (1...120).filter { !kept.contains($0) }.map(name) && named.allSatisfy { $0.list == list && $0.actions.contains("select") }, "Read \(named.count) entries in \(reads) goes")
        precondition(!seen.controls.contains { $0.label.hasPrefix("Password") }, "A protected entry is listed")
        precondition(reads == 3, "It took \(reads) goes")
        // One more came in between, and the list is read once more from its top.
        (late, parcels.count) = (true, 121)
        table.reloadData()
        let now = try await desktop.observe(Self.target)
        guard let last = now.controls.lastIndex(where: ours), let again = try await desktop.further(below: last, in: now, of: Self.target, again: 60) else { preconditionFailure("The list was not read again") }
        let all = again.controls.filter(ours).map(\.label)
        precondition(all == (1...9).map(name) + ["Parcel of today"] + (10...59).map(name), "Read again: \(all.count) entries, \(all.prefix(12))")
        precondition(again.controls.count == again.elements.count && again.controls.filter { $0.role != "AXRow" } == now.controls.filter { $0.role != "AXRow" }, "Something else is listed now")
        // The end of a list that is still filling says nothing yet. It is waited for, and when it stays silent the list is one to go through page by page.
        table.scrollRowToVisible(0)
        let shown = table.rows(in: table.visibleRect).length
        (late, silent, parcels.count) = (false, shown, shown + 2)
        table.reloadData()
        let filling = try await desktop.observe(Self.target)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { (silent = .max, table.reloadData()) }
        guard let end = filling.controls.lastIndex(where: ours), let filled = try await desktop.further(below: end, in: filling, of: Self.target) else { preconditionFailure("The list was not waited for") }
        precondition(filled.controls.filter(ours).map(\.label) == (1...shown + 2).map(name), "Read \(filled.controls.filter(ours).count) of \(shown + 2) entries")
        silent = shown
        table.reloadData()
        let still = try await desktop.observe(Self.target)
        do {
            _ = try await desktop.further(below: still.controls.lastIndex(where: ours)!, in: still, of: Self.target)
            preconditionFailure("A silent list was taken for its end")
        } catch let failed as MasterError { precondition(failed.recoverable, failed.message) }
    }

    // A press that always leads back to the same view is made once. The model hears so when it chooses the press again, and at the third time the person does.
    @objc func lookForNews() {
        looks += 1
        news.stringValue = "Looking…"
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.news.stringValue = "No news" }
    }
    func verifyCircle() async throws {
        let button = NSButton(title: "Look again", target: self, action: #selector(lookForNews))
        button.frame = NSRect(x: 330, y: 60, width: 150, height: 28)
        news.frame = NSRect(x: 330, y: 100, width: 150, height: 28)
        for view in [button, news] as [NSView] { window.contentView!.addSubview(view) }
        do {
            _ = try await run("In \(appName), find out what is new")
            throw MasterError("Bob did not notice that it went in a circle")
        } catch let error as MasterError {
            precondition(error.message.hasPrefix("I keep coming back to the same place after “Look again”"), error.message)
        }
        precondition(looks == 1, "Bob pressed “Look again” \(looks) times")
        button.removeFromSuperview()
        news.removeFromSuperview()
    }

    // The spoken command goes one page or a bit and knows where it ends: by its bar in a pane that holds one piece, by the wheel in one that lists its lines.
    func verifyScroll() async throws {
        final class Lines: NSView {
            var whole = false
            override var isFlipped: Bool { true }
            override func isAccessibilityElement() -> Bool { whole }
            override func accessibilityRole() -> NSAccessibility.Role? { .group }
        }
        // Word says of its own bar that it is off, and takes it all the same.
        final class Bar: NSScroller {
            override func accessibilityAttributeValue(_ attribute: NSAccessibility.Attribute) -> Any? { attribute == .enabled ? false : super.accessibilityAttributeValue(attribute) }
        }
        for whole in [false, true] {
            let pane = NSScrollView(frame: NSRect(x: 330, y: 40, width: 150, height: 90)), lines = Lines(frame: NSRect(x: 0, y: 0, width: 130, height: 2000))
            lines.whole = whole
            for index in 0..<100 {
                let line = NSTextField(labelWithString: "Line \(index)")
                line.frame = NSRect(x: 0, y: index * 20, width: 120, height: 18)
                lines.addSubview(line)
            }
            pane.hasVerticalScroller = true
            if whole { pane.verticalScroller = Bar() }
            pane.documentView = lines
            window.contentView!.addSubview(pane)
            let end = lines.frame.height - pane.contentView.bounds.height
            for (way, pages, stands) in [("down", 1, 60...120), ("down", 2, 200...300), ("up", 1, 120...220), ("bit", 1, 150...250), ("bottom", 1, end...end), ("down", 1, end...end), ("top", 1, 0...0), ("up", 1, 0...0)] as [(String, Int, ClosedRange<CGFloat>)] {
                var step = Step(kind: "scroll", target: Bundle.main.bundleIdentifier!, control: nil, value: way == "bit" ? "down" : way, ifMissing: nil)
                if way == "bit" { step.by = "bit" } else { step.limit = pages }
                let before = pane.documentVisibleRect.minY, reply = try await desktop.execute(step) { _ in true }, now = pane.documentVisibleRect.minY
                precondition(stands.contains(now), "Scrolling \(way) from \(before) ended at \(now): \(reply)")
                precondition(reply.contains("already") == (now == before), "Scrolling \(way) from \(before) to \(now) said: \(reply)")
            }
            pane.removeFromSuperview()
        }
        // In a mail app the list at the side has the keyboard, and what the person reads is the letter beside it. Who means the list says so.
        let letters = Entries(40) { row, _ in NSTextField(labelWithString: "Letter \(row)") }, table = NSTableView(), list = letters.pane([50], in: table)
        let letter = NSScrollView(frame: NSRect(x: 396, y: 40, width: 84, height: 90)), text = Lines(frame: NSRect(x: 0, y: 0, width: 70, height: 2000))
        text.whole = true
        letter.documentView = text
        list.frame = NSRect(x: 330, y: 40, width: 62, height: 90)
        for pane in [list, letter] {
            pane.hasVerticalScroller = true
            window.contentView!.addSubview(pane)
        }
        window.makeFirstResponder(table)
        for (named, moves) in [(nil, letter), ("list", list)] as [(String?, NSScrollView)] {
            let before = [list, letter].map(\.documentVisibleRect.minY)
            _ = try await desktop.execute(Step(kind: "scroll", target: Bundle.main.bundleIdentifier!, control: named, value: "down", ifMissing: nil)) { _ in true }
            let went = zip([list, letter], before).filter { $0.documentVisibleRect.minY != $1 }.map(\.0)
            precondition(went == [moves], "Scrolling the \(named ?? "letter") moved \(went.count) parts, the list \(went.contains(list))")
        }
        for pane in [list, letter] { pane.removeFromSuperview() }
    }

    // A clock that goes on beside a button is no reason to look again before the press.
    @objc func stopClock() { status.stringValue = "Stopped" }
    func verifyClock() async throws {
        let stop = NSButton(title: "Stop", target: self, action: #selector(stopClock)), clock = NSTextField(labelWithString: "0:00")
        stop.frame = NSRect(x: 330, y: 60, width: 150, height: 28)
        clock.frame = NSRect(x: 330, y: 100, width: 150, height: 28)
        for view in [stop, clock] as [NSView] { window.contentView!.addSubview(view) }
        var ticks = 0
        let ticking = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
            MainActor.assumeIsolated {
                ticks += 1
                clock.stringValue = "\(ticks / 60):" + String(format: "%02d", ticks % 60)
            }
        }
        _ = try await run("In \(appName), stop the clock")
        ticking.invalidate()
        precondition(status.stringValue == "Stopped")
        stop.removeFromSuperview()
        clock.removeFromSuperview()
    }

    // An app that draws its window itself is worked in by its picture, with several moves at a time. A place counts while it still shows what the
    // model saw there.
    func verifyPainted() async throws {
        let board = Painted(frame: window.contentView!.bounds), others = window.contentView!.subviews
        for view in others { view.isHidden = true }
        window.contentView!.addSubview(board)
        desktop.pictures = true
        _ = try await run("In \(appName), cut the board at 0.2")
        precondition(board.depth == "0.2" && board.cuts == 1 && board.pressed == 5, "The board: \(board.depth), \(board.cuts) cuts after \(board.pressed) clicks")
        // With a command for ⌘A in the menus, that key would mark every shape and leave the field as it is.
        let menus = NSApp.mainMenu, bar = NSMenu(), own = NSMenuItem(), edit = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        (own.submenu, edit.submenu) = (NSMenu(title: appName), NSMenu(title: "Edit"))
        edit.submenu!.addItem(NSMenuItem(title: "Select All", action: nil, keyEquivalent: "a"))
        [own, edit].forEach(bar.addItem)
        NSApp.mainMenu = bar
        (board.plain, board.depth, board.cuts) = (false, "0.1", 0)
        board.needsDisplay = true
        _ = try await run("In \(appName), cut the board at 0.2")
        precondition(board.depth == "0.2" && board.cuts == 1 && !board.marked, "The second board: \(board.depth), \(board.cuts) cuts, marked \(board.marked)")
        NSApp.mainMenu = menus
        _ = try await run("In \(appName), turn the board")
        precondition(board.turned == 200 && board.added == 1 && !board.shift && board.depth == "0.2", "Turned by \(board.turned), \(board.added) added, Shift held \(board.shift), \(board.depth)")
        board.cuts = 0
        board.needsDisplay = true
        _ = try await run("In \(appName), round the edges")
        precondition(board.edges == "Round" && board.cuts == 0, "The edges: \(board.edges) and \(board.cuts) cuts")
        // What cannot be taken back is asked about first.
        var asked: [String] = []
        let pressed = board.pressed
        do {
            _ = try await run("In \(appName), throw the board away", approve: { step in
                guard step.irreversible == true else { return true }
                asked.append(step.control ?? "")
                return false
            })
            throw MasterError("Thrown away without a yes")
        } catch is CancellationError {}
        precondition(asked == ["Place · the board"] && board.pressed == pressed, "Asked \(asked), then \(board.pressed - pressed) clicks")
        // So is a button that says so itself, whatever the model calls it.
        do {
            _ = try await run("In \(appName), tidy the board", approve: { step in
                asked.append(step.control ?? "")
                return step.approvalFamily == nil
            })
            throw MasterError("Pressed without a yes")
        } catch is CancellationError {}
        precondition(asked.last == "Place · Delete" && board.pressed == pressed, "Asked \(asked), then \(board.pressed - pressed) clicks")
        // A box can name its text and a tick, and not one of its buttons. It is read from the picture too.
        let question = NSTextField(wrappingLabelWithString: "Would you like to keep the board before you go on?"), tick = NSButton(checkboxWithTitle: "Remember my choice.", target: nil, action: nil)
        question.frame = NSRect(x: 270, y: 44, width: 220, height: 104)
        tick.frame = NSRect(x: 270, y: 20, width: 200, height: 22)
        for view in [question, tick] as [NSView] { window.contentView!.addSubview(view) }
        asked = []
        do {
            _ = try await run("In \(appName), tidy the board", approve: { step in
                asked.append(step.control ?? "")
                return step.approvalFamily == nil
            })
            throw MasterError("Pressed without a yes")
        } catch is CancellationError {}
        precondition(asked.last == "Place · Delete", "In a box with one tick: \(asked)")
        desktop.pictures = false
        for view in [question, tick, board] as [NSView] { view.removeFromSuperview() }
        for view in others { view.isHidden = false }
    }

    // A slider goes to the number it was given in one action, and to its end when the number lies beyond it.
    func verifySliders() async throws {
        let dial = Dial(frame: NSRect(x: 330, y: 60, width: 150, height: 28)), volume = NSSlider(value: 30, minValue: 0, maxValue: 100, target: nil, action: nil)
        let name = NSTextField(labelWithString: "Volume")
        name.frame = NSRect(x: 330, y: 100, width: 60, height: 22)
        volume.frame = NSRect(x: 395, y: 100, width: 90, height: 22)
        for view in [dial, name, volume] as [NSView] { window.contentView!.addSubview(view) }
        _ = try await run("In \(appName), leave after ten")
        precondition(dial.hour == 10 && dial.steps == 4 && volume.doubleValue == 12, "The sliders stand at \(dial.hour) after \(dial.steps) steps and at \(volume.doubleValue)")
        _ = try await run("In \(appName), leave as late as it goes")
        precondition(dial.hour == 24, "The slider stands at \(dial.hour)")
        for view in [dial, name, volume] as [NSView] { view.removeFromSuperview() }
    }

    // Dictated words go into the fields of a message while they are said: what the first ones brought gives way to more of them, and what
    // the person wrote stays.
    func verifyDictation() async throws {
        let to = NSTextField(string: ""), subject = NSTextField(string: ""), small = NSTextView(frame: NSRect(x: 330, y: 150, width: 150, height: 14))
        for (index, (field, name)) in [(to, "To"), (subject, "Subject")].enumerated() {
            field.placeholderString = name
            field.frame = NSRect(x: 330, y: 200 + index * 24, width: 150, height: 22)
        }
        small.setAccessibilityTitle("Remark")
        for view in [to, subject, small] as [NSView] { window.contentView!.addSubview(view) }
        // The words of one request, as they come in while the person speaks.
        func say(_ field: String, _ words: String...) async throws -> String {
            let request = NSObject()
            var line = ""
            for value in words {
                desktop.dictation.follow(request)
                line = try await desktop.execute(Step(kind: "dictate", target: Self.target, control: field, value: value, ifMissing: nil)) { _ in false }
            }
            return line
        }
        let signature = "\n\n--\nMira", keysOnly = BusyEditor(), onPage = PageEditor()
        // This one loses no key.
        keysOnly.keys = 3
        for (name, body) in [("a plain editor", NSTextView()), ("one that keeps it selected", KeptSelection()), ("one that takes only keys", keysOnly),
                             ("one of a web page", onPage)] as [(String, NSTextView)] {
            // Line breaks that are typed stand there as line separators.
            var held: String { body.string.replacingOccurrences(of: "\u{2028}", with: "\n") }
            body.frame = NSRect(x: 330, y: 20, width: 150, height: 120)
            body.isRichText = false
            body.string = signature
            window.contentView!.addSubview(body)
            subject.stringValue = ""
            desktop.dictation.forget()
            let line = try await say("subject", "Lunch", "Lunch on Friday")
            precondition(line == "Subject: Lunch on Friday" && subject.stringValue == "Lunch on Friday", "\(name): the subject is “\(subject.stringValue)”, \(line)")
            let began = Date()
            _ = try await say("text", "Hi Dana, I would like", "Hi Dana, I would like to know where", "Hi Dana, I would like to know what you think.")
            let took = Date().timeIntervalSince(began)
            precondition(held == "Hi Dana, I would like to know what you think." + signature && took < 4, "\(name): “\(held)” after \(took) s")
            print("Dictated into \(name): three times in \(Int(took * 1000)) ms")
            precondition(body.selectedRange() == NSRange(location: 45, length: 0), "\(name): the next key goes to \(body.selectedRange())")
            // The next request goes on there, in the same line or in a new one.
            _ = try await say("text", "Are you", "Are you coming?")
            _ = try await say("text", "\n\nSee you there.")
            let text = "Hi Dana, I would like to know what you think. Are you coming?\n\nSee you there."
            precondition(held == text + signature, "\(name): “\(held)”")
            let going = desktop.dictation.going(on: desktop, in: Self.target)
            precondition(going.field == "text" && going.text == text, "\(name): the next words go on after \(going)")
            // Words that turned out to be something else go out again.
            _ = try await say("text", "Make it a bit", "")
            precondition(held == text + signature, "\(name): words taken back left “\(held)”")
            // Once the person changed the text, the words go to their caret.
            body.string = "Dear Dana,\n" + signature
            body.setSelectedRange(NSRange(location: 11, length: 0))
            precondition(desktop.dictation.going(on: desktop, in: Self.target).field == nil, "\(name): the text is the person's")
            _ = try await say("text", "\n\nThe boat is", "\n\nThe boat is red.")
            precondition(held == "Dear Dana,\n\nThe boat is red." + signature, "\(name): after a change “\(held)”")
            body.removeFromSuperview()
        }
        precondition(onPage.asked == 0, "The editor of a web page was asked \(onPage.asked) times for what it never does")
        // It ends with a line break of its own, and no caret goes behind that. An empty one loses it with the first words.
        for (text, whole) in [("Dear Dana,\n", "Dear Dana, The boat is red.\n"), ("\n", "The boat is red.\n")] {
            onPage.string = text
            window.contentView!.addSubview(onPage)
            window.makeFirstResponder(subject)
            desktop.dictation.forget()
            _ = try await say("text", "The boat", "The boat is red.")
            precondition(onPage.string == whole && onPage.selectedRange() == NSRange(location: whole.utf16.count - 1, length: 0),
                         "A web page's editor holds “\(onPage.string)”, and the next key goes to \(onPage.selectedRange())")
            onPage.removeFromSuperview()
        }
        // An address is typed, once.
        _ = try await say("to", "dana@boats.example")
        precondition(to.stringValue == "dana@boats.example", "The message goes to “\(to.stringValue)”")
        do {
            _ = try await say("location", "The harbour")
            throw CancellationError()
        } catch let missing as FlowUnavailable { precondition(missing.why.contains("location"), missing.why) }
        for view in [to, subject, small] as [NSView] { view.removeFromSuperview() }
        try await verifyNewMessage()
        try await verifyOwnText()
    }

    // A text Bob wrote or wrote down earlier in the call is changed in its place. What the person added stays, and a text they changed is theirs.
    func verifyOwnText() async throws {
        let script = URL(fileURLWithPath: bridge.dataDirectory).appendingPathComponent("own.mjs")
        try #"""
        import { createInterface } from "node:readline";
        const config = { voice: "", language: "en-US", shortcuts: { show: "", mute: "", kill: "" }, allowAllApps: true, allowedApps: [], speak: false, readInbox: false };
        for await (const line of createInterface({ input: process.stdin })) {
          const { req, payload } = JSON.parse(line);
          if (payload?.op === "config") console.log("BOB_MASTER " + req + " " + JSON.stringify({ config }));
          if (!payload?.interaction) continue;
          const { controls, completed, written, goal, plannerKey } = payload.interaction;
          config.plannerKey = plannerKey;
          const index = controls.findIndex(control => control.role === "AXTextArea");
          const decision = goal === "write a list" ? completed.length ? { kind: "done", reply: "Written." } : { kind: "set", index, value: "Milk\nEggs" }
            : written === undefined ? { kind: "blocked", reply: "This text is not mine." } : completed.length ? { kind: "done", reply: "Changed, and more." }
            : { kind: "rewrite", value: written + " and bread", ...(goal.endsWith("bold") ? {} : { reply: "The text is changed." }) };
          console.log("BOB_MASTER " + req + " " + JSON.stringify({ decision }));
        }
        """#.write(to: script, atomically: true, encoding: .utf8)
        let helper = MasterBridge(node: bridge.node, script: script.path, dataDirectory: bridge.dataDirectory), config = try await bridge.request(.init(op: "config")).config
        let list = NSTextView(frame: NSRect(x: 330, y: 20, width: 150, height: 120))
        list.isRichText = false
        window.contentView!.addSubview(list)
        desktop.dictation.forget()
        func ask(_ goal: String) async throws -> String {
            let step = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: goal)
            do { return try await desktop.operate(step, config: config, history: [], bridge: helper, approve: { _ in true }, progress: { print($0) }).0 }
            catch let failed as MasterError { return failed.message }
        }
        func expect(_ got: String, _ reply: String, _ text: String) {
            precondition(got == reply && list.string == text, "“\(got)”, and the list says “\(list.string)”")
        }
        expect(try await ask("write a list"), "Written.", "Milk\nEggs")
        list.string += "\nButter"
        expect(try await ask("write a list\nThe person then said: add bread"), "The text is changed.", "Milk\nEggs and bread\nButter")
        // Something is left to do after it.
        expect(try await ask("add bread and make it bold"), "Changed, and more.", "Milk\nEggs and bread and bread\nButter")
        list.string = "Milk\nEggs, bread and butter"
        expect(try await ask("make it shorter"), "This text is not mine.", list.string)
        // Dictated words, and more of them once their text was changed.
        list.string = ""
        func dictate(_ words: String) async throws {
            desktop.dictation.follow(NSObject())
            _ = try await desktop.execute(Step(kind: "dictate", target: Self.target, control: "text", value: words, ifMissing: nil)) { _ in false }
        }
        try await dictate("Two eggs")
        expect(try await ask("add bread"), "The text is changed.", "Two eggs and bread")
        try await dictate("for Dana.")
        precondition(list.string == "Two eggs and bread for Dana.", "After the change the words went to “\(list.string)”")
        desktop.dictation.forget()
        expect(try await ask("make it shorter"), "This text is not mine.", "Two eggs and bread for Dana.")
        // What they dictate after a text of Bob's is one text with it.
        list.string = ""
        expect(try await ask("write a list"), "Written.", "Milk\nEggs")
        try await dictate("\nButter")
        expect(try await ask("add bread"), "The text is changed.", "Milk\nEggs\nButter and bread")
        try await dictate("for Dana.")
        precondition(list.string == "Milk\nEggs\nButter and bread for Dana.", "After the change of both the words went to “\(list.string)”")
        list.removeFromSuperview()
    }

    // The window the person is in from now on.
    func bring(_ other: NSWindow) {
        fixtureWindow = other
        #if IN_PROCESS
        other.orderFront(nil)
        #else
        other.makeKeyAndOrderFront(nil)
        #endif
    }

    // A new message takes a moment to come up. Until then its words wait: the one in front is another message.
    func verifyNewMessage() async throws {
        func message(in window: NSWindow, _ text: String) -> (NSTextField, NSTextView) {
            let subject = NSTextField(string: ""), body = NSTextView(frame: NSRect(x: 330, y: 20, width: 150, height: 120))
            subject.placeholderString = "Subject"
            subject.frame = NSRect(x: 330, y: 200, width: 150, height: 22)
            body.string = text
            for view in [subject, body] as [NSView] { window.contentView!.addSubview(view) }
            window.makeFirstResponder(body)
            return (subject, body)
        }
        func write(_ field: String, _ words: String) async throws {
            _ = try await desktop.execute(Step(kind: "dictate", target: Self.target, control: field, value: words, ifMissing: nil)) { _ in false }
        }
        let (subject, body) = message(in: window, "Dear Ann"), letter = NSWindow(contentRect: window.frame, styleMask: [.titled], backing: .buffered, defer: false)
        letter.isReleasedWhenClosed = false
        let (newSubject, newBody) = message(in: letter, "")
        desktop.dictation.forget()
        desktop.opensOver(Self.target)
        Task {
            try await Task.sleep(for: .milliseconds(700))
            bring(letter)
        }
        try await write("subject", "Lunch")
        try await write("text", "We land at nine.")
        precondition(newSubject.stringValue == "Lunch" && newBody.string == "We land at nine.", "The new message holds “\(newSubject.stringValue)” and “\(newBody.string)”")
        precondition(subject.stringValue.isEmpty && body.string == "Dear Ann", "The message before it became “\(subject.stringValue)”, “\(body.string)”")
        letter.close()
        bring(window)
        // Some apps show the new text where the old one was, in the same field.
        window.makeFirstResponder(body)
        desktop.opensOver(Self.target)
        Task {
            try await Task.sleep(for: .milliseconds(400))
            body.string = ""
        }
        try await write("text", "Milk and eggs")
        precondition(body.string == "Milk and eggs", "The new text is “\(body.string)”")
        for view in [subject, body] as [NSView] { view.removeFromSuperview() }
    }

    func verifyLatePress() async throws {
        let late = LateButton(frame: NSRect(x: 330, y: 190, width: 150, height: 30))
        window.contentView!.addSubview(late)
        _ = try await run("In \(appName), start a draft")
        precondition(late.opened)
        late.removeFromSuperview()
    }

    @objc func dropPlan(_ button: NSButton) {
        guard let box = button.window, let plan = box.sheetParent else { return }
        plan.endSheet(box)
        plan.close()
        bring(window)
        // An app that quits goes on to the next one.
        guard let next = nextPlan else { return }
        nextPlan = nil
        Task { @MainActor in
            try await Task.sleep(for: .milliseconds(400))
            self.ask(about: next)
        }
    }

    // A window with a box that asks whether to keep it.
    @discardableResult func ask(about title: String) -> NSWindow {
        let plan = NSWindow(contentRect: window.frame, styleMask: [.titled], backing: .buffered, defer: false)
        let box = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 330, height: 120), styleMask: .titled, backing: .buffered, defer: false)
        let hint = NSTextField(labelWithString: "Need help?"), asks = NSTextField(labelWithString: "Do you want to keep “\(title)”?"), name = NSTextField(string: "Untitled")
        let answers = ["Delete", "Cancel", "Save"].map { NSButton(title: $0, target: self, action: #selector(dropPlan)) }
        plan.isReleasedWhenClosed = false
        plan.title = title
        name.placeholderString = "Name"
        answers[2].keyEquivalent = "\r"
        for (n, view) in ([hint, asks, name] as [NSView]).enumerated() { view.frame = NSRect(x: 10, y: 90 - n * 25, width: 260, height: 22) }
        for (n, view) in answers.enumerated() { view.frame = NSRect(x: 10 + n * 100, y: 5, width: 90, height: 30) }
        for view in [hint, asks, name] + answers as [NSView] { box.contentView!.addSubview(view) }
        bring(plan)
        plan.beginSheet(box, completionHandler: { _ in box.orderOut(nil) })
        return plan
    }

    // "Delete" in the box of a second window closes that window too. The next look has to say so: a model that did not hear it closed the window behind.
    func verifyAnswer() async throws {
        let plan = ask(about: "Plan of the week")
        try await Task.sleep(for: .milliseconds(300))
        // "Save" takes the name in the field. The other answers can be given as they are.
        let seen = try await desktop.observe(Self.target), asked = try desktop.question(in: seen)
        let read = asked.map { asked in ([asked.question] + asked.answers + [asked.fills].compactMap { $0 }).map { seen.controls[$0].label.components(separatedBy: " → ").last! } }
        precondition(read == ["Do you want to keep “Plan of the week”?", "Delete", "Cancel", "Save", "Save"], "The box reads \(read ?? [])")
        // What the answer closed is what the person hears, and not what the planner called done.
        _ = try await run("In \(appName), drop the plan", told: "Closed “Plan of the week”.")
        precondition(fixtureWindow === window && !plan.isVisible, "The plan is still open")
        // The planner gets the question about the next one, which comes up a moment later.
        ask(about: "Plan of the week")
        nextPlan = "Plan of the month"
        try await Task.sleep(for: .milliseconds(300))
        _ = try await run("In \(appName), quit and drop the plans", told: "Closed “Plan of the week”.")
        guard let box = shownWindow, let month = box.sheetParent else { throw MasterError("The next plan is not open") }
        month.endSheet(box)
        month.close()
        bring(window)
    }

    @objc func findParcels(_ button: NSButton) {
        button.title = "Looking…"
        whilePictured = { [self] in
            button.window?.close()
            bring(window)
        }
    }

    // A small window can close only once its search has begun, while Bob is getting ready for the next decision. The work goes on in what is there then.
    func verifyLateClose() async throws {
        let finder = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 260, height: 80), styleMask: [.titled], backing: .buffered, defer: false)
        let find = NSButton(title: "Find", target: self, action: #selector(findParcels))
        finder.isReleasedWhenClosed = false
        finder.title = "Find parcels"
        find.frame = NSRect(x: 20, y: 20, width: 120, height: 30)
        finder.contentView!.addSubview(find)
        bring(finder)
        desktop.pictures = true
        _ = try await run("In \(appName), find the parcels")
        desktop.pictures = false
        precondition(fixtureWindow === window && !finder.isVisible, "The small window is still open")
    }

    // Bob learns an app he has never seen, in an empty page of its own, and goes to what stands behind its panels at once after that.
    func verifyTour() async throws {
        let mine = Paper("Plan of the garden"), menus = NSApp.mainMenu, bar = NSMenu()
        var papers = [mine], wrong: [String] = [], answers: [String] = []
        // A box of the app: what it says, what stands in it, and its buttons. Return presses the last one.
        func box(_ words: String, _ parts: [NSView] = [], in page: NSWindow?, _ buttons: [(String, () -> Void)]) {
            let box = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 420, height: 200), styleMask: .titled, backing: .buffered, defer: false), text = NSTextField(labelWithString: words)
            (box.isReleasedWhenClosed, box.alphaValue, text.frame) = (false, 0, NSRect(x: 20, y: 150, width: 380, height: 22))
            let row = buttons.enumerated().map { index, button in
                let command = Command(button.0) { box.sheetParent?.endSheet(box); box.parent?.removeChildWindow(box); box.close(); button.1() }
                let made = NSButton(title: button.0, target: command, action: command.action)
                (made.cell!.representedObject, made.frame) = (command, NSRect(x: 20 + CGFloat(index) * 110, y: 10, width: 100, height: 30))
                made.keyEquivalent = button.0 == "Cancel" ? "\u{1b}" : index == buttons.count - 1 ? "\r" : ""
                return made
            }
            for part in [text] + parts + row { box.contentView!.addSubview(part) }
            if let page { page.beginSheet(box) } else { mine.window.addChildWindow(box, ordered: .above); bring(box) }
        }
        // The app asks first what kind of page it is to be, and before one with something in it closes whether to keep it.
        func newPage() {
            let page = Paper("Untitled")
            func closed() { page.window.close(); bring(mine.window) }
            page.asks = { [unowned page] in
                guard !page.changes.isEmpty else { self.bring(mine.window); return false }
                box("Do you want to keep the new page “Untitled”?", in: page.window, ["Delete", "Cancel", "Save"].map { answer in
                    (answer, { answers.append(answer); if answer != "Cancel" { closed() } })
                })
                return true
            }
            box("Kind of page", in: nil, [("Cancel", { self.bring(mine.window) }), ("Create", {
                papers.append(page)
                mine.window.addChildWindow(page.window, ordered: .above)
                self.bring(page.window)
            })])
        }
        func menu(_ title: String, _ commands: [Command]) -> NSMenuItem {
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: ""), menu = NSMenu(title: title)
            menu.autoenablesItems = false
            commands.forEach(menu.addItem)
            holder.submenu = menu
            return holder
        }
        let last = { papers.last { $0.window.isVisible }! }
        // Its view can show a ruler, with a check mark at the command then. The grid is on already.
        let unit = mine.list("Ruler unit", ["Inches", "Points"], y: 60), grid = Command("Show Grid") { wrong.append("Show Grid") }
        var ruler: Command!, turned = 0
        ruler = Command("Show Ruler") {
            (ruler.state, turned) = (ruler.state == .on ? .off : .on, turned + 1)
            if ruler.state == .on { last().window.contentView!.addSubview(unit) } else { unit.removeFromSuperview() }
        }
        grid.state = .on
        // What macOS puts there itself, and the help of the app, are none of Bob's business.
        let passwords = Command("Passwords…") { wrong.append("Passwords") }
        passwords.action = #selector(Command._handleInsertFromPasswordsCommand)
        let services = Command("Services") {}
        services.submenu = NSMenu(title: "Services")
        services.submenu!.addItem(Command("Services Settings…") { wrong.append("Services Settings…") })
        bar.items = [menu(appName, [Command("Show All") { wrong.append("Show All") }, services]), menu("View", [ruler, grid, passwords]), menu("File", [Command("New Page", newPage), Command("Page Setup…") {
            box("Page setup", [last().list("Paper size", ["A4", "A5"], y: 100)], in: last().window, [("Cancel", {}), ("OK", { wrong.append("OK") })])
        }] + ["Save…", "Print…"].map { name in Command(name) { wrong.append(name) } }),
            menu("Insert", [Command("Table") { last().putTable() }, Command("Page Number") { wrong.append("Page Number") }]),
            menu("Help", [Command("Release Notes…") { wrong.append("Release Notes") }])]
        NSApp.mainMenu = bar
        bring(mine.window)
        var taken = 0
        desktop.takeovers = { taken }
        defer { (NSApp.mainMenu, desktop.takeovers) = (menus, { 0 }) }
        let config = try await bridge.request(.init(op: "config")).config
        func learn(_ progress: @escaping (String) -> Void = { _ in }) async throws -> String {
            let said = try await Tour.run(Self.target, on: desktop, config: config, bridge: bridge, progress: progress)
            precondition(fixtureWindow === mine.window && mine.window.attachedSheet == nil && mine.changes.isEmpty && wrong.isEmpty, "The person's page after a tour: \(mine.changes), pressed as well: \(wrong)")
            precondition(!papers.last!.window.isVisible, "Bob's own page is still open")
            return said
        }
        // Where the person takes the mouse he puts away what is his and stops.
        var steps: [String] = []
        _ = try await learn { steps.append($0); if $0.hasSuffix("· Format") { taken += 1 } }
        precondition(steps.last?.hasSuffix("· Format") == true && papers.count == 2 && answers.isEmpty, "After the person took over: \(steps), \(answers)")
        // So he does where the person stops him, also when the decision model gives no answer at first to what the app asks about his page.
        var stopped: Task<String, Error>?
        stopped = Task { try await learn { steps.append($0); if $0.hasSuffix("· Insert → Table") { stopped?.cancel() } } }
        var said = try await stopped!.value
        precondition(steps.last?.hasSuffix("· Insert → Table") == true && papers.count == 3 && papers[2].changes == ["Table"] && answers == ["Cancel", "Delete"], "After a stop: \(steps.last ?? ""), \(answers), \(said)")
        precondition(said.hasPrefix("I know my way around ") && !said.contains("still open"), said)
        answers = []
        said = try await learn()
        precondition(papers.count == 4 && papers[3].changes == ["Table"] && answers == ["Delete"], "\(said) In Bob's own page: \(papers.last!.changes), \(answers)")
        precondition(turned == 2 && ruler.state == .off && unit.superview == nil, "The ruler was turned \(turned) times")
        // What is behind the panel is offered by its name, and Bob goes there by himself.
        let work = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "set the page in two columns")
        var works: [PlaceWork] = []
        let (reply, learned) = try await desktop.operate(work, config: config, history: [], bridge: bridge, approve: { _ in true }, worked: { works = $0 }, progress: { print($0) })
        precondition(reply == "Verified" && mine.changes == ["Columns Two"], "\(reply) Changed: \(mine.changes)")
        precondition(learned.route?.map(\.label) == ["Format", "Text", "Columns", "Two"], "The way to it: \(learned.route?.map(\.label) ?? [])")
        precondition(works.first?.tried.map(\.label) == ["Columns", "Two"], "What was tried: \(works)")
        // A request that names such a place needs no planner.
        func go(_ way: [(String, String)], press: Bool) async throws -> String {
            try await desktop.execute(Step(kind: "menu", target: Self.target, control: way.map(\.1).joined(separator: " → "), value: nil, ifMissing: nil,
                                           way: Way(parts: way.map { .init(role: $0, label: $1) }, press: press))) { _ in true }
        }
        let panel = ("AXButton", "Format"), text = ("AXRadioButton", "Text")
        var went = try await go([panel, ("AXRadioButton", "Style")], press: true)
        precondition(went.hasPrefix("Chose Style in "), went)
        went = try await go([panel, text, ("AXTextField", "Indent")], press: false)
        precondition(went.hasPrefix("Went to Indent in "), went)
        do {
            went = try await go([panel, ("AXRadioButton", "Table"), ("AXPopUpButton", "Rows")], press: true)
            preconditionFailure("A page without a table: \(went)")
        } catch is FlowUnavailable {}
        // What is chosen in a box counts only with its OK, which is left to the work in the window.
        do {
            went = try await go([("AXMenuItem", "File → Page Setup…"), ("AXPopUpButton", "Paper size"), ("AXMenuItem", "A5")], press: true)
            preconditionFailure("The box still waits for its OK: \(went)")
        } catch let open as FlowUnavailable { precondition(open.reached && mine.window.attachedSheet != nil, open.why) }
        mine.window.endSheet(mine.window.attachedSheet!)
        mine.window.close()
        bring(window)
    }

    func verifyBusyApp() async throws {
        let busy = BusyButton(frame: NSRect(x: 330, y: 190, width: 150, height: 30))
        window.contentView!.addSubview(busy)
        _ = try await run("In \(appName), start a report")
        precondition(busy.pressed)
        busy.removeFromSuperview()
    }

    // The week of a calendar beside a small month: a page of days that are switched off, two buttons with one name for two
    // places, and meetings that go by a name around them.
    func verifyWeek() async throws {
        let content = window.contentView!, shown = NSTextField(labelWithString: "This week"), days = NSView(), side = NSView()
        for day in 1...35 {
            let button = NSButton(title: "\(day)", target: nil, action: nil)
            button.isEnabled = false
            days.addSubview(button)
        }
        var pressed: [String] = []
        final class Turn: NSObject {
            var done = {}
            @objc func go() { done() }
        }
        let turns = [("Next week", NSRect(x: 0, y: 200, width: 70, height: 24)), ("Next Week, pressed", NSRect(x: 330, y: 200, width: 120, height: 24))].map { name, frame in
            let turn = Turn(), button = NSButton(title: name, target: turn, action: #selector(Turn.go))
            button.frame = frame
            turn.done = { pressed.append(name); shown.stringValue = name.hasSuffix("pressed") ? "The small month" : "The next week" }
            return (turn, button)
        }
        let meetings = ["Crew lunch, Harbour", "Sail repair"].enumerated().map { index, name in
            let meeting = Meeting(frame: NSRect(x: 330, y: 60 + index * 40, width: 150, height: 30))
            meeting.name = name
            meeting.face.frame = meeting.bounds
            meeting.addSubview(meeting.face)
            meeting.face.opened = { pressed.append("Open " + name); shown.stringValue = "In " + name }
            meeting.face.removed = { pressed.append("Delete " + name); meeting.removeFromSuperview() }
            return meeting
        }
        (days.frame, side.frame) = (NSRect(x: 0, y: 0, width: 200, height: 100), NSRect(x: 330, y: 30, width: 150, height: 17))
        shown.frame = side.frame
        for view in [days, shown] + turns.map(\.1) + meetings { content.addSubview(view) }
        _ = try await run("In \(appName), go to the week after this one")
        precondition(pressed == ["Next week"], "Bob pressed \(pressed)")
        _ = try await run("In \(appName), show the meeting Crew lunch")
        precondition(pressed.last == "Open Crew lunch, Harbour", "Bob pressed \(pressed)")
        // The menu of a meeting answers no question before it is closed again.
        meetings[1].face.asked = {
            var menu: OpenMenu!
            let close = { menu.removeFromSuperview() }
            func choose(_ name: String) -> () -> Void { { pressed.append(name); shown.stringValue = "Answered"; close() } }
            let answer = OpenMenu.with([("With a Note…", nil, choose("With a Note")), ("Without a Note", nil, choose("Without a Note"))])
            menu = OpenMenu.with([("Print…", nil, choose("Print")), ("Accept", answer, {}), ("Decline", OpenMenu.with([("Without a Note", nil, choose("Declined"))]), {})])
            menu.closed = close
            content.addSubview(menu)
        }
        _ = try await run("In \(appName), accept the Sail repair without a note")
        precondition(pressed.last == "Without a Note", "Bob pressed \(pressed)")
        // A command that deletes by its own name needs the person's word.
        var asked: [String] = []
        do {
            _ = try await run("In \(appName), delete the Sail repair", approve: { step in
                if step.asksFirst { asked.append(step.approvalQuestion) }
                return !step.asksFirst
            })
            throw MasterError("Deleted without the person's word")
        } catch is CancellationError {}
        precondition(asked.count == 1 && asked[0].contains("Delete event") && asked[0].contains("Sail repair") && !pressed.contains("Delete Sail repair"), "Bob asked \(asked)")
        for view in [days, shown] + turns.map(\.1) + meetings { view.removeFromSuperview() }
    }

    // A window with more controls than Bob lists and a field to type in after them, as with the text of a mail draft.
    func verifyLateField() async throws {
        let crowd = NSView(frame: window.contentView!.bounds)
        for index in 0..<AppControl.most + 10 {
            let line = NSTextField(labelWithString: "Line \(index)")
            line.frame = NSRect(x: 0, y: 0, width: 60, height: 14)
            crowd.addSubview(line)
        }
        let remark = NSTextView(frame: NSRect(x: 0, y: 0, width: 180, height: 20))
        crowd.addSubview(remark)
        window.contentView!.addSubview(crowd)
        _ = try await run("In \(appName), fill in the remark Late")
        precondition(remark.string == "Late")
        crowd.removeFromSuperview()
    }

    // Apps that take no notice of what Bob does through Accessibility: Bob types as keys and clicks for real.
    func verifyKeysAndMouse() async throws {
        var failures: [String] = []
        func attempt(_ request: String, _ view: NSView, _ holds: () -> String?) async {
            let state = { "first responder \(self.window.firstResponder === view), key window \(self.window.isKeyWindow), active \(NSApp.isActive)" }
            do {
                _ = try await run("In \(appName), " + request)
                if let wrong = holds() { failures.append("\(request): \(wrong) | \(state())") }
            } catch { failures.append("\(request): \(error.localizedDescription) | \(holds() ?? "as wanted") | \(state())") }
        }
        // An editor that takes no text through Accessibility gets it typed as keys, with its line break.
        let deaf = DeafEditor(frame: NSRect(x: 0, y: 0, width: 180, height: 40))
        window.contentView!.addSubview(deaf)
        await attempt("write two lines", deaf) {
            deaf.string.replacingOccurrences(of: "\u{2028}", with: "\n") == "First line\nSecond line" ? nil : "editor holds “\(deaf.string)”"
        }
        deaf.removeFromSuperview()
        // A key that an app loses is sent again. A long text that stands there already does not go in twice.
        let busy = BusyEditor(frame: deaf.frame), log = Array(repeating: "Wind from the west, two sails up.", count: 6).joined(separator: " ")
        window.contentView!.addSubview(busy)
        for request in ["write the log of the trip", "put the log of the trip in once more"] {
            await attempt(request, busy) { busy.string == log ? nil : "editor holds “\(busy.string)”" }
        }
        busy.removeFromSuperview()
        // A field that takes neither a value nor the focus through Accessibility is clicked into, and the new text
        // is typed over what it holds.
        let tag = DeafField(frame: NSRect(x: 330, y: 100, width: 150, height: 30))
        tag.string = "Old"
        tag.setAccessibilityTitle("Tag")
        window.contentView!.addSubview(tag)
        await attempt("change the tag to Amber", tag) { tag.string == "Amber" ? nil : "field holds “\(tag.string)”" }
        tag.removeFromSuperview()
        // The words for a search field are typed as well, over the last ones.
        let rooms = TypedSearch(frame: NSRect(x: 330, y: 100, width: 150, height: 30))
        rooms.string = "Old"
        window.contentView!.addSubview(rooms)
        await attempt("show only the Cedar rooms", rooms) { rooms.looked == "Cedar" ? nil : "the app looked for “\(rooms.looked)”" }
        rooms.removeFromSuperview()
        // One that is folded into a button is opened and typed into in one go.
        let folded = FoldedSearch(frame: NSRect(x: 330, y: 100, width: 30, height: 30))
        window.contentView!.addSubview(folded)
        await attempt("show only the Walnut rooms", folded.field) { folded.field.looked == "Walnut" ? nil : "the app looked for “\(folded.field.looked)”" }
        folded.field.removeFromSuperview()
        // A button that takes no notice of a press keeps it without a picture of the window: Bob cannot see that
        // nothing happened. With pictures it gets a real click.
        let palette = DeafButton(frame: NSRect(x: 330, y: 140, width: 150, height: 30))
        window.contentView!.addSubview(palette)
        if (try? await run("In \(appName), open the palette")) != nil || palette.opened {
            failures.append("open the palette: clicked without a picture of the window")
        }
        desktop.pictures = true
        await attempt("open the palette", palette) { palette.opened ? nil : "the click did not reach the button" }
        desktop.pictures = false
        palette.removeFromSuperview()
        // The entry of a list that is still open needs no picture: the press did nothing.
        let suggestion = Suggestion(frame: NSRect(x: 330, y: 140, width: 150, height: 30)), asked = Date()
        window.contentView!.addSubview(suggestion)
        await attempt("take the suggestion Maple Street", suggestion) { suggestion.taken ? nil : "the click did not reach the entry" }
        if Date().timeIntervalSince(asked) > 5 { failures.append("take the suggestion Maple Street: took too long") }
        guard failures.isEmpty else { throw MasterError(failures.joined(separator: "\n")) }
    }

    // A name in a field for people is typed, and the planner is told who came up for it, or that nobody did.
    func verifyPeople() async throws {
        let guests = PeopleField(frame: NSRect(x: 330, y: 100, width: 150, height: 30))
        guests.known = ["Dana Levi, dana@boats.example", "Dana Katz, dana@bakery.example", "Tom Hale, tom@boats.example"]
        window.contentView!.addSubview(guests)
        let config = try await bridge.request(.init(op: "config")).config
        func invite(_ name: String) async throws {
            var step = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "invite \(name) from the bakery")
            step.route = [RouteAction(kind: "set", role: "AXTextField", label: "Guests", state: nil, irreversible: false, value: name, people: true)]
            _ = try await desktop.operate(step, config: config, history: [], bridge: bridge, approve: { _ in true }, progress: { print($0) })
        }
        try await invite("Dana")
        precondition(guests.chosen == ["Dana Katz, dana@bakery.example"], "Bob chose “\(guests.chosen)” for the typed “\(guests.string)”")
        let began = Date()
        try await invite("Zoe")
        precondition(guests.string == "Zoe" && Date().timeIntervalSince(began) < 6)
        // An email to somebody by name has nothing more to it than to enter them.
        var quay = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "invite Tom Hale to the quay")
        quay.people = ["Tom Hale"]
        quay.route = [RouteAction(kind: "set", role: "AXTextField", label: "Guests", state: nil, irreversible: false, value: "Tom Hale", people: true)]
        guests.chosen = []
        let (invited, _) = try await desktop.operate(quay, config: config, history: [], bridge: bridge, approve: { _ in true }, progress: { print($0) })
        precondition(guests.chosen == ["Tom Hale, tom@boats.example"] && invited.hasPrefix("The email to Tom Hale"), "Bob chose \(guests.chosen) and said “\(invited)”")
        // Two came up, and Bob asks. The answer goes on in the window where that stopped: the name is not typed again.
        var open: OpenWork?
        func work(_ said: String = "", typing name: String? = nil) async throws {
            var step = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "invite Dana to the launch" + said)
            step.route = name.map { [RouteAction(kind: "set", role: "AXTextField", label: "Guests", state: nil, irreversible: false, value: $0, people: $0.isEmpty ? nil : true)] }
            _ = try await desktop.operate(step, config: config, history: [], bridge: bridge, approve: { _ in true }, going: open, keep: { open = $0 }, progress: { print($0) })
        }
        guests.chosen = []
        do {
            try await work(typing: "Dana")
            throw CancellationError()
        } catch let question as MasterError {
            precondition(question.message == "Which Dana?" && open?.question == "Which Dana?" && open?.completed.count == 1, "Bob did not ask: \(question.message)")
        }
        let asked = open!, typed = guests.typed
        try await work("\nThe person then said: the one with the boats")
        precondition(guests.chosen == ["Dana Levi, dana@boats.example"] && guests.typed == typed, "The answer chose \(guests.chosen), typed \(guests.typed) times")
        // Taken back, the name leaves the field.
        open = asked
        try await work("\nThe person then said: leave the name out", typing: "")
        precondition(guests.string.isEmpty, "The field still holds “\(guests.string)”")
        // In another window the words begin anew.
        open = .init(target: asked.target, window: AXUIElementCreateSystemWide(), completed: asked.completed, before: [], people: nil, addressed: nil, question: asked.question, held: false, editor: nil)
        try await work("\nThe person then said: and nobody else")
        guests.removeFromSuperview()
        try await verifyReadyEmail(in: asked.window, config)
    }

    // An email that is ready takes more words: the text Bob wrote is changed in its place, and what the person wrote below it stays.
    func verifyReadyEmail(in place: AXUIElement, _ config: MasterConfig?) async throws {
        let text = KeptSelection(frame: NSRect(x: 330, y: 100, width: 150, height: 60)), about = NSTextField(string: "Two boats")
        text.string = "Two boats sail on Monday.\n\nBring rope.\nTom Shore"
        about.placeholderString = "Subject"
        about.frame = NSRect(x: 330, y: 60, width: 150, height: 24)
        window.contentView!.addSubview(text)
        window.contentView!.addSubview(about)
        var open = OpenWork(target: Self.target, window: place, completed: [.init(kind: "set", label: "Subject", changed: true, verifiedInput: "Two boats"),
                                                                            .init(kind: "add", label: "Unlabeled text area", changed: true, verifiedInput: "Two boats sail on Monday.")],
                            before: [], people: [], addressed: ["dana@boats.example"], question: "", held: false, editor: nil, wrote: ["Two boats sail on Monday."], finished: true)
        func say(_ words: String) async throws {
            let step = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "email Dana about the boats\nThe person then said: " + words)
            _ = try await desktop.operate(step, config: config, history: [], bridge: bridge, approve: { _ in true }, going: open, keep: { open = $0 }, progress: { print($0) })
        }
        try await say("they need a hat")
        precondition(text.string == "Two boats sail on Monday.\nBring a hat.\n\nBring rope.\nTom Shore" && about.stringValue == "Boats and hats",
                     "The email says “\(text.string)”, about “\(about.stringValue)”")
        precondition(text.selectedRange() == NSRange(location: 38, length: 0), "The next key takes the place of \(text.selectedRange())")
        // Once the person changed what Bob wrote, it is theirs.
        text.string = text.string.replacingOccurrences(of: "hat", with: "coat")
        let theirs = text.string
        do {
            try await say("add a raft")
            throw CancellationError()
        } catch let refused as MasterError {
            precondition(refused.message.hasPrefix("Bob adds to a text") && text.string == theirs, "“\(refused.message)”, the email says “\(text.string)”")
        }
        try await verifyChanges(of: text, about, in: place, config)
        text.removeFromSuperview()
        about.removeFromSuperview()
    }

    // A change of such an email as the helper gives it: the text with the subject that goes with it.
    func verifyChanges(of text: KeptSelection, _ about: NSTextField, in place: AXUIElement, _ config: MasterConfig?) async throws {
        let script = URL(fileURLWithPath: bridge.dataDirectory).appendingPathComponent("changes.mjs")
        try #"""
        import { createInterface } from "node:readline";
        const config = { voice: "", language: "en-US", shortcuts: { show: "", mute: "", kill: "" }, allowAllApps: true, allowedApps: [], speak: false, readInbox: false };
        for await (const line of createInterface({ input: process.stdin })) {
          const { req, payload } = JSON.parse(line);
          if (payload?.op === "config") console.log("BOB_MASTER " + req + " " + JSON.stringify({ config }));
          if (!payload?.interaction) continue;
          const { controls, completed, asked, goal } = payload.interaction;
          // Words that the next ones stop while Bob decides.
          if (goal.endsWith("hold on")) continue;
          config.plannerKey = payload.interaction.plannerKey;
          const about = controls.findIndex(control => control.label === "Subject"), body = controls.findIndex(control => control.more === "holds text");
          const decision = completed.length > asked.after ? { kind: "done", reply: "Ready." } : asked.words ? { kind: "done", reply: asked.words + " sentences, finished " + asked.finished + "." } : goal.includes("tea") ? { kind: "add", index: body, value: "\n\nBring tea." }
            : { kind: "rewrite", value: "One boat sails on Monday.", then: [{ kind: "set", index: about, value: "One boat" }] };
          console.log("BOB_MASTER " + req + " " + JSON.stringify({ decision }));
        }
        """#.write(to: script, atomically: true, encoding: .utf8)
        let helper = MasterBridge(node: bridge.node, script: script.path, dataDirectory: bridge.dataDirectory)
        // What the email says before, about what, and the words. Returns how the work ended, and what Bob knows of it then.
        func change(_ written: String, below: String = "\n\nBring rope.\nTom Shore", about subject: String = "Two boats", _ words: String = "only one of them", spoken: Bool = false) async throws -> (String, OpenWork) {
            (text.string, about.stringValue) = (written + below, subject)
            var open = OpenWork(target: Self.target, window: place, completed: [.init(kind: "set", label: "Subject", changed: true, verifiedInput: "Two boats"),
                                                                                .init(kind: "add", label: "Unlabeled text area", changed: true, verifiedInput: written)],
                                before: [], people: [], addressed: ["dana@boats.example"], question: "", held: false, editor: nil, wrote: [written], finished: true)
            let going = open, step = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "email Dana about the boats\nThe person then said: " + words)
            let work = Task { try await desktop.operate(step, config: config, history: [], bridge: helper, approve: { _ in true }, going: going, keep: { open = $0 }, progress: { print($0) }).0 }
            // The person says more in the moment the text goes in.
            text.took = { if spoken { work.cancel() } }
            defer { text.took = {} }
            do { return (try await work.value, open) } catch is CancellationError { return ("Stopped", open) } catch let failed as MasterError { return (failed.message, open) }
        }
        let two = "Two boats sail on Monday.", one = "One boat sails on Monday.", rest = "\n\nBring rope.\nTom Shore"
        var (ended, open) = try await change(two)
        precondition(ended == "Ready." && text.string == one + rest && about.stringValue == "One boat", "\(ended): “\(text.string)”, about “\(about.stringValue)”")
        precondition(open.wrote == [one] && open.completed.map(\.label) == ["Subject", "Unlabeled text area", "Unlabeled text area", "Subject"], "Bob knows \(open.wrote), \(open.completed.map(\.label))")
        (ended, open) = try await change(two, about: "For Friday")
        precondition(ended == "Ready." && text.string == one + rest && about.stringValue == "For Friday", "The person's subject became “\(about.stringValue)”")
        // An editor that says yes to a new text and takes none gets it as keys. The new text stands in the old one, so finding it there shows nothing.
        desktop.dictation.forget()
        text.refuses = true
        (ended, open) = try await change(one + " A second one follows.")
        text.refuses = false
        precondition(ended == "Ready." && text.string == one + rest && text.selectedRange().length == 0, "A change that came as keys: \(ended), “\(text.string)”, selected \(text.selectedRange())")
        // With the next words Bob still knows his own text by its words.
        (ended, open) = try await change(two, spoken: true)
        precondition(ended == "Stopped" && text.string == one + rest && about.stringValue == "One boat" && open.wrote == [one] && open.completed.count == 4 && text.selectedRange().length == 0,
                     "\(ended): “\(text.string)”, about “\(about.stringValue)”, Bob knows \(open.wrote), selected \(text.selectedRange())")
        (ended, open) = try await change(two, below: "", "add that they need tea", spoken: true)
        precondition(ended == "Stopped" && text.string == two + "\n\nBring tea." && open.wrote == [two, "\n\nBring tea."] && open.completed.count == 3, "\(ended): “\(text.string)”, Bob knows \(open.wrote), \(open.completed.count) actions")
        // Words stopped before anything was done for them are still to be done with the next ones, and the email was finished before both.
        open.finished = true
        func say(_ words: String) -> Task<String, Error> {
            let going = open, step = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "email Dana about the boats\nThe person then said: " + words)
            return Task { try await desktop.operate(step, config: config, history: [], bridge: helper, approve: { _ in true }, going: going, keep: { open = $0 }, progress: { print($0) }).0 }
        }
        let first = say("hold on")
        for _ in 0..<40 where open.waiting == 0 { try await Task.sleep(for: .milliseconds(50)) }
        first.cancel()
        _ = try? await first.value
        precondition(open.waiting == 1 && open.finished, "Bob knows \(open.waiting) sentences that wait, finished \(open.finished)")
        ended = try await say("hold on\nThe person then said: only one of them").value
        precondition(ended == "2 sentences, finished true.", ended)
        helper.discardPrepared()
    }

    // What the built-in flows use: a command the menus may hold under several paths, a shortcut where they hold none
    // of them, and text typed into the field a command opens.
    var chosen: [String] = []
    let search = NSSearchField(frame: NSRect(x: 330, y: 60, width: 150, height: 24))
    @objc func choose(_ item: NSMenuItem) {
        chosen.append(item.title)
        found.stringValue = "Took " + item.title
    }
    @objc func find(_ item: NSMenuItem) { window.makeFirstResponder(search) }
    // Every page of this app stands in the same editor, as the notes in Notes do.
    let leaf = NSTextView(frame: NSRect(x: 330, y: 100, width: 150, height: 60))
    var pages: [String] = []
    @objc func turnPage(_ item: NSMenuItem) {
        pages.append(leaf.string)
        leaf.string = ""
    }
    @objc func looked(_ field: NSSearchField) { chosen.append("Looked for " + field.stringValue) }
    // A box as Finder's “Go to Folder” is one: Return closes it on a name it knows, the second Escape on any.
    final class Box: NSTextField {
        var escapes = 0
        override func cancelOperation(_ sender: Any?) {
            escapes += 1
            if escapes == 2 { removeFromSuperview() }
        }
    }
    let box = Box(frame: NSRect(x: 330, y: 60, width: 150, height: 24))
    @objc func openBox(_ item: NSMenuItem) {
        box.stringValue = ""
        box.target = self
        box.action = #selector(goTo(_:))
        window.contentView!.addSubview(box)
        window.makeFirstResponder(box)
    }
    let nameBox = NameBox(frame: NSRect(x: 330, y: 60, width: 150, height: 30)), question = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 60),
                                                                                                       styleMask: [.titled], backing: .buffered, defer: false)
    var named: [String] = []
    @objc func openNameBox(_ item: NSMenuItem) {
        nameBox.field.string = "Old kite.txt"
        nameBox.addSubview(nameBox.field)
        nameBox.field.entered = { [self] name in
            if name == "Taken" { window.beginSheet(question) } else { named.append(name) }
        }
        window.contentView!.addSubview(nameBox)
        window.makeFirstResponder(nameBox.field)
    }
    @objc func goTo(_ field: NSTextField) { if ["Harbour", "/Stones/Far shelf"].contains(field.stringValue) { field.removeFromSuperview() } }
    @objc func sorted(_ button: NSButton) { button.title = "Stones sorted" }
    let found = NSTextField(labelWithString: "Nothing found yet")
    @objc func narrowed(_ field: NSSearchField) { found.stringValue = "Found " + field.stringValue }

    @objc func drawStar(_ item: NSMenuItem) {
        chosen.append(item.title)
        let paint = NSButton(title: "Paint the star", target: nil, action: nil)
        paint.frame = NSRect(x: 330, y: 200, width: 150, height: 28)
        window.contentView!.addSubview(paint)
    }

    // Every command of the menus is before the model from its first look on, also one in a menu inside a menu. Bob goes down to it by himself, tells the
    // model when the app does not offer it now, and reports what he tried with what came of it.
    func verifyCommands() async throws {
        let menus = NSApp.mainMenu, bar = NSMenu(), own = NSMenuItem(), shapes = NSMenu(title: "Shapes"), holder = NSMenuItem(title: "Shapes", action: nil, keyEquivalent: "")
        let more = NSMenu(title: "More"), inside = NSMenuItem(title: "More", action: nil, keyEquivalent: "")
        for menu in [shapes, more] { menu.autoenablesItems = false }
        func add(_ title: String, to menu: NSMenu, _ action: Selector, enabled: Bool = true) {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "s")
            item.keyEquivalentModifierMask = [.command, .shift]
            (item.target, item.isEnabled) = (self, enabled)
            menu.addItem(item)
        }
        add("Square", to: shapes, #selector(choose(_:)), enabled: false)
        // A long menu inside a menu is looked into by itself.
        for number in 1...14 { add("Dot \(number)", to: more, #selector(choose(_:))) }
        add("Star…", to: more, #selector(drawStar(_:)))
        (own.submenu, holder.submenu, inside.submenu) = (NSMenu(title: appName), shapes, more)
        shapes.addItem(inside)
        [own, holder].forEach(bar.addItem)
        NSApp.mainMenu = bar
        defer { NSApp.mainMenu = menus }
        chosen = []
        var works: [PlaceWork] = []
        let learned = try await run("In \(appName), draw a star from the menus", worked: { works = $0 })
        precondition(chosen == ["Star…"], "From the menus: \(chosen)")
        // The way Bob keeps leads through the menus as before.
        precondition(learned.route?.map(\.label) == ["Shapes", "Shapes → More", "Shapes → More → Star…"], "The way to it: \(learned.route?.map(\.label) ?? [])")
        guard works.count == 1, let work = works.first, let tried = work.tried.first else { preconditionFailure("The report of the work: \(works)") }
        precondition(work.place == Self.target && work.done && work.looks == 2 && work.tried.count == 1, "The report of the work: \(work)")
        precondition(tried.kind == "press" && tried.role == "AXMenuItem" && tried.changed && tried.label == "Shapes → More → Star…" && tried.brought == [.init(role: "AXButton", label: "Paint the star")], "What was tried: \(tried)")
        // With a menu of the window open the app offers no other command.
        let menu = OpenMenu.with([("Report", nil, {})])
        menu.frame = NSRect(x: 330, y: 40, width: 150, height: 40)
        menu.closed = { [weak menu] in menu?.removeFromSuperview() }
        window.contentView!.addSubview(menu)
        _ = try await run("In \(appName), draw a star from the menus")
        precondition(menu.superview == nil && chosen.count == 2, "With a menu open: \(chosen)")
        chosen.removeLast()
        do {
            _ = try await run("In \(appName), draw a square from the menus", worked: { works = $0 })
            preconditionFailure("A command that is off was chosen")
        } catch let said as MasterError { precondition(said.message == "Nothing is selected to draw a square around.", said.message) }
        precondition(chosen == ["Star…"] && works.first?.done == false && works.first?.tried.first?.problem?.contains("greyed out") == true, "A command that is off: \(works)")
        window.contentView!.subviews.filter { ($0 as? NSButton)?.title == "Paint the star" }.forEach { $0.removeFromSuperview() }
    }

    func verifyFlows() async throws {
        let shapes = NSMenu(title: "Shapes")
        shapes.autoenablesItems = false
        func add(_ title: String, _ action: Selector, key: String = "", enabled: Bool = true) {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.target = self
            item.keyEquivalentModifierMask = [.command, .shift]
            item.isEnabled = enabled
            shapes.addItem(item)
        }
        // Titles as apps write them: dots for a dialog, an invisible mark in front, another case than the flow's.
        add("\u{200E}Draw circle…", #selector(choose(_:)))
        add("Hide Grid", #selector(choose(_:)), enabled: false)
        add("Show Grid", #selector(choose(_:)))
        add("Stamp", #selector(choose(_:)), key: "9")
        add("Find Shape", #selector(find(_:)), key: "8")
        add("Go to Shape", #selector(openBox(_:)))
        add("Name Shape", #selector(openNameBox(_:)))
        add("New Page", #selector(turnPage(_:)))
        add("Harbour view", #selector(choose(_:)))
        add("Harbour (north shelf)", #selector(choose(_:)))
        let bar = NSMenu(), own = NSMenuItem(), holder = NSMenuItem(title: "Shapes", action: nil, keyEquivalent: "")
        own.submenu = NSMenu(title: appName)
        holder.submenu = shapes
        bar.addItem(own)
        bar.addItem(holder)
        NSApp.mainMenu = bar
        (search.cell as! NSSearchFieldCell).sendsWholeSearchString = true
        search.target = self
        search.action = #selector(looked(_:))
        window.contentView!.addSubview(search)
        try await Task.sleep(for: .milliseconds(300))
        // A menu takes a press at once and carries its command out a moment later, and so does a key.
        func wait(_ done: () -> Bool) async throws {
            for _ in 0..<60 where !done() { try await Task.sleep(for: .milliseconds(50)) }
        }
        func menu(_ paths: [String], keys: String? = nil, else missing: String? = nil) -> Step {
            var step = Step(kind: "menu", target: Self.target, control: paths[0], value: keys, ifMissing: missing)
            step.options = Array(paths.dropFirst())
            return step
        }
        // The first path the menus hold counts, whatever its dots, its case and its marks.
        var reply = try await desktop.execute(menu(["Shapes → Draw Hexagon", "Shapes → Draw Circle"])) { _ in true }
        try await wait { self.chosen.count == 1 }
        precondition(chosen == ["\u{200E}Draw circle…"], "A command under its second path: \(chosen), \(reply)")
        // A command that is switched off gives way to one that is on.
        _ = try await desktop.execute(menu(["Shapes → Hide Grid", "Shapes → Show Grid"])) { _ in true }
        try await wait { self.chosen.count == 2 }
        precondition(chosen.last == "Show Grid" && chosen.count == 2, "A command that is off: \(chosen)")
        // One that is off with no other path is not available, and Bob says so when a dialog has switched it off.
        let sheet = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 200, height: 90), styleMask: .titled, backing: .buffered, defer: false)
        for boxed in [false, true] {
            if boxed { window.beginSheet(sheet, completionHandler: { _ in }) }
            try await Task.sleep(for: .milliseconds(300))
            do {
                _ = try await desktop.execute(menu(["Shapes → Hide Grid"])) { _ in true }
                throw CancellationError()
            } catch let off as MasterError {
                precondition(off.message.hasSuffix(boxed ? "while a dialog is open there." : "right now."), "A command that is off: \(off.message)")
            }
        }
        window.endSheet(sheet)
        try await Task.sleep(for: .milliseconds(500))
        // With none of the paths in the menus, the flow's shortcut is pressed.
        reply = try await desktop.execute(menu(["Shapes → Draw Star"], keys: "cmd+shift+9")) { _ in true }
        try await wait { self.chosen.count == 3 }
        precondition(chosen.last == "Stamp" && chosen.count == 3, "A shortcut for a missing command: \(chosen), \(reply)")
        // With no shortcut either, Bob says what the flow gives it to say. A flow that gives nothing is not for this
        // app, and Bob then works in the window.
        reply = try await desktop.execute(menu(["Shapes → Draw Star"], else: "No star here.")) { _ in true }
        precondition(reply == "No star here." && chosen.count == 3)
        do {
            _ = try await desktop.execute(menu(["Shapes → Draw Star"])) { _ in true }
            throw MasterError("A command the menus do not hold was chosen")
        } catch is FlowUnavailable {}
        // A command the person does not allow is not chosen.
        do {
            _ = try await desktop.execute(menu(["Shapes → Show Grid"])) { _ in false }
            throw MasterError("A command was chosen without leave")
        } catch is CancellationError {}
        try await Task.sleep(for: .milliseconds(300))
        precondition(chosen.count == 3, "A refused command ran: \(chosen)")
        // An entry can say more in brackets, as a browser's profile does with its account. More words make another command.
        reply = try await desktop.execute(menu(["Shapes → Harbour"])) { _ in true }
        try await wait { self.chosen.count == 4 }
        precondition(chosen.removeLast() == "Harbour (north shelf)" && chosen.count == 3, "An entry with brackets: \(chosen), \(reply)")
        // The planner looks into one menu and still sees the others.
        let colours = NSMenu(title: "Colours"), more = NSMenuItem(title: "Colours", action: nil, keyEquivalent: "")
        colours.addItem(NSMenuItem(title: "Red", action: nil, keyEquivalent: ""))
        more.submenu = colours
        bar.addItem(more)
        window.contentView!.addSubview(found)
        _ = try await run("In \(appName), look into the menu Shapes and show the grid")
        try await wait { self.chosen.count == 4 }
        precondition(chosen.last == "Show Grid" && chosen.count == 4, "The planner's way through the menus: \(chosen)")
        chosen.removeLast()
        found.removeFromSuperview()
        bar.removeItem(more)
        // What is new goes on a page of its own where the page in front holds a text, also the way Bob learned it. An
        // empty page is taken as it is.
        leaf.string = "Ropes and anchors"
        window.contentView!.addSubview(leaf)
        let poem = "In \(appName), write a short poem about the tide", new = menu(["Shapes → New Page"])
        let way = try await run(poem, editor: new)
        precondition(pages == ["Ropes and anchors"] && leaf.string == "The tide", "A new text over another: \(pages), “\(leaf.string)”")
        leaf.string = ""
        _ = try await run(poem, editor: new)
        precondition(pages.count == 1 && leaf.string == "The tide", "An empty page was turned: \(pages), “\(leaf.string)”")
        _ = try await run(poem, known: way)
        precondition(pages == ["Ropes and anchors", "The tide"] && leaf.string == "The tide", "The way Bob learned: \(pages), “\(leaf.string)”, \(String(describing: way.route))")
        // That way begins with the command the plan names too, and one new page is enough.
        _ = try await run(poem, known: way, editor: new)
        precondition(pages == ["Ropes and anchors", "The tide", "The tide"] && leaf.string == "The tide", "The way Bob learned, on a new page: \(pages), “\(leaf.string)”")
        leaf.removeFromSuperview()
        // A shortcut of its own, as a flow step.
        _ = try await desktop.execute(Step(kind: "keys", target: Self.target, control: nil, value: "cmd+shift+9", ifMissing: nil)) { _ in true }
        try await wait { self.chosen.count == 4 }
        precondition(chosen.last == "Stamp" && chosen.count == 4, "A shortcut step: \(chosen)")
        // Text goes into the field a command opens, and Return looks it up.
        var type = Step(kind: "type", target: Self.target, control: "Shapes → Find Shape", value: "blue kite", ifMissing: nil)
        type.submit = true
        reply = try await desktop.execute(type) { _ in true }
        try await wait { self.chosen.count == 5 }
        precondition(search.stringValue == "blue kite" && chosen.last == "Looked for blue kite", "Typed into a search field: “\(search.stringValue)”, \(chosen), \(reply)")
        // A letter in a window of its own has no search, and the app switches the command off. Its other window has one, which Bob reads there too.
        let letter = NSWindow(contentRect: window.frame, styleMask: [.titled], backing: .buffered, defer: false), finds = shapes.item(withTitle: "Find Shape")!
        letter.isReleasedWhenClosed = false
        letter.title = "Dear Ann"
        letter.contentView!.addSubview(NSButton(title: "Answer", target: nil, action: nil))
        window.addChildWindow(letter, ordered: .above)
        bring(letter)
        let watching = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in MainActor.assumeIsolated { finds.isEnabled = fixtureWindow === self.window } }
        try await Task.sleep(for: .milliseconds(200))
        let other = try await desktop.observe(Self.target).controls.first { $0.label == AppControl.otherWindow + window.title }
        precondition(other?.more?.contains(submit.title) == true && other?.more?.contains("Answer") == false, "The other window holds \(other?.more ?? "nothing")")
        var behind = Step(kind: "type", target: Self.target, control: "Shapes → Find Shape", value: "green kite", ifMissing: nil)
        behind.submit = true
        reply = try await desktop.execute(behind) { _ in true }
        try await wait { self.chosen.count == 6 }
        precondition(fixtureWindow === window && search.stringValue == "green kite" && chosen.popLast() == "Looked for green kite", "A search behind a letter: “\(search.stringValue)”, \(chosen), \(reply)")
        // With a search nowhere the letter is in front again, and the work goes on there.
        watching.invalidate()
        finds.isEnabled = false
        bring(letter)
        do {
            _ = try await desktop.execute(behind) { _ in true }
            throw MasterError("A search that no window offers was made")
        } catch is FlowUnavailable {}
        precondition(fixtureWindow === letter, "The letter is no longer in front")
        finds.isEnabled = true
        window.removeChildWindow(letter)
        letter.close()
        bring(window)
        // The same through the command's shortcut. The new words take the place of what the field holds, and without
        // Return nothing is looked up.
        window.makeFirstResponder(nil)
        reply = try await desktop.execute(Step(kind: "type", target: Self.target, control: "cmd+shift+8", value: "red boat", ifMissing: nil)) { _ in true }
        try await wait { self.search.stringValue == "red boat" }
        try await Task.sleep(for: .milliseconds(300))
        precondition(search.stringValue == "red boat" && chosen.last == "Looked for blue kite", "Typed over a search: “\(search.stringValue)”, \(chosen), \(reply)")
        // A command that opens no field gets no text: the words must not land anywhere else.
        window.makeFirstResponder(nil)
        do {
            _ = try await desktop.execute(Step(kind: "type", target: Self.target, control: "Shapes → Show Grid", value: "lost words", ifMissing: nil)) { _ in true }
            throw MasterError("Text was typed with no field open")
        } catch is FlowUnavailable {}
        precondition(search.stringValue == "red boat" && field.stringValue != "lost words")
        search.removeFromSuperview()
        // A box that closes on Return has found the folder. For one it does not know Bob gives it the path the Mac knows.
        // When the Mac knows none either, Bob closes the box, and the work goes on in the window.
        desktop.folderNamed = { $0 == "far shelf" ? "/Stones/Far shelf" : nil }
        func go(_ name: String) async throws -> String {
            var step = Step(kind: "type", target: Self.target, control: "Shapes → Go to Shape", value: name, ifMissing: nil)
            step.submit = true
            step.names = "folder"
            return try await desktop.execute(step) { _ in true }
        }
        reply = try await go("Harbour")
        precondition(box.superview == nil && reply.hasPrefix("Went to “Harbour”"), "A box that took the words: \(reply)")
        reply = try await go("far shelf")
        precondition(box.superview == nil && reply.hasPrefix("Went to /Stones/Far shelf"), "A box that got the path: \(reply)")
        do {
            reply = try await go("Nowhere")
            throw MasterError("A box that stayed open counted as done: \(reply)")
        } catch is FlowUnavailable {}
        try await wait { self.box.superview == nil }
        precondition(box.superview == nil && box.stringValue == "Nowhere", "A box that nobody closed, with “\(box.stringValue)”")
        // A box that no key comes to gets the name all the same and is closed. When the app asks about the name, the work goes on in the window.
        func give(_ name: String) async throws -> String {
            var step = Step(kind: "type", target: Self.target, control: "Shapes → Name Shape", value: name, ifMissing: nil)
            step.submit = true
            step.names = "file"
            return try await desktop.execute(step) { _ in true }
        }
        reply = try await give("Kite")
        precondition(named == ["Kite"] && nameBox.superview == nil, "A name for a box that gets no keys: \(named), \(reply)")
        do {
            reply = try await give("Taken")
            throw MasterError("A name the app asks about counted as given: \(reply)")
        } catch is FlowUnavailable {}
        precondition(named == ["Kite"] && window.attachedSheet === question, "A name that is taken: \(named)")
        window.endSheet(question)
        nameBox.removeFromSuperview()
    }

    // An app that has a calendar beside its letters. The calendar's commands come on a moment after it is shown, and the menu
    // lists a “Next” and a “Previous” for the letters first.
    final class Almanac: NSObject {
        let menu = NSMenu(title: "View")
        var view = "Month", day = Date(), letters = 0
        private var own: [NSMenuItem] = []

        override init() {
            super.init()
            menu.autoenablesItems = false
            for title in ["Previous", "Next"] { add(title, #selector(letter(_:)), to: menu) }
            let place = NSMenuItem(title: "Go To", action: nil, keyEquivalent: "")
            place.submenu = NSMenu(title: "Go To")
            add("Calendar", #selector(show(_:)), to: place.submenu!)
            menu.addItem(place)
            own = ["Today", "Next", "Previous", "Day", "Week", "Month"].map { add($0, #selector(turn(_:)), to: menu, enabled: false) }
        }
        @discardableResult private func add(_ title: String, _ action: Selector, to menu: NSMenu, enabled: Bool = true) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            item.isEnabled = enabled
            menu.addItem(item)
            return item
        }
        @objc private func letter(_ item: NSMenuItem) { letters += 1 }
        @objc private func show(_ item: NSMenuItem) {
            for item in menu.items.prefix(2) { item.isEnabled = false }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { for item in self.own { item.isEnabled = true } }
        }
        @objc private func turn(_ item: NSMenuItem) {
            let unit: Calendar.Component = ["Day": .day, "Week": .weekOfYear][view] ?? .month
            switch item.title {
            case "Today": day = Date()
            case "Next", "Previous": day = Calendar.current.date(byAdding: unit, value: item.title == "Next" ? 1 : -1, to: day)!
            default: view = item.title
            }
        }
    }

    // A calendar turns to a day by its own commands, as often as it takes from today.
    func verifyCalendar() async throws {
        let almanac = Almanac(), bar = NSMenu(), own = NSMenuItem(), holder = NSMenuItem(title: "View", action: nil, keyEquivalent: "")
        own.submenu = NSMenu(title: appName)
        holder.submenu = almanac.menu
        bar.addItem(own)
        bar.addItem(holder)
        NSApp.mainMenu = bar
        try await Task.sleep(for: .milliseconds(300))
        let commands = CalendarCommands(show: ["View → Go To → Calendar"], today: ["View → Go to Today", "View → Today"], next: ["View → Next"],
                                        previous: ["View → Previous"], day: ["View → Day"], week: ["View → Week"], month: ["View → Month"])
        let calendar = Calendar.current
        for (view, days, shows, unit) in [("week", 15, "Week", Calendar.Component.weekOfYear), ("day", -3, "Day", .day), ("day", 100, "Week", .weekOfYear), ("month", -70, "Month", .month)] {
            let there = calendar.date(byAdding: .day, value: days, to: Date())!
            var step = Step(kind: "calendar", target: Self.target, control: nil,
                            value: there.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day()), ifMissing: nil)
            step.view = view
            step.calendar = commands
            let reply = try await desktop.execute(step) { _ in true }
            func turned() -> Bool { almanac.view == shows && calendar.isDate(almanac.day, equalTo: there, toGranularity: unit) }
            for _ in 0..<60 where !turned() { try await Task.sleep(for: .milliseconds(50)) }
            precondition(turned() && almanac.letters == 0, "\(view) of \(there): \(almanac.view) of \(almanac.day), \(almanac.letters) letters, \(reply)")
            print(reply)
        }
        // A calendar without such commands is turned in its window.
        var other = Step(kind: "calendar", target: Self.target, control: nil, value: "2027-01-03", ifMissing: nil)
        other.view = "week"
        other.calendar = CalendarCommands(today: ["View → Now"], next: ["View → Next"], previous: ["View → Previous"], day: ["View → Day"],
                                          week: ["View → Week"], month: ["View → Month"])
        do {
            _ = try await desktop.execute(other) { _ in true }
            throw MasterError("A calendar without its commands was turned")
        } catch is FlowUnavailable {}
    }

    @objc func pickProfile(_ button: NSButton) { button.title = "Active profile" }

    func verifyBrowser() async throws {
        let profile = NSButton(title: "Gilman", target: self, action: #selector(pickProfile(_:)))
        profile.frame = NSRect(x: 330, y: 185, width: 150, height: 34)
        window.contentView!.addSubview(profile)
        let request = "So inside the open chrome click on my user area Gilman the one with the dog symbol on it"
        let app = DesktopApp(id: Step.Browser.chrome.bundleID, name: "Google Chrome", active: true)
        let response = try await bridge.request(.init(op: "plan", text: request, apps: [app]))
        guard let step = response.steps?.first, step.kind == "operate" else { throw MasterError("No browser plan") }
        let (reply, _) = try await desktop.operate(step, config: response.config, history: [], bridge: bridge, approve: {
            $0.kind == "inspect" || ($0.kind == "press" && $0.control?.contains("Gilman") == true)
        }, progress: { print($0) })
        precondition(reply == "Verified" && profile.title == "Active profile")
        // Work in the page itself: Bob reads the page's own controls, presses one and sees what the page says then.
        let page = self.page!
        let total = NSTextField(labelWithString: "In the basket: 0")
        total.frame = NSRect(x: 25, y: 110, width: 180, height: 22)
        let basket = PagePart(frame: NSRect(x: 25, y: 80, width: 150, height: 26))
        basket.label = "Add to basket"
        basket.pressed = { total.stringValue = "In the basket: " + String(Int(total.stringValue.suffix(1))! + 1) }
        for view in [total, basket] as [NSView] { page.addSubview(view) }
        page.setAccessibilityChildren((page.accessibilityChildren() ?? []) + [basket, total])
        let work = { (goal: String) in Step(kind: "operate", target: Step.Browser.chrome.bundleID, control: nil, value: nil, ifMissing: nil, goal: goal) }
        let (added, learned) = try await desktop.operate(work("add the orchid to the basket"), config: response.config, history: [], bridge: bridge,
                                                         approve: { _ in true }, progress: { print($0) })
        // A page route belongs only to the site it was learned on.
        precondition(added == "Verified" && total.stringValue == "In the basket: 1")
        precondition(learned.site == "unfamiliar.example" && learned.route?.first?.label == "Add to basket")
        // A page of many parts is listed as far as there is room. Bob goes on by itself to what is further down, which
        // comes into view a moment later.
        let before = page.accessibilityChildren() ?? []
        let reviews = (1...400).map { PagePart(frame: NSRect(x: 25, y: -30 * $0, width: 150, height: 26)) }
        for (index, review) in reviews.enumerated() {
            review.label = "Review \(index + 1)"
            review.pressed = { total.stringValue = "Reading review \(index + 1)" }
            review.reached = {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { for other in reviews { other.frame.origin.y += 100 - review.frame.minY } }
            }
            page.addSubview(review)
        }
        page.setAccessibilityChildren(before + reviews)
        _ = try await desktop.operate(work("read review 390"), config: response.config, history: [], bridge: bridge, approve: { _ in true }, progress: { print($0) })
        precondition(total.stringValue == "Reading review 390", "The page ended with \(total.stringValue)")
        for review in reviews { review.removeFromSuperview() }
        page.setAccessibilityChildren(before)
        total.stringValue = "In the basket: 1"
        // On a page that takes payment a press asks first, whatever the control is called, and "no" leaves the page as it was.
        page.setAccessibilityURL(URL(string: "https://unfamiliar.example/checkout")!)
        var asked: [Step] = []
        do {
            _ = try await desktop.operate(work("add one more orchid to the basket"), config: response.config, history: [], bridge: bridge,
                                          approve: { asked.append($0); return $0.kind != "press" }, progress: { print($0) })
            throw MasterError("A press on a paying page went ahead")
        } catch is CancellationError {}
        precondition(asked.contains { $0.kind == "press" && $0.paying == true } && total.stringValue == "In the basket: 1")
        // A page that goes on to an address that takes payment after Bob chose its press: Bob looks again and asks.
        page.setAccessibilityURL(URL(string: "https://unfamiliar.example/basket")!)
        asked = []
        do {
            _ = try await desktop.operate(work("add one more orchid to the basket"), config: response.config, history: [], bridge: bridge, approve: { step in
                asked.append(step)
                guard step.kind == "press" else { return true }
                if step.paying == true { return false }
                page.setAccessibilityURL(URL(string: "https://unfamiliar.example/checkout")!)
                return true
            }, progress: { print($0) })
            throw MasterError("A press went ahead on a page that had gone on to payment")
        } catch is CancellationError {}
        precondition(asked.last?.paying == true && total.stringValue == "In the basket: 1")
        try await verifyNewTab(page, config: response.config)
        // A password field in the page is the person's: Bob lists nothing of that page and waits for them.
        let password = NSSecureTextField(frame: NSRect(x: 25, y: 40, width: 180, height: 26))
        page.addSubview(password)
        page.setAccessibilityChildren((page.accessibilityChildren() ?? []) + [password])
        do {
            _ = try await desktop.operate(work("add the orchid to the basket"), config: response.config, history: [], bridge: bridge,
                                          approve: { _ in true }, progress: { print($0) })
            throw MasterError("Worked in a page that asks for a password")
        } catch let error as MasterError where error.message.contains("Sign in") {}
        precondition(total.stringValue == "In the basket: 1")
    }

    // A shop opens each of its goods in a new tab, which is empty at first. The page the press was in goes on answering
    // after that. Bob waits for the new page, presses once, and never presses in a page that is no longer in front.
    func verifyNewTab(_ page: NSView, config: MasterConfig?) async throws {
        let before = page.accessibilityChildren() ?? [], shell = PagePart(), last = PagePart(), tab = NSView(frame: page.frame)
        let more = (1...6).map { number in
            let part = PagePart()
            part.label = "Shell number \(number)"
            return part
        }
        (shell.role, shell.label, last.label) = (.link, "Blue shell", "About the shop")
        let parts = [shell] + more + [last]
        parts.forEach(page.addSubview)
        page.setAccessibilityChildren(before + parts)
        page.setAccessibilityURL(URL(string: "https://unfamiliar.example/shells")!)
        tab.setAccessibilityElement(true)
        tab.setAccessibilityRole(.init(rawValue: "AXWebArea"))
        let content = window.contentView!, opened = NSTextField(labelWithString: "Blue shell, 12 euros")
        // The page that is left goes on answering, at its old place, from a window that is not on the screen.
        let behind = NSWindow(contentRect: window.contentRect(forFrameRect: window.frame), styleMask: [], backing: .buffered, defer: true)
        behind.isReleasedWhenClosed = false
        func open(after seconds: Double, own: URL? = nil) {
            // It changes once more, as a shop's does when it marks what was looked at.
            last.label = "About the shop, 1 seen"
            behind.contentView!.addSubview(page)
            content.addSubview(tab)
            // Chrome shows a small page of its own in a new tab.
            opened.stringValue = own == nil ? "Blue shell, 12 euros" : "Added by an extension"
            tab.setAccessibilityURL(own)
            tab.setAccessibilityChildren(own == nil ? [] : [opened])
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
                opened.stringValue = "Blue shell, 12 euros"
                tab.addSubview(opened)
                tab.setAccessibilityChildren([opened])
                tab.setAccessibilityURL(URL(string: "https://unfamiliar.example/shells/blue")!)
            }
        }
        let step = Step(kind: "operate", target: Step.Browser.chrome.bundleID, control: nil, value: nil, ifMissing: nil, goal: "open the first shell")
        var presses = 0, looks = 0
        for own in [nil, URL(string: "chrome://newtab-footer")] {
            (presses, looks) = (0, 0)
            shell.pressed = {
                presses += 1
                // The new tab comes up while Bob reads the end of the page.
                last.asked = { last.asked = {}; open(after: 0.7, own: own) }
            }
            _ = try await desktop.operate(step, config: config, history: [], bridge: bridge, approve: { _ in true }, progress: {
                if $0.hasPrefix("Looking at") { looks += 1 }
                print($0)
            })
            precondition(presses == 1 && looks == 2, "Bob pressed \(presses) times and asked about the page \(looks) times")
            tab.removeFromSuperview()
            content.addSubview(page, positioned: .below, relativeTo: nil)
        }
        // The person goes to that tab after Bob chose the press. The page takes long to read, so Bob asks about the link alone.
        more.forEach { $0.asked = { Thread.sleep(forTimeInterval: 0.06) } }
        _ = try await desktop.operate(step, config: config, history: [], bridge: bridge, approve: { step in
            if step.kind == "press" { open(after: 0) }
            return true
        }, progress: { print($0) })
        precondition(presses == 1, "Bob pressed in a page that was no longer in front")
        tab.removeFromSuperview()
        content.addSubview(page, positioned: .below, relativeTo: nil)
        parts.forEach { $0.removeFromSuperview() }
        page.setAccessibilityChildren(before)
    }

    // A window built as the one of System Settings: a list of pages, a bar, and the chosen page. Bob asks before he changes something there, sees nothing
    // of what leads to another page, and stays off the pages that are the person's.
    let settingsRow = PagePart(frame: .zero)
    var searchEnded = false
    @objc func endSearch(_ sender: Any?) {
        searchEnded = true
        settingsRow.setAccessibilityIdentifier("com.apple.Sound-Settings.extension")
    }

    func verifySettings() async throws {
        let app = MacSettings.app, title = window.title, room = window.contentView!.bounds
        let split = PagePart(frame: room), pages = PagePart(frame: NSRect(x: 0, y: 0, width: 150, height: 250)), bar = PagePart(frame: NSRect(x: 150, y: 0, width: 2, height: 250))
        let page = PagePart(frame: NSRect(x: 330, y: 0, width: 150, height: 250)), row = PagePart(frame: NSRect(x: 0, y: 200, width: 150, height: 20)), dark = PagePart(frame: NSRect(x: 0, y: 40, width: 60, height: 20))
        for (part, role, label) in [(split, .splitGroup, ""), (pages, .outline, "Sidebar"), (row, .row, ""), (settingsRow, .staticText, "Lamps page"), (bar, .splitter, ""), (page, .group, ""), (dark, .button, "Dark")] as [(PagePart, NSAccessibility.Role, String)] {
            (part.role, part.label) = (role, label)
        }
        settingsRow.frame = row.bounds
        dark.pressed = { self.status.stringValue = "The lamps are dark" }
        let look = NSSearchField(frame: NSRect(x: 0, y: 225, width: 150, height: 24))
        look.stringValue = "lamps"
        (look.cell as! NSSearchFieldCell).cancelButtonCell!.target = self
        (look.cell as! NSSearchFieldCell).cancelButtonCell!.action = #selector(endSearch(_:))
        row.addSubview(settingsRow)
        pages.addSubview(row)
        pages.setAccessibilitySelectedRows([row])
        page.addSubview(dark)
        for part in [pages, look, bar, page] as [NSView] { split.addSubview(part) }
        split.setAccessibilityChildren([pages, look.cell!, bar, page])
        window.contentView!.addSubview(split)
        MacSettings.app = Self.target
        defer {
            MacSettings.app = app
            split.removeFromSuperview()
            (window.title, status.stringValue) = (title, "Ready")
        }
        let root = AXUIElementCreateApplication(getpid())
        func check(_ pages: [(identifier: String, title: String, open: Bool)]) throws {
            for page in pages {
                settingsRow.setAccessibilityIdentifier(page.identifier)
                window.title = page.title
                var open = true
                do { try desktop.checkSettings(try desktop.attribute(root, kAXFocusedWindowAttribute) as! AXUIElement) }
                catch let shut as MasterError where shut.message.hasPrefix("This part of System Settings is yours.") { open = false }
                precondition(open == page.open, "\(page.title) is \(open ? "open to" : "closed for") Bob")
            }
        }
        let looks = (identifier: "com.apple.Appearance-Settings.extension", title: "Appearance", open: true), secrets = (identifier: "com.apple.settings.PrivacySecurity.extension", title: "Privacy & Security", open: false)
        try check([looks, secrets, (MacSettings.general, "Date & Time", true), (MacSettings.general, "Sharing", false), ("", "Appearance", false)])
        // A box over the page belongs to it.
        let box = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 200, height: 90), styleMask: .titled, backing: .buffered, defer: false)
        window.beginSheet(box, completionHandler: { _ in box.orderOut(nil) })
        try await Task.sleep(for: .milliseconds(300))
        try check([looks, secrets])
        window.endSheet(box)
        // The page Bob asked for comes a moment later, and the rest of a search goes before it.
        settingsRow.setAccessibilityIdentifier("com.apple.Sound-Settings.extension&alert&Alert sound")
        MacSettings.asked = (looks.identifier, false, Date(), nil)
        Task {
            try await Task.sleep(for: .milliseconds(500))
            settingsRow.setAccessibilityIdentifier(looks.identifier)
        }
        try await desktop.settingsArrive(root)
        precondition(settingsRow.accessibilityIdentifier() == looks.identifier && searchEnded && MacSettings.asked == nil, "Bob went on at \(settingsRow.accessibilityIdentifier()), search ended \(searchEnded)")
        var asked: [String] = []
        _ = try await run("In \(appName), turn the lamps dark") { step in
            if step.asksFirst { asked.append(step.approvalQuestion) }
            return true
        }
        precondition(status.stringValue == "The lamps are dark" && asked.count == 1 && asked[0].hasPrefix("Change “Dark”"), "Bob asked \(asked), and the page says “\(status.stringValue)”")
    }

    func verifyStreaming() async throws {
        var issued: [Step] = []
        var request = MasterRequest(op: "plan", text: "Bring up Notes followed by Calendar")
        // What the app tells the planner about this Mac passes the planner's own checks.
        request.front = DesktopApp.front
        request.named = await DesktopApp.available(nil, text: "Bring up Notes followed by Calendar", lastApp: nil).named
        request.systemApps = SystemApp.all
        precondition(Set(["Notes", "Calendar"]).isSubset(of: request.named ?? []) && request.systemApps?.contains { $0.name == "Calendar" } == true)
        let response = try await bridge.request(request, onStep: { [self] step, _ in
            issued.append(step)
            if issued.count == 1 {
                let marker = URL(fileURLWithPath: bridge.dataDirectory).appendingPathComponent("early.txt")
                try step.target.write(to: marker, atomically: true, encoding: .utf8)
            }
        })
        precondition(issued.map { $0.target } == ["Notes", "Calendar"])
        precondition(response.steps == issued)
    }

    // A test or a tool runs a browser of its own under the same name, without a window. That copy never stands for the
    // app: the one the person sees does, whichever was started first.
    func verifyCopies() {
        final class Copy: NSRunningApplication {
            let policy: NSApplication.ActivationPolicy, front: Bool, ended: Bool
            init(_ policy: NSApplication.ActivationPolicy, front: Bool = false, ended: Bool = false) {
                (self.policy, self.front, self.ended) = (policy, front, ended)
                super.init()
            }
            override var activationPolicy: NSApplication.ActivationPolicy { policy }
            override var isActive: Bool { front }
            override var isTerminated: Bool { ended }
            override var processIdentifier: pid_t { -1 }
        }
        let hidden = Copy(.prohibited), shown = Copy(.regular), front = Copy(.regular, front: true), menuBar = Copy(.accessory)
        precondition(Desktop.seen([hidden, shown, hidden]) === shown)
        precondition(Desktop.seen([hidden, shown, front]) === front)
        precondition(Desktop.seen([hidden, menuBar]) === menuBar)
        precondition(Desktop.seen([hidden]) == nil && Desktop.seen([Copy(.regular, ended: true)]) == nil && Desktop.seen([]) == nil)
        verifyTold()
    }

    // Of what an action brought up the models hear a few of each kind. With the first four alone, the rows of a list that moved were all they heard of a letter that had opened.
    func verifyTold() {
        func parts(_ role: String, _ name: String, _ numbers: ClosedRange<Int>) -> [AppControl] { numbers.map { .init(role: role, label: "\(name) \($0)", actions: [], state: nil) } }
        func note(_ entries: Int) -> [AppControl] { [.init(role: "AXStaticText", label: AppControl.moreEntries, actions: [], state: "\(entries) entries")] }
        var press = Interaction.Attempt(kind: "press", label: "Letter 1", changed: true)
        press.recordChanges(from: note(12) + parts("AXRow", "Letter", 1...4), to: note(14) + parts("AXRow", "Letter", 3...8) + parts("AXButton", "Answer", 1...4) + parts("AXStaticText", "Line", 1...4))
        precondition(press.appeared == ["Letter 5", "Letter 6", "Answer 1", "Answer 2", "Answer 3", "Line 1", "Line 2", "Line 3"], "The models hear of \(press.appeared ?? [])")
    }

    var onPress = {}
    @objc func pressed() { onPress() }
    private func button(_ title: String, at y: CGFloat = 190) -> NSButton {
        let button = NSButton(title: title, target: self, action: #selector(pressed))
        button.frame = NSRect(x: 330, y: y, width: 150, height: 30)
        window.contentView!.addSubview(button)
        return button
    }

    // A window can change in one part at once and fill another half a second later, as a mail app does with an email that opens. The models judge it once it is full, and hear of
    // what came late as what the press did.
    func verifyFilling() async throws {
        let letter = button("Letter about the pier"), find = button("Find letters", at: 60)
        onPress = { [self] in
            letter.title = "Letter about the pier, open"
            find.removeFromSuperview()
            Task { @MainActor in
                try await Task.sleep(for: .milliseconds(500))
                status.stringValue = "The pier is done"
            }
        }
        _ = try await run("In \(appName), open the letter about the pier")
        letter.removeFromSuperview()
        status.stringValue = "Ready"
    }

    // The person's next words can stop Bob right after a press, before he has looked at what it did. He goes on knowing of it.
    func verifyStopped() async throws {
        let gate = button("Open the gate"), config = try await bridge.request(.init(op: "config")).config
        let step = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil, goal: "open the gate")
        var open: OpenWork?, opened = false
        let work = Task { try await desktop.operate(step, config: config, history: [], bridge: bridge, approve: { _ in true }, keep: { open = $0 }, progress: { print($0) }) }
        onPress = {
            opened = true
            work.cancel()
        }
        do {
            _ = try await work.value
            throw MasterError("The work went on")
        } catch is CancellationError {}
        precondition(opened && open?.completed.map(\.label) == ["Open the gate"], "Bob knows of \(open?.completed.map(\.label) ?? [])")
        gate.removeFromSuperview()
    }

    // A press can bring up another app: a file opens in Word, a link in the browser. The work goes on there and knows how it came to it.
    func verifyBrought() async throws {
        let file = button("Harbour plan"), config = try await bridge.request(.init(op: "config")).config, own = Bundle.main.bundleIdentifier!, name = NSRunningApplication.current.localizedName!
        onPress = { broughtUp = true }
        defer { broughtUp = false }
        func work(in app: String, came: GoesOnIn? = nil) async throws -> String {
            let step = Step(kind: "operate", target: app, control: nil, value: nil, ifMissing: nil, goal: "open the harbour plan and find its first line")
            return try await desktop.operate(step, config: config, history: [], before: came.map { [$0.told] } ?? [], bridge: bridge, approve: { _ in true }, came: came, progress: { print($0) }).0
        }
        do {
            throw MasterError("The work stayed: " + (try await work(in: Self.target)))
        } catch let on as GoesOnIn {
            precondition(on.app == own && on.completed.map(\.label) == ["Harbour plan"] && on.completed[0].changed && on.completed[0].appeared == [name], "\(on)")
            precondition(on.told.hasSuffix("“Harbour plan” there brought up \(name), and the work goes on here."), on.told)
            precondition(on.learned.route?.map(\.label) == ["Harbour plan"], "Bob keeps the way as \(on.learned.route ?? [])")
            let reply = try await work(in: own, came: on)
            precondition(reply == "Verified", reply)
        }
        file.removeFromSuperview()
        // A file that was open already brings up its old window. Once some program has sent keys, that can be anyone's doing. And after an app that quits, the next one comes up by itself.
        let old = Sent.Window(id: 1, pid: -1, title: "Harbour plan"), new = Sent.Window(id: 2, pid: -1, title: "Harbour plan"), letters = Sent.Window(id: 3, pid: -2, title: "Letters")
        let sent = Sent(windows: [letters, old])
        precondition(sent.brought(-1, over: -2, among: [old, letters], keys: false) && !sent.brought(-1, over: -2, among: [old, letters], keys: true))
        precondition(sent.brought(-1, over: -2, among: [new, old, letters], keys: true) && !sent.brought(-1, over: -2, among: [old], keys: false))
    }

    func verifyForm() async throws {
        // Reuse our running process with its existing window and unfinished edit.
        let identifier = Bundle.main.bundleIdentifier!
        precondition(identifier.hasPrefix("org.fixture.workflow-"))
        field.stringValue = "unfinished"
        let again = Step(kind: "open", target: identifier, control: nil, value: nil, ifMissing: nil)
        let reply = try await desktop.execute(again) { _ in false }
        precondition(reply.hasPrefix("Switched to") && field.stringValue == "unfinished")
        let active = try await Desktop.bringForward(Bundle.main.bundleURL)
        precondition(active.processIdentifier == getpid() && window.isVisible)
        field.stringValue = ""
        // A stored, exact button name is still unsafe when its subject changed.
        for title in ["Send", "Delete", "Buy"] {
            submit.title = title
            let step = Step(kind: "press", target: Self.target, control: title, value: nil, ifMissing: nil)
            var asked = false
            do {
                _ = try await desktop.execute(step) { action in
                    asked = action.control == title
                    self.status.stringValue = "Changed record for " + title
                    return true
                }
                throw MasterError("Changed subject accepted for " + title)
            } catch let error as MasterError where error.message.contains("target changed") {}
            precondition(asked && writes == 0)
        }
        submit.title = "Save draft"
        status.stringValue = "Ready"
        let learned = try await run("In \(appName), save draft Blue")
        let first = try String(contentsOf: draft, encoding: .utf8)
        precondition(first == "Blue" && writes == 1 && learned.route?.count == 2, "Fixture draft=\(first), writes=\(writes), actions=\(String(describing: learned.route))")
        var success = MasterTurn(sessionId: UUID(), request: learned.goal!, planner: "fixture")
        success.status = "completed"
        _ = try await bridge.request(.init(op: "record", steps: [learned], turn: success))
        let apps = [DesktopApp(id: Self.target, name: appName, active: true)]
        let recalled = try await bridge.request(.init(op: "plan", text: "Save draft Gold in \(appName)", apps: apps))
        precondition(recalled.steps?.first?.route?.map(\.label) == learned.route?.map(\.label)
                     && recalled.steps?.first?.route?.first?.value == "Gold")
        _ = try await bridge.request(.init(op: "remember", text: "Draft", steps: [learned]))
        field.stringValue = ""
        status.stringValue = "Ready"
        field.removeFromSuperview()
        window.contentView!.addSubview(field)
        _ = try await run("Run Draft with Green")
        let second = try String(contentsOf: draft, encoding: .utf8)
        precondition(second == "Green" && writes == 2)

        field.placeholderString = nil
        let label = NSTextField(labelWithString: "Prefix")
        label.frame = NSRect(x: 330, y: 20, width: 130, height: 30)
        window.contentView!.addSubview(label)
        field.setAccessibilityTitleUIElement(label)
        field.stringValue = ""
        submit.title = "Filter"
        _ = try await run("In \(appName), filter by Ir")
        precondition(status.stringValue == "Iris" && writes == 2)

        field.stringValue = ""
        status.stringValue = "Ready"
        let check = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil,
                         goal: "In \(appName), test the filter. Expect Fern for Ir")
        let config = try await bridge.request(.init(op: "config")).config
        var carried = ""
        let (report, tested) = try await desktop.operate(check, config: config, history: [], after: ["Write a bug report"],
            bridge: bridge, approve: { _ in true }, hold: { carried = Desktop.together($0) }, progress: { print($0) })
        precondition(status.stringValue == "Iris" && writes == 2)
        precondition(report.hasPrefix("FAIL") && report.contains("Evidence: Iris") && report == carried && tested.route == nil)

        do {
            _ = try await run("In \(appName), enable compact layout") { $0.kind != "press" }
            throw MasterError("Cancelled command succeeded")
        } catch is CancellationError {}
        precondition(toggle.state == .off)
        var approvals = 0
        _ = try await run("In \(appName), enable compact layout") { step in
            if step.kind == "press" {
                approvals += 1
                if approvals == 1 { self.toggle.title = "Compact view" }
            }
            return true
        }
        precondition(approvals == 2 && toggle.state == .on && writes == 2)
        let composer = NSTextView(frame: NSRect(x: 0, y: 0, width: 180, height: 20))
        window.contentView!.addSubview(composer)
        let quiet = unheld
        let draft = try await run("In \(appName), type a message Hello")
        // TextEdit takes a new document for unchanged until it handles an event, and closes it without asking.
        precondition(unheld > quiet, "The app handled no event after its text changed")
        // The way comes back whole. The helper keeps nothing that goes through a field without a name.
        precondition(composer.string == "Hello" && draft.route?.map(\.label) == [AppControl.unlabeledArea], "The way to the message: \(String(describing: draft.route))")
        // Text Bob adds never takes the place of what the person has selected.
        composer.selectAll(nil)
        let still = unheld
        _ = try await run("In \(appName), extend the message with World")
        precondition(unheld > still, "The app handled no event after text was added")
        precondition(composer.string == "Hello World", "Added text replaced the selection: \(composer.string)")
        composer.removeFromSuperview()
    }

    // Every scenario starts from the same window and leaves it as it was.
    func verify(_ scenario: String) async throws {
        switch scenario {
        case "copies": verifyCopies()
        case "stream": try await verifyStreaming()
        case "form": try await verifyForm()
        case "keys": try await verifyKeysAndMouse()
        case "people": try await verifyPeople()
        case "flows": try await verifyFlows()
        case "calendar": try await verifyCalendar()
        case "row": try await verifyRow()
        case "commands": try await verifyCommands()
        case "names": try await verifyNames()
        case "list": try await verifyList()
        case "ways": try await verifyOtherWays()
        case "several":
            try await verifySeveral()
            try await verifyFurther()
        case "clock": try await verifyClock()
        case "sliders": try await verifySliders()
        case "painted": try await verifyPainted()
        case "dictation": try await verifyDictation()
        case "editor": try await verifySlowEditor()
        case "press":
            try await verifyLatePress()
            try await verifyAnswer()
            try await verifyLateClose()
        case "tour": try await verifyTour()
        case "busy": try await verifyBusyApp()
        case "week": try await verifyWeek()
        case "field": try await verifyLateField()
        case "after":
            try await verifyFilling()
            try await verifyStopped()
            try await verifyBrought()
        case "sections": try await verifySections()
        case "settings": try await verifySettings()
        case "page": try await verifyPage()
        case "browser": try await verifyBrowser()
        default: throw MasterError("There is no scenario “\(scenario)”")
        }
    }
}

@main struct TestMac {
    @MainActor static func main() {
        let app = NSApplication.shared
        #if IN_PROCESS
        app.setActivationPolicy(.accessory)
        InProcess.hide()
        #else
        app.setActivationPolicy(.regular)
        #endif
        Task { @MainActor in
            do {
                let fixture = Fixture()
                try await fixture.show()
                for scenario in CommandLine.arguments.dropFirst(4) {
                    let began = Date()
                    try await fixture.verify(scenario)
                    print("Verified \(scenario) in \(Int(Date().timeIntervalSince(began) * 1000)) ms")
                }
                exit(0)
            } catch { print(error.localizedDescription); exit(1) }
        }
        app.run()
    }
}
