// The window test without the screen. The accessibility calls in Bob's code are answered here, from the views of this process, and keys and clicks go
// straight to those views. The test window is never seen, never comes forward and takes no key from a person at the Mac, so the test can run at any
// time, also while the screen is locked. With JOINT_BOB_TEST_SCREEN=1 this file is left out, and macOS answers the same calls.
import AppKit
import ApplicationServices

enum InProcess {
    // An element stands for a part of the window by a process number that no process has.
    private static let first: pid_t = 1_000_000
    nonisolated(unsafe) private static var numbers: [NSObject: pid_t] = [:]
    nonisolated(unsafe) private static var parts: [pid_t: NSObject] = [:]
    nonisolated(unsafe) private static var titles: [String: NSObject] = [:]
    // Set by a part whose handler fails. macOS makes an error of the exception it raises.
    nonisolated(unsafe) static var refused = false

    static func element(_ made: NSObject) -> AXUIElement {
        var part = made
        // The title of a window is a new object each time it is asked for. macOS keeps one identity for it.
        if String(describing: type(of: made)).hasSuffix("Proxy") {
            let known = ["AXRole", "AXValue", "AXDescription"].map { older(made, $0) as? String ?? "" }.joined(separator: "|")
            part = titles[known] ?? made
            titles[known] = part
        }
        // The row of a list is a new object each time as well, and equal to the one before.
        let number = numbers[part] ?? first + pid_t(numbers.count)
        numbers[part] = number
        parts[number] = part
        return ApplicationServices.AXUIElementCreateApplication(number)
    }

    static func part(_ element: AXUIElement) -> NSObject? {
        var number: pid_t = 0
        guard ApplicationServices.AXUIElementGetPid(element, &number) == .success else { return nil }
        return number == getpid() ? NSApp : parts[number]
    }

    // A view taken out of the window is gone, and so is a window that has closed.
    static func gone(_ part: NSObject) -> Bool {
        if let window = part as? NSWindow { return !window.isVisible }
        guard let view = view(of: part) else { return false }
        return view.window == nil
    }
    static func view(of part: NSObject) -> NSView? { part as? NSView ?? (part as? NSCell)?.controlView }

    // AppKit's own controls answer by the older methods, through their cell. The test's views, with a role of their own, answer by the newer ones.
    static func isOwn(_ part: NSObject) -> Bool {
        guard part is NSView else { return false }
        if type(of: part) == NSView.self || (part as? NSTextView)?.accessibilityTitle()?.isEmpty == false { return true }
        let kind: AnyClass = type(of: part), role = #selector(NSView.accessibilityRole)
        return Bundle(for: kind) == .main && class_getMethodImplementation(kind, role) != class_getMethodImplementation(class_getSuperclass(kind), role)
    }
    static func overrides(_ part: NSObject, _ method: Selector) -> Bool {
        class_getMethodImplementation(type(of: part), method) != class_getMethodImplementation(NSView.self, method)
    }

    static func older(_ part: NSObject, _ name: String) -> Any? {
        part.perform(Selector(("accessibilityAttributeValue:")), with: name)?.takeUnretainedValue()
    }
    static func olderNames(_ part: NSObject) -> [String] {
        part.perform(Selector(("accessibilityAttributeNames")))?.takeUnretainedValue() as? [String] ?? []
    }

    // A value as it arrives in another process.
    static func sent(_ value: Any?) -> CFTypeRef? {
        switch value {
        case let text as NSAttributedString: return text.string as CFString
        case let list as [Any]: return list.compactMap { sent($0) } as CFArray
        case let text as String: return text as CFString
        case let number as NSNumber: return number
        case let date as Date: return date as CFDate
        case let url as URL: return url as CFURL
        case let value as NSValue:
            let kind = String(cString: value.objCType)
            var point = value.pointValue, size = value.sizeValue, range = CFRange(location: value.rangeValue.location, length: value.rangeValue.length)
            return kind.contains("CGPoint") ? AXValueCreate(.cgPoint, &point) : kind.contains("CGSize") ? AXValueCreate(.cgSize, &size)
                : kind.contains("Range") ? AXValueCreate(.cfRange, &range) : nil
        case let control as NSControl where !isOwn(control) && control.cell != nil: return element(control.cell!)
        case let part as NSObject: return element(part)
        default: return nil
        }
    }

    @MainActor static var focused: NSObject? {
        guard let taker = shownWindow?.firstResponder else { return nil }
        if let editor = taker as? NSTextView, editor.isFieldEditor, let control = editor.delegate as? NSControl { return control.cell }
        return (taker as? NSControl)?.cell ?? taker
    }

    @MainActor static func frame(_ part: NSObject) -> NSRect? {
        if let window = part as? NSWindow { return window.frame }
        if let frame = (part as? NSAccessibilityProtocol)?.accessibilityFrame(), frame != .zero { return frame }
        // The buttons inside a search field answer only by the older methods.
        guard olderNames(part).contains("AXPosition"), let place = older(part, "AXPosition") as? NSValue, let size = older(part, "AXSize") as? NSValue else { return nil }
        return NSRect(origin: place.pointValue, size: size.sizeValue)
    }

    @MainActor static func value(_ element: AXUIElement, _ name: String) -> (AXError, CFTypeRef?) {
        guard let part = part(element), !gone(part) else { return (.invalidUIElement, nil) }
        if part === NSApp { return ofApp(name) }
        if name == kAXFocusedAttribute { return (.success, (focused === part || focused === view(of: part)) as CFBoolean) }
        if name == kAXPositionAttribute || name == kAXSizeAttribute {
            guard var place = frame(part) else { return (.attributeUnsupported, nil) }
            place.origin.y = NSScreen.screens[0].frame.height - place.maxY
            return (.success, name == kAXSizeAttribute ? AXValueCreate(.cgSize, &place.size) : AXValueCreate(.cgPoint, &place.origin))
        }
        let (known, value) = isOwn(part) ? newer(part as! NSView, name) : ofControl(part, name)
        if refused { refused = false; return (.failure, nil) }
        guard known else { return (.attributeUnsupported, nil) }
        return sent(value).map { (.success, $0) } ?? (.noValue, nil)
    }

    @MainActor private static func ofApp(_ name: String) -> (AXError, CFTypeRef?) {
        let window = fixtureWindow!
        switch name {
        case kAXRoleAttribute: return (.success, "AXApplication" as CFString)
        case kAXWindowsAttribute, kAXChildrenAttribute: return (.success, ([window] + [window.parent].compactMap { $0 } + (window.childWindows ?? [])).map(element) as CFArray)
        case kAXFocusedWindowAttribute: return (.success, element(shownWindow!))
        // A sheet or a panel leaves the main window what it is.
        case kAXMainWindowAttribute: return (.success, element(window is NSPanel ? window.parent ?? window : window))
        case kAXFocusedUIElementAttribute: return focused.map { (.success, element($0)) } ?? (.noValue, nil)
        case kAXFrontmostAttribute: return (.success, kCFBooleanTrue)
        case kAXMenuBarAttribute: return sent(older(NSApp, name)).map { (.success, $0) } ?? (.noValue, nil)
        default: return (.attributeUnsupported, nil)
        }
    }

    @MainActor private static func ofControl(_ part: NSObject, _ name: String) -> (Bool, Any?) {
        if name == kAXTitleUIElementAttribute, let label = view(of: part)?.accessibilityTitleUIElement() { return (true, label) }
        if name == kAXIdentifierAttribute, let list = part as? NSView, list is NSScrollView || list is NSTableView {
            return (true, list.accessibilityIdentifier().isEmpty ? nil : list.accessibilityIdentifier())
        }
        return olderNames(part).contains(name) ? (true, older(part, name)) : (false, nil)
    }

    @MainActor private static func newer(_ part: NSView, _ name: String) -> (Bool, Any?) {
        switch name {
        case kAXRoleAttribute: return (true, part.accessibilityRole()?.rawValue)
        case kAXSubroleAttribute: return (true, part.accessibilitySubrole()?.rawValue)
        case kAXTitleAttribute: return (true, part.accessibilityTitle())
        case kAXDescriptionAttribute: return (true, part.accessibilityLabel())
        case kAXValueAttribute: return (true, part.accessibilityValue())
        case kAXMinValueAttribute: return (true, part.accessibilityMinValue())
        case kAXMaxValueAttribute: return (true, part.accessibilityMaxValue())
        case kAXChildrenAttribute: return (true, part.accessibilityChildren() ?? [])
        case kAXSelectedRowsAttribute: return (true, part.accessibilitySelectedRows())
        case kAXSelectedChildrenAttribute: return (true, part.accessibilitySelectedChildren())
        case kAXIndexAttribute: return (true, part.accessibilityIndex())
        case kAXPlaceholderValueAttribute: return (true, part.accessibilityPlaceholderValue())
        case kAXIdentifierAttribute: return (true, part.accessibilityIdentifier())
        case kAXParentAttribute: return (true, part.accessibilityParent())
        case kAXWindowAttribute: return (true, part.accessibilityWindow())
        case kAXURLAttribute: return (true, part.accessibilityURL())
        case kAXEnabledAttribute where !(part is NSTextView) && overrides(part, #selector(NSView.isAccessibilityEnabled)): return (true, part.isAccessibilityEnabled())
        default: break
        }
        guard let text = part as? NSTextView else { return (false, nil) }
        switch name {
        case kAXSelectedTextRangeAttribute: return (true, NSValue(range: text.selectedRange()))
        case kAXNumberOfCharactersAttribute: return (true, text.string.utf16.count)
        default: return (false, nil)
        }
    }

    @MainActor static func set(_ element: AXUIElement, _ name: String, _ value: CFTypeRef) -> AXError {
        guard let part = part(element), !gone(part) else { return .invalidUIElement }
        if part === NSApp { return .attributeUnsupported }
        var given: Any = value, range = CFRange()
        if CFGetTypeID(value) == AXValueGetTypeID() {
            guard AXValueGetValue(value as! AXValue, .cfRange, &range) else { return .illegalArgument }
            given = NSValue(range: NSRange(location: range.location, length: range.length))
        }
        if let elements = value as? [AXUIElement] { given = elements.compactMap(Self.part) }
        guard isOwn(part), let own = part as? NSView else {
            guard name == kAXFocusedAttribute else {
                if name == kAXSelectedAttribute, let list = older(part, kAXParentAttribute) as? OneByOne, let row = older(part, kAXIndexAttribute) as? Int {
                    list.selectRowIndexes([row], byExtendingSelection: false)
                    return .success
                }
                part.perform(Selector(("accessibilitySetValue:forAttribute:")), with: given, with: name)
                return .success
            }
            guard let view = view(of: part), view.acceptsFirstResponder else { return .failure }
            fixtureWindow!.makeFirstResponder(view)
            return .success
        }
        switch name {
        case kAXFocusedAttribute: own.setAccessibilityFocused(true)
        case kAXValueAttribute: own.setAccessibilityValue(value)
        case kAXSelectedChildrenAttribute: own.setAccessibilitySelectedChildren(given as? [Any])
        case kAXSelectedTextAttribute: own.setAccessibilitySelectedText(value as? String)
        case kAXSelectedTextRangeAttribute where own is NSTextView: (own as! NSTextView).setSelectedRange((given as! NSValue).rangeValue)
        default: return .attributeUnsupported
        }
        return .success
    }

    @MainActor static func takes(_ part: NSObject, _ name: String) -> Bool {
        if isOwn(part) {
            let setters = [kAXValueAttribute: #selector(NSView.setAccessibilityValue(_:)), kAXFocusedAttribute: #selector(NSView.setAccessibilityFocused(_:)),
                           kAXSelectedTextAttribute: #selector(NSView.setAccessibilitySelectedText(_:))]
            return setters[name].map { overrides(part, $0) } ?? false
        }
        typealias Ask = @convention(c) (NSObject, Selector, NSString) -> Bool
        let ask = Selector(("accessibilityIsAttributeSettable:"))
        return unsafeBitCast(part.method(for: ask), to: Ask.self)(part, ask, name as NSString)
    }

    @MainActor private static let actions: [(name: String, method: Selector, perform: (NSView) -> Bool)] = [
        (kAXPressAction, #selector(NSView.accessibilityPerformPress), { $0.accessibilityPerformPress() }),
        (kAXShowMenuAction, #selector(NSView.accessibilityPerformShowMenu), { $0.accessibilityPerformShowMenu() }),
        (kAXConfirmAction, #selector(NSView.accessibilityPerformConfirm), { $0.accessibilityPerformConfirm() }),
        (kAXCancelAction, #selector(NSView.accessibilityPerformCancel), { $0.accessibilityPerformCancel() }),
        (kAXPickAction, #selector(NSView.accessibilityPerformPick), { $0.accessibilityPerformPick() }),
        (kAXIncrementAction, #selector(NSView.accessibilityPerformIncrement), { $0.accessibilityPerformIncrement() }),
        (kAXDecrementAction, #selector(NSView.accessibilityPerformDecrement), { $0.accessibilityPerformDecrement() })]
    // The commands an app offers for one part, under names of its own, the way macOS passes them on.
    @MainActor private static func commands(_ view: NSView) -> [(name: String, run: NSAccessibilityCustomAction)] {
        (view.accessibilityCustomActions() ?? []).map { ("Name:" + $0.name + "\nTarget:0x0\nSelector:(null)", $0) }
    }

    @MainActor static func actionNames(_ part: NSObject) -> [String] {
        guard isOwn(part), let own = part as? NSView else {
            return part.perform(Selector(("accessibilityActionNames")))?.takeUnretainedValue() as? [String] ?? []
        }
        let named = Selector(("accessibilityActionNames"))
        if overrides(own, named) { return own.perform(named)?.takeUnretainedValue() as? [String] ?? [] }
        return actions.filter { overrides(own, $0.method) }.map(\.name) + commands(own).map(\.name)
    }

    @MainActor static func perform(_ element: AXUIElement, _ name: String) -> AXError {
        guard let part = part(element), part !== NSApp, !gone(part) else { return .invalidUIElement }
        if name == kAXRaiseAction, let window = part as? NSWindow {
            fixtureWindow = window
            return .success
        }
        guard isOwn(part), let own = part as? NSView else {
            part.perform(Selector(("accessibilityPerformAction:")), with: name)
            return .success
        }
        let done: Bool
        if let command = commands(own).first(where: { $0.name == name }) { done = command.run.handler?() == true }
        else if let action = actions.first(where: { $0.name == name }) { done = action.perform(own) }
        else {
            own.perform(Selector(("accessibilityPerformAction:")), with: name)
            done = true
        }
        if refused { refused = false; return .failure }
        return done ? .success : own.accessibilityRole() == .menuItem ? .attributeUnsupported : .cannotComplete
    }

    static func onMain<T>(_ work: @MainActor () -> T) -> T {
        if Thread.isMainThread { return MainActor.assumeIsolated { work() } }
        return DispatchQueue.main.sync { MainActor.assumeIsolated { work() } }
    }

    // A key or a click as the window in front would get it. A window that is not in front takes the first click only to come forward and hands
    // Return, Delete and Escape to no text, so what macOS does with them there is done here.
    @MainActor private static var pressed: NSView?
    @MainActor static func deliver(_ event: NSEvent, to window: NSWindow) {
        let content = window.contentView!, editor = window.firstResponder as? NSTextView, field = editor?.isFieldEditor == true ? editor!.delegate as? NSControl : nil
        switch event.type {
        case .mouseMoved: content.hitTest(content.superview!.convert(event.locationInWindow, from: nil))?.mouseMoved(with: event)
        case .leftMouseDown:
            pressed = content.hitTest(content.superview!.convert(event.locationInWindow, from: nil))
            if pressed?.acceptsFirstResponder == true { window.makeFirstResponder(pressed) }
            // A text would wait here for the mouse to come up.
            if !(pressed is NSTextView) { pressed?.mouseDown(with: event) }
        case .leftMouseUp:
            if !(pressed is NSTextView) { pressed?.mouseUp(with: event) }
            pressed = nil
        case .keyDown where event.modifierFlags.contains(.command) && (window.performKeyEquivalent(with: event) || NSApp.mainMenu?.performKeyEquivalent(with: event) == true): break
        case .keyDown where event.keyCode == 36 && field != nil:
            window.makeFirstResponder(nil)
            NSApp.sendAction(field!.action!, to: field!.target, from: field)
            if field!.window === window { window.makeFirstResponder(field) }
        case .keyDown where event.keyCode == 53 && field != nil: field!.cancelOperation(nil)
        case .keyDown where event.keyCode == 36 && editor != nil: editor!.insertLineBreak(nil)
        case .keyDown where event.keyCode == 51 && editor != nil: editor!.deleteBackward(nil)
        case .keyDown: window.firstResponder?.keyDown(with: event)
        case .keyUp: window.firstResponder?.keyUp(with: event)
        case .flagsChanged: window.firstResponder?.flagsChanged(with: event)
        default: break
        }
    }

    // This process counts as the app in front. What Bob would draw on the screen stays unseen, and a step that would open another app or bring one
    // forward ends the test.
    @MainActor static func hide() {
        func replace(_ kind: AnyClass, _ method: String, _ made: Any) {
            method_setImplementation(class_getInstanceMethod(kind, Selector((method)))!, imp_implementationWithBlock(made))
        }
        let front: @convention(block) (NSWorkspace) -> NSRunningApplication? = { _ in .current }
        let active: @convention(block) (NSRunningApplication) -> Bool = { $0 == .current }
        replace(NSWorkspace.self, "frontmostApplication", front)
        replace(NSRunningApplication.self, "isActive", active)
        let left: @convention(block) (NSObject) -> Void = { _ in fatalError("The window test tried to open or bring forward another app") }
        for method in ["activateWithOptions:", "activateFromApplication:options:"] { replace(NSRunningApplication.self, method, left) }
        for method in ["openURL:", "openApplicationAtURL:configuration:completionHandler:", "openURLs:withApplicationAtURL:configuration:completionHandler:"] {
            replace(NSWorkspace.self, method, left)
        }
        let method = class_getInstanceMethod(NSWindow.self, #selector(NSWindow.orderFrontRegardless))!, shows = #selector(NSWindow.orderFrontRegardless)
        typealias Show = @convention(c) (NSWindow, Selector) -> Void
        let show = unsafeBitCast(method_getImplementation(method), to: Show.self)
        let unseen: @convention(block) (NSWindow) -> Void = { $0.alphaValue = 0; show($0, shows) }
        method_setImplementation(method, imp_implementationWithBlock(unseen))
    }
}

func AXUIElementCopyAttributeValue(_ element: AXUIElement, _ name: CFString, _ value: UnsafeMutablePointer<CFTypeRef?>) -> AXError {
    let (error, answer) = InProcess.onMain { InProcess.value(element, name as String) }
    value.pointee = answer
    return error
}

func AXUIElementCopyMultipleAttributeValues(_ element: AXUIElement, _ names: CFArray, _ options: AXCopyMultipleAttributeOptions,
                                            _ values: UnsafeMutablePointer<CFArray?>) -> AXError {
    InProcess.onMain {
        var all: [CFTypeRef] = []
        for name in names as! [String] {
            var (error, answer) = InProcess.value(element, name)
            if error == .invalidUIElement { return error }
            all.append(answer ?? AXValueCreate(.axError, &error)!)
        }
        values.pointee = all as CFArray
        return .success
    }
}

func AXUIElementGetAttributeValueCount(_ element: AXUIElement, _ name: CFString, _ count: UnsafeMutablePointer<CFIndex>) -> AXError {
    let (error, answer) = InProcess.onMain { InProcess.value(element, name as String) }
    count.pointee = (answer as? [Any])?.count ?? 0
    return error
}

func AXUIElementSetAttributeValue(_ element: AXUIElement, _ name: CFString, _ value: CFTypeRef) -> AXError {
    InProcess.onMain { InProcess.set(element, name as String, value) }
}

func AXUIElementIsAttributeSettable(_ element: AXUIElement, _ name: CFString, _ settable: UnsafeMutablePointer<DarwinBoolean>) -> AXError {
    InProcess.onMain {
        guard let part = InProcess.part(element), part !== NSApp else { return .attributeUnsupported }
        settable.pointee = DarwinBoolean(InProcess.takes(part, name as String))
        return .success
    }
}

func AXUIElementCopyAttributeNames(_ element: AXUIElement, _ names: UnsafeMutablePointer<CFArray?>) -> AXError {
    InProcess.onMain {
        guard let part = InProcess.part(element), part !== NSApp else { return .attributeUnsupported }
        names.pointee = InProcess.olderNames(part) as CFArray
        return .success
    }
}

func AXUIElementCopyParameterizedAttributeNames(_ element: AXUIElement, _ names: UnsafeMutablePointer<CFArray?>) -> AXError { .attributeUnsupported }

func AXUIElementCopyActionNames(_ element: AXUIElement, _ names: UnsafeMutablePointer<CFArray?>) -> AXError {
    InProcess.onMain {
        guard let part = InProcess.part(element), part !== NSApp else { return .attributeUnsupported }
        names.pointee = InProcess.actionNames(part) as CFArray
        return .success
    }
}

func AXUIElementPerformAction(_ element: AXUIElement, _ action: CFString) -> AXError {
    // An app that opens a menu gives no answer before the menu is closed again, or for a second and a half.
    defer { if action as String == kAXShowMenuAction { Thread.sleep(forTimeInterval: 1.5) } }
    return InProcess.onMain { InProcess.perform(element, action as String) }
}

func AXUIElementSetMessagingTimeout(_ element: AXUIElement, _ seconds: Float) -> AXError { .success }

func AXUIElementGetPid(_ element: AXUIElement, _ pid: UnsafeMutablePointer<pid_t>) -> AXError {
    pid.pointee = getpid()
    return .success
}
